import { R_MERC } from '../geo/projection'
import { TILE_SIZE } from '../product'

const HALF_WORLD = Math.PI * R_MERC

export interface TileBounds {
  minX: number
  maxX: number
  minY: number
  maxY: number
  /** Mercator metres per pixel. */
  pixelM: number
}

/** True when z, x, y name a tile of the standard Web Mercator XYZ scheme. */
export function validTile(z: number, x: number, y: number): boolean {
  if (![z, x, y].every((n) => Number.isInteger(n) && n >= 0)) return false
  if (z > 22) return false
  const n = 2 ** z
  return x < n && y < n
}

/** Mercator extent of an XYZ tile. y counts from the north. */
export function tileBounds(z: number, x: number, y: number): TileBounds {
  const size = (2 * HALF_WORLD) / 2 ** z
  const minX = -HALF_WORLD + x * size
  const maxY = HALF_WORLD - y * size
  return { minX, maxX: minX + size, minY: maxY - size, maxY, pixelM: size / TILE_SIZE }
}
