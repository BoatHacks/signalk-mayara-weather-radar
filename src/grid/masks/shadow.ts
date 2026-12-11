import { mercatorPerGround, toMercator } from '../../geo/projection'
import type { EchoFrame } from '../frame'
import { Q_CLUTTER_MASKED, Q_OBSERVED, Q_SHADOWED, Q_TARGET_MASKED } from '../quality'

export interface ShadowOptions {
  /** Only echo at or above this strength adds to the attenuation estimate. */
  contributeAbove: number
  /** Metres of full strength echo along a ray after which everything behind is "unknown". */
  depthM: number
}

/**
 * Starting values only. They are guesses about how much heavy rain hides what is behind it
 * at X-band, and are meant to be tuned on real weather (plan 08).
 */
export const DEFAULT_SHADOW: ShadowOptions = { contributeAbove: 96, depthM: 4000 }

/**
 * X-band energy is absorbed by heavy rain, so a quiet area behind a deep, strong echo is not
 * known to be clear. From the vessel, along rays one cell wide at maximum range, add up how
 * much strong echo has been crossed; once it passes the limit, observed cells further out
 * are flagged shadowed. Ships and sea clutter do not count towards the total. Land does,
 * because it really does hide what is behind it. Returns the number of cells flagged.
 */
export function maskShadow(frame: EchoFrame, options: ShadowOptions = DEFAULT_SHADOW): number {
  const { cellM, originI, originJ, size } = frame.spec
  const v = toMercator(frame.vessel.lat, frame.vessel.lon)
  const scale = mercatorPerGround(frame.vessel.lat)
  const groundStep = cellM / scale
  const maxCells = Math.min(Math.floor(size / 2), Math.ceil((frame.rangeM * scale) / cellM))
  if (maxCells < 2) return 0
  const rays = Math.ceil(2 * Math.PI * maxCells)
  const blocking = Q_CLUTTER_MASKED | Q_TARGET_MASKED

  let flagged = 0
  for (let r = 0; r < rays; r++) {
    const theta = (2 * Math.PI * r) / rays
    const dx = Math.sin(theta) * cellM
    const dy = Math.cos(theta) * cellM
    let x = v.x
    let y = v.y
    let depth = 0
    let shadowed = false
    for (let k = 1; k <= maxCells; k++) {
      x += dx
      y += dy
      const col = Math.floor(x / cellM) - originI
      const row = Math.floor(y / cellM) - originJ
      if (col < 0 || row < 0 || col >= size || row >= size) break
      const idx = row * size + col
      const q = frame.quality[idx] as number
      if ((q & Q_OBSERVED) === 0) continue
      if (shadowed) {
        if ((q & Q_SHADOWED) === 0) {
          frame.quality[idx] = q | Q_SHADOWED
          flagged++
        }
        continue
      }
      const intensity = frame.intensity[idx] as number
      if (intensity >= options.contributeAbove && (q & blocking) === 0) {
        depth += (intensity / 255) * groundStep
        if (depth >= options.depthM) shadowed = true
      }
    }
  }
  return flagged
}
