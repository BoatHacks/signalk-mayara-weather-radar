import { describe, expect, it } from 'vitest'
import { MOTION_APPROACHING, MOTION_NONE, MOTION_RECEDING, parseLegend } from '../../../src/mayara/legend'

/** A legend shaped like the one in the Signal K radar API documentation. */
function sampleLegend() {
  const pixels: Array<{ type: string; color: string }> = []
  for (let i = 0; i <= 16; i++) pixels.push({ type: 'normal', color: '#000000ff' })
  pixels.push({ type: 'targetBorder', color: '#ffffffff' }) // 17
  pixels.push({ type: 'dopplerApproaching', color: '#ff00ffff' }) // 18
  pixels.push({ type: 'dopplerReceding', color: '#00ff00ff' }) // 19
  for (let i = 20; i < 32; i++) pixels.push({ type: 'history', color: '#454545ff' })
  return {
    lowReturn: 1,
    mediumReturn: 8,
    strongReturn: 13,
    targetBorder: 17,
    dopplerApproaching: 18,
    dopplerReceding: 19,
    historyStart: 20,
    pixelColors: 16,
    pixels
  }
}

describe('parseLegend', () => {
  it('maps normal pixels to increasing intensity, none for index 0', () => {
    const map = parseLegend(sampleLegend())!
    expect(map.intensity[0]).toBe(0)
    expect(map.intensity[1]).toBeGreaterThan(0)
    expect(map.intensity[16]).toBe(255)
    for (let i = 2; i <= 16; i++) {
      expect(map.intensity[i]!).toBeGreaterThan(map.intensity[i - 1]!)
    }
    expect(map.ignore[0]).toBe(0)
    expect(map.ignore[16]).toBe(0)
  })

  it('treats Doppler pixels as echo of medium strength with a motion class', () => {
    const map = parseLegend(sampleLegend())!
    expect(map.hasDoppler).toBe(true)
    expect(map.motion[18]).toBe(MOTION_APPROACHING)
    expect(map.motion[19]).toBe(MOTION_RECEDING)
    expect(map.motion[8]).toBe(MOTION_NONE)
    expect(map.intensity[18]).toBe(map.intensity[8])
    expect(map.ignore[18]).toBe(0)
  })

  it('ignores history trails, target borders and bytes outside the legend', () => {
    const map = parseLegend(sampleLegend())!
    for (const b of [17, 20, 31, 32, 200, 255]) {
      expect(map.ignore[b]).toBe(1)
      expect(map.intensity[b]).toBe(0)
    }
  })

  it('does not depend on a fixed bit depth', () => {
    const small = {
      pixels: [
        { type: 'normal', color: '#000000ff' },
        { type: 'normal', color: '#0000ffff' },
        { type: 'normal', color: '#00ffffff' },
        { type: 'normal', color: '#ffffffff' }
      ]
    }
    const map = parseLegend(small)!
    expect(map.intensity[3]).toBe(255)
    expect(map.intensity[1]).toBe(85)
    expect(map.hasDoppler).toBe(false)
  })

  it('returns undefined for unusable legends', () => {
    expect(parseLegend(undefined)).toBeUndefined()
    expect(parseLegend(null)).toBeUndefined()
    expect(parseLegend('x')).toBeUndefined()
    expect(parseLegend({})).toBeUndefined()
    expect(parseLegend({ pixels: [] })).toBeUndefined()
    expect(parseLegend({ pixels: [{ type: 'normal' }] })).toBeUndefined()
    expect(parseLegend({ pixels: [{ type: 'history' }, { type: 'history' }] })).toBeUndefined()
  })

  it('survives garbage entries inside pixels', () => {
    const map = parseLegend({ pixels: [null, 5, { type: 'normal' }, { type: 'normal' }, 'x'] })
    expect(map).toBeDefined()
    expect(map!.ignore[0]).toBe(1)
    expect(map!.ignore[3]).toBe(0)
  })
})
