import { describe, expect, it } from 'vitest'
import { MayaraClient, backoffDelayMs, type Scheduler, type SocketLike } from '../../../src/mayara/client'
import { encodeSpokeMessage, type Spoke } from '../../../src/mayara/decoder'

const BASE = 'http://mayara.test:6502'
const API = '/signalk/v2/api/vessels/self/radars'

const radarList = { version: '3.4.0', radars: { nav1: { name: 'HALO', brand: 'Navico', model: 'HALO24' } } }
const capabilities = {
  maxRange: 74080,
  spokesPerRevolution: 2048,
  maxSpokeLength: 1024,
  hasDoppler: false,
  legend: {
    pixels: [
      { type: 'normal', color: '#00000000' },
      { type: 'normal', color: '#0000ffff' },
      { type: 'normal', color: '#ffffffff' }
    ]
  }
}

class FakeSocket implements SocketLike {
  binaryType = ''
  closed = false
  private handlers: Record<string, Array<(...a: never[]) => void>> = {}
  constructor(readonly url: string) {}
  on(event: string, cb: (...a: never[]) => void): this {
    ;(this.handlers[event] ??= []).push(cb)
    return this
  }
  close(): void {
    this.closed = true
  }
  emit(event: string, ...args: unknown[]): void {
    for (const cb of this.handlers[event] ?? []) (cb as (...a: unknown[]) => void)(...args)
  }
}

class FakeScheduler implements Scheduler {
  timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = []
  setTimeout(fn: () => void, ms: number): unknown {
    const t = { fn, ms, cleared: false }
    this.timers.push(t)
    return t
  }
  clearTimeout(h: unknown): void {
    ;(h as { cleared: boolean }).cleared = true
  }
  pending() {
    return this.timers.filter((t) => !t.cleared)
  }
  fireFirstPending(): void {
    const t = this.pending()[0]
    if (!t) throw new Error('no pending timer')
    t.cleared = true
    t.fn()
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

function setup(
  opts: { radarId?: string; dualRange?: 'A' | 'B' | 'both'; role?: 'main' | 'second'; routes?: Record<string, () => Response> } = {}
) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const routes: Record<string, () => Response> = {
    [`${API}`]: () => jsonResponse(radarList),
    [`${API}/nav1/capabilities`]: () => jsonResponse(capabilities),
    [`${API}/nav1/controls`]: () => jsonResponse({ power: 'transmit' }),
    [`${API}/nav1/targets`]: () => jsonResponse({ targets: [] }),
    ...opts.routes
  }
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    const route = routes[url.replace(BASE, '')]
    return route ? route() : new Response('nope', { status: 404 })
  }) as typeof fetch
  const sockets: FakeSocket[] = []
  const scheduler = new FakeScheduler()
  const errors: string[] = []
  const client = new MayaraClient({
    baseUrl: BASE + '/',
    radarId: opts.radarId,
    dualRange: opts.dualRange,
    role: opts.role,
    fetchImpl,
    socketFactory: (url) => {
      const s = new FakeSocket(url)
      sockets.push(s)
      return s
    },
    scheduler,
    random: () => 0.5,
    log: { debug: () => undefined, error: (m) => errors.push(m) }
  })
  return { client, calls, sockets, scheduler, errors }
}

describe('backoffDelayMs', () => {
  it('doubles from about one second and caps at 30 s', () => {
    expect(backoffDelayMs(0, () => 1)).toBe(1000)
    expect(backoffDelayMs(1, () => 1)).toBe(2000)
    expect(backoffDelayMs(3, () => 1)).toBe(8000)
    expect(backoffDelayMs(50, () => 1)).toBe(30_000)
  })

  it('applies jitter between half and full delay', () => {
    expect(backoffDelayMs(0, () => 0)).toBe(500)
    expect(backoffDelayMs(2, () => 0)).toBe(2000)
  })
})

describe('discover', () => {
  it('finds the only radar and reads its capabilities', async () => {
    const { client, calls } = setup()
    const { radar, capabilities: caps } = await client.discover()
    expect(radar.id).toBe('nav1')
    expect(caps.spokesPerRevolution).toBe(2048)
    expect(client.getRadar()?.id).toBe('nav1')
    expect(calls[0]!.url).toBe(`${BASE}${API}`)
  })

  it('fails clearly for an unknown configured radar', async () => {
    const { client } = setup({ radarId: 'nope' })
    await expect(client.discover()).rejects.toThrow(/not found/)
  })

  it('reads range B of a dual-range radar by default, and the other range as the second client', async () => {
    const dual = {
      radars: {
        nav1034A: { name: 'Halo', brand: 'Navico', model: 'HALO24', radarIpAddress: '10.56.0.24' },
        nav1034B: { name: 'HALO24 034 B', brand: 'Navico', model: 'HALO24', radarIpAddress: '10.56.0.24' }
      }
    }
    const routes = {
      [API]: () => jsonResponse(dual),
      [`${API}/nav1034A/capabilities`]: () => jsonResponse(capabilities),
      [`${API}/nav1034B/capabilities`]: () => jsonResponse(capabilities)
    }
    expect((await setup({ routes }).client.discover()).radar.id).toBe('nav1034B')
    expect((await setup({ routes, dualRange: 'A' }).client.discover()).radar.id).toBe('nav1034A')
    expect((await setup({ routes, dualRange: 'both' }).client.discover()).radar.id).toBe('nav1034B')
    expect((await setup({ routes, dualRange: 'both', role: 'second' }).client.discover()).radar.id).toBe('nav1034A')
  })

  it('has no second range for a single radar', async () => {
    const { client } = setup({ dualRange: 'both', role: 'second' })
    await expect(client.discover()).rejects.toThrow(/no second range/)
  })

  it('fails on an HTTP error', async () => {
    const { client } = setup({ routes: { [API]: () => jsonResponse({}, 503) } })
    await expect(client.discover()).rejects.toThrow(/HTTP 503/)
  })

  it('exposes controls and targets only after discovery', async () => {
    const { client } = setup()
    await expect(client.getControls()).rejects.toThrow(/not discovered/)
    await client.discover()
    expect(await client.getControls()).toEqual({ power: 'transmit' })
    expect(await client.getTargets()).toEqual({ targets: [] })
  })

  it('only ever issues GET requests', async () => {
    const { client, calls } = setup()
    await client.discover()
    await client.getControls()
    await client.getTargets()
    for (const c of calls) expect(c.init?.method ?? 'GET').toBe('GET')
  })
})

describe('spoke stream', () => {
  it('does not open anything until started', async () => {
    const { client, sockets, calls } = setup()
    await settle()
    expect(sockets).toHaveLength(0)
    expect(calls).toHaveLength(0)
    expect(client.getState()).toBe('idle')
  })

  it('opens the spokes WebSocket for the discovered radar and delivers decoded spokes', async () => {
    const { client, sockets } = setup()
    const received: Spoke[][] = []
    client.onSpokes((s) => received.push(s))
    client.startSpokes()
    await settle()
    expect(sockets).toHaveLength(1)
    expect(sockets[0]!.url).toBe('ws://mayara.test:6502' + API + '/nav1/spokes')

    sockets[0]!.emit('open')
    expect(client.getState()).toBe('open')

    const frame = encodeSpokeMessage([{ angle: 5, range: 2000, data: new Uint8Array([1, 2, 2]) }])
    sockets[0]!.emit('message', Buffer.from(frame))
    expect(received).toHaveLength(1)
    expect(received[0]![0]!.angle).toBe(5)
  })

  it('counts rejected spokes and keeps going', async () => {
    const { client, sockets } = setup()
    const received: Spoke[][] = []
    client.onSpokes((s) => received.push(s))
    client.startSpokes()
    await settle()
    sockets[0]!.emit('message', Buffer.from(encodeSpokeMessage([{ angle: 9999, range: 2000, data: new Uint8Array([1]) }])))
    sockets[0]!.emit('message', Buffer.from([0xff, 0xff, 0xff]))
    expect(received).toHaveLength(0)
    expect(client.getRejectTotals()).toEqual({ angleOutOfRange: 1, malformedFrame: 1 })
  })

  it('is idempotent when started twice', async () => {
    const { client, sockets } = setup()
    client.startSpokes()
    client.startSpokes()
    await settle()
    expect(sockets).toHaveLength(1)
  })

  it('reconnects with backoff after the socket closes', async () => {
    const { client, sockets, scheduler } = setup()
    client.startSpokes()
    await settle()
    sockets[0]!.emit('open')
    sockets[0]!.emit('close')
    expect(client.getState()).toBe('backoff')
    expect(scheduler.pending()).toHaveLength(1)
    expect(scheduler.pending()[0]!.ms).toBe(backoffDelayMs(0, () => 0.5))

    scheduler.fireFirstPending()
    await settle()
    expect(sockets).toHaveLength(2)
  })

  it('backs off when discovery fails and recovers when it works again', async () => {
    let fail = true
    const { client, sockets, scheduler, errors } = setup({
      routes: { [API]: () => (fail ? jsonResponse({}, 500) : jsonResponse(radarList)) }
    })
    client.startSpokes()
    await settle()
    expect(sockets).toHaveLength(0)
    expect(client.getState()).toBe('backoff')
    expect(errors.some((e) => e.includes('HTTP 500'))).toBe(true)

    fail = false
    scheduler.fireFirstPending()
    await settle()
    expect(sockets).toHaveLength(1)
  })

  it('stopSpokes closes the socket, cancels retries and ignores late events', async () => {
    const { client, sockets, scheduler } = setup()
    const received: Spoke[][] = []
    client.onSpokes((s) => received.push(s))
    client.startSpokes()
    await settle()
    const socket = sockets[0]!
    client.stopSpokes()
    expect(socket.closed).toBe(true)
    expect(client.getState()).toBe('idle')

    socket.emit('message', Buffer.from(encodeSpokeMessage([{ angle: 5, range: 2000, data: new Uint8Array([1]) }])))
    socket.emit('close')
    expect(received).toHaveLength(0)
    expect(scheduler.pending()).toHaveLength(0)
    expect(sockets).toHaveLength(1)
  })

  it('stopSpokes during a pending retry cancels it', async () => {
    const { client, sockets, scheduler } = setup()
    client.startSpokes()
    await settle()
    sockets[0]!.emit('close')
    expect(scheduler.pending()).toHaveLength(1)
    client.stopSpokes()
    expect(scheduler.pending()).toHaveLength(0)
  })

  it('can be restarted after a stop', async () => {
    const { client, sockets } = setup()
    client.startSpokes()
    await settle()
    client.stopSpokes()
    client.startSpokes()
    await settle()
    expect(sockets).toHaveLength(2)
    expect(sockets[1]!.closed).toBe(false)
  })

  it('does not open a socket if stopped while discovery was in flight', async () => {
    const { client, sockets } = setup()
    client.startSpokes()
    client.stopSpokes()
    await settle()
    expect(sockets).toHaveLength(0)
  })
})
