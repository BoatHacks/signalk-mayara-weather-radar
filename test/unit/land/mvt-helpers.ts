import { Writer } from 'protobufjs'

const zz = (n: number) => ((n << 1) ^ (n >> 31)) >>> 0

/** Geometry commands for lines given as point lists in tile units. */
export function lineGeometry(lines: [number, number][][]): number[] {
  const g: number[] = []
  let x = 0
  let y = 0
  for (const line of lines) {
    const [first, ...rest] = line
    if (!first) continue
    g.push((1 & 7) | (1 << 3), zz(first[0] - x), zz(first[1] - y))
    x = first[0]
    y = first[1]
    g.push((2 & 7) | (rest.length << 3))
    for (const [px, py] of rest) {
      g.push(zz(px - x), zz(py - y))
      x = px
      y = py
    }
  }
  return g
}

/** Encodes a vector tile with named layers of features (type 2 = line, 3 = polygon). */
export function encodeTile(layers: { name: string; extent?: number; features: { type: number; geometry: number[] }[] }[]): Uint8Array {
  const tile = Writer.create()
  for (const layer of layers) {
    const lw = Writer.create()
    lw.uint32((15 << 3) | 0).uint32(2)
    lw.uint32((1 << 3) | 2).string(layer.name)
    for (const f of layer.features) {
      const fw = Writer.create()
      fw.uint32((3 << 3) | 0).uint32(f.type)
      fw.uint32((4 << 3) | 2).fork()
      for (const v of f.geometry) fw.uint32(v)
      fw.ldelim()
      lw.uint32((2 << 3) | 2).bytes(fw.finish())
    }
    lw.uint32((5 << 3) | 0).uint32(layer.extent ?? 4096)
    tile.uint32((3 << 3) | 2).bytes(lw.finish())
  }
  return tile.finish()
}
