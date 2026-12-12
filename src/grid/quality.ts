/**
 * Per cell quality flags (SPEC 4). A cell with no flags was not observed in this frame,
 * which is not the same as clear air.
 */
export const Q_OBSERVED = 1
export const Q_CLUTTER_MASKED = 2
export const Q_TARGET_MASKED = 4
export const Q_SHADOWED = 8
export const Q_STATIONARY = 16
/** Land, from the coastline chart (signalk-distance-to-shore). */
export const Q_LAND = 32
