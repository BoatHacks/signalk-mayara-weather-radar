import type { EchoFrame } from '../frame'

/**
 * Sets `flag` on every cell whose centre is within `radiusMerc` (mercator metres) of (x, y),
 * but only on cells that carry the `onlyIf` flag. Returns how many cells were newly flagged.
 */
export function flagDisc(frame: EchoFrame, x: number, y: number, radiusMerc: number, flag: number, onlyIf: number): number {
  const { cellM, originI, originJ, size } = frame.spec
  const colMin = Math.max(0, Math.floor((x - radiusMerc) / cellM) - originI)
  const colMax = Math.min(size - 1, Math.floor((x + radiusMerc) / cellM) - originI)
  const rowMin = Math.max(0, Math.floor((y - radiusMerc) / cellM) - originJ)
  const rowMax = Math.min(size - 1, Math.floor((y + radiusMerc) / cellM) - originJ)
  const r2 = radiusMerc * radiusMerc
  let count = 0
  for (let row = rowMin; row <= rowMax; row++) {
    const cy = (originJ + row + 0.5) * cellM - y
    for (let col = colMin; col <= colMax; col++) {
      const cx = (originI + col + 0.5) * cellM - x
      if (cx * cx + cy * cy > r2) continue
      const idx = row * size + col
      const q = frame.quality[idx] as number
      if ((q & onlyIf) !== onlyIf || (q & flag) !== 0) continue
      frame.quality[idx] = q | flag
      count++
    }
  }
  return count
}
