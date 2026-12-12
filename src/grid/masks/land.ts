import type { LandLookup } from '../../land/provider'
import type { EchoFrame } from '../frame'
import { Q_LAND, Q_OBSERVED } from '../quality'

/** Flags observed cells that the coastline chart says are land. Returns the number flagged. */
export function maskLand(frame: EchoFrame, lookup: LandLookup): number {
  const { size, originI, originJ } = frame.spec
  const m = lookup.spec
  const dI = originI - m.originI
  const dJ = originJ - m.originJ
  let count = 0
  for (let row = 0; row < size; row++) {
    const mRow = row + dJ
    if (mRow < 0 || mRow >= m.size) continue
    for (let col = 0; col < size; col++) {
      const mCol = col + dI
      if (mCol < 0 || mCol >= m.size || lookup.land[mRow * m.size + mCol] !== 1) continue
      const idx = row * size + col
      const q = frame.quality[idx] as number
      if ((q & Q_OBSERVED) === 0 || (q & Q_LAND) !== 0) continue
      frame.quality[idx] = q | Q_LAND
      count++
    }
  }
  return count
}
