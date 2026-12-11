'use strict'

const { LocalRadarProvider, LOCAL_RADAR_PRODUCTS } = require('../lib/local-radar-provider')

const defaults = Object.freeze({
  baseUrl: 'http://127.0.0.1:3910'
})

module.exports = {
  id: 'mayara-weather-radar',
  name: 'Own-ship radar (Mayara)',
  products: LOCAL_RADAR_PRODUCTS,
  defaults,
  // off unless the user turns it on: most installations have no radar plugin
  recommended: { enabled: false, display: ['ECHO'], prefetch: [], acquire: ['ECHO'], stormSource: 'ECHO' },
  settingsSchema: { properties: {
    baseUrl: { title: 'Radar plugin URL', type: 'string', default: defaults.baseUrl }
  } },
  create({ common, settings }) {
    return new LocalRadarProvider({
      id: 'mayara-weather-radar',
      requestTimeoutMs: common.requestTimeoutMs,
      baseUrl: settings.baseUrl
    })
  }
}
