import { describe, expect, it, vi } from 'vitest'
import type { Plugin } from '@signalk/server-api'

// The entry uses `export =` (CommonJS), which the test runner exposes as the default export.
async function loadFactory(): Promise<(app: never) => Plugin> {
  const mod = (await import('../../src/index')) as unknown as { default?: unknown }
  return (mod.default ?? mod) as (app: never) => Plugin
}

function fakeApp() {
  return {
    debug: vi.fn(),
    error: vi.fn(),
    setPluginStatus: vi.fn(),
    setPluginError: vi.fn()
  }
}

describe('plugin entry', () => {
  it('exposes id, name, schema, start and stop', async () => {
    const createPlugin = await loadFactory()
    const plugin = createPlugin(fakeApp() as never)
    expect(plugin.id).toBe('signalk-mayara-weather-radar')
    expect(plugin.name).toBeTruthy()
    expect(typeof plugin.start).toBe('function')
    expect(typeof plugin.stop).toBe('function')
    const schema = typeof plugin.schema === 'function' ? plugin.schema() : plugin.schema
    expect(schema).toMatchObject({ type: 'object' })
  })

  it('starts and stops cleanly with empty and garbage config', async () => {
    const createPlugin = await loadFactory()
    const app = fakeApp()
    const plugin = createPlugin(app as never)
    expect(() => plugin.start({}, () => undefined)).not.toThrow()
    expect(() => plugin.stop()).not.toThrow()
    expect(() => plugin.start({ mayara: 5 } as never, () => undefined)).not.toThrow()
    expect(() => plugin.stop()).not.toThrow()
    expect(app.setPluginStatus).toHaveBeenCalled()
  })

  it("registers read-only routes that answer only in pluginRoute mode", async () => {
    const createPlugin = await loadFactory()
    const plugin = createPlugin(fakeApp() as never)
    const routes = new Map<string, (req: unknown, res: unknown) => void>()
    const levels: string[] = []
    const scoped = { get: (p: string, h: (req: unknown, res: unknown) => void) => routes.set(p, h) }
    plugin.registerWithRouter?.({ access: (l: string) => (levels.push(l), scoped) } as never)
    expect(levels).toEqual(["readonly"])
    expect([...routes.keys()]).toContain("/status")

    const call = (path: string) => {
      const out: { code?: number; body?: unknown } = {}
      const res = {
        status: (c: number) => ((out.code = c), res),
        type: () => res,
        set: () => res,
        json: (b: unknown) => (out.body = b),
        send: (b: unknown) => (out.body = b)
      }
      routes.get("/status")?.({ originalUrl: path }, res)
      return out
    }

    plugin.start({ http: { transport: "pluginRoute" } }, () => undefined)
    const ok = call("/plugins/signalk-mayara-weather-radar/status")
    expect(ok.code).toBe(200)
    expect(JSON.parse(ok.body as string).state).toBe("waiting")
    plugin.stop()
    expect(call("/plugins/signalk-mayara-weather-radar/status").code).toBe(404)
  })
})
