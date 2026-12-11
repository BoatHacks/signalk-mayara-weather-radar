import { describe, expect, it, vi } from 'vitest'
import { MayaraControls, parsePower } from '../../../src/mayara/controls'
import { NOTIFICATION_PATH, SignalKCircuit, SignalKNotifier, switchIsOn } from '../../../src/sk/bridge'

describe('MayaraControls', () => {
  function fetchStub(responses: Record<string, unknown>) {
    const calls: { url: string; method: string; body?: string }[] = []
    const impl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body as string | undefined })
      const key = Object.keys(responses).find((k) => url.endsWith(k))
      if (key === undefined) return new Response('{}', { status: 404 })
      return new Response(JSON.stringify(responses[key]), { status: 200 })
    })
    return { calls, impl: impl as unknown as typeof fetch }
  }

  it('reads power and mode and writes {"value": n} with PUT', async () => {
    const f = fetchStub({ '/controls/power': { value: 1 }, '/controls/mode': { value: 2 } })
    const c = new MayaraControls({ baseUrl: 'http://m:6502/', radarId: () => 'nav 1', fetchImpl: f.impl })
    expect(await c.readPower()).toBe('standby')
    expect(await c.readMode()).toBe(2)
    await c.setPower('transmit')
    await c.setMode(4)
    expect(f.calls.filter((x) => x.method === 'PUT')).toEqual([
      { url: 'http://m:6502/signalk/v2/api/vessels/self/radars/nav%201/controls/power', method: 'PUT', body: '{"value":2}' },
      { url: 'http://m:6502/signalk/v2/api/vessels/self/radars/nav%201/controls/mode', method: 'PUT', body: '{"value":4}' }
    ])
  })

  it('reads give undefined instead of throwing, writes throw', async () => {
    const f = fetchStub({})
    const c = new MayaraControls({ baseUrl: 'http://m', radarId: () => 'r', fetchImpl: f.impl })
    expect(await c.readPower()).toBeUndefined()
    expect(await c.readMode()).toBeUndefined()
    await expect(c.setPower('standby')).rejects.toThrow(/HTTP 404/)
    const none = new MayaraControls({ baseUrl: 'http://m', radarId: () => undefined, fetchImpl: f.impl })
    expect(await none.readPower()).toBeUndefined()
    await expect(none.setMode(4)).rejects.toThrow(/not discovered/)
    const broken = new MayaraControls({ baseUrl: 'http://m', radarId: () => 'r', fetchImpl: (async () => { throw new Error('down') }) as never })
    expect(await broken.readPower()).toBeUndefined()
  })

  it('parses power as number, numeric string or name', () => {
    expect(parsePower({ value: 2 })).toBe('transmit')
    expect(parsePower({ value: '3' })).toBe('preparing')
    expect(parsePower({ value: 'Standby' })).toBe('standby')
    expect(parsePower({ value: 9 })).toBeUndefined()
    expect(parsePower({ value: 'warp' })).toBeUndefined()
    expect(parsePower(undefined)).toBeUndefined()
  })
})

describe('SignalKCircuit', () => {
  it('reads common switch encodings', () => {
    expect(switchIsOn(true)).toBe(true)
    expect(switchIsOn({ value: 0 })).toBe(false)
    expect(switchIsOn('on')).toBe(true)
    expect(switchIsOn(null)).toBeUndefined()
    expect(switchIsOn({ value: 'maybe' })).toBeUndefined()
  })

  it('writes the same type the switch reports, and throws on a refused PUT', async () => {
    let value: unknown = { value: 0 }
    const puts: unknown[] = []
    const app = {
      getSelfPath: () => value,
      putSelfPath: async (_p: string, v: unknown) => (puts.push(v), { state: 'COMPLETED', statusCode: 200 })
    }
    const c = new SignalKCircuit(app as never, 'electrical.switches.radar.state')
    expect(c.read()).toBe(false)
    await c.set(true)
    value = { value: false }
    await c.set(true)
    expect(puts).toEqual([1, true])
    const refusing = new SignalKCircuit(
      { getSelfPath: () => ({ value: false }), putSelfPath: async () => ({ state: 'COMPLETED', statusCode: 405, message: 'no handler' }) } as never,
      'x'
    )
    await expect(refusing.set(true)).rejects.toThrow(/no handler/)
  })
})

describe('SignalKNotifier', () => {
  it('uses the notifications API when present', () => {
    const raise = vi.fn(() => 'id1')
    const clear = vi.fn()
    const n = new SignalKNotifier({ handleMessage: vi.fn(), notifications: { raise, clear } } as never, 'p', true)
    n.raise('hello')
    expect(raise).toHaveBeenCalledWith({ state: 'warn', message: 'hello', path: NOTIFICATION_PATH })
    n.clear()
    expect(clear).toHaveBeenCalledWith('id1')
  })

  it('falls back to deltas, and does nothing when notifications are off', () => {
    const handleMessage = vi.fn()
    const n = new SignalKNotifier({ handleMessage } as never, 'p', true)
    n.raise('hello')
    n.clear()
    expect(handleMessage).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(handleMessage.mock.calls[1])).toMatch(/"state":"normal"/)
    const off = vi.fn()
    const quiet = new SignalKNotifier({ handleMessage: off } as never, 'p', false)
    quiet.raise('x')
    quiet.clear()
    expect(off).not.toHaveBeenCalled()
  })
})
