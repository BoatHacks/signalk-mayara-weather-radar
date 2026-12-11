import { describe, expect, it } from 'vitest'
import { resolveConfig } from '../../src/config'
import { Runtime } from '../../src/runtime'
import { blankFrame, setCell } from '../synthetic/frames'

describe('Runtime', () => {
  it('masks, stores and reports frames', async () => {
    let now = 100_000
    const rt = new Runtime(resolveConfig({ http: { transport: 'pluginRoute' } }), () => now)
    expect(rt.status().state).toBe('starting')
    const f = blankFrame({ lat: 45, lon: 10, size: 64 })
    f.observedAt = 90_000
    setCell(f, f.vesselCol + 20, f.vesselRow, 200)
    rt.ingestFrame(f, [])
    now = 95_000 + 5_000
    const s = rt.status()
    expect(s.state).toBe('ok')
    expect(s.frames).toMatchObject({ produced: 1, stored: 1, latestAgeSec: 10 })
    expect(s.masks?.clutter).toBeGreaterThan(0)
    expect(rt.statusLine()).toMatch(/^OK, latest frame 10 s old/)
    expect(rt.route('/products/echo/latest', new URLSearchParams()).status).toBe(200)
    expect(await rt.startListener()).toBeUndefined() // pluginRoute: no listener
    await rt.stop()
    expect(rt.status().frames.stored).toBe(0)
    expect(rt.statusLine()).toMatch(/^stopped/)
  })

  it('evicts frames older than the keep time', () => {
    const rt = new Runtime(resolveConfig({ cadence: { keepSec: 600 } }))
    for (let t = 0; t <= 20; t++) {
      const f = blankFrame({ size: 16 })
      f.observedAt = t * 60_000
      rt.ingestFrame(f, [])
    }
    expect(rt.status().frames.stored).toBe(11)
  })
})
