import { PNG } from 'pngjs'
import { Q_CLUTTER_MASKED, Q_LAND, Q_OBSERVED, Q_SHADOWED, Q_STATIONARY, Q_TARGET_MASKED } from '../grid/quality'
import type { EchoFrame } from '../grid/frame'
import { TILE_SIZE } from '../product'
import { PALETTE_LUT, SHADOW_RGBA } from './palette'
import { tileBounds } from './tile-math'

/**
 * `rgba`: a picture for people and charts. Masked cells are transparent, shadowed quiet cells
 * are grey, echo uses the palette.
 * `data`: for programs. R is intensity, G the quality flags, B the Doppler motion class, A is
 * 255 where the radar observed the cell and 0 where it did not, so no-data is never zero echo.
 */
export type TileFormat = 'rgba' | 'data'

const NOT_WEATHER = Q_CLUTTER_MASKED | Q_TARGET_MASKED | Q_STATIONARY | Q_LAND
const MIN_DRAWN_INTENSITY = 16

const empty = new Map<TileFormat, Buffer>()

function emptyTile(format: TileFormat): Buffer {
  let tile = empty.get(format)
  if (!tile) {
    tile = PNG.sync.write(new PNG({ width: TILE_SIZE, height: TILE_SIZE }), { deflateLevel: 9 })
    empty.set(format, tile)
  }
  return tile
}

/** Renders one 256 px XYZ tile of a frame as PNG. Nearest neighbour: no data is invented between cells. */
export function renderTile(frame: EchoFrame, z: number, x: number, y: number, format: TileFormat): Buffer {
  const { cellM, originI, originJ, size } = frame.spec
  const b = tileBounds(z, x, y)

  const gridMinX = originI * cellM
  const gridMaxX = (originI + size) * cellM
  const gridMinY = originJ * cellM
  const gridMaxY = (originJ + size) * cellM
  if (b.maxX <= gridMinX || b.minX >= gridMaxX || b.maxY <= gridMinY || b.minY >= gridMaxY) {
    return emptyTile(format)
  }

  const cols = new Int32Array(TILE_SIZE)
  const rows = new Int32Array(TILE_SIZE)
  for (let p = 0; p < TILE_SIZE; p++) {
    const c = Math.floor((b.minX + (p + 0.5) * b.pixelM) / cellM) - originI
    cols[p] = c >= 0 && c < size ? c : -1
    const r = Math.floor((b.maxY - (p + 0.5) * b.pixelM) / cellM) - originJ
    rows[p] = r >= 0 && r < size ? r : -1
  }

  const png = new PNG({ width: TILE_SIZE, height: TILE_SIZE })
  const out = png.data
  const { intensity, quality, motion } = frame

  for (let py = 0; py < TILE_SIZE; py++) {
    const row = rows[py] as number
    if (row < 0) continue
    for (let px = 0; px < TILE_SIZE; px++) {
      const col = cols[px] as number
      if (col < 0) continue
      const idx = row * size + col
      const q = quality[idx] as number
      if ((q & Q_OBSERVED) === 0) continue
      const o = (py * TILE_SIZE + px) * 4
      const v = intensity[idx] as number

      if (format === 'data') {
        out[o] = v
        out[o + 1] = q
        out[o + 2] = motion[idx] as number
        out[o + 3] = 255
      } else if ((q & NOT_WEATHER) !== 0) {
        // hidden: sea clutter, ships, land and fixed objects are not weather
      } else if (v >= MIN_DRAWN_INTENSITY) {
        out.set(PALETTE_LUT.subarray(v * 4, v * 4 + 4), o)
      } else if ((q & Q_SHADOWED) !== 0) {
        out.set(SHADOW_RGBA, o)
      }
    }
  }
  return PNG.sync.write(png, { deflateLevel: 4 })
}
