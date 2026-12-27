import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { mercatorCellSize, toMercator } from '../../../src/geo/projection'
import type { GridSpec } from '../../../src/grid/world-grid'
import { ChartTileSource, type MercatorLine } from '../../../src/land/chart-source'
import { computeLandMask } from '../../../src/land/land-mask'
import { decodeLines } from '../../../src/land/mvt'
import { LandMaskProvider } from '../../../src/land/provider'
import { SignalKAccess } from '../../../src/land/signalk-access'
import { tileBounds } from '../../../src/render/tile-math'
import { encodeTile, lineGeometry } from './mvt-helpers'

describe('decodeLines', () => {
  it('reads the line features of the named layer, including negative steps and several parts', () => {
    const buf = encodeTile([
      { name: 'other', features: [{ type: 2, geometry: lineGeometry([[[0, 0], [10, 10]]]) }] },
      {
        name: 'coastline',
        extent: 4096,
        features: [
          { type: 2, geometry: lineGeometry([[[100, 200], [50, 150], [4000, 10]], [[5, 5], [6, 7]]]) },
          { type: 3, geometry: lineGeometry([[[0, 0], [1, 1], [2, 0]]]) }
        ]
      }
    ])
    const d = decodeLines(buf, 'coastline')
    expect(d.extent).toBe(4096)
    expect(d.lines).toEqual([
      [100, 200, 50, 150, 4000, 10],
      [5, 5, 6, 7]
    ])
    expect(decodeLines(buf, 'missing').lines).toEqual([])
  })
})

/** A grid window of `size` cells of 100 m around lat/lon. */
function window(lat: number, lon: number, size = 100): GridSpec {
  const cellM = mercatorCellSize(100, lat)
  const v = toMercator(lat, lon)
  return { cellM, size, anchorLat: lat, originI: Math.floor(v.x / cellM) - size / 2, originJ: Math.floor(v.y / cellM) - size / 2 }
}
/** Mercator point of grid cell (col, row) centre. */
const at = (s: GridSpec, col: number, row: number): [number, number] => [(s.originI + col + 0.5) * s.cellM, (s.originJ + row + 0.5) * s.cellM]
const line = (...pts: [number, number][]): MercatorLine => pts.flat()
const landAt = (s: GridSpec, m: Uint8Array, col: number, row: number) => m[row * s.size + col]

describe('computeLandMask', () => {
  const s = window(45, 10)

  it('puts land on the left of the coastline (OSM convention)', () => {
    const m = computeLandMask(s, [line(at(s, -5, 50), at(s, 105, 50))]) // west to east: land is north
    expect(landAt(s, m, 50, 80)).toBe(1)
    expect(landAt(s, m, 50, 20)).toBe(0)
    expect(landAt(s, m, 50, 50)).toBe(1) // the coastline cell itself
    const r = computeLandMask(s, [line(at(s, 105, 50), at(s, -5, 50))]) // reversed: land is south
    expect(landAt(s, r, 50, 80)).toBe(0)
    expect(landAt(s, r, 50, 20)).toBe(1)
  })

  it('fills an island drawn counter-clockwise and leaves the sea around it', () => {
    const ring = line(at(s, 40, 40), at(s, 60, 40), at(s, 60, 60), at(s, 40, 60), at(s, 40, 40))
    const m = computeLandMask(s, [ring])
    expect(landAt(s, m, 50, 50)).toBe(1)
    expect(landAt(s, m, 10, 10)).toBe(0)
    expect(landAt(s, m, 90, 50)).toBe(0)
  })

  it('follows the majority when one piece runs the wrong way', () => {
    const pieces = [0, 20, 40, 60, 80].map((c) => line(at(s, c - 1, 50), at(s, c + 21, 50)))
    pieces[2] = line(at(s, 61, 50), at(s, 39, 50))
    const m = computeLandMask(s, pieces)
    expect(landAt(s, m, 50, 80)).toBe(1)
    expect(landAt(s, m, 50, 20)).toBe(0)
  })

  it('keeps a diagonal coastline watertight', () => {
    const m = computeLandMask(s, [line(at(s, -5, -5), at(s, 105, 105))]) // south-west to north-east: land north-west
    expect(landAt(s, m, 20, 80)).toBe(1)
    expect(landAt(s, m, 80, 20)).toBe(0)
  })

  it('is all sea without coastline, and ignores coastline outside the window', () => {
    expect(computeLandMask(s, []).every((v) => v === 0)).toBe(true)
    expect(computeLandMask(s, [line(at(s, 200, 200), at(s, 300, 200))]).every((v) => v === 0)).toBe(true)
  })
})

/** Fake chart source: lines per tile computed from a function of the mercator window. */
function fakeSource(opts: { lookup?: Awaited<ReturnType<ChartTileSource['lookup']>>; lines?: MercatorLine[]; failTiles?: boolean }) {
  const calls = { lookup: 0, tiles: 0 }
  const source = {
    lookup: async () => {
      calls.lookup++
      return opts.lookup ?? { kind: 'ok' as const, chart: { id: 'c', tileUrlTemplate: '/t/{z}/{x}/{y}', minzoom: 0, maxzoom: 12 } }
    },
    tile: async (z: number, x: number, y: number) => {
      calls.tiles++
      if (opts.failTiles) throw new Error('boom')
      const b = tileBounds(z, x, y)
      // hand out each line once, from the tile containing its first point
      return (opts.lines ?? []).filter((l) => (l[0] as number) >= b.minX && (l[0] as number) < b.maxX && (l[1] as number) > b.minY && (l[1] as number) <= b.maxY)
    }
  }
  return { source: source as unknown as ChartTileSource, calls }
}

describe('LandMaskProvider', () => {
  const s = window(45, 10, 200)

  it('builds a mask for the frame window with a margin, and looks it up', async () => {
    const { source, calls } = fakeSource({ lines: [line(at(s, 0, 100), at(s, 199, 100))] })
    const p = new LandMaskProvider({ source, marginCells: 20 })
    expect(p.lookup(s)).toBeUndefined()
    expect(p.warning(false)).toBe('')
    await p.ensure(s)
    expect(p.status().state).toBe('ready')
    expect(p.warning(false)).toBe('')
    expect(p.isAvailable()).toBe(true)
    const l = p.lookup(s)
    expect(l?.spec.size).toBe(240)
    expect(calls.tiles).toBeGreaterThan(0)
    // the window moved a little: same mask, no new work
    const tiles = calls.tiles
    await p.ensure({ ...s, originI: s.originI + 5 })
    expect(calls.tiles).toBe(tiles)
    // moved far: rebuilt
    await p.ensure({ ...s, originI: s.originI + 15 })
    expect(calls.tiles).toBeGreaterThan(tiles)
  })

  it('reports a missing chart and retries only after a while', async () => {
    let now = 0
    const { source, calls } = fakeSource({ lookup: { kind: 'missing' } })
    const p = new LandMaskProvider({ source, retryMs: 60_000, now: () => now })
    await p.ensure(s)
    expect(p.status().state).toBe('not-installed')
    expect(p.warning(false)).toMatch(/^land may show up as storm cells: .*install signalk-distance-to-shore/)
    expect(p.warning(true)).toMatch(/^the stationary-echo mask is used instead and can hide long-lasting rain/)
    expect(p.isAvailable()).toBe(false)
    await p.ensure(s)
    expect(calls.lookup).toBe(1)
    now = 61_000
    await p.ensure(s)
    expect(calls.lookup).toBe(2)
  })

  it('asks for access approval when the server wants a token', async () => {
    const { source } = fakeSource({ lookup: { kind: 'auth' } })
    const p = new LandMaskProvider({ source })
    await p.ensure(s)
    expect(p.status()).toMatchObject({ state: 'waiting-for-access' })
    expect(p.status().detail).toMatch(/Access Requests/)
    expect(p.warning(false)).toMatch(/no access to the coastline chart: approve/)
  })

  it('refuses a chart without the needed zoom, and survives tile failures', async () => {
    const z = fakeSource({ lookup: { kind: 'ok', chart: { id: 'c', tileUrlTemplate: '/t/{z}/{x}/{y}', minzoom: 0, maxzoom: 11 } } })
    const p1 = new LandMaskProvider({ source: z.source })
    await p1.ensure(s)
    expect(p1.status().state).toBe('error')
    const f = fakeSource({ failTiles: true })
    const p2 = new LandMaskProvider({ source: f.source })
    await p2.ensure(s)
    expect(p2.status()).toMatchObject({ state: 'error' })
    expect(p2.isAvailable()).toBe(false)
    expect(p2.warning(false)).toMatch(/coastline tiles failed: boom/)
  })
})

describe('SignalKAccess', () => {
  function server() {
    const log: string[] = []
    let approved = false
    const impl = vi.fn(async (url: string, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string> | undefined)?.authorization
      log.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}${auth ? ` ${auth}` : ''}`)
      const p = new URL(url).pathname
      if (p === '/signalk/v1/access/requests') return Response.json({ state: 'PENDING', href: '/signalk/v1/requests/42' }, { status: 202 })
      if (p === '/signalk/v1/requests/42')
        return Response.json(approved ? { state: 'COMPLETED', accessRequest: { permission: 'APPROVED', token: 'tok' } } : { state: 'PENDING', href: '/signalk/v1/requests/42' })
      if (auth === 'Bearer tok') return Response.json({ ok: true })
      return new Response('', { status: 401 })
    })
    return { impl: impl as unknown as typeof fetch, log, approve: () => (approved = true) }
  }

  it('asks for read-only access on 401, picks up the token once approved, and keeps it on disk', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mwr-access-'))
    try {
      const srv = server()
      const file = path.join(dir, 'access.json')
      const a = new SignalKAccess({ baseUrl: 'http://127.0.0.1:3000', stateFile: file, description: 'test', fetchImpl: srv.impl })
      expect((await a.get('/x', 'application/json')).status).toBe(401)
      expect(a.state()).toBe('pending')
      await a.requestOrPoll()
      expect(a.state()).toBe('pending')
      srv.approve()
      await a.requestOrPoll()
      expect(a.state()).toBe('approved')
      expect((await a.get('/x', 'application/json')).status).toBe(200)
      expect(srv.log).toContain('GET /x Bearer tok')
      const body = (srv.impl as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls.find((c) => c[1]?.method === 'POST')?.[1]?.body
      expect(JSON.parse(String(body))).toMatchObject({ description: 'test', permissions: 'readonly' })
      // a new instance (plugin restart) reuses the stored token
      const b = new SignalKAccess({ baseUrl: 'http://127.0.0.1:3000', stateFile: file, description: 'test', fetchImpl: srv.impl })
      expect(b.state()).toBe('approved')
      expect(fs.readFileSync(file, 'utf8')).toMatch(/"token": "tok"/)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('drops a token the server no longer accepts, and stops asking after a denial', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mwr-access-'))
    try {
      const file = path.join(dir, 'access.json')
      fs.writeFileSync(file, JSON.stringify({ clientId: 'c', token: 'old' }))
      let deny = false
      const posts: string[] = []
      const impl = (async (url: string, init?: RequestInit) => {
        const p = new URL(url).pathname
        if (p === '/signalk/v1/access/requests') {
          posts.push(p)
          return Response.json(deny ? { state: 'COMPLETED', accessRequest: { permission: 'DENIED' } } : { state: 'PENDING', requestId: '7' })
        }
        if (p === '/signalk/v1/requests/7') return new Response('', { status: 404 })
        return new Response('', { status: init ? 401 : 401 })
      }) as unknown as typeof fetch
      const a = new SignalKAccess({ baseUrl: 'http://h', stateFile: file, description: 'd', fetchImpl: impl })
      await a.get('/x', 'application/json')
      expect(a.state()).toBe('pending')
      expect(JSON.parse(fs.readFileSync(file, 'utf8')).token).toBeUndefined()
      await a.requestOrPoll() // server forgot the request
      expect(a.state()).toBe('none')
      deny = true
      await a.requestOrPoll()
      expect(a.state()).toBe('denied')
      await a.requestOrPoll()
      expect(posts).toHaveLength(2)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('ChartTileSource', () => {
  function access(routes: Record<string, () => Response>) {
    return {
      get: async (p: string) => (routes[p] ?? (() => new Response('', { status: 404 })))()
    } as unknown as SignalKAccess
  }
  const meta = { format: 'pbf', layers: [{ id: 'coastline' }], minzoom: 0, maxzoom: 12, url: '/tiles/{z}/{x}/{y}.pbf' }

  it('checks the chart resource', async () => {
    const id = '/signalk/v2/api/resources/charts/world'
    expect(await new ChartTileSource(access({}), 'world').lookup()).toEqual({ kind: 'missing' })
    expect((await new ChartTileSource(access({ [id]: () => new Response('', { status: 401 }) }), 'world').lookup()).kind).toBe('auth')
    expect((await new ChartTileSource(access({ [id]: () => Response.json({ ...meta, format: 'png' }) }), 'world').lookup()).kind).toBe('invalid')
    expect((await new ChartTileSource(access({ [id]: () => Response.json({ ...meta, layers: ['roads'] }) }), 'world').lookup()).kind).toBe('invalid')
    expect((await new ChartTileSource(access({ [id]: () => Response.json(meta) }), 'world').lookup()).kind).toBe('ok')
  })

  it('decodes gzipped tiles into mercator lines, treats 404 as no coastline, and caches', async () => {
    const tile = encodeTile([{ name: 'coastline', features: [{ type: 2, geometry: lineGeometry([[[0, 0], [4096, 4096]]]) }] }])
    let tileCalls = 0
    const src = new ChartTileSource(
      access({
        '/signalk/v2/api/resources/charts/world': () => Response.json(meta),
        '/tiles/12/2161/1473.pbf': () => (tileCalls++, new Response(gzipSync(tile)))
      }),
      'world'
    )
    await src.lookup()
    const lines = await src.tile(12, 2161, 1473)
    const b = tileBounds(12, 2161, 1473)
    expect(lines).toHaveLength(1)
    expect(lines[0]?.[0]).toBeCloseTo(b.minX, 3)
    expect(lines[0]?.[1]).toBeCloseTo(b.maxY, 3)
    expect(lines[0]?.[2]).toBeCloseTo(b.maxX, 3)
    expect(lines[0]?.[3]).toBeCloseTo(b.minY, 3)
    await src.tile(12, 2161, 1473)
    expect(tileCalls).toBe(1)
    expect(await src.tile(12, 0, 0)).toEqual([])
  })
})
