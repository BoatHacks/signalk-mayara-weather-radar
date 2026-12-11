import http from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { FrameStore } from '../../../src/frames/frame-store'
import { handleApi, type ApiContext } from '../../../src/http/api'
import { startListener, type ListenerHandle } from '../../../src/http/server'
import { TileService } from '../../../src/render/tile-service'
import { blankFrame } from '../../synthetic/frames'

function ctx(withFrame = true): ApiContext {
  const store = new FrameStore(1e9)
  if (withFrame) {
    const f = blankFrame({ lat: 45, lon: 10, size: 64 })
    f.observedAt = 7000
    store.add(f)
  }
  return { store, tiles: new TileService(store), cells: (t: number) => (store.at(t) ? { type: 'FeatureCollection', features: [] } : undefined), status: () => ({ state: 'ok' }) }
}
const q = (s = '') => new URLSearchParams(s)

describe('handleApi', () => {
  it('lists the product and says it is not calibrated', () => {
    const r = handleApi(ctx(), '/products', q())
    const b = JSON.parse(r.body as string)
    expect(b.provider).toBe('mayara-weather-radar')
    expect(b.products[0]).toMatchObject({ id: 'echo', calibrated: false })
  })

  it('reports latest and times, and 404 before any data', () => {
    const c = ctx()
    expect(JSON.parse(handleApi(c, '/products/echo/latest', q()).body as string).observedAt).toBe(7000)
    expect(JSON.parse(handleApi(c, '/products/echo/times', q()).body as string).times).toEqual([7000])
    expect(handleApi(ctx(false), '/products/echo/latest', q()).status).toBe(404)
  })

  it('serves a tile for an exact frame time and rejects bad addresses', () => {
    const c = ctx()
    const ok = handleApi(c, '/tiles/echo/7000/12/2200/1500.png', q('format=data'))
    expect(ok.status).toBe(200)
    expect(ok.type).toBe('image/png')
    expect(handleApi(c, '/tiles/echo/7001/12/2200/1500.png', q()).status).toBe(404)
    expect(handleApi(c, '/tiles/echo/7000/12/99999/1500.png', q()).status).toBe(400)
    expect(handleApi(c, '/tiles/echo/7000/12/2200/abc.png', q()).status).toBe(400)
    expect(handleApi(c, '/tiles/echo/7000/12/2200/1500.png', q('format=bogus')).status).toBe(400)
    expect(handleApi(c, '/tiles/echo/7000/1/0/0.png', q()).status).toBe(404)
    expect(handleApi(c, '/tiles/other/7000/12/2200/1500.png', q()).status).toBe(404)
  })

  it('serves cells for an exact frame time as GeoJSON', () => {
    const c = ctx()
    const ok = handleApi(c, '/products/echo/cells/7000', q())
    expect(ok.status).toBe(200)
    expect(ok.type).toMatch(/geo\+json/)
    expect(JSON.parse(ok.body as string).type).toBe('FeatureCollection')
    expect(handleApi(c, '/products/echo/cells/7001', q()).status).toBe(404)
    expect(handleApi(c, '/products/echo/cells/abc', q()).status).toBe(400)
    expect(JSON.parse(handleApi(c, '/products/echo/latest', q()).body as string).cellsPath).toBe('products/echo/cells/7000')
  })

  it('answers unknown paths with 404', () => {
    expect(handleApi(ctx(), '/nope', q()).status).toBe(404)
    expect(handleApi(ctx(), '/products/other/latest', q()).status).toBe(404)
  })
})

describe('loopback listener', () => {
  let handle: ListenerHandle | undefined
  afterEach(async () => {
    await handle?.close()
    handle = undefined
  })

  const request = (port: number, method: string, path: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path }, (res) => {
        let body = ''
        res.on('data', (d) => (body += d))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
      })
      req.on('error', reject)
      req.end()
    })

  it('serves GET on 127.0.0.1 and refuses other methods', async () => {
    handle = await startListener(ctx(), 0)
    const ok = await request(handle.port, 'GET', '/status')
    expect(ok.status).toBe(200)
    expect(JSON.parse(ok.body)).toEqual({ state: 'ok' })
    expect((await request(handle.port, 'POST', '/status')).status).toBe(405)
    expect((await request(handle.port, 'GET', '/%E0%A4%A')).status).toBe(400)
  })

  it('reports a busy port as an error', async () => {
    handle = await startListener(ctx(), 0)
    await expect(startListener(ctx(), handle.port)).rejects.toThrow()
  })
})
