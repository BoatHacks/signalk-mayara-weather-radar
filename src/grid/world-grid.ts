import { Q_OBSERVED } from './quality'

/**
 * Where the grid sits in the world. Cell (i, j) covers mercator x in [i*cellM, (i+1)*cellM)
 * and y in [j*cellM, (j+1)*cellM). The grid is a window of `size` x `size` cells starting at
 * (originI, originJ); row 0 is the southern edge (y grows north).
 */
export interface GridSpec {
  cellM: number
  originI: number
  originJ: number
  size: number
  /** Latitude the cell size was fixed at. */
  anchorLat: number
}

export class WorldGrid {
  spec: GridSpec
  intensity: Uint8Array
  motion: Uint8Array
  quality: Uint8Array

  constructor(cellM: number, size: number, anchorLat: number, centerX: number, centerY: number) {
    this.spec = {
      cellM,
      originI: Math.floor(centerX / cellM) - Math.floor(size / 2),
      originJ: Math.floor(centerY / cellM) - Math.floor(size / 2),
      size,
      anchorLat
    }
    this.intensity = new Uint8Array(size * size)
    this.motion = new Uint8Array(size * size)
    this.quality = new Uint8Array(size * size)
  }

  /**
   * Records one sample. Within a cell the strongest echo wins and keeps its motion class.
   * Returns false when the cell is outside the window.
   */
  write(i: number, j: number, intensity: number, motion: number): boolean {
    const { originI, originJ, size } = this.spec
    const col = i - originI
    const row = j - originJ
    if (col < 0 || row < 0 || col >= size || row >= size) return false
    const idx = row * size + col
    this.quality[idx] = (this.quality[idx] as number) | Q_OBSERVED
    const cur = this.intensity[idx] as number
    if (intensity > cur) {
      this.intensity[idx] = intensity
      this.motion[idx] = motion
    } else if (intensity === cur && intensity > 0 && motion !== 0) {
      this.motion[idx] = motion
    }
    return true
  }

  /** Cell index of a mercator coordinate. */
  cellOf(v: number): number {
    return Math.floor(v / this.spec.cellM)
  }

  /** Moves the window so the given mercator point is at the centre, keeping overlapping content. */
  shiftTo(centerX: number, centerY: number): void {
    const { cellM, size } = this.spec
    const newI = Math.floor(centerX / cellM) - Math.floor(size / 2)
    const newJ = Math.floor(centerY / cellM) - Math.floor(size / 2)
    const dI = newI - this.spec.originI
    const dJ = newJ - this.spec.originJ
    if (dI === 0 && dJ === 0) return

    const planes = [this.intensity, this.motion, this.quality]
    const fresh = planes.map(() => new Uint8Array(size * size))
    // new col c corresponds to old col c + dI; same for rows
    const c0 = Math.max(0, -dI)
    const c1 = Math.min(size, size - dI)
    if (c1 > c0) {
      for (let r = Math.max(0, -dJ); r < Math.min(size, size - dJ); r++) {
        const from = (r + dJ) * size + c0 + dI
        const to = r * size + c0
        planes.forEach((plane, p) => (fresh[p] as Uint8Array).set(plane.subarray(from, from + (c1 - c0)), to))
      }
    }
    this.intensity = fresh[0] as Uint8Array
    this.motion = fresh[1] as Uint8Array
    this.quality = fresh[2] as Uint8Array
    this.spec = { ...this.spec, originI: newI, originJ: newJ }
  }

  /**
   * Re-centres on the vessel once it is `thresholdCells` or more away from the window centre.
   * Done in coarse steps so the copy is rare.
   */
  recenterIfNeeded(x: number, y: number, thresholdCells: number): boolean {
    const { originI, originJ, size } = this.spec
    const ci = originI + Math.floor(size / 2)
    const cj = originJ + Math.floor(size / 2)
    if (Math.abs(this.cellOf(x) - ci) >= thresholdCells || Math.abs(this.cellOf(y) - cj) >= thresholdCells) {
      this.shiftTo(x, y)
      return true
    }
    return false
  }

  clear(): void {
    this.intensity.fill(0)
    this.motion.fill(0)
    this.quality.fill(0)
  }
}
