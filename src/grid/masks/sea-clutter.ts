import { mercatorPerGround, toMercator } from '../../geo/projection'
import type { EchoFrame } from '../frame'
import { Q_CLUTTER_MASKED, Q_OBSERVED } from '../quality'
import { flagDisc } from './disc'

/**
 * Flags the close-in ring around the vessel where wave returns dominate. Only observed cells
 * are flagged, and the echo values are left alone. Returns the number of cells flagged.
 */
export function maskSeaClutter(frame: EchoFrame, radiusM: number): number {
  if (!(radiusM > 0)) return 0
  const v = toMercator(frame.vessel.lat, frame.vessel.lon)
  return flagDisc(frame, v.x, v.y, radiusM * mercatorPerGround(frame.vessel.lat), Q_CLUTTER_MASKED, Q_OBSERVED)
}
