import { R_MERC } from '../geo/projection'
import type { GridSpec } from '../grid/world-grid'
import type { ChartLookup, ChartTileSource, MercatorLine } from './chart-source'
import { computeLandMask } from './land-mask'

export type LandMaskState = 'disabled' | 'checking' | 'not-installed' | 'waiting-for-access' | 'loading' | 'ready' | 'error'

export interface LandLookup {
  spec: GridSpec
  land: Uint8Array
}

export interface LandMaskProviderOptions {
  source: ChartTileSource
  /** Zoom of the chart tiles used; 12 is the precise level of the distance-to-shore chart. */
  zoom?: number
  /** Extra cells around the frame window, so small recentring does not need a new mask. */
  marginCells?: number
  /** Time between retries while the chart is missing or access is pending, ms. */
  retryMs?: number
  concurrency?: number
  log?: (msg: string) => void
  now?: () => number
}

const HALF_WORLD = Math.PI * R_MERC

/**
 * Keeps a land mask ready around the vessel, from the coastline chart that
 * signalk-distance-to-shore uses. If that chart is not usable, `warning()` says so for
 * the status line, and the stationary-echo mask runs if it is switched on (see MaskPipeline).
 */
export class LandMaskProvider {
  private state: LandMaskState = 'checking'
  private detail = 'looking for the coastline chart'
  private current: LandLookup | undefined
  private building: Promise<void> | undefined
  private chartReady = false
  private nextCheckAt = 0
  private readonly zoom: number
  private readonly margin: number
  private readonly retryMs: number
  private readonly concurrency: number
  private readonly log: (msg: string) => void
  private readonly now: () => number

  constructor(private readonly o: LandMaskProviderOptions) {
    this.zoom = o.zoom ?? 12
    this.margin = o.marginCells ?? 64
    this.retryMs = o.retryMs ?? 60_000
    this.concurrency = o.concurrency ?? 4
    this.log = o.log ?? (() => undefined)
    this.now = o.now ?? Date.now
  }

  status() {
    return { state: this.state, detail: this.detail, chartZoom: this.zoom, maskCells: this.current?.spec.size ?? null }
  }

  /** The mask, if one covering this frame window is ready. */
  lookup(spec: GridSpec): LandLookup | undefined {
    const m = this.current
    if (!m || !covers(m.spec, spec)) return undefined
    return m
  }

  /** True when the land mask can stand in for the stationary-echo mask. */
  isAvailable(): boolean {
    return this.chartReady
  }

  /** What to tell the user while land is not masked by the chart; empty while all is well or still loading. */
  warning(stationaryMask: boolean): string {
    if (this.state !== 'not-installed' && this.state !== 'waiting-for-access' && this.state !== 'error') return ''
    const effect = stationaryMask
      ? 'the stationary-echo mask is used instead and can hide long-lasting rain'
      : 'land may show up as storm cells'
    const cause = this.state === 'waiting-for-access' ? `no access to the coastline chart: ${this.detail}` : this.detail
    return `${effect}: ${cause}`
  }

  /** Call for each frame window. Starts building a mask in the background when needed. Never throws. */
  ensure(spec: GridSpec): Promise<void> {
    if (this.building) return this.building
    // rebuild while the old mask still covers the window, so a moving vessel never loses it
    if (this.current && covers(this.current.spec, spec, this.margin / 2)) return Promise.resolve()
    if (!this.chartReady && this.now() < this.nextCheckAt) return Promise.resolve()
    this.building = this.build(spec).finally(() => {
      this.building = undefined
    })
    return this.building
  }

  private async build(spec: GridSpec): Promise<void> {
    if (!this.chartReady) {
      const r = await this.o.source.lookup()
      if (!this.handleLookup(r)) {
        this.nextCheckAt = this.now() + this.retryMs
        return
      }
    }
    const want: GridSpec = {
      ...spec,
      originI: spec.originI - this.margin,
      originJ: spec.originJ - this.margin,
      size: spec.size + 2 * this.margin
    }
    if (!this.current) this.set('loading', 'loading coastline tiles')
    try {
      const lines = await this.coastline(want)
      this.current = { spec: want, land: computeLandMask(want, lines) }
      this.set('ready', `${lines.length} coastline pieces in view`)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      this.set('error', `coastline tiles failed: ${msg}`)
      this.nextCheckAt = this.now() + this.retryMs
      this.chartReady = false
    }
  }

  private handleLookup(r: ChartLookup): boolean {
    switch (r.kind) {
      case 'ok':
        if (this.zoom < r.chart.minzoom || this.zoom > r.chart.maxzoom) {
          this.set('error', `coastline chart has no zoom ${this.zoom}`)
          return false
        }
        this.chartReady = true
        this.log(`land mask: using coastline chart ${r.chart.id}`)
        return true
      case 'missing':
        this.set('not-installed', 'coastline chart not found (install signalk-distance-to-shore and its world coastline chart)')
        return false
      case 'auth':
        this.set('waiting-for-access', 'approve the read-only access request in Signal K, Security > Access Requests')
        return false
      case 'invalid':
        this.set('error', r.reason)
        return false
      case 'error':
        this.set('error', r.reason)
        return false
    }
  }

  private async coastline(spec: GridSpec): Promise<MercatorLine[]> {
    const tileSize = (2 * HALF_WORLD) / 2 ** this.zoom
    const minX = spec.originI * spec.cellM
    const maxX = (spec.originI + spec.size) * spec.cellM
    const minY = spec.originJ * spec.cellM
    const maxY = (spec.originJ + spec.size) * spec.cellM
    const n = 2 ** this.zoom
    const clamp = (v: number) => Math.max(0, Math.min(n - 1, v))
    const x0 = clamp(Math.floor((minX + HALF_WORLD) / tileSize))
    const x1 = clamp(Math.floor((maxX + HALF_WORLD) / tileSize))
    const y0 = clamp(Math.floor((HALF_WORLD - maxY) / tileSize))
    const y1 = clamp(Math.floor((HALF_WORLD - minY) / tileSize))
    const tiles: [number, number][] = []
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) tiles.push([x, y])

    const lines: MercatorLine[] = []
    let next = 0
    const worker = async () => {
      while (next < tiles.length) {
        const [x, y] = tiles[next++] as [number, number]
        lines.push(...(await this.o.source.tile(this.zoom, x, y)))
      }
    }
    await Promise.all(Array.from({ length: Math.min(this.concurrency, tiles.length) }, worker))
    return lines
  }

  private set(state: LandMaskState, detail: string): void {
    this.state = state
    this.detail = detail
  }
}

function covers(outer: GridSpec, inner: GridSpec, slack = 0): boolean {
  return (
    outer.cellM === inner.cellM &&
    outer.anchorLat === inner.anchorLat &&
    inner.originI - slack >= outer.originI &&
    inner.originJ - slack >= outer.originJ &&
    inner.originI + inner.size + slack <= outer.originI + outer.size &&
    inner.originJ + inner.size + slack <= outer.originJ + outer.size
  )
}
