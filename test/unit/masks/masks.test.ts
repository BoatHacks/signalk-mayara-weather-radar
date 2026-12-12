import { describe, expect, it } from 'vitest'
import { maskArpaTargets } from '../../../src/grid/masks/arpa'
import { MaskPipeline, type MaskSettings } from '../../../src/grid/masks/index'
import { PersistenceTracker } from '../../../src/grid/masks/persistence'
import { maskSeaClutter } from '../../../src/grid/masks/sea-clutter'
import { maskShadow } from '../../../src/grid/masks/shadow'
import {
  Q_CLUTTER_MASKED,
  Q_LAND,
  Q_OBSERVED,
  Q_SHADOWED,
  Q_STATIONARY,
  Q_TARGET_MASKED
} from '../../../src/grid/quality'
import { parseTargets } from '../../../src/mayara/targets'
import { blankFrame, countFlag, flagsAt, idx, setCell } from '../../synthetic/frames'

describe('maskSeaClutter', () => {
  it('flags observed cells inside the radius and none outside, leaving echo values alone', () => {
    const f = blankFrame({ size: 128, cellGroundM: 100 })
    setCell(f, f.vesselCol + 2, f.vesselRow, 200)
    const n = maskSeaClutter(f, 400)
    expect(n).toBeGreaterThan(30)
    expect(n).toBeLessThan(70) // pi * 4^2 is about 50 cells
    expect(flagsAt(f, f.vesselCol, f.vesselRow) & Q_CLUTTER_MASKED).toBeTruthy()
    expect(flagsAt(f, f.vesselCol + 2, f.vesselRow) & Q_CLUTTER_MASKED).toBeTruthy()
    expect(flagsAt(f, f.vesselCol + 8, f.vesselRow) & Q_CLUTTER_MASKED).toBe(0)
    expect(f.intensity[idx(f, f.vesselCol + 2, f.vesselRow)]).toBe(200)
  })

  it('does not flag cells that were never observed', () => {
    const f = blankFrame()
    f.quality[idx(f, f.vesselCol + 1, f.vesselRow)] = 0
    maskSeaClutter(f, 400)
    expect(flagsAt(f, f.vesselCol + 1, f.vesselRow)).toBe(0)
  })

  it('measures the radius in metres of ground at any latitude', () => {
    const equator = maskSeaClutter(blankFrame({ lat: 0, cellGroundM: 50, size: 256 }), 1000)
    const north = maskSeaClutter(blankFrame({ lat: 60, cellGroundM: 50, size: 256 }), 1000)
    // same ground radius and ground cell size: about the same number of cells
    expect(north / equator).toBeGreaterThan(0.9)
    expect(north / equator).toBeLessThan(1.1)
  })

  it('is a no-op for a zero or negative radius', () => {
    const f = blankFrame()
    expect(maskSeaClutter(f, 0)).toBe(0)
    expect(maskSeaClutter(f, -5)).toBe(0)
    expect(countFlag(f, Q_CLUTTER_MASKED)).toBe(0)
  })
})

describe('parseTargets and maskArpaTargets', () => {
  const raw = {
    radarId: 'r',
    targets: [
      { id: 1, status: 'tracking', position: { bearing: Math.PI / 2, distance: 3000 } },
      { id: 2, status: 'lost', position: { bearing: 0, distance: 2000 } },
      { id: 3, status: 'acquiring', position: { bearing: Math.PI, distance: 1500 } },
      { id: 4, status: 'tracking', position: { bearing: 'x', distance: 1 } },
      { id: 5, status: 'tracking' },
      'junk'
    ]
  }

  it('reads usable targets and skips the rest', () => {
    expect(parseTargets(raw).map((t) => t.status)).toEqual(['tracking', 'lost', 'acquiring'])
    expect(parseTargets(null)).toEqual([])
    expect(parseTargets({})).toEqual([])
    expect(parseTargets({ targets: 'no' })).toEqual([])
  })

  it('flags a disc around tracked and acquiring targets, not lost ones', () => {
    const f = blankFrame({ size: 128, cellGroundM: 100 })
    const n = maskArpaTargets(f, parseTargets(raw))
    expect(n).toBeGreaterThan(0)
    // target 1: 3000 m east
    expect(flagsAt(f, f.vesselCol + 30, f.vesselRow) & Q_TARGET_MASKED).toBeTruthy()
    // target 3: 1500 m south
    expect(flagsAt(f, f.vesselCol, f.vesselRow - 15) & Q_TARGET_MASKED).toBeTruthy()
    // target 2 (lost): 2000 m north is not flagged
    expect(flagsAt(f, f.vesselCol, f.vesselRow + 20) & Q_TARGET_MASKED).toBe(0)
    // far from every target
    expect(flagsAt(f, f.vesselCol + 15, f.vesselRow + 15) & Q_TARGET_MASKED).toBe(0)
  })

  it('keeps the margin at least one cell wide', () => {
    const f = blankFrame({ size: 128, cellGroundM: 400 })
    const n = maskArpaTargets(f, [{ bearingRad: 0, distanceM: 4000, status: 'tracking' }], 50)
    expect(n).toBeGreaterThanOrEqual(1)
  })
})

describe('PersistenceTracker', () => {
  const opts = { tauMs: 15 * 60_000, hitIntensity: 64, flagLevel: 0.85, defaultDtMs: 60_000 }

  function run(frames: number, paint: (f: ReturnType<typeof blankFrame>, n: number) => void, useMotion = true) {
    const tracker = new PersistenceTracker(opts)
    let last = blankFrame()
    for (let n = 0; n < frames; n++) {
      last = blankFrame()
      last.observedAt = n * 60_000
      paint(last, n)
      tracker.update(last, useMotion)
    }
    return { tracker, last }
  }

  it('flags a fixed echo only after it has been there for a long time', () => {
    const early = run(5, (f) => setCell(f, 40, 40, 200))
    expect(flagsAt(early.last, 40, 40) & Q_STATIONARY).toBe(0)
    const late = run(45, (f) => setCell(f, 40, 40, 200))
    expect(flagsAt(late.last, 40, 40) & Q_STATIONARY).toBeTruthy()
  })

  it('does not flag an echo that moves', () => {
    const { last } = run(60, (f, n) => setCell(f, 30 + (n % 40), 40, 200))
    for (let col = 30; col < 70; col++) expect(flagsAt(last, col, 40) & Q_STATIONARY).toBe(0)
  })

  it('does not flag weak echo', () => {
    const { last } = run(60, (f) => setCell(f, 40, 40, 30))
    expect(flagsAt(last, 40, 40) & Q_STATIONARY).toBe(0)
  })

  it('treats Doppler motion as proof the cell is not stationary, unless Doppler use is off', () => {
    const withDoppler = run(60, (f) => setCell(f, 40, 40, 200, 1), true)
    expect(flagsAt(withDoppler.last, 40, 40) & Q_STATIONARY).toBe(0)
    const ignoringDoppler = run(60, (f) => setCell(f, 40, 40, 200, 1), false)
    expect(flagsAt(ignoringDoppler.last, 40, 40) & Q_STATIONARY).toBeTruthy()
  })

  it('learns nothing about cells that were not observed', () => {
    const { last } = run(60, (f) => {
      setCell(f, 40, 40, 200)
      f.quality[idx(f, 40, 40)] = 0
    })
    expect(flagsAt(last, 40, 40)).toBe(0)
  })

  it('keeps what it learned at the same world cell when the grid window moves', () => {
    const tracker = new PersistenceTracker(opts)
    let f = blankFrame()
    for (let n = 0; n < 45; n++) {
      f = blankFrame()
      f.observedAt = n * 60_000
      setCell(f, 40, 40, 200)
      tracker.update(f, true)
    }
    // the same world cell, seen after the window moved 5 columns east and 3 rows north
    const moved = blankFrame()
    moved.spec = { ...moved.spec, originI: moved.spec.originI + 5, originJ: moved.spec.originJ + 3 }
    moved.observedAt = 45 * 60_000
    setCell(moved, 35, 37, 200)
    tracker.update(moved, true)
    expect(flagsAt(moved, 35, 37) & Q_STATIONARY).toBeTruthy()
  })

  it('starts again when the cell size changes', () => {
    const tracker = new PersistenceTracker(opts)
    for (let n = 0; n < 45; n++) {
      const f = blankFrame({ cellGroundM: 100 })
      f.observedAt = n * 60_000
      setCell(f, 40, 40, 200)
      tracker.update(f, true)
    }
    const other = blankFrame({ cellGroundM: 90 })
    other.observedAt = 46 * 60_000
    setCell(other, 40, 40, 200)
    tracker.update(other, true)
    expect(flagsAt(other, 40, 40) & Q_STATIONARY).toBe(0)
  })

  it('can be reset', () => {
    const { tracker, last } = run(45, (f) => setCell(f, 40, 40, 200))
    expect(tracker.level(last, 40, 40)).toBeGreaterThan(0.85)
    tracker.reset()
    expect(tracker.level(last, 40, 40)).toBe(0)
  })
})

describe('maskShadow', () => {
  /** A heavy echo band due east of the vessel from `from` to `to` cells away. */
  function bandFrame(strength: number, from: number, to: number) {
    const f = blankFrame({ size: 256, cellGroundM: 100, rangeM: 12_000 })
    for (let c = f.vesselCol + from; c <= f.vesselCol + to; c++) {
      for (let r = f.vesselRow - 1; r <= f.vesselRow + 1; r++) setCell(f, c, r, strength)
    }
    return f
  }

  it('marks the area behind a deep strong echo as shadowed, and not the area before it', () => {
    const f = bandFrame(255, 20, 80) // 6 km of full strength echo
    const n = maskShadow(f)
    expect(n).toBeGreaterThan(0)
    expect(flagsAt(f, f.vesselCol + 100, f.vesselRow) & Q_SHADOWED).toBeTruthy()
    expect(flagsAt(f, f.vesselCol + 10, f.vesselRow) & Q_SHADOWED).toBe(0)
    expect(flagsAt(f, f.vesselCol + 50, f.vesselRow) & Q_SHADOWED).toBe(0) // inside, before the limit
    // other directions are not affected
    expect(flagsAt(f, f.vesselCol - 100, f.vesselRow) & Q_SHADOWED).toBe(0)
    expect(flagsAt(f, f.vesselCol, f.vesselRow + 100) & Q_SHADOWED).toBe(0)
  })

  it('does not shadow behind a thin or weak echo', () => {
    const thin = bandFrame(255, 20, 25)
    expect(maskShadow(thin)).toBe(0)
    const weak = bandFrame(80, 20, 100)
    expect(maskShadow(weak)).toBe(0)
  })

  it('does not count sea clutter or ARPA targets towards the shadow', () => {
    const f = bandFrame(255, 20, 80)
    for (let i = 0; i < f.quality.length; i++) {
      if (f.intensity[i] !== 0) f.quality[i] = (f.quality[i] as number) | Q_CLUTTER_MASKED
    }
    expect(maskShadow(f)).toBe(0)
  })

  it('only flags observed cells', () => {
    const f = bandFrame(255, 20, 80)
    f.quality[idx(f, f.vesselCol + 100, f.vesselRow)] = 0
    maskShadow(f)
    expect(flagsAt(f, f.vesselCol + 100, f.vesselRow)).toBe(0)
    expect(flagsAt(f, f.vesselCol + 101, f.vesselRow) & Q_SHADOWED).toBeTruthy()
  })

  it('leaves the echo values untouched and counts each cell once', () => {
    const f = bandFrame(255, 20, 80)
    const before = f.intensity.slice()
    const n = maskShadow(f)
    expect(Array.from(f.intensity)).toEqual(Array.from(before))
    expect(n).toBe(countFlagOf(f))
  })

  it('does nothing when the frame has no usable range', () => {
    const f = blankFrame({ rangeM: 50 })
    expect(maskShadow(f)).toBe(0)
  })
})

function countFlagOf(f: ReturnType<typeof blankFrame>): number {
  return countFlag(f, Q_SHADOWED)
}

describe('MaskPipeline', () => {
  const all: MaskSettings = {
    seaClutter: true,
    seaClutterRadiusM: 400,
    arpa: true,
    persistence: true,
    persistenceMinutes: 15,
    doppler: true,
    shadow: true
  }

  it('applies the enabled masks and reports counts', () => {
    const f = blankFrame({ size: 256, cellGroundM: 100, rangeM: 12_000 })
    for (let c = f.vesselCol + 20; c <= f.vesselCol + 80; c++) setCell(f, c, f.vesselRow, 255)
    const stats = new MaskPipeline(all).apply(f, [{ bearingRad: 0, distanceM: 3000, status: 'tracking' }])
    expect(stats.observed).toBe(256 * 256)
    expect(stats.clutter).toBeGreaterThan(0)
    expect(stats.targets).toBeGreaterThan(0)
    expect(stats.shadowed).toBeGreaterThan(0)
    expect(stats.stationary).toBe(0) // first frame: nothing learned yet
  })

  it('does nothing when every mask is switched off', () => {
    const f = blankFrame({ size: 256, cellGroundM: 100, rangeM: 12_000 })
    for (let c = f.vesselCol + 20; c <= f.vesselCol + 80; c++) setCell(f, c, f.vesselRow, 255)
    const off: MaskSettings = { ...all, seaClutter: false, arpa: false, persistence: false, shadow: false }
    const before = f.quality.slice()
    const stats = new MaskPipeline(off).apply(f, [{ bearingRad: 0, distanceM: 3000, status: 'tracking' }])
    expect(Array.from(f.quality)).toEqual(Array.from(before))
    expect(stats).toMatchObject({ clutter: 0, targets: 0, stationary: 0, shadowed: 0 })
  })

  it('never changes echo values, only quality flags', () => {
    const f = blankFrame({ size: 256, cellGroundM: 100, rangeM: 12_000 })
    for (let c = f.vesselCol + 20; c <= f.vesselCol + 80; c++) setCell(f, c, f.vesselRow, 255)
    const before = f.intensity.slice()
    new MaskPipeline(all).apply(f, [])
    expect(Array.from(f.intensity)).toEqual(Array.from(before))
    expect(f.quality.every((q) => (q & Q_OBSERVED) !== 0)).toBe(true)
  })

  it('with a coastline chart: flags land, offsets a larger mask window, and skips the stationary mask', () => {
    const run = (landAvailable: boolean) => {
      const p = new MaskPipeline({ ...all, seaClutter: false, arpa: false, shadow: false, persistenceMinutes: 1 })
      let last = { land: 0, stationary: 0 }
      let f = blankFrame()
      for (let k = 0; k < 40; k++) {
        f = blankFrame()
        f.observedAt = k * 60_000
        setCell(f, 10, 10, 200) // the same echo every frame
        // mask window 4 cells larger on each side; land only at frame cell (100, 100)
        const m = { ...f.spec, originI: f.spec.originI - 4, originJ: f.spec.originJ - 4, size: f.spec.size + 8 }
        const land = new Uint8Array(m.size * m.size)
        land[(100 + 4) * m.size + (100 + 4)] = 1
        last = p.apply(f, [], landAvailable ? { spec: m, land } : undefined, landAvailable)
      }
      return { f, last }
    }
    const withLand = run(true)
    expect(withLand.last.land).toBe(1)
    expect(flagsAt(withLand.f, 100, 100) & Q_LAND).toBe(Q_LAND)
    expect(flagsAt(withLand.f, 10, 10) & Q_STATIONARY).toBe(0)
    expect(withLand.last.stationary).toBe(0)
    const without = run(false)
    expect(without.last.land).toBe(0)
    expect(flagsAt(without.f, 10, 10) & Q_STATIONARY).toBe(Q_STATIONARY)
  })
})
