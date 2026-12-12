import { FrameStore } from './frames/frame-store'
import type { EchoFrame } from './grid/frame'
import { MaskPipeline } from './grid/masks/index'
import { extractCells, type CellCollection } from './cells/extract'
import type { LandMaskProvider } from './land/provider'
import type { TargetPoint } from './mayara/targets'
import { startListener, type ListenerHandle } from './http/server'
import { handleApi, type ApiContext } from './http/api'
import { TileService } from './render/tile-service'
import { effectiveCadence, type PluginConfig } from './config'

export type RuntimeState = 'starting' | 'waiting' | 'ok' | 'degraded' | 'stopped'

/**
 * Everything downstream of the accumulator: masks, frame store, tile service and the HTTP
 * surface, plus the status object (SPEC 8). Plan 06 feeds it frames from the live pipeline.
 */
export class Runtime {
  readonly store: FrameStore
  readonly tiles: TileService
  private readonly masks: MaskPipeline
  private listener: ListenerHandle | undefined
  private state: RuntimeState = 'starting'
  private reason = 'starting'
  private framesIn = 0
  private lastMaskStats: EchoFrame['masks']
  private lastCellCount: number | null = null
  private readonly startedAt: number
  private readonly cellCache = new Map<number, CellCollection>()
  private land: LandMaskProvider | undefined
  private extras: () => Record<string, unknown> = () => ({})
  private lineSuffix: () => string = () => ''

  constructor(
    private readonly config: PluginConfig,
    private readonly now: () => number = Date.now
  ) {
    this.startedAt = now()
    this.tiles = new TileService(
      (this.store = new FrameStore(effectiveCadence(config).keepSec * 1000, (f) => {
        this.tiles.forget(f)
        this.cellCache.delete(f.observedAt)
      }))
    )
    this.masks = new MaskPipeline(config.masks)
  }

  /** Context for the HTTP API; also used by the plugin route alternative. */
  apiContext(): ApiContext {
    return { store: this.store, tiles: this.tiles, cells: (t) => this.cells(t), status: () => this.status() }
  }

  /** Storm cells for the frame at exactly this time, computed once per frame. */
  cells(observedAt: number): CellCollection | undefined {
    const hit = this.cellCache.get(observedAt)
    if (hit) return hit
    const frame = this.store.at(observedAt)
    if (!frame) return undefined
    const cells = extractCells(frame, this.config.cells)
    this.cellCache.set(observedAt, cells)
    return cells
  }

  /** Handle for the plugin-route transport. */
  route(pathname: string, query: URLSearchParams) {
    return handleApi(this.apiContext(), pathname, query)
  }

  async startListener(log?: (m: string) => void): Promise<number | undefined> {
    if (this.config.http.transport !== 'loopback') return undefined
    this.listener = await startListener(this.apiContext(), this.config.http.port, log)
    return this.listener.port
  }

  /** Adds sections (radar, weather mode) to the status object, and a suffix to the status line. */
  setExtras(extras: () => Record<string, unknown>, lineSuffix: () => string = () => ''): void {
    this.extras = extras
    this.lineSuffix = lineSuffix
  }

  /** Coastline land mask, used when its chart is installed. */
  setLandMask(land: LandMaskProvider): void {
    this.land = land
  }

  setState(state: RuntimeState, reason: string): void {
    this.state = state
    this.reason = reason
  }

  /** Masks a finished frame, stores it, and marks the runtime healthy. */
  ingestFrame(frame: EchoFrame, targets: TargetPoint[]): void {
    const land = this.land
    if (land) void land.ensure(frame.spec)
    this.lastMaskStats = this.masks.apply(frame, targets, land?.lookup(frame.spec), land?.isAvailable() ?? false)
    this.store.add(frame)
    this.lastCellCount = this.cells(frame.observedAt)?.features.length ?? 0
    this.framesIn++
    this.setState('ok', `frame at ${new Date(frame.observedAt).toISOString()}`)
  }

  status() {
    const latest = this.store.latest()
    const cadence = effectiveCadence(this.config)
    return {
      state: this.state,
      reason: this.reason,
      uptimeSec: Math.round((this.now() - this.startedAt) / 1000),
      cadence: { preset: cadence.preset, intervalSec: cadence.frameIntervalSec, windowSec: cadence.windowSec },
      frames: {
        produced: this.framesIn,
        stored: this.store.size(),
        latestAt: latest ? new Date(latest.observedAt).toISOString() : null,
        latestAgeSec: latest ? Math.round((this.now() - latest.observedAt) / 1000) : null
      },
      masks: this.lastMaskStats ?? null,
      cells: this.lastCellCount,
      cachedTiles: this.tiles.cachedTiles(),
      ...this.extras()
    }
  }

  /** One line for the Signal K admin UI. */
  statusLine(): string {
    return this.baseLine() + this.lineSuffix()
  }

  private baseLine(): string {
    const s = this.status()
    if (this.state === 'ok' && s.frames.latestAgeSec !== null) {
      return `OK, latest frame ${s.frames.latestAgeSec} s old, ${s.frames.stored} stored`
    }
    return `${this.state}: ${this.reason}`
  }

  async stop(): Promise<void> {
    this.state = 'stopped'
    await this.listener?.close()
    this.listener = undefined
    this.store.clear()
  }
}
