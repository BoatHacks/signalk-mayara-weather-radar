import { describe, expect, it } from 'vitest'
import {
  FixTracker,
  lerpAngleDeg,
  lerpNumber,
  lerpPosition,
  type Position
} from '../../../src/geo/fix-tracker'
import { georeferenceSpoke, type GeoContext, type GeoSpoke } from '../../../src/geo/georeferencer'
import {
  R_MERC,
  R_MEAN,
  destination,
  distanceMeters,
  fromMercator,
  mercatorCellSize,
  toMercator
} from '../../../src/geo/projection'
import type { Spoke } from '../../../src/mayara/decoder'

describe('projection', () => {
  it('round trips lat/lon through mercator', () => {
    for (const [lat, lon] of [
      [0, 0],
      [43.5, 16.4],
      [-33.9, 151.2],
      [60.1, -179.9],
      [-70, 120]
    ] as const) {
      const m = toMercator(lat, lon)
      const back = fromMercator(m.x, m.y)
      expect(back.lat).toBeCloseTo(lat, 9)
      expect(back.lon).toBeCloseTo(lon, 9)
    }
  })

  it('places the equator and prime meridian at the origin and 180 degrees at half the circumference', () => {
    const origin = toMercator(0, 0)
    expect(origin.x).toBeCloseTo(0, 6)
    expect(origin.y).toBeCloseTo(0, 6)
    expect(toMercator(0, 180).x).toBeCloseTo(Math.PI * R_MERC, 3)
  })

  it('destination travels the requested distance in the requested direction', () => {
    const start = { lat: 43.5, lon: 16.4 }
    for (const bearingDeg of [0, 45, 90, 180, 270, 333]) {
      for (const d of [100, 5000, 44000, 150000]) {
        const p = destination(start.lat, start.lon, (bearingDeg * Math.PI) / 180, d)
        expect(distanceMeters(start, p)).toBeCloseTo(d, 0)
      }
    }
    const north = destination(0, 10, 0, (Math.PI / 2) * R_MEAN)
    expect(north.lat).toBeCloseTo(90, 6)
    const east = destination(0, 0, Math.PI / 2, 1000)
    expect(east.lat).toBeCloseTo(0, 6)
    expect(east.lon).toBeGreaterThan(0)
  })

  it('wraps longitude across the antimeridian', () => {
    const p = destination(0, 179.99, Math.PI / 2, 5000)
    expect(p.lon).toBeLessThan(-179)
  })

  it('makes cells larger in mercator metres towards the poles', () => {
    const eq = mercatorCellSize(100, 0)
    expect(eq).toBeCloseTo(100 * (R_MERC / R_MEAN), 6)
    expect(mercatorCellSize(100, 60) / eq).toBeCloseTo(2, 3)
    expect(mercatorCellSize(100, -60)).toBeCloseTo(mercatorCellSize(100, 60), 9)
  })
})

describe('FixTracker', () => {
  const t = () => new FixTracker<number>(lerpNumber)

  it('interpolates between close fixes', () => {
    const f = t()
    f.push(1000, 10)
    f.push(2000, 20)
    expect(f.at(1500, 2000)).toBe(15)
  })

  it('holds the last fix for up to maxAge and then gives up', () => {
    const f = t()
    f.push(1000, 10)
    expect(f.at(2500, 2000)).toBe(10)
    expect(f.at(3001, 2000)).toBeUndefined()
  })

  it('uses a fix slightly in the future, but not a far one', () => {
    const f = t()
    f.push(5000, 7)
    expect(f.at(4000, 2000)).toBe(7)
    expect(f.at(2000, 2000)).toBeUndefined()
  })

  it('does not interpolate across a long gap', () => {
    const f = t()
    f.push(0, 0)
    f.push(100_000, 100)
    expect(f.at(50_000, 2000)).toBeUndefined()
    expect(f.at(1000, 2000)).toBe(0)
  })

  it('accepts out of order fixes', () => {
    const f = t()
    f.push(2000, 20)
    f.push(1000, 10)
    expect(f.at(1500, 2000)).toBe(15)
  })

  it('returns undefined when empty and forgets old fixes', () => {
    const f = new FixTracker<number>(lerpNumber, 10_000)
    expect(f.at(0, 1000)).toBeUndefined()
    f.push(0, 1)
    f.push(5000, 2)
    f.push(20_000, 3)
    expect(f.latestTimeMs()).toBe(20_000)
    expect(f.at(0, 1000)).toBeUndefined()
  })

  it('interpolates headings the short way round', () => {
    expect(lerpAngleDeg(350, 10, 0.5)).toBeCloseTo(0, 6)
    expect(lerpAngleDeg(10, 350, 0.5)).toBeCloseTo(0, 6)
    expect(lerpAngleDeg(90, 100, 0.5)).toBeCloseTo(95, 6)
  })

  it('interpolates positions, including across the antimeridian', () => {
    const p = lerpPosition({ lat: 0, lon: 179.9 }, { lat: 1, lon: -179.9 }, 0.5)
    expect(p.lat).toBeCloseTo(0.5, 6)
    expect(Math.abs(p.lon)).toBeCloseTo(180, 6)
  })
})

describe('georeferenceSpoke', () => {
  const spr = 2048
  const baseSpoke = (over: Partial<Spoke> = {}): Spoke => ({
    angle: 0,
    rangeM: 10_000,
    data: new Uint8Array(256),
    ...over
  })
  const ctxWith = (position?: Position, heading?: number): GeoContext => {
    const positions = new FixTracker<Position>(lerpPosition)
    const headings = new FixTracker<number>(lerpAngleDeg)
    if (position) positions.push(1000, position)
    if (heading !== undefined) headings.push(1000, heading)
    return { spokesPerRevolution: spr, positions, headings, maxHeadingAgeMs: 2000, maxPositionAgeMs: 2000 }
  }
  const endOf = (g: GeoSpoke) => fromMercator(g.x1, g.y1)

  it('uses the spoke own bearing and position when sent', () => {
    // bearing index 512 of 2048 = 90 degrees (east)
    const g = georeferenceSpoke(baseSpoke({ bearing: 512, lat: 43.5, lon: 16.4 }), 1000, ctxWith()) as GeoSpoke
    expect(typeof g).toBe('object')
    const end = endOf(g)
    expect(distanceMeters({ lat: 43.5, lon: 16.4 }, end)).toBeCloseTo(10_000, -1)
    expect(end.lat).toBeCloseTo(43.5, 2)
    expect(end.lon).toBeGreaterThan(16.4)
  })

  it('falls back to Signal K position and heading, adding the spoke angle to the heading', () => {
    // heading 90, spoke 512 of 2048 is 90 degrees off the bow: points south
    const g = georeferenceSpoke(baseSpoke({ angle: 512 }), 1000, ctxWith({ lat: 43.5, lon: 16.4 }, 90)) as GeoSpoke
    const end = endOf(g)
    expect(end.lat).toBeLessThan(43.5)
    expect(end.lon).toBeCloseTo(16.4, 2)
  })

  it('uses a Signal K heading with a spoke position, and a spoke bearing with a Signal K position', () => {
    const a = georeferenceSpoke(baseSpoke({ lat: 10, lon: 20 }), 1000, ctxWith(undefined, 0)) as GeoSpoke
    expect(a.lat).toBe(10)
    expect(endOf(a).lat).toBeGreaterThan(10)
    const b = georeferenceSpoke(baseSpoke({ bearing: 0 }), 1000, ctxWith({ lat: 30, lon: 40 })) as GeoSpoke
    expect(b.lat).toBe(30)
  })

  it('reports what is missing instead of guessing', () => {
    expect(georeferenceSpoke(baseSpoke({ bearing: 0 }), 1000, ctxWith())).toBe('noPosition')
    expect(georeferenceSpoke(baseSpoke({ lat: 1, lon: 1 }), 1000, ctxWith())).toBe('noHeading')
    expect(georeferenceSpoke(baseSpoke(), 1000, ctxWith({ lat: 1, lon: 1 }))).toBe('noHeading')
  })

  it('refuses stale fixes', () => {
    const ctx = ctxWith({ lat: 1, lon: 1 }, 0)
    expect(georeferenceSpoke(baseSpoke(), 1000 + 2500, ctx)).toBe('noPosition')
  })

  it('keeps the segment short across the antimeridian', () => {
    const g = georeferenceSpoke(baseSpoke({ bearing: 512, lat: 0, lon: 179.99 }), 1000, ctxWith()) as GeoSpoke
    expect(Math.abs(g.x1 - g.x0)).toBeLessThan(20_000)
  })

  it('records spoke width, length and range', () => {
    const g = georeferenceSpoke(baseSpoke({ bearing: 0, lat: 1, lon: 1 }), 1000, ctxWith()) as GeoSpoke
    expect(g.length).toBe(256)
    expect(g.rangeM).toBe(10_000)
    expect(g.spokeWidthRad).toBeCloseTo((2 * Math.PI) / spr, 12)
  })
})
