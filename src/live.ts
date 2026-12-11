import { cellSizeMeters, effectiveCadence, type PluginConfig } from './config'
import { Accumulator } from './grid/accumulator'
import type { MayaraClient } from './mayara/client'
import { parseTargets, type TargetPoint } from './mayara/targets'
import type { Runtime } from './runtime'

const METERS_PER_NM = 1852
const RAD_TO_DEG = 180 / Math.PI

export interface LiveOptions {
  config: PluginConfig
  client: MayaraClient
  runtime: Runtime
  log?: (msg: string) => void
  now?: () => number
  /** Retry discovery after this long, ms. */
  discoverRetryMs?: number
  /** How often ARPA targets are read while streaming, ms. */
  targetPollMs?: number
}

/**
 * Wires the live chain: Mayara discovery, spoke stream, Signal K heading and position,
 * accumulator, ARPA targets, and hands finished frames to the runtime (ARCHITECTURE 2.1).
 *
 * The spoke stream is opened only through `setStreaming`, because an open stream keeps
 * Mayara from standing the radar down (SPEC 5). The plugin decides when that is wanted.
 */
export class LivePipeline {
  private acc: Accumulator | undefined
  private targets: TargetPoint[] = []
  private wantStream = false
  private stopped = false
  private timers: ReturnType<typeof setInterval>[] = []
  private retry: ReturnType<typeof setTimeout> | undefined
  private readonly unsubscribe: (() => void)[] = []
  private readonly log: (msg: string) => void
  private readonly now: () => number

  constructor(private readonly o: LiveOptions) {
    this.log = o.log ?? (() => undefined)
    this.now = o.now ?? Date.now
  }

  start(): void {
    this.unsubscribe.push(this.o.client.onSpokes((spokes) => this.acc?.addSpokes(spokes, this.now())))
    this.unsubscribe.push(
      this.o.client.onState((state, detail) => {
        if (state === 'backoff') this.o.runtime.setState('degraded', `radar stream lost${detail ? `: ${detail}` : ''}`)
      })
    )
    this.timers.push(setInterval(() => this.acc?.tick(this.now()), 1000))
    this.timers.push(setInterval(() => void this.pollTargets(), this.o.targetPollMs ?? 10_000))
    for (const t of this.timers) t.unref?.()
    void this.discover()
  }

  /** Feed from Signal K `navigation.headingTrue` (radians). */
  heading(rad: unknown): void {
    if (typeof rad === 'number' && Number.isFinite(rad)) {
      this.acc?.headings.push(this.now(), (((rad * RAD_TO_DEG) % 360) + 360) % 360)
    }
  }

  /** Feed from Signal K `navigation.position`. */
  position(pos: unknown): void {
    if (typeof pos !== 'object' || pos === null) return
    const { latitude, longitude } = pos as { latitude?: unknown; longitude?: unknown }
    if (typeof latitude !== 'number' || typeof longitude !== 'number') return
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return
    this.acc?.positions.push(this.now(), { lat: latitude, lon: longitude })
  }

  /** Opens or closes the spoke stream. */
  setStreaming(on: boolean): void {
    this.wantStream = on
    if (!this.acc) return
    if (on) this.o.client.startSpokes()
    else {
      this.o.client.stopSpokes()
      this.acc.reset()
      this.o.runtime.setState('waiting', 'not collecting: weather switch off and passive collection off')
    }
  }

  isStreaming(): boolean {
    return this.wantStream && this.acc !== undefined
  }

  stats() {
    return {
      radar: this.o.client.getRadar() ?? null,
      connection: this.o.client.getState(),
      streaming: this.isStreaming(),
      accumulator: this.acc?.stats() ?? null,
      rejectedSpokes: this.o.client.getRejectTotals(),
      arpaTargets: this.targets.length
    }
  }

  stop(): void {
    this.stopped = true
    for (const t of this.timers) clearInterval(t)
    this.timers = []
    if (this.retry) clearTimeout(this.retry)
    for (const u of this.unsubscribe) u()
    this.o.client.stopSpokes()
  }

  private async discover(): Promise<void> {
    if (this.stopped) return
    try {
      const { radar, capabilities } = await this.o.client.discover()
      if (this.stopped) return
      const c = this.o.config
      const cadence = effectiveCadence(c)
      this.acc = new Accumulator(
        {
          cellGroundM: cellSizeMeters(c),
          size: c.grid.size,
          maxRangeM: Math.min(c.grid.maxRangeNm * METERS_PER_NM, capabilities.maxRangeM || Infinity),
          windowMs: cadence.windowSec * 1000,
          intervalMs: cadence.frameIntervalSec * 1000,
          maxFixAgeMs: c.georeference.maxFixAgeSec * 1000,
          spokesPerRevolution: capabilities.spokesPerRevolution
        },
        capabilities.legend,
        (frame) => this.o.runtime.ingestFrame(frame, this.targets)
      )
      this.log(`radar ${radar.name} (${radar.id}) found, ${capabilities.spokesPerRevolution} spokes per revolution`)
      this.o.runtime.setState('waiting', this.wantStream ? 'waiting for the first frame' : 'not collecting: weather switch off and passive collection off')
      this.setStreaming(this.wantStream)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      this.o.runtime.setState('waiting', `radar not found yet: ${msg}`)
      this.retry = setTimeout(() => void this.discover(), this.o.discoverRetryMs ?? 10_000)
      this.retry.unref?.()
    }
  }

  private async pollTargets(): Promise<void> {
    if (!this.isStreaming() || !this.o.config.masks.arpa) return
    try {
      this.targets = parseTargets(await this.o.client.getTargets())
    } catch {
      // keep the last list; a missing target list only weakens one mask
    }
  }
}
