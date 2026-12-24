import { describe, expect, it } from 'vitest'
import { destination, toMercator, R_MEAN, R_MERC } from '../../../src/geo/projection'
import { Accumulator, type AccumulatorOptions } from '../../../src/grid/accumulator'
import type { EchoFrame } from '../../../src/grid/frame'
import { Q_OBSERVED } from '../../../src/grid/quality'
import { parseLegend } from '../../../src/mayara/legend'
import {
  ECHO_BYTE,
  ringSweep,
  sweep,
  testPixelMap,
  type Circle,
  type RadarSpec,
  type Vessel
} from '../../synthetic/spokes'

const RADAR: RadarSpec = { spokesPerRevolution: 360, samplesPerSpoke: 256, rangeM: 10_000 }

function options(over: Partial<AccumulatorOptions> = {}): AccumulatorOptions {
  return {
    cellGroundM: 100,
    size: 256,
    maxRangeM: 10_000,
    windowMs: 30_000,
    intervalMs: 60_000,
    maxHeadingAgeMs: 2000,
    maxPositionAgeMs: 2000,
    spokesPerRevolution: RADAR.spokesPerRevolution,
    ...over
  }
}

function make(over: Partial<AccumulatorOptions> = {}) {
  const frames: EchoFrame[] = []
  const acc = new Accumulator(options(over), testPixelMap(), (f) => frames.push(f))
  return { acc, frames }
}

function target(vessel: Vessel, bearingDeg: number, distM: number, radiusM = 1500): Circle {
  const p = destination(vessel.lat, vessel.lon, (bearingDeg * Math.PI) / 180, distM)
  return { lat: p.lat, lon: p.lon, radiusM, value: ECHO_BYTE }
}

/** Mercator centroid and cell count of the echo in a frame. */
function echo(frame: EchoFrame) {
  const { cellM, originI, originJ, size } = frame.spec
  let n = 0
  let sx = 0
  let sy = 0
  for (let idx = 0; idx < frame.intensity.length; idx++) {
    if ((frame.intensity[idx] as number) > 0) {
      n++
      sx += (originI + (idx % size) + 0.5) * cellM
      sy += (originJ + Math.floor(idx / size) + 0.5) * cellM
    }
  }
  return { n, x: n ? sx / n : NaN, y: n ? sy / n : NaN, cellM }
}

function cellAt(frame: EchoFrame, x: number, y: number) {
  const { cellM, originI, originJ, size } = frame.spec
  const col = Math.floor(x / cellM) - originI
  const row = Math.floor(y / cellM) - originJ
  if (col < 0 || row < 0 || col >= size || row >= size) return undefined
  const idx = row * size + col
  return { intensity: frame.intensity[idx] as number, quality: frame.quality[idx] as number }
}

describe('Accumulator: placing echoes', () => {
  for (const lat of [0, 45, -33.9, 62]) {
    it(`puts a fixed target in the right place with the right size at latitude ${lat}`, () => {
      const { acc, frames } = make()
      const vessel: Vessel = { lat, lon: 10, headingDeg: 37 }
      const t = target(vessel, 90, 3000)
      acc.tick(0)
      acc.addSpokes(sweep([t], vessel, RADAR, { withBearing: true, withPosition: true }), 40_000)
      acc.tick(60_000)

      expect(frames).toHaveLength(1)
      const e = echo(frames[0] as EchoFrame)
      const want = toMercator(t.lat, t.lon)
      expect(Math.abs(e.x - want.x)).toBeLessThan(1.5 * e.cellM)
      expect(Math.abs(e.y - want.y)).toBeLessThan(1.5 * e.cellM)

      const scale = R_MERC / R_MEAN / Math.cos((lat * Math.PI) / 180)
      const expectedArea = Math.PI * t.radiusM * t.radiusM * scale * scale
      const area = e.n * e.cellM * e.cellM
      expect(area / expectedArea).toBeGreaterThan(0.75)
      expect(area / expectedArea).toBeLessThan(1.25)
    })
  }

  it('flags observed clear air and leaves unobserved cells unflagged', () => {
    const { acc, frames } = make()
    const vessel: Vessel = { lat: 45, lon: 10, headingDeg: 0 }
    acc.tick(0)
    acc.addSpokes(sweep([], vessel, RADAR, { withBearing: true, withPosition: true }), 40_000)
    acc.tick(60_000)
    const f = frames[0] as EchoFrame
    const near = cellAt(f, toMercator(vessel.lat, vessel.lon).x + 2000, toMercator(vessel.lat, vessel.lon).y)
    expect(near).toEqual({ intensity: 0, quality: Q_OBSERVED })
    // beyond the 10 km radar range: never observed, not "clear"
    const far = cellAt(f, toMercator(vessel.lat, vessel.lon).x + 12_000 * 1.41, toMercator(vessel.lat, vessel.lon).y)
    expect(far?.quality).toBe(0)
  })

  it('matches when position and heading come from Signal K instead of the spokes', () => {
    const vessel: Vessel = { lat: 45, lon: 10, headingDeg: 123 }
    const t = target(vessel, 40, 4000)

    const a = make()
    a.acc.tick(0)
    a.acc.addSpokes(sweep([t], vessel, RADAR, { withBearing: true, withPosition: true }), 40_000)
    a.acc.tick(60_000)

    const b = make()
    b.acc.positions.push(39_000, { lat: vessel.lat, lon: vessel.lon })
    b.acc.positions.push(41_000, { lat: vessel.lat, lon: vessel.lon })
    b.acc.headings.push(39_000, vessel.headingDeg)
    b.acc.headings.push(41_000, vessel.headingDeg)
    b.acc.tick(0)
    b.acc.addSpokes(sweep([t], vessel, RADAR), 40_000)
    b.acc.tick(60_000)

    const ea = echo(a.frames[0] as EchoFrame)
    const eb = echo(b.frames[0] as EchoFrame)
    expect(Math.abs(ea.x - eb.x)).toBeLessThan(ea.cellM)
    expect(Math.abs(ea.y - eb.y)).toBeLessThan(ea.cellM)
    expect(Math.abs(ea.n - eb.n) / ea.n).toBeLessThan(0.1)
  })

  it('uses a position repeated only every 10 s, but not a heading that old', () => {
    const vessel: Vessel = { lat: 45, lon: 10, headingDeg: 123 }
    const t = target(vessel, 40, 4000)
    const run = (headingAtMs: number) => {
      const { acc, frames } = make({ maxPositionAgeMs: 15_000 })
      acc.positions.push(30_000, { lat: vessel.lat, lon: vessel.lon })
      acc.headings.push(headingAtMs, vessel.headingDeg)
      acc.tick(0)
      acc.addSpokes(sweep([t], vessel, RADAR), 40_000)
      acc.tick(60_000)
      return { frames: frames.length, ...acc.stats() }
    }
    expect(run(39_000)).toMatchObject({ frames: 1, noPosition: 0, noHeading: 0 })
    expect(run(30_000)).toMatchObject({ frames: 0, noPosition: 0, noHeading: RADAR.spokesPerRevolution })
  })

  it('keeps a fixed target in place while the vessel moves and turns between and during sweeps', () => {
    const { acc, frames } = make()
    const start: Vessel = { lat: 45, lon: 10, headingDeg: 0 }
    const t = target(start, 70, 4000)
    acc.tick(0)
    for (let s = 0; s < 6; s++) {
      // 100 m north and 8 degrees of turn per sweep, with further movement inside each sweep
      const base = destination(start.lat, start.lon, 0, s * 100)
      const spokes = sweep(
        [t],
        (a) => {
          const p = destination(base.lat, base.lon, 0, (a / RADAR.spokesPerRevolution) * 100)
          return { lat: p.lat, lon: p.lon, headingDeg: s * 8 + (a / RADAR.spokesPerRevolution) * 8 }
        },
        RADAR,
        { withBearing: true, withPosition: true }
      )
      acc.addSpokes(spokes, 35_000 + s * 4000)
    }
    acc.tick(60_000)
    const e = echo(frames[0] as EchoFrame)
    const want = toMercator(t.lat, t.lon)
    expect(Math.abs(e.x - want.x)).toBeLessThan(1.5 * e.cellM)
    expect(Math.abs(e.y - want.y)).toBeLessThan(1.5 * e.cellM)
  })

  it('follows the target when the vessel travels far enough to scroll the grid several times', () => {
    const { acc, frames } = make()
    const start: Vessel = { lat: 45, lon: 10, headingDeg: 0 }
    const t = target(start, 90, 3500)
    acc.tick(0)
    for (let s = 0; s < 8; s++) {
      const p = destination(start.lat, start.lon, 0, s * 500) // 4 km in total, 5 cells per step
      acc.addSpokes(
        sweep([t], { lat: p.lat, lon: p.lon, headingDeg: 0 }, RADAR, { withBearing: true, withPosition: true }),
        32_000 + s * 3000
      )
    }
    acc.tick(60_000)
    const f = frames[0] as EchoFrame
    const e = echo(f)
    const want = toMercator(t.lat, t.lon)
    expect(Math.abs(e.x - want.x)).toBeLessThan(2 * e.cellM)
    expect(Math.abs(e.y - want.y)).toBeLessThan(2 * e.cellM)
    // the window moved with the vessel
    expect(f.spec.originJ).toBeGreaterThan(toMercator(start.lat, start.lon).y / f.spec.cellM - 128)
  })

  it('does not leave a trail: the next frame only shows where the echo is now', () => {
    const { acc, frames } = make()
    const vessel: Vessel = { lat: 45, lon: 10, headingDeg: 0 }
    const a = target(vessel, 90, 3000)
    const b = target(vessel, 270, 3000)
    const opts = { withBearing: true, withPosition: true }
    acc.tick(0)
    acc.addSpokes(sweep([a], vessel, RADAR, opts), 40_000)
    acc.tick(60_000)
    acc.addSpokes(sweep([b], vessel, RADAR, opts), 100_000)
    acc.tick(120_000)
    expect(frames).toHaveLength(2)
    const second = frames[1] as EchoFrame
    const ma = toMercator(a.lat, a.lon)
    const mb = toMercator(b.lat, b.lon)
    expect(cellAt(second, ma.x, ma.y)?.intensity).toBe(0)
    expect(cellAt(second, mb.x, mb.y)?.intensity).toBeGreaterThan(0)
  })

  it('ignores samples beyond the configured maximum range', () => {
    const { acc, frames } = make({ maxRangeM: 2000 })
    const vessel: Vessel = { lat: 45, lon: 10, headingDeg: 0 }
    acc.tick(0)
    // the target spans 2500 m to 5500 m from the vessel, all beyond the 2000 m limit
    acc.addSpokes(sweep([target(vessel, 90, 4000)], vessel, RADAR, { withBearing: true, withPosition: true }), 40_000)
    acc.tick(60_000)
    expect(echo(frames[0] as EchoFrame).n).toBe(0)
    expect((frames[0] as EchoFrame).rangeM).toBe(2000)
    // and a target that does reach inside the limit is partly kept
    const partial = make({ maxRangeM: 2000 })
    partial.acc.tick(0)
    partial.acc.addSpokes(sweep([target(vessel, 90, 3000)], vessel, RADAR, { withBearing: true, withPosition: true }), 40_000)
    partial.acc.tick(60_000)
    expect(echo(partial.frames[0] as EchoFrame).n).toBeGreaterThan(0)
  })

  it('leaves cells unobserved where the legend says the byte is not echo data', () => {
    const pixels = parseLegend({
      pixels: [...Array.from({ length: 16 }, () => ({ type: 'normal' })), { type: 'history' }]
    })!
    const frames: EchoFrame[] = []
    const acc = new Accumulator(options(), pixels, (f) => frames.push(f))
    const vessel: Vessel = { lat: 45, lon: 10, headingDeg: 0 }
    const spokes = sweep([], vessel, RADAR, { withBearing: true, withPosition: true })
    for (const s of spokes) s.data.fill(16)
    acc.tick(0)
    acc.addSpokes(spokes, 40_000)
    acc.tick(60_000)
    // nothing usable was written, so no frame
    expect(frames).toHaveLength(0)
    expect(acc.stats().framesSkipped).toBe(1)
  })
})

describe('Accumulator: far range has no gaps', () => {
  it('draws a continuous ring where neighbouring spokes are further apart than a cell', () => {
    const radar: RadarSpec = { spokesPerRevolution: 2048, samplesPerSpoke: 1024, rangeM: 44_448 }
    const frames: EchoFrame[] = []
    const acc = new Accumulator(
      {
        cellGroundM: 86.8125,
        size: 1024,
        maxRangeM: 44_448,
        windowMs: 30_000,
        intervalMs: 60_000,
        maxHeadingAgeMs: 2000,
        maxPositionAgeMs: 2000,
        spokesPerRevolution: 2048
      },
      testPixelMap(),
      (f) => frames.push(f)
    )
    const vessel: Vessel = { lat: 45, lon: 10, headingDeg: 0 }
    acc.tick(0)
    acc.addSpokes(ringSweep(vessel, radar, 40_000, ECHO_BYTE), 40_000)
    acc.tick(60_000)

    const f = frames[0] as EchoFrame
    const hits = new Set<number>()
    for (let idx = 0; idx < f.intensity.length; idx++) if ((f.intensity[idx] as number) > 0) hits.add(idx)

    // count 8-connected components
    const size = f.spec.size
    const seen = new Set<number>()
    let components = 0
    for (const start of hits) {
      if (seen.has(start)) continue
      components++
      const stack = [start]
      seen.add(start)
      while (stack.length) {
        const cur = stack.pop() as number
        const cx = cur % size
        const cy = Math.floor(cur / size)
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = cx + dx
            const ny = cy + dy
            if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue
            const n = ny * size + nx
            if (hits.has(n) && !seen.has(n)) {
              seen.add(n)
              stack.push(n)
            }
          }
        }
      }
    }
    expect(components).toBe(1)
    const scale = R_MERC / R_MEAN / Math.cos((45 * Math.PI) / 180)
    const circumferenceCells = (2 * Math.PI * 40_000 * scale) / f.spec.cellM
    expect(hits.size).toBeGreaterThan(0.8 * circumferenceCells)
    expect(hits.size).toBeLessThan(2.5 * circumferenceCells)
  })
})

describe('Accumulator: frame timing and rejection', () => {
  const opts = { withBearing: true, withPosition: true }
  const vessel: Vessel = { lat: 45, lon: 10, headingDeg: 0 }

  it('merges only the last window of each interval and emits one frame per interval', () => {
    const { acc, frames } = make()
    const t = target(vessel, 90, 3000)
    acc.tick(0)
    acc.addSpokes(sweep([t], vessel, RADAR, opts), 10_000) // before the window opens at 30 s
    expect(acc.stats().skippedOutsideWindow).toBe(360)
    expect(acc.stats().spokesUsed).toBe(0)
    acc.addSpokes(sweep([t], vessel, RADAR, opts), 31_000)
    expect(acc.stats().spokesUsed).toBe(360)
    expect(frames).toHaveLength(0)
    acc.tick(60_000)
    expect(frames).toHaveLength(1)
    expect((frames[0] as EchoFrame).observedAt).toBe(60_000)
    expect((frames[0] as EchoFrame).spokes).toBe(360)

    acc.addSpokes(sweep([t], vessel, RADAR, opts), 100_000)
    acc.tick(120_000)
    expect(frames).toHaveLength(2)
  })

  it('closes a due frame when new spokes arrive, before merging them', () => {
    const { acc, frames } = make()
    const t = target(vessel, 90, 3000)
    acc.tick(0)
    acc.addSpokes(sweep([t], vessel, RADAR, opts), 40_000)
    acc.addSpokes(sweep([t], vessel, RADAR, opts), 61_000) // due: closes the first, then is skipped as early
    expect(frames).toHaveLength(1)
    expect((frames[0] as EchoFrame).spokes).toBe(360)
  })

  it('skips a frame with less than one revolution of spokes', () => {
    const { acc, frames } = make()
    acc.tick(0)
    acc.addSpokes(sweep([target(vessel, 90, 3000)], vessel, RADAR, opts).slice(0, 180), 40_000)
    acc.tick(60_000)
    expect(frames).toHaveLength(0)
    expect(acc.stats().framesSkipped).toBe(1)
  })

  it('publishes nothing and counts why when heading and position are missing', () => {
    const { acc, frames } = make()
    acc.tick(0)
    acc.addSpokes(sweep([], vessel, RADAR), 40_000)
    acc.tick(60_000)
    expect(frames).toHaveLength(0)
    expect(acc.stats().noPosition).toBe(360)
    expect(acc.stats().spokesUsed).toBe(0)
  })

  it('counts missing heading separately when only the position is known', () => {
    const { acc } = make()
    acc.positions.push(40_000, { lat: 45, lon: 10 })
    acc.tick(0)
    acc.addSpokes(sweep([], vessel, RADAR), 40_000)
    expect(acc.stats().noHeading).toBe(360)
  })

  it('does not try to catch up after a long silence', () => {
    const { acc, frames } = make()
    const t = target(vessel, 90, 3000)
    acc.tick(0)
    acc.addSpokes(sweep([t], vessel, RADAR, opts), 40_000)
    acc.tick(60_000)
    // an hour later: one tick must not emit dozens of frames
    acc.tick(3_700_000)
    acc.addSpokes(sweep([t], vessel, RADAR, opts), 3_735_000)
    acc.tick(3_760_000)
    expect(frames.length).toBeLessThanOrEqual(2)
  })

  it('trusts spoke timestamps only when they are close to arrival time', () => {
    const { acc } = make()
    acc.positions.push(40_000, { lat: 45, lon: 10 })
    acc.headings.push(40_000, 0)
    acc.tick(0)
    // spoke clock an hour off: arrival time is used instead, so the fixes still match
    acc.addSpokes(sweep([], vessel, RADAR, { timeMs: 99_999_999 }).map((s) => ({ ...s, bearing: undefined, lat: undefined, lon: undefined })), 40_000)
    expect(acc.stats().spokesUsed).toBe(360)
  })

  it('reset forgets the frame in progress', () => {
    const { acc, frames } = make()
    acc.tick(0)
    acc.addSpokes(sweep([], vessel, RADAR, opts), 40_000)
    acc.reset()
    acc.tick(60_000)
    acc.tick(120_000)
    expect(frames).toHaveLength(0)
  })
})
