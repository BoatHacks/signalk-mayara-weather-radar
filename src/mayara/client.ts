import WebSocket from 'ws'
import {
  chooseRadars,
  type DualRangeChoice,
  parseCapabilities,
  parseRadarList,
  type Capabilities,
  type RadarSummary
} from './capabilities'
import { decodeSpokes, type Spoke } from './decoder'

const API_BASE = '/signalk/v2/api/vessels/self/radars'

export type ConnectionState = 'idle' | 'connecting' | 'open' | 'backoff'

/** The slice of a WebSocket we use, so tests can supply a fake. */
export interface SocketLike {
  binaryType: string
  on(event: 'open', cb: () => void): unknown
  on(event: 'message', cb: (data: unknown) => void): unknown
  on(event: 'close', cb: () => void): unknown
  on(event: 'error', cb: (err: Error) => void): unknown
  close(): void
}

export interface Scheduler {
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export interface Logger {
  debug(msg: string): void
  error(msg: string): void
}

export interface MayaraClientOptions {
  /** Base URL of mayara-server, no trailing slash. */
  baseUrl: string
  /** Radar id; empty means use the only radar found. */
  radarId?: string
  /** Range choice for a dual-range radar when no radar id is set. Default B. */
  dualRange?: DualRangeChoice
  /** Read the main radar (default) or the second range of a dual-range radar ("both"). */
  role?: 'main' | 'second'
  requestTimeoutMs?: number
  fetchImpl?: typeof fetch
  socketFactory?: (url: string) => SocketLike
  scheduler?: Scheduler
  random?: () => number
  log?: Logger
}

const NOOP_LOG: Logger = { debug: () => undefined, error: () => undefined }

/** Reconnect delay: 1 s doubling to 30 s, with jitter so restarts do not align. */
export function backoffDelayMs(attempt: number, random: () => number): number {
  const base = Math.min(30_000, 1000 * 2 ** Math.min(attempt, 10))
  return Math.round(base * (0.5 + random() * 0.5))
}

/**
 * Talks to mayara-server. Reads are always allowed. The spoke stream is opened only when
 * `startSpokes` is called and closed by `stopSpokes`: Mayara treats an open spoke stream as
 * "someone is watching" and keeps the radar transmitting for it, so the caller decides when
 * that is acceptable (SPEC 13.3, docs/DECISIONS-FOR-REVIEW.md).
 *
 * This class has no write calls. Control writes belong to the weather mode controller.
 */
export class MayaraClient {
  private readonly baseUrl: string
  private readonly configuredId: string
  private readonly dualRange: DualRangeChoice
  private readonly role: 'main' | 'second'
  private readonly timeoutMs: number
  private readonly fetchImpl: typeof fetch
  private readonly socketFactory: (url: string) => SocketLike
  private readonly scheduler: Scheduler
  private readonly random: () => number
  private readonly log: Logger

  private radar: RadarSummary | undefined
  private caps: Capabilities | undefined

  private wanted = false
  private socket: SocketLike | undefined
  private retryHandle: unknown
  private attempt = 0
  private state: ConnectionState = 'idle'
  /** Incremented on every stop or reconnect so stale callbacks can recognise themselves. */
  private generation = 0

  private readonly spokeListeners = new Set<(spokes: Spoke[]) => void>()
  private readonly stateListeners = new Set<(state: ConnectionState, detail?: string) => void>()
  private readonly rejectTotals: Record<string, number> = {}

  constructor(options: MayaraClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.configuredId = options.radarId ?? ''
    this.dualRange = options.dualRange ?? 'B'
    this.role = options.role ?? 'main'
    this.timeoutMs = options.requestTimeoutMs ?? 5000
    this.fetchImpl = options.fetchImpl ?? fetch
    this.socketFactory =
      options.socketFactory ??
      ((url) => {
        const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 8 * 1024 * 1024 })
        return ws as unknown as SocketLike
      })
    this.scheduler = options.scheduler ?? {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout)
    }
    this.random = options.random ?? Math.random
    this.log = options.log ?? NOOP_LOG
  }

  onSpokes(cb: (spokes: Spoke[]) => void): () => void {
    this.spokeListeners.add(cb)
    return () => this.spokeListeners.delete(cb)
  }

  onState(cb: (state: ConnectionState, detail?: string) => void): () => void {
    this.stateListeners.add(cb)
    return () => this.stateListeners.delete(cb)
  }

  getState(): ConnectionState {
    return this.state
  }

  getRadar(): RadarSummary | undefined {
    return this.radar
  }

  getCapabilities(): Capabilities | undefined {
    return this.caps
  }

  /** Spokes dropped as invalid since start, by reason. For the status endpoint. */
  getRejectTotals(): Record<string, number> {
    return { ...this.rejectTotals }
  }

  // ---- REST (read only) ----

  private async getJson(path: string): Promise<unknown> {
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      signal: AbortSignal.timeout(this.timeoutMs),
      headers: { accept: 'application/json' }
    })
    if (!res.ok) throw new Error(`GET ${path} answered HTTP ${res.status}`)
    return res.json()
  }

  /** Finds the radar and reads its capabilities. Safe to call repeatedly. */
  async discover(): Promise<{ radar: RadarSummary; capabilities: Capabilities }> {
    const radars = parseRadarList(await this.getJson(API_BASE))
    const chosen = chooseRadars(radars, this.configuredId, this.dualRange)
    const radar = this.role === 'second' ? chosen[1] : chosen[0]
    if (!radar) throw new Error('no second range: the radar is not listed as a dual-range radar')
    const capabilities = parseCapabilities(
      await this.getJson(`${API_BASE}/${encodeURIComponent(radar.id)}/capabilities`)
    )
    this.radar = radar
    this.caps = capabilities
    return { radar, capabilities }
  }

  /** Current control values as sent by Mayara. Shape is radar specific, so left untyped. */
  async getControls(): Promise<unknown> {
    const radar = this.requireRadar()
    return this.getJson(`${API_BASE}/${encodeURIComponent(radar.id)}/controls`)
  }

  /** ARPA targets as sent by Mayara. */
  async getTargets(): Promise<unknown> {
    const radar = this.requireRadar()
    return this.getJson(`${API_BASE}/${encodeURIComponent(radar.id)}/targets`)
  }

  private requireRadar(): RadarSummary {
    if (!this.radar) throw new Error('radar not discovered yet')
    return this.radar
  }

  // ---- Spoke stream ----

  /** Opens the spoke stream and keeps it open, reconnecting with backoff, until stopSpokes. */
  startSpokes(): void {
    if (this.wanted) return
    this.wanted = true
    this.attempt = 0
    void this.connect()
  }

  /** Closes the spoke stream and cancels any reconnect. Idempotent. */
  stopSpokes(): void {
    this.wanted = false
    this.generation++
    if (this.retryHandle !== undefined) {
      this.scheduler.clearTimeout(this.retryHandle)
      this.retryHandle = undefined
    }
    const s = this.socket
    this.socket = undefined
    if (s) {
      try {
        s.close()
      } catch {
        // already closed
      }
    }
    this.setState('idle')
  }

  private setState(state: ConnectionState, detail?: string): void {
    if (state === this.state && detail === undefined) return
    this.state = state
    for (const cb of this.stateListeners) cb(state, detail)
  }

  private spokesUrl(radarId: string): string {
    const ws = this.baseUrl.replace(/^http/i, 'ws')
    return `${ws}${API_BASE}/${encodeURIComponent(radarId)}/spokes`
  }

  private async connect(): Promise<void> {
    const gen = ++this.generation
    this.setState('connecting')
    try {
      const { radar, capabilities } = await this.discover()
      if (!this.wanted || gen !== this.generation) return
      const socket = this.socketFactory(this.spokesUrl(radar.id))
      socket.binaryType = 'nodebuffer'
      this.socket = socket

      socket.on('open', () => {
        if (gen !== this.generation) return
        this.log.debug(`spoke stream open for radar ${radar.id}`)
        this.setState('open')
      })
      socket.on('message', (data) => {
        if (gen !== this.generation) return
        this.attempt = 0
        const frame = toBytes(data)
        if (!frame) return
        const { spokes, rejected } = decodeSpokes(frame, capabilities)
        for (const [reason, n] of Object.entries(rejected)) {
          this.rejectTotals[reason] = (this.rejectTotals[reason] ?? 0) + n
        }
        if (spokes.length > 0) for (const cb of this.spokeListeners) cb(spokes)
      })
      socket.on('error', (err) => {
        this.log.error(`spoke stream error: ${err.message}`)
      })
      socket.on('close', () => {
        if (gen !== this.generation) return
        this.socket = undefined
        this.scheduleRetry('spoke stream closed')
      })
    } catch (err) {
      if (!this.wanted || gen !== this.generation) return
      this.scheduleRetry(err instanceof Error ? err.message : String(err))
    }
  }

  private scheduleRetry(reason: string): void {
    if (!this.wanted) return
    const delay = backoffDelayMs(this.attempt++, this.random)
    this.log.error(`${reason}; retrying in ${Math.round(delay / 1000)} s`)
    this.setState('backoff', reason)
    this.retryHandle = this.scheduler.setTimeout(() => {
      this.retryHandle = undefined
      if (this.wanted) void this.connect()
    }, delay)
  }
}

function toBytes(data: unknown): Uint8Array | undefined {
  if (data instanceof Uint8Array) return data
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (Array.isArray(data) && data.every((d) => d instanceof Uint8Array)) return Buffer.concat(data as Uint8Array[])
  return undefined
}
