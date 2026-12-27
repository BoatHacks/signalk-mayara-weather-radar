import { describe, expect, it } from 'vitest'
import {
  CADENCE_PRESETS,
  DEFAULT_CONFIG,
  cellSizeMeters,
  configSchema,
  effectiveCadence,
  resolveConfig
} from '../../src/config'

describe('resolveConfig', () => {
  it('returns the defaults for empty, null and non-object input', () => {
    expect(resolveConfig({})).toEqual(DEFAULT_CONFIG)
    expect(resolveConfig(null)).toEqual(DEFAULT_CONFIG)
    expect(resolveConfig('nonsense')).toEqual(DEFAULT_CONFIG)
    expect(resolveConfig([1, 2])).toEqual(DEFAULT_CONFIG)
  })

  it('keeps the weather switch off by default and never configures a circuit', () => {
    const c = resolveConfig({})
    expect(c.weatherSwitch.enabled).toBe(false)
    expect(c.weatherSwitch.circuitSwitchPath).toBe('')
    expect(c.weatherSwitch.modeName).toBe('')
  })

  it('leaves the stationary-echo mask off unless asked for, because it can hide a real storm', () => {
    expect(resolveConfig({}).masks.persistence).toBe(false)
    expect(resolveConfig({ masks: { persistence: true } }).masks.persistence).toBe(true)
  })

  it('clamps the stationary echo learning time', () => {
    expect(resolveConfig({}).masks.persistenceMinutes).toBe(15)
    expect(resolveConfig({ masks: { persistenceMinutes: 0 } }).masks.persistenceMinutes).toBe(1)
    expect(resolveConfig({ masks: { persistenceMinutes: 9999 } }).masks.persistenceMinutes).toBe(240)
  })

  it('does not hold the spoke stream open unless asked to', () => {
    expect(resolveConfig({}).mayara.passiveCollection).toBe(false)
    expect(resolveConfig({ mayara: { passiveCollection: true } }).mayara.passiveCollection).toBe(true)
    expect(resolveConfig({ mayara: { passiveCollection: 'yes' } }).mayara.passiveCollection).toBe(false)
  })

  it('applies provided values', () => {
    const c = resolveConfig({
      mayara: { url: 'http://tinarasia:6502/', radarId: 'radar-1' },
      weatherSwitch: { enabled: true, circuitSwitchPath: 'electrical.switches.radar.state' },
      http: { transport: 'loopback', port: 4000 }
    })
    expect(c.mayara.url).toBe('http://tinarasia:6502')
    expect(c.mayara.radarId).toBe('radar-1')
    expect(c.mayara.dualRange).toBe('B')
    expect(c.weatherSwitch.enabled).toBe(true)
    expect(c.weatherSwitch.circuitSwitchPath).toBe('electrical.switches.radar.state')
    expect(c.http).toEqual({ transport: 'loopback', port: 4000 })
  })

  it('reads the dual-range choice, range B by default', () => {
    expect(resolveConfig({}).mayara.dualRange).toBe('B')
    expect(resolveConfig({ mayara: { dualRange: 'A' } }).mayara.dualRange).toBe('A')
    expect(resolveConfig({ mayara: { dualRange: 'both' } }).mayara.dualRange).toBe('both')
    expect(resolveConfig({ mayara: { dualRange: 'C' } }).mayara.dualRange).toBe('B')
  })

  it('falls back on wrong types and unknown enum values', () => {
    const c = resolveConfig({
      mayara: { url: 42 },
      cadence: { preset: 'turbo' },
      weatherSwitch: { enabled: 'yes' },
      http: { transport: 'carrier-pigeon' }
    })
    expect(c.mayara.url).toBe(DEFAULT_CONFIG.mayara.url)
    expect(c.cadence.preset).toBe('balanced')
    expect(c.weatherSwitch.enabled).toBe(false)
    expect(c.http.transport).toBe('pluginRoute')
  })

  it('clamps numbers to sane limits and rejects NaN', () => {
    const c = resolveConfig({
      grid: { maxRangeNm: 5000, size: 3 },
      georeference: { maxHeadingAgeSec: Number.NaN, maxPositionAgeSec: 500 },
      http: { port: 80 }
    })
    expect(c.grid.maxRangeNm).toBe(96)
    expect(c.grid.size).toBe(128)
    expect(c.georeference.maxHeadingAgeSec).toBe(DEFAULT_CONFIG.georeference.maxHeadingAgeSec)
    expect(c.georeference.maxPositionAgeSec).toBe(60)
    expect(c.http.port).toBe(1024)
  })
})

describe('cadence', () => {
  it('uses the preset when there are no overrides', () => {
    for (const name of ['responsive', 'balanced', 'relaxed'] as const) {
      const c = resolveConfig({ cadence: { preset: name } })
      const e = effectiveCadence(c)
      expect(e.frameIntervalSec).toBe(CADENCE_PRESETS[name].frameIntervalSec)
      expect(e.windowSec).toBe(CADENCE_PRESETS[name].windowSec)
    }
  })

  it('balanced is the default: 60 s frames, 30 s window, 2 h history', () => {
    const e = effectiveCadence(resolveConfig({}))
    expect(e).toMatchObject({ preset: 'balanced', frameIntervalSec: 60, windowSec: 30, keepSec: 7200 })
  })

  it('overrides win over the preset, individually', () => {
    const e = effectiveCadence(resolveConfig({ cadence: { preset: 'relaxed', windowSec: 20 } }))
    expect(e.frameIntervalSec).toBe(300)
    expect(e.windowSec).toBe(20)
  })
})

describe('cellSizeMeters', () => {
  it('is 86.8125 m at the default 24 nm and 1024 cells', () => {
    expect(cellSizeMeters(DEFAULT_CONFIG)).toBeCloseTo(86.8125, 4)
  })

  it('scales with range and grid size', () => {
    const c = resolveConfig({ grid: { maxRangeNm: 12, size: 512 } })
    expect(cellSizeMeters(c)).toBeCloseTo(86.8125, 4)
    const finer = resolveConfig({ grid: { maxRangeNm: 12, size: 1024 } })
    expect(cellSizeMeters(finer)).toBeCloseTo(43.40625, 4)
  })
})

describe('configSchema', () => {
  it('reads the land mask settings', () => {
    expect(resolveConfig({}).landMask).toEqual({ enabled: true, chartResourceId: 'world-display-z0-z11-runtime-z12', signalKBaseUrl: '' })
    expect(resolveConfig({ landMask: { enabled: false, chartResourceId: '', signalKBaseUrl: 'https://boat:3443/' } }).landMask).toEqual({
      enabled: false,
      chartResourceId: 'world-display-z0-z11-runtime-z12',
      signalKBaseUrl: 'https://boat:3443'
    })
  })

  it('clamps the storm cell settings', () => {
    expect(resolveConfig({}).cells).toEqual({ minIntensity: 112, minAreaKm2: 2 })
    expect(resolveConfig({ cells: { minIntensity: 999, minAreaKm2: 0 } }).cells).toEqual({ minIntensity: 255, minAreaKm2: 0.1 })
  })

  it('describes every top-level config section', () => {
    const schema = configSchema() as { properties: Record<string, unknown> }
    expect(Object.keys(schema.properties).sort()).toEqual(
      ['cadence', 'cells', 'georeference', 'landMask', 'grid', 'http', 'masks', 'mayara', 'weatherSwitch'].sort()
    )
  })
})
