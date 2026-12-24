import { georeferenceSpoke, type GeoContext, type GeoSpoke } from '../geo/georeferencer'
import { FixTracker, lerpAngleDeg, lerpPosition, type Position } from '../geo/fix-tracker'
import { mercatorCellSize } from '../geo/projection'
import type { Spoke } from '../mayara/decoder'
import type { PixelMap } from '../mayara/legend'
import type { EchoFrame } from './frame'
import { WorldGrid } from './world-grid'

export interface AccumulatorOptions {
  /** Ground size of one cell in metres. */
  cellGroundM: number
  /** Grid width and height in cells. */
  size: number
  /** Samples beyond this ground range are ignored. */
  maxRangeM: number
  /** Only spokes in the last windowMs before a frame closes are merged. */
  windowMs: number
  /** Time between frames. */
  intervalMs: number
  /** Maximum age of a Signal K heading. */
  maxHeadingAgeMs: number
  /** Maximum age of a Signal K position. */
  maxPositionAgeMs: number
  spokesPerRevolution: number
  /** Re-centre when the vessel is this many cells from the centre. Default 8. */
  recenterCells?: number
  /** Frames need at least this many revolutions worth of spokes. Default 1. */
  minRevolutions?: number
  /** Spoke timestamps further than this from arrival time are not trusted. Default 2000. */
  clockSkewMs?: number
}

export interface AccumulatorStats {
  spokesIn: number
  spokesUsed: number
  skippedOutsideWindow: number
  noPosition: number
  noHeading: number
  framesEmitted: number
  framesSkipped: number
  gridResets: number
}

/**
 * Builds frames from spokes (ARCHITECTURE 2.4). During the last `windowMs` of every
 * `intervalMs`, spokes are georeferenced into a world fixed grid, the strongest echo per
 * cell winning. At the end of the interval the grid is emitted as a frame and cleared, so
 * moving storms do not leave trails. Time is passed in, so behaviour is deterministic.
 */
export class Accumulator {
  readonly positions = new FixTracker<Position>(lerpPosition)
  readonly headings = new FixTracker<number>(lerpAngleDeg)

  private grid: WorldGrid | undefined
  private nextCloseMs: number | undefined
  private windowSpokes = 0
  /** Cells written in this window. A window that observed nothing makes no frame. */
  private windowWrites = 0
  private windowRangeM = 0
  private lastRadar: { lat: number; lon: number } | undefined
  private readonly s: AccumulatorStats = {
    spokesIn: 0,
    spokesUsed: 0,
    skippedOutsideWindow: 0,
    noPosition: 0,
    noHeading: 0,
    framesEmitted: 0,
    framesSkipped: 0,
    gridResets: 0
  }

  constructor(
    private readonly opts: AccumulatorOptions,
    private pixels: PixelMap,
    private readonly onFrame: (frame: EchoFrame) => void
  ) {}

  stats(): AccumulatorStats {
    return { ...this.s }
  }

  /** Swaps the legend, for example after the radar reconnects with a different one. */
  setPixelMap(pixels: PixelMap): void {
    this.pixels = pixels
  }

  /** Forgets everything in progress, for example when the spoke stream is closed. */
  reset(): void {
    this.grid = undefined
    this.nextCloseMs = undefined
    this.windowSpokes = 0
    this.windowWrites = 0
    this.windowRangeM = 0
  }

  private geoContext(): GeoContext {
    return {
      spokesPerRevolution: this.opts.spokesPerRevolution,
      positions: this.positions,
      headings: this.headings,
      maxHeadingAgeMs: this.opts.maxHeadingAgeMs,
      maxPositionAgeMs: this.opts.maxPositionAgeMs
    }
  }

  /** Closes the frame if its time has come. Call regularly, and addSpokes calls it too. */
  tick(nowMs: number): void {
    if (this.nextCloseMs === undefined) {
      this.nextCloseMs = nowMs + this.opts.intervalMs
      return
    }
    if (nowMs < this.nextCloseMs) return

    const needed = (this.opts.minRevolutions ?? 1) * this.opts.spokesPerRevolution
    if (this.grid && this.lastRadar && this.windowSpokes >= needed && this.windowWrites > 0) {
      const g = this.grid
      this.onFrame({
        observedAt: nowMs,
        spec: { ...g.spec },
        intensity: g.intensity.slice(),
        motion: g.motion.slice(),
        quality: g.quality.slice(),
        vessel: { ...this.lastRadar },
        rangeM: Math.min(this.windowRangeM, this.opts.maxRangeM),
        spokes: this.windowSpokes
      })
      this.s.framesEmitted++
    } else {
      this.s.framesSkipped++
    }
    this.grid?.clear()
    this.windowSpokes = 0
    this.windowWrites = 0
    this.windowRangeM = 0
    // keep the cadence, but never try to catch up on a long gap
    this.nextCloseMs += this.opts.intervalMs
    if (this.nextCloseMs <= nowMs) this.nextCloseMs = nowMs + this.opts.intervalMs
  }

  addSpokes(spokes: Spoke[], nowMs: number): void {
    this.tick(nowMs)
    const closeMs = this.nextCloseMs as number
    const windowStart = closeMs - this.opts.windowMs
    const skew = this.opts.clockSkewMs ?? 2000
    const ctx = this.geoContext()

    for (const spoke of spokes) {
      this.s.spokesIn++
      if (nowMs < windowStart) {
        this.s.skippedOutsideWindow++
        continue
      }
      const t = spoke.timeMs !== undefined && Math.abs(spoke.timeMs - nowMs) <= skew ? spoke.timeMs : nowMs
      const geo = georeferenceSpoke(spoke, t, ctx)
      if (typeof geo === 'string') {
        if (geo === 'noPosition') this.s.noPosition++
        else this.s.noHeading++
        continue
      }
      this.ensureGrid(geo)
      this.rasterize(spoke, geo)
      this.s.spokesUsed++
      this.windowSpokes++
      this.lastRadar = { lat: geo.lat, lon: geo.lon }
      if (geo.rangeM > this.windowRangeM) this.windowRangeM = geo.rangeM
    }
  }

  private ensureGrid(geo: GeoSpoke): void {
    const recenter = this.opts.recenterCells ?? 8
    if (this.grid && Math.abs(geo.lat - this.grid.spec.anchorLat) > 2) {
      // far enough that the cell size no longer holds: start over
      this.grid = undefined
      this.windowSpokes = 0
      this.windowWrites = 0
      this.windowRangeM = 0
      this.s.gridResets++
    }
    if (!this.grid) {
      const cellM = mercatorCellSize(this.opts.cellGroundM, geo.lat)
      this.grid = new WorldGrid(cellM, this.opts.size, geo.lat, geo.x0, geo.y0)
      return
    }
    this.grid.recenterIfNeeded(geo.x0, geo.y0, recenter)
  }

  private rasterize(spoke: Spoke, geo: GeoSpoke): void {
    const grid = this.grid as WorldGrid
    const cell = grid.spec.cellM
    const { intensity, motion, ignore } = this.pixels
    const data = spoke.data
    const len = data.length

    const vx = geo.x1 - geo.x0
    const vy = geo.y1 - geo.y0
    const segLen = Math.hypot(vx, vy)
    if (segLen === 0) return
    const dx = vx / len
    const dy = vy / len
    // unit vector across the spoke (conformal projection: angles are preserved)
    const tx = -vy / segLen
    const ty = vx / segLen

    const last = Math.min(len, Math.floor((this.opts.maxRangeM / geo.rangeM) * len))
    for (let k = 0; k < last; k++) {
      const b = data[k] as number
      if (ignore[b]) continue
      const f = (k + 1) / len
      const x = geo.x0 + (k + 1) * dx
      const y = geo.y0 + (k + 1) * dy
      const v = intensity[b] as number
      const m = motion[b] as number

      // far from the radar, neighbouring spokes are further apart than a cell: widen the sample
      const width = f * segLen * geo.spokeWidthRad
      const n = Math.max(1, Math.ceil(width / cell))
      if (n === 1) {
        if (grid.write(Math.floor(x / cell), Math.floor(y / cell), v, m)) this.windowWrites++
      } else {
        for (let q = 0; q < n; q++) {
          const off = ((q + 0.5) / n - 0.5) * width
          if (grid.write(Math.floor((x + off * tx) / cell), Math.floor((y + off * ty) / cell), v, m)) this.windowWrites++
        }
      }
    }
  }
}
