'use strict'

const { LocalRadarProvider, LOCAL_RADAR_PRODUCTS } = require('../lib/local-radar-provider')

const defaults = Object.freeze({
  baseUrl: 'http://127.0.0.1:3000/plugins/signalk-mayara-weather-radar',
  accessToken: ''
})

module.exports = {
  id: 'mayara-weather-radar',
  name: 'Own-ship radar (Mayara)',
  products: LOCAL_RADAR_PRODUCTS,
  defaults,
  // off unless the user turns it on: most installations have no radar plugin
  recommended: { enabled: false, display: ['ECHO'], prefetch: [], acquire: ['ECHO'], stormSource: 'ECHO' },
  settingsSchema: { properties: {
    baseUrl: { title: 'Radar plugin URL', type: 'string', default: defaults.baseUrl },
    accessToken: { title: 'Read-only Signal K token (only for a secured server)', type: 'string', default: defaults.accessToken }
  } },
  create({ common, settings }) {
    return new LocalRadarProvider({
      id: 'mayara-weather-radar',
      requestTimeoutMs: common.requestTimeoutMs,
      baseUrl: settings.baseUrl,
      accessToken: settings.accessToken
    })
  }
}
