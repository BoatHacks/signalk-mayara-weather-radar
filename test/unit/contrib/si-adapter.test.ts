import http from 'node:http'
import { createRequire } from 'node:module'
import { PNG } from 'pngjs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { resolveConfig } from '../../../src/config'
import { startListener, type ListenerHandle } from '../../../src/http/server'
import { Runtime } from '../../../src/runtime'
import { blankFrame, setCell } from '../../synthetic/frames'

const require = createRequire(import.meta.url)
const adapter = require('../../../contrib/storm-intelligence/providers/mayara-weather-radar.js')

interface Provider {
  id: string
  name: string
  products(): Record<string, { kind: string; cells?: boolean; minZoom: number; maxZoom: number }>
  latest(p: string): Promise<{ epochMs: number; time: string; forecastAvailable: boolean }>
  timeline(p: string, o?: object): Promise<string[]>
  tile(p: string, req: { z: number; x: number; y: number }, time?: string): Promise<Buffer>
  downloadRaw(p: string, t: number): Promise<{ buffer: Buffer; key: string }>
  rawExtension(): string
  cellsFromRaw(p: string, b: Buffer): Promise<{ type: string; geometry: { type: string } }[]>
}

/** XYZ tile containing a position. */
function tileAt(lat: number, lon: number, z: number) {
  const n = 2 ** z
  const x = Math.floor(((lon + 180) / 360) * n)
  const r = (lat * Math.PI) / 180
  const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)
  return { z, x, y }
}

describe('Storm Intelligence adapter draft, against the real listener', () => {
  let handle: ListenerHandle
  let other: http.Server
  let otherPort = 0
  let provider: Provider
  const t1 = Date.now() - 120_000
  const t2 = Date.now() - 60_000

  beforeAll(async () => {
    const rt = new Runtime(resolveConfig({}))
    for (const t of [t1, t2]) {
      const f = blankFrame({ lat: 45, lon: 10, size: 256, cellGroundM: 100 })
      f.observedAt = t
      for (let r = 150; r < 170; r++) for (let c = 150; c < 170; c++) setCell(f, c, r, 200)
      rt.ingestFrame(f, [])
    }
    handle = await startListener(rt.apiContext(), 0)
    // a server that answers everything with HTML, to check the adapter refuses it
    other = http.createServer((_q, s) => s.writeHead(200, { 'content-type': 'text/html' }).end('<html/>'))
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', () => r()))
    otherPort = (other.address() as { port: number }).port
    provider = adapter.create({ common: { requestTimeoutMs: 2000 }, settings: { baseUrl: `http://127.0.0.1:${handle.port}/` } })
  })

  afterAll(async () => {
    await handle.close()
    other.close()
  })

  it('has the shape Storm Intelligence checks at discovery and at create', () => {
    expect(typeof adapter.id).toBe('string')
    expect(typeof adapter.create).toBe('function')
    expect(typeof adapter.products).toBe('object')
    for (const k of ['products', 'latest', 'tile']) expect(typeof (provider as unknown as Record<string, unknown>)[k]).toBe('function')
    expect(provider.id).toBe(adapter.id)
    expect(typeof provider.name).toBe('string')
    const echo = provider.products().ECHO
    expect(echo?.kind).toBe('raster')
    expect(echo?.cells).toBe(true)
    expect(adapter.recommended.enabled).toBe(false)
  })

  it('latest is the newest observation, never in the future, with no forecast', async () => {
    const l = await provider.latest('ECHO')
    expect(l.epochMs).toBe(t2)
    expect(l.time).toBe(new Date(t2).toISOString())
    expect(l.forecastAvailable).toBe(false)
    await expect(provider.latest('OTHER')).rejects.toThrow()
  })

  it('timeline lists stored observation times', async () => {
    expect(await provider.timeline('ECHO')).toEqual([new Date(t1).toISOString(), new Date(t2).toISOString()])
  })

  it('serves a PNG for an explicit time and fails, rather than substituting, for an unknown time', async () => {
    const at = tileAt(45, 10, 12)
    const png = await provider.tile('ECHO', at, new Date(t1).toISOString())
    expect(PNG.sync.read(png).width).toBe(256)
    expect((await provider.tile('ECHO', at)).length).toBeGreaterThan(0)
    await expect(provider.tile('ECHO', at, new Date(t1 + 1000).toISOString())).rejects.toThrow(/HTTP 404/)
    await expect(provider.tile('ECHO', { z: 2, x: 0, y: 0 })).rejects.toThrow(/zoom/)
    await expect(provider.tile('ECHO', { z: 12, x: 1.5, y: 0 } as never)).rejects.toThrow(/XYZ/)
  })

  it('acquires cells as raw GeoJSON and turns them into polygons', async () => {
    const raw = await provider.downloadRaw('ECHO', t2)
    expect(raw.key).toBe(`echo-cells-${t2}.geojson`)
    expect(provider.rawExtension()).toBe('.geojson')
    const cells = await provider.cellsFromRaw('ECHO', raw.buffer)
    expect(cells).toHaveLength(1)
    expect(cells[0]?.geometry.type).toBe('Polygon')
    await expect(provider.downloadRaw('ECHO', t2 + 1)).rejects.toThrow(/HTTP 404/)
    await expect(provider.cellsFromRaw('ECHO', Buffer.from('{"type":"Feature"}'))).rejects.toThrow()
  })

  it('sends a read-only token as a bearer header, never in the URL', async () => {
    const seen: { url?: string; auth?: string }[] = []
    const srv = http.createServer((q, s) => {
      seen.push({ url: q.url, auth: q.headers.authorization })
      s.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ observedAt: t1 }))
    })
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
    try {
      const port = (srv.address() as { port: number }).port
      const withToken: Provider = adapter.create({ common: { requestTimeoutMs: 2000 }, settings: { baseUrl: `http://127.0.0.1:${port}/plugins/x`, accessToken: 'abc' } })
      await withToken.latest('ECHO')
      const noToken: Provider = adapter.create({ common: { requestTimeoutMs: 2000 }, settings: { baseUrl: `http://127.0.0.1:${port}` } })
      await noToken.latest('ECHO')
      expect(seen).toEqual([
        { url: '/plugins/x/products/echo/latest', auth: 'Bearer abc' },
        { url: '/products/echo/latest', auth: undefined }
      ])
      expect(adapter.defaults.baseUrl).toBe('http://127.0.0.1:3000/plugins/signalk-mayara-weather-radar')
    } finally {
      srv.close()
    }
  })

  it('refuses answers that are not what it asked for', async () => {
    const bad: Provider = adapter.create({ common: { requestTimeoutMs: 2000 }, settings: { baseUrl: `http://127.0.0.1:${otherPort}` } })
    await expect(bad.latest('ECHO')).rejects.toThrow(/text\/html/)
    await expect(bad.tile('ECHO', tileAt(45, 10, 12), new Date(t1).toISOString())).rejects.toThrow(/text\/html/)
    await expect(bad.downloadRaw('ECHO', t1)).rejects.toThrow(/text\/html/)
  })
})
