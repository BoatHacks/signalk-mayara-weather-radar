import type { Plugin, ServerAPI } from '@signalk/server-api'

type Router = Parameters<NonNullable<Plugin['registerWithRouter']>>[0]

/** The few Express request and response members used here, so express types are not needed. */
interface MinimalRequest {
  originalUrl: string
}
interface MinimalResponse {
  status(code: number): MinimalResponse
  type(t: string): MinimalResponse
  set(name: string, value: string): MinimalResponse
  json(body: unknown): void
  send(body: unknown): void
}
interface RouteRegistrar {
  get(path: string, handler: (req: MinimalRequest, res: MinimalResponse) => void): unknown
}
import { configSchema, resolveConfig, type PluginConfig } from './config'
import { Runtime } from './runtime'

const PLUGIN_ID = 'signalk-mayara-weather-radar'

export = function createPlugin(app: ServerAPI): Plugin {
  let config: PluginConfig | undefined
  let runtime: Runtime | undefined
  let statusTimer: ReturnType<typeof setInterval> | undefined

  const plugin: Plugin = {
    id: PLUGIN_ID,
    name: 'Mayara Weather Radar',
    description:
      'Turns a Mayara-served marine radar into a weather radar source for signalk-storm-intelligence.',

    schema: () => configSchema(),

    start(rawConfig: object) {
      config = resolveConfig(rawConfig)
      app.debug(`starting with radar at ${config.mayara.url}`)
      const rt = new Runtime(config)
      runtime = rt
      rt.setState('waiting', 'waiting for radar data')

      void rt
        .startListener((m) => app.debug(m))
        .then((port) => {
          if (runtime !== rt) return
          if (port !== undefined) app.debug(`tile service on 127.0.0.1:${port}`)
        })
        .catch((e: unknown) => {
          if (runtime !== rt) return
          const msg = e instanceof Error ? e.message : String(e)
          rt.setState('degraded', `tile service could not start: ${msg}`)
          app.setPluginError(`Tile service could not start: ${msg}`)
        })

      app.setPluginStatus(rt.statusLine())
      statusTimer = setInterval(() => {
        if (runtime === rt && rt.status().state !== 'degraded') app.setPluginStatus(rt.statusLine())
      }, 10_000)
      statusTimer.unref?.()
    },

    stop() {
      if (statusTimer) clearInterval(statusTimer)
      statusTimer = undefined
      const rt = runtime
      runtime = undefined
      config = undefined
      void rt?.stop()
    },

    // Used only when http.transport is "pluginRoute". Opened to read-only users where the
    // server supports it (server-api 2.38 and later); older servers keep plugin routes admin-only.
    registerWithRouter(router: Router) {
      const scoped: RouteRegistrar =
        typeof (router as { access?: unknown }).access === 'function'
          ? (router.access('readonly') as unknown as RouteRegistrar)
          : (router as unknown as RouteRegistrar)
      const handler = (req: MinimalRequest, res: MinimalResponse) => {
        if (!runtime || config?.http.transport !== 'pluginRoute') {
          res.status(404).json({ error: 'not enabled' })
          return
        }
        const url = new URL(req.originalUrl, 'http://localhost')
        const prefix = `/plugins/${PLUGIN_ID}`
        const path = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : url.pathname
        const r = runtime.route(path, url.searchParams)
        res
          .status(r.status)
          .type(r.type)
          .set('Cache-Control', r.maxAge ? `public, max-age=${r.maxAge}` : 'no-store')
          .send(r.body)
      }
      // explicit paths rather than a wildcard, so this works with Express 4 and 5
      for (const p of ['/status', '/products', '/products/:product/:what', '/tiles/:product/:t/:z/:x/:y']) {
        scoped.get(p, handler)
      }
    }
  }

  return plugin
}
