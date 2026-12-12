'use strict'

// Draft adapter for signalk-storm-intelligence. Not part of the mayara-weather-radar plugin
// build. Reads the read-only HTTP API of a local radar plugin (by default the plugin route of
// signalk-mayara-weather-radar on the local Signal K server) and exposes it as a radar provider.

const PRODUCT = 'ECHO'
const UPSTREAM_PRODUCT = 'echo'

const LOCAL_RADAR_PRODUCTS = Object.freeze({
  ECHO: {
    title: 'Own-ship radar echo',
    description: 'Relative echo intensity from the vessel\'s own marine radar, georeferenced into XYZ tiles. Not calibrated: not dBZ, not rain rate. Areas outside radar range, or hidden behind heavy rain, are no-data, not clear air.',
    kind: 'raster',
    units: 'relative echo intensity (uncalibrated)',
    period: 'PT1M',
    temporal: true,
    forecast: false,
    raw: true,
    cells: true,
    minZoom: 4,
    maxZoom: 14
  }
})

function timeoutSignal(ms) {
  return AbortSignal.timeout ? AbortSignal.timeout(ms) : (() => {
    const c = new AbortController()
    const t = setTimeout(() => c.abort(), ms)
    t.unref?.()
    return c.signal
  })()
}

class LocalRadarProvider {
  constructor(cfg = {}) {
    this.id = cfg.id || 'mayara-weather-radar'
    this.name = cfg.name || 'Own-ship radar (Mayara)'
    this.attribution = 'Own-ship radar via Mayara'
    this.bounds = null // moves with the vessel
    this.baseUrl = String(cfg.baseUrl || 'http://127.0.0.1:3000/plugins/signalk-mayara-weather-radar').replace(/\/+$/, '')
    // read-only Signal K token for a secured server; sent as a header, never in a URL
    const token = String(cfg.accessToken || '').trim()
    this.authHeader = token ? (/^bearer /i.test(token) ? token : `Bearer ${token}`) : null
    this.timeoutMs = Number(cfg.requestTimeoutMs) || 10000
  }

  products() { return LOCAL_RADAR_PRODUCTS }

  headers(accept) {
    return this.authHeader ? { accept, authorization: this.authHeader } : { accept }
  }

  check(product) {
    if (product !== PRODUCT) throw new Error(`Unsupported local radar product ${product}`)
  }

  async getJson(path) {
    const r = await fetch(`${this.baseUrl}${path}`, { headers: this.headers('application/json'), signal: timeoutSignal(this.timeoutMs) })
    if (!r.ok) throw new Error(`Local radar ${path} HTTP ${r.status}`)
    const ct = r.headers.get('content-type') || ''
    if (!ct.includes('json')) throw new Error(`Local radar ${path} returned ${ct}`)
    return r.json()
  }

  async latest(product) {
    this.check(product)
    const d = await this.getJson(`/products/${UPSTREAM_PRODUCT}/latest`)
    const epochMs = Number(d?.observedAt)
    if (!Number.isSafeInteger(epochMs) || epochMs <= 0) throw new Error('Local radar latest frame has no valid time')
    if (epochMs > Date.now() + 2 * 60 * 1000) throw new Error('Local radar latest frame is in the future')
    return {
      product,
      time: new Date(epochMs).toISOString(),
      epochMs,
      period: LOCAL_RADAR_PRODUCTS.ECHO.period,
      source: this.id,
      generatedAt: new Date(epochMs).toISOString(),
      forecastAvailable: false
    }
  }

  async timeline(product, options = {}) {
    this.check(product)
    const d = await this.getJson(`/products/${UPSTREAM_PRODUCT}/times`)
    const times = (Array.isArray(d?.times) ? d.times : []).map(Number).filter(Number.isSafeInteger).sort((a, b) => a - b)
    if (!times.length) return []
    const minutes = Math.max(5, Math.min(24 * 60, Number(options.minutes) || 180))
    const lower = times[times.length - 1] - minutes * 60000
    return times.filter(t => t >= lower).map(t => new Date(t).toISOString())
  }

  async tile(product, tileRequest, time) {
    this.check(product)
    const { z, x, y } = tileRequest || {}
    if (![z, x, y].every(Number.isInteger)) throw new Error('Local radar requires XYZ tile coordinates')
    const meta = LOCAL_RADAR_PRODUCTS.ECHO
    if (z < meta.minZoom || z > meta.maxZoom) throw new Error(`Local radar zoom ${z} outside supported range ${meta.minZoom}-${meta.maxZoom}`)
    // an explicit time must be served exactly or fail; the plugin never substitutes another frame
    const epochMs = time ? (typeof time === 'number' ? time : Date.parse(time)) : (await this.latest(product)).epochMs
    if (!Number.isFinite(epochMs)) throw new Error(`Local radar bad time ${time}`)
    const r = await fetch(`${this.baseUrl}/tiles/${UPSTREAM_PRODUCT}/${Math.round(epochMs)}/${z}/${x}/${y}.png`, {
      headers: this.headers('image/png'),
      signal: timeoutSignal(this.timeoutMs)
    })
    if (!r.ok) throw new Error(`Local radar tile HTTP ${r.status}`)
    const ct = r.headers.get('content-type') || ''
    if (!ct.includes('image/png')) throw new Error(`Local radar tile returned ${ct}`)
    return Buffer.from(await r.arrayBuffer())
  }

  // The plugin defines storm cells itself (connected areas of strong, unmasked echo), so the
  // "raw" product is its own GeoJSON, not a rendered picture.
  async downloadRaw(product, epochMs) {
    this.check(product)
    const t = Math.round(Number(epochMs))
    if (!Number.isSafeInteger(t)) throw new Error(`Local radar bad time ${epochMs}`)
    const r = await fetch(`${this.baseUrl}/products/${UPSTREAM_PRODUCT}/cells/${t}`, {
      headers: this.headers('application/geo+json, application/json'),
      signal: timeoutSignal(this.timeoutMs)
    })
    if (!r.ok) throw new Error(`Local radar cells HTTP ${r.status}`)
    const ct = r.headers.get('content-type') || ''
    if (!ct.includes('json')) throw new Error(`Local radar cells returned ${ct}`)
    return { buffer: Buffer.from(await r.arrayBuffer()), key: `echo-cells-${t}.geojson`, contentType: ct }
  }

  rawExtension() { return '.geojson' }

  async cellsFromRaw(product, buffer) {
    this.check(product)
    const d = JSON.parse(Buffer.from(buffer).toString('utf8'))
    if (d?.type !== 'FeatureCollection' || !Array.isArray(d.features)) throw new Error('Local radar cells are not a FeatureCollection')
    return d.features.filter(f => f?.type === 'Feature' && f.geometry?.type === 'Polygon' && Array.isArray(f.geometry.coordinates?.[0]) && f.geometry.coordinates[0].length >= 4)
  }
}

module.exports = { LocalRadarProvider, LOCAL_RADAR_PRODUCTS }
