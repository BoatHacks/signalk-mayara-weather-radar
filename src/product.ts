/** Identity of what this plugin offers to Storm Intelligence (SPEC 1.3, ARCHITECTURE 3). */
export const PROVIDER_ID = 'mayara-weather-radar'
export const PRODUCT_ID = 'echo'
export const PRODUCT_TITLE = 'Own-ship radar echo (relative intensity)'
export const PRODUCT_DESCRIPTION =
  'Relative echo intensity from the vessel\'s own marine radar, georeferenced into Web Mercator tiles. ' +
  'Not calibrated: values are not dBZ and not rain rate. Areas the radar did not observe or could not ' +
  'see behind heavy rain are not clear air.'
export const PRODUCT_ATTRIBUTION = 'Own-ship radar via Mayara'
export const TILE_SIZE = 256
export const MIN_ZOOM = 4
export const MAX_ZOOM = 14
