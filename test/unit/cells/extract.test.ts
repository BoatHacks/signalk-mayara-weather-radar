import { describe, expect, it } from 'vitest'
import { extractCells } from '../../../src/cells/extract'
import { fromMercator } from '../../../src/geo/projection'
import { Q_CLUTTER_MASKED, Q_LAND, Q_OBSERVED, Q_STATIONARY } from '../../../src/grid/quality'
import { MOTION_APPROACHING } from '../../../src/mayara/legend'
import { blankFrame, idx, setCell } from '../../synthetic/frames'

const opts = { minIntensity: 112, minAreaKm2: 1 }

/** Fills a w x h block of grid cells starting at (col, row). */
function block(f: ReturnType<typeof blankFrame>, col: number, row: number, w: number, h: number, v = 200, motion = 0) {
  for (let r = row; r < row + h; r++) for (let c = col; c < col + w; c++) setCell(f, c, r, v, motion)
}

/** Signed area of a lon/lat ring, positive when counter-clockwise. */
function signedArea(ring: [number, number][]): number {
  let a = 0
  for (let i = 0; i < ring.length - 1; i++) {
    const p = ring[i] as [number, number]
    const q = ring[i + 1] as [number, number]
    a += p[0] * q[1] - q[0] * p[1]
  }
  return a / 2
}

describe('extractCells', () => {
  it('finds one cell per connected echo area and drops small ones', () => {
    const f = blankFrame({ lat: 45, lon: 10, size: 256, cellGroundM: 100 })
    block(f, 150, 150, 20, 20) // 4 km2
    block(f, 60, 60, 2, 2) // 0.04 km2, too small
    const out = extractCells(f, opts)
    expect(out.type).toBe('FeatureCollection')
    expect(out.units).toMatch(/uncalibrated/)
    expect(out.features).toHaveLength(1)
    const p = out.features[0]?.properties
    expect(p?.areaKm2).toBeCloseTo(4, 1)
    expect(p).toMatchObject({ echoMax: 200, echoMean: 200, truncated: false, outline: 'convex-hull' })
  })

  it('makes a closed, counter-clockwise polygon around the echo', () => {
    const f = blankFrame({ lat: 45, lon: 10, size: 256, cellGroundM: 100 })
    block(f, 150, 150, 20, 10)
    const ring = extractCells(f, opts).features[0]?.geometry.coordinates[0] as [number, number][]
    expect(ring[0]).toEqual(ring.at(-1))
    expect(signedArea(ring)).toBeGreaterThan(0)
    // the polygon spans exactly the block's corners
    const { cellM, originI, originJ } = f.spec
    const sw = fromMercator((originI + 150) * cellM, (originJ + 150) * cellM)
    const ne = fromMercator((originI + 170) * cellM, (originJ + 160) * cellM)
    const lons = ring.map((p) => p[0])
    const lats = ring.map((p) => p[1])
    expect(Math.min(...lons)).toBeCloseTo(sw.lon, 5)
    expect(Math.max(...lons)).toBeCloseTo(ne.lon, 5)
    expect(Math.min(...lats)).toBeCloseTo(sw.lat, 5)
    expect(Math.max(...lats)).toBeCloseTo(ne.lat, 5)
  })

  it('joins diagonal neighbours into one cell', () => {
    const f = blankFrame({ lat: 0, lon: 0, size: 256, cellGroundM: 100 })
    block(f, 100, 100, 12, 12)
    block(f, 112, 112, 12, 12)
    expect(extractCells(f, opts).features).toHaveLength(1)
  })

  it('ignores weak echo, sea clutter, ARPA, stationary and land echo, and unobserved cells', () => {
    const f = blankFrame({ lat: 0, lon: 0, size: 256, cellGroundM: 100 })
    block(f, 20, 20, 15, 15, 100) // below threshold
    block(f, 60, 60, 15, 15)
    block(f, 100, 100, 15, 15)
    block(f, 140, 140, 15, 15)
    block(f, 180, 180, 15, 15)
    for (let r = 0; r < 256; r++) {
      for (let c = 0; c < 256; c++) {
        const i = idx(f, c, r)
        if (c >= 60 && c < 75 && r >= 60 && r < 75) f.quality[i] = Q_OBSERVED | Q_CLUTTER_MASKED
        if (c >= 100 && c < 115 && r >= 100 && r < 115) f.quality[i] = Q_OBSERVED | Q_STATIONARY
        if (c >= 140 && c < 155 && r >= 140 && r < 155) f.quality[i] = 0
        if (c >= 180 && c < 195 && r >= 180 && r < 195) f.quality[i] = Q_OBSERVED | Q_LAND
      }
    }
    expect(extractCells(f, opts).features).toHaveLength(0)
  })

  it('splits a cell where a mask cuts through it', () => {
    const f = blankFrame({ lat: 0, lon: 0, size: 256, cellGroundM: 100 })
    block(f, 100, 100, 30, 15)
    for (let r = 100; r < 115; r++) f.quality[idx(f, 115, r)] = Q_OBSERVED | Q_CLUTTER_MASKED
    expect(extractCells(f, opts).features).toHaveLength(2)
  })

  it('marks a cell truncated when it touches unobserved or shadowed area or the range edge', () => {
    const a = blankFrame({ lat: 0, lon: 0, size: 256, cellGroundM: 100 })
    block(a, 100, 100, 15, 15)
    a.quality[idx(a, 115, 105)] = 0
    expect(extractCells(a, opts).features[0]?.properties.truncated).toBe(true)

    const b = blankFrame({ lat: 0, lon: 0, size: 256, cellGroundM: 100, rangeM: 5000 })
    block(b, b.vesselCol + 40, b.vesselRow, 15, 15) // 4 km out, reaches past 5 km
    expect(extractCells(b, opts).features[0]?.properties.truncated).toBe(true)
  })

  it('reports the Doppler share and keeps only the largest cells', () => {
    const f = blankFrame({ lat: 0, lon: 0, size: 256, cellGroundM: 100 })
    block(f, 10, 10, 20, 10)
    block(f, 10, 20, 20, 10, 200, MOTION_APPROACHING)
    block(f, 100, 100, 12, 12)
    block(f, 200, 200, 11, 11)
    const all = extractCells(f, opts).features
    expect(all.map((x) => x.id)).toEqual(['c1', 'c2', 'c3'])
    expect(all[0]?.properties.dopplerApproaching).toBeCloseTo(0.5, 3)
    expect(extractCells(f, { ...opts, maxCells: 1 }).features).toHaveLength(1)
  })

  it('handles an empty frame and echo at the grid border', () => {
    const f = blankFrame({ lat: 0, lon: 0, size: 64, cellGroundM: 200 })
    expect(extractCells(f, opts).features).toEqual([])
    block(f, 0, 0, 10, 10)
    const cell = extractCells(f, opts).features[0]
    expect(cell?.properties.truncated).toBe(true)
  })
})
