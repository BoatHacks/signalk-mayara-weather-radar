import { destination, mercatorPerGround, toMercator } from '../../geo/projection'
import type { TargetPoint } from '../../mayara/targets'
import type { EchoFrame } from '../frame'
import { Q_OBSERVED, Q_TARGET_MASKED } from '../quality'
import { flagDisc } from './disc'

/** Margin around an ARPA target, metres of ground. A boat or buoy is small, so this is small. */
export const ARPA_MARGIN_M = 200

/**
 * Flags cells around ARPA targets that are being tracked or acquired, so ships, buoys and
 * other hard targets do not look like weather. Lost targets are ignored. Returns the number
 * of cells flagged.
 */
export function maskArpaTargets(frame: EchoFrame, targets: TargetPoint[], marginM = ARPA_MARGIN_M): number {
  let count = 0
  const radius = Math.max(marginM, frame.spec.cellM / mercatorPerGround(frame.vessel.lat)) * mercatorPerGround(frame.vessel.lat)
  for (const t of targets) {
    if (t.status === 'lost') continue
    const p = destination(frame.vessel.lat, frame.vessel.lon, t.bearingRad, t.distanceM)
    const m = toMercator(p.lat, p.lon)
    count += flagDisc(frame, m.x, m.y, radius, Q_TARGET_MASKED, Q_OBSERVED)
  }
  return count
}
