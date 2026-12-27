import type { TargetPoint } from '../../mayara/targets'
import type { EchoFrame } from '../frame'
import { Q_OBSERVED } from '../quality'
import type { LandLookup } from '../../land/provider'
import { maskArpaTargets } from './arpa'
import { maskLand } from './land'
import { DEFAULT_PERSISTENCE, PersistenceTracker } from './persistence'
import { maskSeaClutter } from './sea-clutter'
import { DEFAULT_SHADOW, maskShadow, type ShadowOptions } from './shadow'

export interface MaskSettings {
  seaClutter: boolean
  seaClutterRadiusM: number
  arpa: boolean
  persistence: boolean
  persistenceMinutes: number
  doppler: boolean
  shadow: boolean
}

export interface MaskStats {
  observed: number
  clutter: number
  targets: number
  stationary: number
  shadowed: number
  land: number
}

/**
 * Runs the masks on a finished frame, in a fixed order: sea clutter, ARPA targets, land (from
 * the coastline chart) or else, if switched on, stationary returns, shadow. Masks only add quality flags to observed cells and never change the echo
 * values, so tuning is reversible (SPEC 2, ARCHITECTURE 2.5).
 */
export class MaskPipeline {
  private readonly persistence: PersistenceTracker

  constructor(
    private readonly settings: MaskSettings,
    private readonly shadowOptions: ShadowOptions = DEFAULT_SHADOW
  ) {
    this.persistence = new PersistenceTracker({
      ...DEFAULT_PERSISTENCE,
      tauMs: settings.persistenceMinutes * 60_000
    })
  }

  reset(): void {
    this.persistence.reset()
  }

  /**
   * `land`: the coastline mask for this window, if ready. `landAvailable`: a coastline chart
   * is in use, so the stationary-echo mask (which can hide a storm that stands still) is not run.
   */
  apply(frame: EchoFrame, targets: TargetPoint[], land?: LandLookup, landAvailable = false): MaskStats {
    const s = this.settings
    const stats: MaskStats = { observed: 0, clutter: 0, targets: 0, stationary: 0, shadowed: 0, land: 0 }

    if (s.seaClutter) stats.clutter = maskSeaClutter(frame, s.seaClutterRadiusM)
    if (s.arpa) stats.targets = maskArpaTargets(frame, targets)
    if (land) stats.land = maskLand(frame, land)
    if (s.persistence && !landAvailable) stats.stationary = this.persistence.update(frame, s.doppler)
    if (s.shadow) stats.shadowed = maskShadow(frame, this.shadowOptions)

    for (let i = 0; i < frame.quality.length; i++) {
      if (((frame.quality[i] as number) & Q_OBSERVED) !== 0) stats.observed++
    }
    frame.masks = stats
    return stats
  }
}
