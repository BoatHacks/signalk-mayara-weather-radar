/**
 * Spherical Web Mercator (EPSG:3857) helpers plus great circle destination.
 *
 * Distances on the ground use the mean Earth radius. Mercator coordinates use the Web
 * Mercator radius, so a cell of a given ground size is larger in mercator metres by
 * R_MERC / R_MEAN / cos(latitude).
 */

export const R_MERC = 6378137
export const R_MEAN = 6371008.8
export const MERCATOR_MAX_LAT = 85.0511287798

const DEG = Math.PI / 180

export interface LatLon {
  lat: number
  lon: number
}

export interface Mercator {
  x: number
  y: number
}

export function toMercator(lat: number, lon: number): Mercator {
  const clamped = Math.max(-MERCATOR_MAX_LAT, Math.min(MERCATOR_MAX_LAT, lat))
  return {
    x: R_MERC * lon * DEG,
    y: R_MERC * Math.log(Math.tan(Math.PI / 4 + (clamped * DEG) / 2))
  }
}

export function fromMercator(x: number, y: number): LatLon {
  return {
    lat: (2 * Math.atan(Math.exp(y / R_MERC)) - Math.PI / 2) / DEG,
    lon: x / R_MERC / DEG
  }
}

/** Point reached from (lat, lon) travelling distM along a great circle with the given true bearing (radians). */
export function destination(lat: number, lon: number, bearingRad: number, distM: number): LatLon {
  const phi1 = lat * DEG
  const lam1 = lon * DEG
  const delta = distM / R_MEAN
  const sinPhi2 = Math.sin(phi1) * Math.cos(delta) + Math.cos(phi1) * Math.sin(delta) * Math.cos(bearingRad)
  const phi2 = Math.asin(Math.max(-1, Math.min(1, sinPhi2)))
  const lam2 =
    lam1 +
    Math.atan2(
      Math.sin(bearingRad) * Math.sin(delta) * Math.cos(phi1),
      Math.cos(delta) - Math.sin(phi1) * Math.sin(phi2)
    )
  let lonOut = lam2 / DEG
  lonOut = ((((lonOut + 180) % 360) + 360) % 360) - 180
  return { lat: phi2 / DEG, lon: lonOut }
}

/** Great circle distance in metres (haversine). Used by tests and checks, not the hot path. */
export function distanceMeters(a: LatLon, b: LatLon): number {
  const dPhi = (b.lat - a.lat) * DEG
  const dLam = (b.lon - a.lon) * DEG
  const h =
    Math.sin(dPhi / 2) ** 2 + Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLam / 2) ** 2
  return 2 * R_MEAN * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Size in mercator metres of a cell that is `groundM` metres across on the ground at `lat`. */
export function mercatorCellSize(groundM: number, lat: number): number {
  const clamped = Math.max(-MERCATOR_MAX_LAT, Math.min(MERCATOR_MAX_LAT, lat))
  return (groundM * (R_MERC / R_MEAN)) / Math.cos(clamped * DEG)
}

/** Degrees to radians. */
export const toRad = (deg: number): number => deg * DEG

/** Mercator metres per metre of ground at `lat`. */
export function mercatorPerGround(lat: number): number {
  const clamped = Math.max(-MERCATOR_MAX_LAT, Math.min(MERCATOR_MAX_LAT, lat))
  return R_MERC / R_MEAN / Math.cos(clamped * DEG)
}
