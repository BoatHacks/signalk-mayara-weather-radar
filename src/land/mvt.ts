import { Reader } from 'protobufjs'

export interface DecodedLines {
  /** Tile extent (coordinate units per tile edge), usually 4096. */
  extent: number
  /** Each line as flat [x0, y0, x1, y1, ...] in tile units, y pointing down. */
  lines: number[][]
}

const GEOM_LINESTRING = 2

/**
 * Minimal Mapbox Vector Tile reader: returns the line geometries of one layer. Only what the
 * land mask needs (MVT spec 2.1: Tile.layers = 3; Layer.name = 1, features = 2, extent = 5;
 * Feature.type = 3, geometry = 4, commands MoveTo 1, LineTo 2, ClosePath 7, zigzag params).
 */
export function decodeLines(buf: Uint8Array, layerName: string): DecodedLines {
  const out: DecodedLines = { extent: 4096, lines: [] }
  const tile = Reader.create(buf)
  while (tile.pos < tile.len) {
    const tag = tile.uint32()
    if (tag >>> 3 === 3 && (tag & 7) === 2) {
      const layerBytes = tile.bytes()
      readLayer(layerBytes, layerName, out)
    } else {
      tile.skipType(tag & 7)
    }
  }
  return out
}

function readLayer(bytes: Uint8Array, layerName: string, out: DecodedLines): void {
  const r = Reader.create(bytes)
  let name = ''
  let extent = 4096
  const features: Uint8Array[] = []
  while (r.pos < r.len) {
    const tag = r.uint32()
    const field = tag >>> 3
    if (field === 1 && (tag & 7) === 2) name = r.string()
    else if (field === 2 && (tag & 7) === 2) features.push(r.bytes())
    else if (field === 5 && (tag & 7) === 0) extent = r.uint32()
    else r.skipType(tag & 7)
  }
  if (name !== layerName) return
  out.extent = extent
  for (const f of features) readFeature(f, out.lines)
}

function readFeature(bytes: Uint8Array, lines: number[][]): void {
  const r = Reader.create(bytes)
  let type = 0
  let geometry: number[] = []
  while (r.pos < r.len) {
    const tag = r.uint32()
    const field = tag >>> 3
    if (field === 3 && (tag & 7) === 0) type = r.uint32()
    else if (field === 4 && (tag & 7) === 2) {
      const end = r.uint32() + r.pos
      geometry = []
      while (r.pos < end) geometry.push(r.uint32())
    } else r.skipType(tag & 7)
  }
  if (type !== GEOM_LINESTRING) return

  let x = 0
  let y = 0
  let current: number[] | undefined
  for (let i = 0; i < geometry.length; ) {
    const cmd = geometry[i++] as number
    const id = cmd & 7
    const count = cmd >>> 3
    if (id === 7) continue // ClosePath has no parameters
    for (let k = 0; k < count && i + 1 < geometry.length + 1; k++) {
      const dx = geometry[i++] as number
      const dy = geometry[i++] as number
      if (dx === undefined || dy === undefined) return
      x += (dx >>> 1) ^ -(dx & 1)
      y += (dy >>> 1) ^ -(dy & 1)
      if (id === 1) {
        if (current && current.length >= 4) lines.push(current)
        current = [x, y]
      } else if (id === 2 && current) {
        current.push(x, y)
      }
    }
  }
  if (current && current.length >= 4) lines.push(current)
}
