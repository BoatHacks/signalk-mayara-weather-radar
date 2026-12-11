import type { EchoFrame } from '../frame'
import { Q_OBSERVED, Q_STATIONARY } from '../quality'
import type { GridSpec } from '../world-grid'

export interface PersistenceOptions {
  /** Time constant of the running average, milliseconds. */
  tauMs: number
  /** Echo at or above this counts as a hit. */
  hitIntensity: number
  /** Average at or above this marks the cell stationary. */
  flagLevel: number
  /** Time step assumed for the first frame, milliseconds. */
  defaultDtMs: number
}

export const DEFAULT_PERSISTENCE: Omit<PersistenceOptions, 'tauMs'> = {
  hitIntensity: 64,
  flagLevel: 0.85,
  defaultDtMs: 60_000
}

/**
 * Finds land and fixed objects: cells that stay bright, in the world frame, for much longer
 * than weather does. Keeps a running average of "was echo" per cell. Doppler motion proves a
 * cell is not stationary, so a cell showing motion counts as a miss.
 *
 * State lives in memory only: after a restart it takes a couple of time constants to learn
 * the land again (see docs/DECISIONS-FOR-REVIEW.md).
 */
export class PersistenceTracker {
  private plane: Float32Array | undefined
  private spec: GridSpec | undefined
  private lastObservedAt: number | undefined

  constructor(private readonly opts: PersistenceOptions) {}

  reset(): void {
    this.plane = undefined
    this.spec = undefined
    this.lastObservedAt = undefined
  }

  /** Average for a cell, for tests and diagnostics. */
  level(frame: EchoFrame, col: number, row: number): number {
    return this.plane ? (this.plane[row * frame.spec.size + col] as number) : 0
  }

  /**
   * Updates the averages with this frame and flags stationary cells. Returns how many cells
   * were flagged. Set `useMotion` false to ignore the Doppler plane.
   */
  update(frame: EchoFrame, useMotion: boolean): number {
    const { size } = frame.spec
    this.align(frame.spec)
    const plane = this.plane as Float32Array

    let dt = this.lastObservedAt === undefined ? this.opts.defaultDtMs : frame.observedAt - this.lastObservedAt
    dt = Math.min(3_600_000, Math.max(1000, dt))
    this.lastObservedAt = frame.observedAt
    const alpha = 1 - Math.exp(-dt / this.opts.tauMs)

    let flagged = 0
    for (let idx = 0; idx < size * size; idx++) {
      const q = frame.quality[idx] as number
      if ((q & Q_OBSERVED) === 0) continue // unobserved: no evidence either way
      const intensity = frame.intensity[idx] as number
      const moving = useMotion && (frame.motion[idx] as number) !== 0
      const hit = intensity >= this.opts.hitIntensity && !moving ? 1 : 0
      const next = (plane[idx] as number) + alpha * (hit - (plane[idx] as number))
      plane[idx] = next
      if (hit === 1 && next >= this.opts.flagLevel) {
        frame.quality[idx] = q | Q_STATIONARY
        flagged++
      }
    }
    return flagged
  }

  /** Makes the stored plane describe the same window as the frame, shifting or resetting it. */
  private align(spec: GridSpec): void {
    const old = this.spec
    if (!this.plane || !old || old.size !== spec.size || old.cellM !== spec.cellM || old.anchorLat !== spec.anchorLat) {
      this.plane = new Float32Array(spec.size * spec.size)
      this.spec = { ...spec }
      return
    }
    const dI = spec.originI - old.originI
    const dJ = spec.originJ - old.originJ
    if (dI !== 0 || dJ !== 0) {
      const { size } = spec
      const fresh = new Float32Array(size * size)
      const c0 = Math.max(0, -dI)
      const c1 = Math.min(size, size - dI)
      if (c1 > c0) {
        for (let r = Math.max(0, -dJ); r < Math.min(size, size - dJ); r++) {
          const from = (r + dJ) * size + c0 + dI
          fresh.set(this.plane.subarray(from, from + (c1 - c0)), r * size + c0)
        }
      }
      this.plane = fresh
    }
    this.spec = { ...spec }
  }
}
