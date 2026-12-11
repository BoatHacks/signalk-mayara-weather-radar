import { describe, expect, it, vi } from 'vitest'
import type { Plugin } from '@signalk/server-api'
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

// The entry uses `export =` (CommonJS), which the test runner exposes as the default export.
async function loadFactory(): Promise<(app: never) => Plugin> {
  const mod = (await import('../../src/index')) as unknown as { default?: unknown }
  return (mod.default ?? mod) as (app: never) => Plugin
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mwr-plugin-"))

function fakeApp() {
  return {
    debug: vi.fn(),
    error: vi.fn(),
    setPluginStatus: vi.fn(),
    setPluginError: vi.fn(),
    getDataDirPath: () => dataDir,
    getSelfPath: vi.fn(() => undefined),
    putSelfPath: vi.fn(async () => ({ state: "COMPLETED", statusCode: 200 })),
    handleMessage: vi.fn(),
    streambundle: { getSelfStream: () => ({ onValue: () => () => undefined }) }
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

  it("with the weather switch off, sends no PUT and opens no spoke stream", async () => {
    const calls: string[] = []
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`)
      if (url.endsWith("/radars")) return new Response(JSON.stringify({ radars: { nav1: { name: "HALO24", brand: "Navico" } } }))
      if (url.endsWith("/capabilities"))
        return new Response(JSON.stringify({ maxRange: 44448, spokesPerRevolution: 2048, maxSpokeLength: 1024, legend: { pixels: [{ type: "normal", color: "#000" }, { type: "normal", color: "#fff" }] } }))
      return new Response(JSON.stringify({ value: 1 }))
    })
    try {
      const createPlugin = await loadFactory()
      const app = fakeApp()
      const plugin = createPlugin(app as never)
      plugin.start({ http: { transport: "pluginRoute" }, weatherSwitch: { enabled: false, circuitSwitchPath: "electrical.switches.radar.state", modeName: "Weather" } }, () => undefined)
      await new Promise((r) => setTimeout(r, 50))
      plugin.stop()
      await new Promise((r) => setTimeout(r, 50))
      expect(calls.some((c) => c.endsWith("/radars"))).toBe(true)
      expect(calls.filter((c) => !c.startsWith("GET "))).toEqual([])
      expect(app.putSelfPath).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
