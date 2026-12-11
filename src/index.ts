import type { Plugin, ServerAPI } from '@signalk/server-api'
import { configSchema, resolveConfig, type PluginConfig } from './config'

const PLUGIN_ID = 'signalk-mayara-weather-radar'

export = function createPlugin(app: ServerAPI): Plugin {
  let config: PluginConfig | undefined

  const plugin: Plugin = {
    id: PLUGIN_ID,
    name: 'Mayara Weather Radar',
    description:
      'Turns a Mayara-served marine radar into a weather radar source for signalk-storm-intelligence.',

    schema: () => configSchema(),

    start(rawConfig: object) {
      config = resolveConfig(rawConfig)
      app.debug(`starting with radar at ${config.mayara.url}`)
      app.setPluginStatus('Started (no radar processing yet)')
    },

    stop() {
      config = undefined
    }
  }

  return plugin
}
