import { describe, expect, it } from 'vitest'
import { chooseRadar, chooseRadars, parseCapabilities, parseRadarList } from '../../../src/mayara/capabilities'

const legend = {
  pixels: [
    { type: 'normal', color: '#00000000' },
    { type: 'normal', color: '#0000ffff' },
    { type: 'normal', color: '#00ffffff' },
    { type: 'dopplerApproaching', color: '#ff00ffff' },
    { type: 'dopplerReceding', color: '#00ff00ff' }
  ],
  mediumReturn: 1
}

function caps(over: Record<string, unknown> = {}) {
  return {
    maxRange: 74080,
    spokesPerRevolution: 2048,
    maxSpokeLength: 1024,
    hasDoppler: true,
    legend,
    ...over
  }
}

describe('parseCapabilities', () => {
  it('reads geometry, range, doppler and legend', () => {
    const c = parseCapabilities(caps())
    expect(c.spokesPerRevolution).toBe(2048)
    expect(c.maxSpokeLength).toBe(1024)
    expect(c.maxRangeM).toBe(74080)
    expect(c.hasDoppler).toBe(true)
    expect(c.legend.intensity[2]).toBe(255)
  })

  it('reports no Doppler when the radar says so even if the legend has Doppler pixels', () => {
    expect(parseCapabilities(caps({ hasDoppler: false })).hasDoppler).toBe(false)
  })

  it('throws a clear error for each missing or invalid part', () => {
    expect(() => parseCapabilities(null)).toThrow(/not an object/)
    expect(() => parseCapabilities(caps({ spokesPerRevolution: 3 }))).toThrow(/spokesPerRevolution/)
    expect(() => parseCapabilities(caps({ spokesPerRevolution: 'many' }))).toThrow(/spokesPerRevolution/)
    expect(() => parseCapabilities(caps({ maxSpokeLength: 0 }))).toThrow(/maxSpokeLength/)
    expect(() => parseCapabilities(caps({ maxSpokeLength: 100000 }))).toThrow(/maxSpokeLength/)
    expect(() => parseCapabilities(caps({ maxRange: -1 }))).toThrow(/maxRange/)
    expect(() => parseCapabilities(caps({ legend: undefined }))).toThrow(/legend/)
  })
})

describe('radar list', () => {
  const list = {
    version: '3.4.0',
    radars: {
      nav1034A: { name: 'HALO 034A', brand: 'Navico', model: 'HALO24', radarIpAddress: '192.168.1.50' },
      bad: 'oops'
    }
  }

  it('parses entries and skips malformed ones', () => {
    const radars = parseRadarList(list)
    expect(radars).toEqual([{ id: 'nav1034A', name: 'HALO 034A', brand: 'Navico', model: 'HALO24', address: '192.168.1.50' }])
  })

  it('throws when the response has no radars object', () => {
    expect(() => parseRadarList({})).toThrow()
    expect(() => parseRadarList(null)).toThrow()
  })

  it('chooses the only radar, the configured radar, and refuses ambiguity', () => {
    const one = parseRadarList(list)
    expect(chooseRadar(one, '').id).toBe('nav1034A')
    expect(chooseRadar(one, 'nav1034A').id).toBe('nav1034A')
    expect(() => chooseRadar(one, 'other')).toThrow(/not found/)
    expect(() => chooseRadar([], '')).toThrow(/no radar/)
    const two = [...one, { id: 'b', name: 'b', brand: 'x' }]
    expect(() => chooseRadar(two, '')).toThrow(/several radars/)
  })

  it('picks the range of a dual-range radar, which mayara lists as two radars', () => {
    const dual = parseRadarList({
      radars: {
        nav1034B: { name: 'HALO24 034 B', brand: 'Navico', model: 'HALO24', radarIpAddress: '10.56.0.24' },
        nav1034A: { name: 'Halo', brand: 'Navico', model: 'HALO24', radarIpAddress: '10.56.0.24' }
      }
    })
    expect(dual[0]?.address).toBe('10.56.0.24')
    // default: range B, the second one
    expect(chooseRadar(dual, '').id).toBe('nav1034B')
    expect(chooseRadars(dual, '', 'A').map((r) => r.id)).toEqual(['nav1034A'])
    expect(chooseRadars(dual, '', 'B').map((r) => r.id)).toEqual(['nav1034B'])
    // both: B is the main radar, A the second
    expect(chooseRadars(dual, '', 'both').map((r) => r.id)).toEqual(['nav1034B', 'nav1034A'])
    // a configured id is used on its own, whatever the range setting
    expect(chooseRadars(dual, 'nav1034A', 'both').map((r) => r.id)).toEqual(['nav1034A'])
    // a single radar is used whatever the range setting
    expect(chooseRadars(dual.slice(0, 1), '', 'both')).toHaveLength(1)
    const other = [...dual, { id: 'nav9999A', name: 'x', brand: 'Navico', address: '10.56.0.99' }]
    expect(() => chooseRadar(other, '')).toThrow(/several radars/)
  })
})
