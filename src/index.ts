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
import path from 'node:path'
import { ChartTileSource } from './land/chart-source'
import { LandMaskProvider } from './land/provider'
import { SignalKAccess } from './land/signalk-access'
import { LivePipeline } from './live'
import { MayaraClient } from './mayara/client'
import { MayaraControls } from './mayara/controls'
import { Runtime } from './runtime'
import { SignalKCircuit, SignalKNotifier } from './sk/bridge'
import { WeatherModeController } from './weather/controller'
import { FileSnapshotStore } from './weather/snapshot'
import { resolveModeValue } from './weather/types'

const PLUGIN_ID = 'signalk-mayara-weather-radar'

export = function createPlugin(app: ServerAPI): Plugin {
  let config: PluginConfig | undefined
  let runtime: Runtime | undefined
  let statusTimer: ReturnType<typeof setInterval> | undefined
  let teardown: (() => Promise<void>) | undefined
  /** Finishes before the next start touches the radar, so restore and re-arm never overlap. */
  let pendingStop: Promise<void> = Promise.resolve()

  const plugin: Plugin = {
    id: PLUGIN_ID,
    name: 'Mayara Weather Radar',
    description:
      'Turns a Mayara-served marine radar into a weather radar source for signalk-storm-intelligence.',

    schema: () => configSchema(),

    start(rawConfig: object) {
      const cfg = resolveConfig(rawConfig)
      config = cfg
      app.debug(`starting with radar at ${cfg.mayara.url}`)
      const rt = new Runtime(cfg)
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

      // ---- land mask from the distance-to-shore coastline chart, if installed ----
      let landMask: LandMaskProvider | undefined
      if (cfg.landMask.enabled) {
        const access = new SignalKAccess({
          baseUrl: cfg.landMask.signalKBaseUrl || `http://127.0.0.1:${process.env.PORT || 3000}`,
          stateFile: path.join(app.getDataDirPath(), 'signalk-access.json'),
          description: 'Mayara Weather Radar (reads the coastline chart for its land mask)'
        })
        landMask = new LandMaskProvider({ source: new ChartTileSource(access, cfg.landMask.chartResourceId), log: (m) => app.debug(m) })
        rt.setLandMask(landMask)
      }

      // ---- radar input ----
      const clientLog = { debug: (m: string) => app.debug(m), error: (m: string) => app.error(m) }
      const client = new MayaraClient({
        baseUrl: cfg.mayara.url,
        radarId: cfg.mayara.radarId,
        dualRange: cfg.mayara.dualRange,
        log: clientLog
      })
      // The other range of a dual-range radar: with "both" it goes into the same grid; with
      // "B" range A stands by and is read only while range B sends nothing.
      const secondClient =
        cfg.mayara.dualRange !== 'A' && !cfg.mayara.radarId
          ? new MayaraClient({ baseUrl: cfg.mayara.url, dualRange: 'both', role: 'second', log: clientLog })
          : undefined
      const live = new LivePipeline({
        config: cfg,
        client,
        secondClient,
        secondMode: cfg.mayara.dualRange === 'both' ? 'merge' : 'fallback',
        runtime: rt,
        log: (m) => app.debug(m)
      })
      const subs: (() => void)[] = []
      const bundle = (app as Partial<ServerAPI>).streambundle
      if (bundle) {
        subs.push(bundle.getSelfStream('navigation.headingTrue' as never).onValue((v: unknown) => live.heading(v)))
        subs.push(bundle.getSelfStream('navigation.position' as never).onValue((v: unknown) => live.position(v)))
      }
      live.start()
      // The stream is open only while it is wanted: an open stream keeps the radar from standing down.
      live.setStreaming(cfg.weatherSwitch.enabled || cfg.mayara.passiveCollection)

      // ---- weather mode switch ----
      const store = new FileSnapshotStore(app.getDataDirPath())
      if (store.unreadable()) {
        app.setPluginError('Weather mode snapshot file is unreadable; the plugin will not change radar settings until it is removed')
      }
      const ctl = new WeatherModeController({
        enabled: cfg.weatherSwitch.enabled,
        circuitPath: cfg.weatherSwitch.circuitSwitchPath,
        modeValue: resolveModeValue(cfg.weatherSwitch.modeName),
        warmUpTimeoutMs: cfg.weatherSwitch.warmUpTimeoutSec * 1000,
        radarId: () => client.getRadar()?.id ?? '',
        radar: new MayaraControls({ baseUrl: cfg.mayara.url, radarId: () => client.getRadar()?.id }),
        circuit: cfg.weatherSwitch.circuitSwitchPath ? new SignalKCircuit(app, cfg.weatherSwitch.circuitSwitchPath) : undefined,
        store,
        notifier: new SignalKNotifier(app as never, PLUGIN_ID, cfg.weatherSwitch.notify),
        log: (m) => app.debug(m)
      })
      // a previous stop may still be undoing its changes: let it finish first
      void pendingStop.then(() => (runtime === rt ? ctl.start() : undefined))
      const monitorTimer = setInterval(() => void ctl.monitor(), 15_000)
      monitorTimer.unref?.()

      rt.setExtras(
        () => ({ radar: live.stats(), weatherMode: ctl.status(), landMask: landMask?.status() ?? { state: 'disabled' } }),
        () => {
          const w = ctl.getState()
          const land = landMask?.warning(cfg.masks.persistence)
          return (w === 'off' ? '' : `; weather mode ${w}`) + (land ? `; ${land}` : '')
        }
      )

      app.setPluginStatus(rt.statusLine())
      statusTimer = setInterval(() => {
        if (runtime === rt && rt.status().state !== 'degraded') app.setPluginStatus(rt.statusLine())
      }, 10_000)
      statusTimer.unref?.()

      teardown = async () => {
        clearInterval(monitorTimer)
        for (const u of subs) u()
        live.stop()
        await ctl.stop()
        await rt.stop()
      }
    },

    stop() {
      if (statusTimer) clearInterval(statusTimer)
      statusTimer = undefined
      runtime = undefined
      config = undefined
      const t = teardown
      teardown = undefined
      if (t) {
        pendingStop = pendingStop.then(t).catch((e: unknown) => {
          app.error(`stop failed: ${e instanceof Error ? e.message : String(e)}`)
        })
      }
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
      for (const p of ['/status', '/products', '/products/:product/:what', '/products/:product/:what/:time', '/tiles/:product/:t/:z/:x/:y']) {
        scoped.get(p, handler)
      }
    }
  }

  return plugin
}
