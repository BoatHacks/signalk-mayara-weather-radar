import { describe, expect, it } from 'vitest'
import { FrameStore } from '../../../src/frames/frame-store'
import { blankFrame } from '../../synthetic/frames'

const at = (t: number) => {
  const f = blankFrame({ size: 16 })
  f.observedAt = t
  return f
}

describe('FrameStore', () => {
  it('keeps frames inside the window and evicts older ones', () => {
    const evicted: number[] = []
    const s = new FrameStore(120_000, (f) => evicted.push(f.observedAt))
    for (const t of [0, 60_000, 120_000, 180_000]) s.add(at(t))
    expect(s.times()).toEqual([180_000, 120_000, 60_000])
    expect(evicted).toEqual([0])
    expect(s.latest()?.observedAt).toBe(180_000)
  })

  it('returns only the exact time asked for', () => {
    const s = new FrameStore(1e9)
    s.add(at(1000))
    expect(s.at(1000)).toBeDefined()
    expect(s.at(1001)).toBeUndefined()
  })

  it('ignores a duplicate time and sorts a late frame into place', () => {
    const s = new FrameStore(1e9)
    s.add(at(2000))
    s.add(at(2000))
    s.add(at(1000))
    expect(s.times()).toEqual([2000, 1000])
  })

  it('always keeps the newest frame, and clear reports every eviction', () => {
    const evicted: number[] = []
    const s = new FrameStore(0, (f) => evicted.push(f.observedAt))
    s.add(at(1000))
    expect(s.size()).toBe(1)
    s.clear()
    expect(evicted).toEqual([1000])
    expect(s.latest()).toBeUndefined()
  })
})
