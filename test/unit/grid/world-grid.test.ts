import { describe, expect, it } from 'vitest'
import { Q_OBSERVED } from '../../../src/grid/quality'
import { WorldGrid } from '../../../src/grid/world-grid'

const CELL = 100

function grid(size = 16) {
  // centre at the origin: window covers cells [-8, 8)
  return new WorldGrid(CELL, size, 45, 0, 0)
}

function at(g: WorldGrid, i: number, j: number) {
  const idx = (j - g.spec.originJ) * g.spec.size + (i - g.spec.originI)
  return { intensity: g.intensity[idx], motion: g.motion[idx], quality: g.quality[idx] }
}

describe('WorldGrid', () => {
  it('centres the window on the given point', () => {
    const g = grid()
    expect(g.spec.originI).toBe(-8)
    expect(g.spec.originJ).toBe(-8)
  })

  it('marks written cells observed and ignores writes outside the window', () => {
    const g = grid()
    expect(g.write(0, 0, 0, 0)).toBe(true)
    expect(at(g, 0, 0)).toEqual({ intensity: 0, motion: 0, quality: Q_OBSERVED })
    expect(g.write(8, 0, 200, 0)).toBe(false)
    expect(g.write(-9, 0, 200, 0)).toBe(false)
    expect(g.write(0, 8, 200, 0)).toBe(false)
    expect(g.write(0, -9, 200, 0)).toBe(false)
    expect(g.write(7, 7, 10, 0)).toBe(true)
    expect(g.write(-8, -8, 10, 0)).toBe(true)
  })

  it('keeps the strongest echo and its motion class', () => {
    const g = grid()
    g.write(1, 1, 100, 1)
    g.write(1, 1, 50, 2)
    expect(at(g, 1, 1)).toMatchObject({ intensity: 100, motion: 1 })
    g.write(1, 1, 200, 2)
    expect(at(g, 1, 1)).toMatchObject({ intensity: 200, motion: 2 })
    g.write(1, 1, 200, 1)
    expect(at(g, 1, 1)).toMatchObject({ intensity: 200, motion: 1 })
  })

  it('does not let a zero echo erase an earlier echo', () => {
    const g = grid()
    g.write(2, 2, 90, 1)
    g.write(2, 2, 0, 0)
    expect(at(g, 2, 2)).toMatchObject({ intensity: 90, motion: 1 })
  })

  it('maps y to rows with row 0 at the southern edge', () => {
    const g = grid()
    g.write(0, -8, 77, 0)
    expect(g.intensity[0 * 16 + 8]).toBe(77)
    g.write(0, 7, 88, 0)
    expect(g.intensity[15 * 16 + 8]).toBe(88)
  })

  it('shifting keeps content at the same world cell', () => {
    const g = grid()
    g.write(3, -2, 150, 2)
    g.shiftTo(4 * CELL, 5 * CELL)
    expect(g.spec.originI).toBe(-4)
    expect(g.spec.originJ).toBe(-3)
    expect(at(g, 3, -2)).toEqual({ intensity: 150, motion: 2, quality: Q_OBSERVED })
    expect(at(g, 0, 0).quality).toBe(0)
  })

  it('shifting drops content that leaves the window and does not wrap it', () => {
    const g = grid()
    g.write(-8, -8, 99, 0)
    g.write(7, 7, 55, 0)
    g.shiftTo(3 * CELL, 3 * CELL)
    expect(at(g, 7, 7)).toMatchObject({ intensity: 55 })
    // the cell that left must not reappear anywhere
    expect(g.intensity.includes(99)).toBe(false)
  })

  it('a shift larger than the window clears everything', () => {
    const g = grid()
    g.write(0, 0, 99, 0)
    g.shiftTo(100 * CELL, 100 * CELL)
    expect(g.intensity.every((v) => v === 0)).toBe(true)
    expect(g.quality.every((v) => v === 0)).toBe(true)
  })

  it('recentres only once the vessel is far enough from the centre', () => {
    const g = grid(64)
    expect(g.recenterIfNeeded(5 * CELL, 5 * CELL, 8)).toBe(false)
    expect(g.spec.originI).toBe(-32)
    expect(g.recenterIfNeeded(8 * CELL + 1, 0, 8)).toBe(true)
    expect(g.spec.originI).toBe(8 - 32)
    expect(g.recenterIfNeeded(8 * CELL + 1, 0, 8)).toBe(false)
  })

  it('clear resets every plane', () => {
    const g = grid()
    g.write(0, 0, 10, 1)
    g.clear()
    expect(at(g, 0, 0)).toEqual({ intensity: 0, motion: 0, quality: 0 })
  })
})
