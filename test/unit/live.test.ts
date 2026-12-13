import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveConfig } from '../../src/config'
import { LivePipeline } from '../../src/live'
import type { MayaraClient } from '../../src/mayara/client'
import type { Spoke } from '../../src/mayara/decoder'
import { Runtime } from '../../src/runtime'
import { sweep, testPixelMap } from '../synthetic/spokes'

function fakeClient(opts: { failDiscover?: number; id?: string; spokesPerRevolution?: number; noSecond?: boolean } = {}) {
  const id = opts.id ?? 'nav1'
  let fails = opts.failDiscover ?? 0
  const spokeCbs: ((s: Spoke[]) => void)[] = []
  const calls: string[] = []
  const client = {
    calls,
    emit: (s: Spoke[]) => spokeCbs.forEach((cb) => cb(s)),
    onSpokes: (cb: (s: Spoke[]) => void) => (spokeCbs.push(cb), () => undefined),
    onState: () => () => undefined,
    getRadar: () => ({ id, name: 'HALO24', brand: 'Navico' }),
    getState: () => 'idle',
    getRejectTotals: () => ({}),
    getTargets: async () => ({ targets: [] }),
    discover: async () => {
      calls.push('discover')
      if (fails-- > 0) throw new Error('ECONNREFUSED')
      if (opts.noSecond) throw new Error('no second range: the radar is not listed as a dual-range radar')
      return {
        radar: { id, name: 'HALO24', brand: 'Navico' },
        capabilities: { spokesPerRevolution: opts.spokesPerRevolution ?? 360, maxSpokeLength: 256, maxRangeM: 44_448, hasDoppler: true, legend: testPixelMap() }
      }
    },
    startSpokes: () => calls.push('startSpokes'),
    stopSpokes: () => calls.push('stopSpokes')
  }
  return client
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('LivePipeline', () => {
  let live: LivePipeline | undefined
  afterEach(() => {
    live?.stop()
    vi.useRealTimers()
  })

  it('opens the spoke stream only when asked to', async () => {
    const client = fakeClient()
    live = new LivePipeline({ config: resolveConfig({}), client: client as unknown as MayaraClient, runtime: new Runtime(resolveConfig({})) })
    live.start()
    live.setStreaming(false)
    await flush()
    expect(client.calls.filter((c) => c === 'startSpokes')).toEqual([])
    live.setStreaming(true)
    expect(client.calls.at(-1)).toBe('startSpokes')
    live.setStreaming(false)
    expect(client.calls.at(-1)).toBe('stopSpokes')
  })

  it('applies a streaming wish made before the radar was found', async () => {
    const client = fakeClient()
    live = new LivePipeline({ config: resolveConfig({}), client: client as unknown as MayaraClient, runtime: new Runtime(resolveConfig({})) })
    live.setStreaming(true)
    expect(client.calls).toEqual([])
    live.start()
    await flush()
    expect(client.calls).toEqual(['discover', 'startSpokes'])
  })

  it('retries discovery and reports why it is waiting', async () => {
    vi.useFakeTimers()
    const client = fakeClient({ failDiscover: 2 })
    const rt = new Runtime(resolveConfig({}))
    live = new LivePipeline({ config: resolveConfig({}), client: client as unknown as MayaraClient, runtime: rt, discoverRetryMs: 1000 })
    live.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(rt.status().reason).toMatch(/radar not found yet: ECONNREFUSED/)
    await vi.advanceTimersByTimeAsync(2500)
    expect(client.calls.filter((c) => c === 'discover')).toHaveLength(3)
    expect(live.stats().accumulator).not.toBeNull()
  })

  it('places spokes with Signal K heading (radians) and position, and produces frames', async () => {
    let now = 0
    const cfg = resolveConfig({ cadence: { preset: 'responsive' } })
    const rt = new Runtime(cfg, () => now)
    const client = fakeClient()
    live = new LivePipeline({ config: cfg, client: client as unknown as MayaraClient, runtime: rt, now: () => now })
    live.setStreaming(true)
    live.start()
    await flush()
    const vessel = { lat: 45, lon: 10, headingDeg: 90 }
    const spokes = sweep([{ lat: 45, lon: 10.05, radiusM: 1500, value: 15 }], vessel, { spokesPerRevolution: 360, samplesPerSpoke: 256, rangeM: 10_000 })

    // the first call anchors the cadence: frames close at 30 s, 60 s, ...
    now = 0
    client.emit([])
    // inside the collection window (last 15 s of each 30 s), but no heading or position yet
    now = 20_000
    client.emit(spokes)
    const before = live.stats().accumulator
    expect((before?.noPosition ?? 0) + (before?.noHeading ?? 0)).toBe(360)

    for (now = 32_000; now <= 58_000; now += 1000) {
      live.heading(Math.PI / 2)
      live.position({ latitude: 45, longitude: 10 })
      if (now >= 46_000) client.emit(spokes.map((s) => ({ ...s, timeMs: undefined })))
    }
    now = 60_000
    live.heading(Math.PI / 2)
    live.position({ latitude: 45, longitude: 10 })
    client.emit([])
    const st = rt.status()
    expect(live.stats().accumulator?.spokesUsed).toBeGreaterThan(0)
    expect(st.frames.produced).toBeGreaterThan(0)
  })

  it('reads both ranges of a dual-range radar into the same grid', async () => {
    let now = 0
    const cfg = resolveConfig({ cadence: { preset: 'responsive' } })
    const main = fakeClient({ id: 'nav1034B' })
    const second = fakeClient({ id: 'nav1034A' })
    live = new LivePipeline({
      config: cfg,
      client: main as unknown as MayaraClient,
      secondClient: second as unknown as MayaraClient,
      runtime: new Runtime(cfg, () => now),
      now: () => now
    })
    live.setStreaming(true)
    live.start()
    await flush()
    expect(main.calls).toEqual(['discover', 'startSpokes'])
    expect(second.calls).toEqual(['discover', 'startSpokes'])
    expect(live.stats().secondRange?.radar?.id).toBe('nav1034A')

    const vessel = { lat: 45, lon: 10, headingDeg: 0 }
    const spokes = sweep([{ lat: 45, lon: 10.05, radiusM: 1500, value: 15 }], vessel, { spokesPerRevolution: 360, samplesPerSpoke: 256, rangeM: 10_000 })
    main.emit([])
    now = 20_000
    live.heading(0)
    live.position({ latitude: 45, longitude: 10 })
    main.emit(spokes)
    second.emit(spokes)
    expect(live.stats().accumulator?.spokesUsed).toBe(720)

    live.setStreaming(false)
    expect(second.calls.at(-1)).toBe('stopSpokes')
  })

  it('falls back to range A while range B sends nothing, and goes back when B returns', async () => {
    let now = 0
    const cfg = resolveConfig({})
    const main = fakeClient({ id: 'nav1034B' })
    const second = fakeClient({ id: 'nav1034A' })
    live = new LivePipeline({
      config: cfg,
      client: main as unknown as MayaraClient,
      secondClient: second as unknown as MayaraClient,
      secondMode: 'fallback',
      fallbackAfterMs: 30_000,
      runtime: new Runtime(cfg, () => now),
      now: () => now
    })
    live.setStreaming(true)
    live.start()
    await flush()
    // range A stands by: found, but its stream stays closed
    expect(second.calls).toEqual(['discover'])
    expect(live.stats().secondRange).toMatchObject({ mode: 'fallback', inUse: false })
    const spokes = sweep([], { lat: 45, lon: 10, headingDeg: 0 }, { spokesPerRevolution: 360, samplesPerSpoke: 256, rangeM: 10_000 })
    second.emit(spokes)
    expect(live.stats().accumulator?.spokesIn).toBe(0)

    now = 29_000
    live.checkFallback()
    expect(second.calls).toEqual(['discover'])

    now = 31_000
    live.checkFallback()
    expect(second.calls.at(-1)).toBe('startSpokes')
    expect(live.stats().secondRange?.inUse).toBe(true)
    second.emit(spokes)
    expect(live.stats().accumulator?.spokesIn).toBe(360)

    // range B comes back: A goes back to standby and is no longer read
    now = 40_000
    main.emit(spokes)
    expect(second.calls.at(-1)).toBe('stopSpokes')
    expect(live.stats().secondRange?.inUse).toBe(false)
    second.emit(spokes)
    expect(live.stats().accumulator?.spokesIn).toBe(720)
  })

  it('does not fall back while range B is sending', async () => {
    let now = 0
    const main = fakeClient({ id: 'nav1034B' })
    const second = fakeClient({ id: 'nav1034A' })
    live = new LivePipeline({
      config: resolveConfig({}),
      client: main as unknown as MayaraClient,
      secondClient: second as unknown as MayaraClient,
      secondMode: 'fallback',
      fallbackAfterMs: 30_000,
      runtime: new Runtime(resolveConfig({}), () => now),
      now: () => now
    })
    live.setStreaming(true)
    live.start()
    await flush()
    for (now = 10_000; now <= 120_000; now += 10_000) {
      main.emit([])
      live.checkFallback()
    }
    expect(second.calls).toEqual(['discover'])
  })

  it('works on the main radar alone when the second range is missing or does not match', async () => {
    for (const second of [fakeClient({ noSecond: true }), fakeClient({ id: 'nav1034A', spokesPerRevolution: 2048 })]) {
      const main = fakeClient({ id: 'nav1034B' })
      live = new LivePipeline({
        config: resolveConfig({}),
        client: main as unknown as MayaraClient,
        secondClient: second as unknown as MayaraClient,
        runtime: new Runtime(resolveConfig({}))
      })
      live.setStreaming(true)
      live.start()
      await flush()
      expect(main.calls).toEqual(['discover', 'startSpokes'])
      expect(second.calls).toEqual(['discover'])
      expect(live.stats().secondRange?.note).toMatch(/^not used: /)
      live.stop()
    }
  })

  it('ignores garbage navigation values', async () => {
    const client = fakeClient()
    live = new LivePipeline({ config: resolveConfig({}), client: client as unknown as MayaraClient, runtime: new Runtime(resolveConfig({})) })
    live.start()
    await flush()
    expect(() => {
      live?.heading('north')
      live?.heading(Number.NaN)
      live?.position(null)
      live?.position({ latitude: 95, longitude: 0 })
      live?.position({ latitude: '45', longitude: 10 })
    }).not.toThrow()
  })
})
