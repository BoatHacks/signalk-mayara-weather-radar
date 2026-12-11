import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import { FrameStore } from '../../../src/frames/frame-store'
import { Q_CLUTTER_MASKED, Q_OBSERVED, Q_SHADOWED } from '../../../src/grid/quality'
import { fromMercator, toMercator } from '../../../src/geo/projection'
import { renderTile } from '../../../src/render/tile-renderer'
import { tileBounds, validTile } from '../../../src/render/tile-math'
import { TileService } from '../../../src/render/tile-service'
import { blankFrame, idx, setCell } from '../../synthetic/frames'

/** The XYZ tile containing a lat/lon, and the pixel inside it. */
function locate(lat: number, lon: number, z: number) {
  const m = toMercator(lat, lon)
  const n = 2 ** z
  const size = (2 * Math.PI * 6378137) / n
  const x = Math.floor((m.x + Math.PI * 6378137) / size)
  const y = Math.floor((Math.PI * 6378137 - m.y) / size)
  const b = tileBounds(z, x, y)
  return { x, y, px: Math.floor((m.x - b.minX) / b.pixelM), py: Math.floor((b.maxY - m.y) / b.pixelM) }
}

const pixel = (png: Buffer, px: number, py: number) => {
  const p = PNG.sync.read(png)
  const o = (py * 256 + px) * 4
  return Array.from(p.data.subarray(o, o + 4))
}

describe('tile math', () => {
  it('validates addresses', () => {
    expect(validTile(0, 0, 0)).toBe(true)
    expect(validTile(3, 7, 7)).toBe(true)
    expect(validTile(3, 8, 0)).toBe(false)
    expect(validTile(3, -1, 0)).toBe(false)
    expect(validTile(3, 1.5, 0)).toBe(false)
    expect(validTile(99, 0, 0)).toBe(false)
  })

  it('tile 0/0/0 spans the world and neighbours share edges', () => {
    const w = tileBounds(0, 0, 0)
    expect(w.maxX - w.minX).toBeCloseTo(2 * Math.PI * 6378137, 3)
    expect(tileBounds(5, 3, 4).maxX).toBeCloseTo(tileBounds(5, 4, 4).minX, 6)
    expect(tileBounds(5, 3, 4).minY).toBeCloseTo(tileBounds(5, 3, 5).maxY, 6)
  })
})

describe('renderTile', () => {
  const lat = 45
  const lon = 10
  const z = 12

  it('puts an echo at the right pixel of the right tile', () => {
    const f = blankFrame({ lat, lon, size: 128, cellGroundM: 100 })
    setCell(f, f.vesselCol, f.vesselRow, 200)
    const t = locate(lat, lon, z)
    const png = renderTile(f, z, t.x, t.y, 'rgba')
    // the cell is about 100 m, a pixel at z12 and 45 degrees is about 27 m: look at the centre
    const centre = pixel(png, t.px, t.py)
    expect(centre[3]).toBeGreaterThan(200)
    // 600 m away there is no echo
    expect(pixel(png, t.px + 30, t.py)[3]).toBe(0)
  })

  it('renders an empty transparent tile outside the grid', () => {
    const f = blankFrame({ lat, lon })
    setCell(f, 5, 5, 255)
    const png = renderTile(f, z, locate(lat, lon, z).x + 40, locate(lat, lon, z).y, 'rgba')
    expect(PNG.sync.read(png).data.every((b) => b === 0)).toBe(true)
  })

  it('hides masked cells in rgba but reports them in data', () => {
    const f = blankFrame({ lat, lon, size: 128, cellGroundM: 100 })
    setCell(f, f.vesselCol, f.vesselRow, 200)
    f.quality[idx(f, f.vesselCol, f.vesselRow)] |= Q_CLUTTER_MASKED
    const t = locate(lat, lon, z)
    expect(pixel(renderTile(f, z, t.x, t.y, 'rgba'), t.px, t.py)[3]).toBe(0)
    const d = pixel(renderTile(f, z, t.x, t.y, 'data'), t.px, t.py)
    expect(d[0]).toBe(200)
    expect(d[1] & Q_CLUTTER_MASKED).toBeTruthy()
    expect(d[3]).toBe(255)
  })

  it('data format: alpha 255 means observed, so no data is never zero echo', () => {
    const f = blankFrame({ lat, lon, size: 128, cellGroundM: 100 })
    f.quality[idx(f, f.vesselCol, f.vesselRow)] = 0
    const t = locate(lat, lon, z)
    const png = renderTile(f, z, t.x, t.y, 'data')
    expect(pixel(png, t.px, t.py)[3]).toBe(0)
    expect(pixel(png, t.px + 3, t.py)[3]).toBe(255)
  })

  it('draws shadowed quiet cells in grey, not as clear air', () => {
    const f = blankFrame({ lat, lon, size: 128, cellGroundM: 100 })
    f.quality[idx(f, f.vesselCol, f.vesselRow)] = Q_OBSERVED | Q_SHADOWED
    const t = locate(lat, lon, z)
    const p = pixel(renderTile(f, z, t.x, t.y, 'rgba'), t.px, t.py)
    expect(p[3]).toBeGreaterThan(0)
    expect(p[0]).toBe(p[1] - 0)
  })

  it('round trips a position through the mercator helpers used by the tests', () => {
    const m = toMercator(lat, lon)
    const back = fromMercator(m.x, m.y)
    expect(back.lat).toBeCloseTo(lat, 8)
  })
})

describe('TileService', () => {
  it('serves tiles only for existing frames, caches them, and forgets evicted frames', () => {
    const store = new FrameStore(1e9)
    const svc = new TileService(store)
    const f = blankFrame({ lat: 45, lon: 10, size: 64 })
    f.observedAt = 5000
    store.add(f)
    const t = locate(45, 10, 12)
    expect(svc.tile(1, 12, t.x, t.y, 'rgba')).toBeUndefined()
    const a = svc.tile(5000, 12, t.x, t.y, 'rgba')
    expect(a).toBeDefined()
    expect(svc.tile(5000, 12, t.x, t.y, 'rgba')).toBe(a)
    expect(svc.cachedTiles()).toBe(1)
    svc.forget(f)
    expect(svc.cachedTiles()).toBe(0)
  })

  it('stays under its tile limit', () => {
    const store = new FrameStore(1e9)
    const svc = new TileService(store, 3)
    for (const time of [1, 2, 3]) {
      const f = blankFrame({ lat: 45, lon: 10, size: 64 })
      f.observedAt = time
      store.add(f)
    }
    const t = locate(45, 10, 12)
    for (const time of [1, 2, 3]) for (let dx = 0; dx < 3; dx++) svc.tile(time, 12, t.x + dx, t.y, 'rgba')
    expect(svc.cachedTiles()).toBeLessThanOrEqual(3)
  })
})
