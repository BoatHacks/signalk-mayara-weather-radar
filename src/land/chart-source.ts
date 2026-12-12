import { gunzipSync } from 'node:zlib'
import { tileBounds } from '../render/tile-math'
import { decodeLines } from './mvt'
import type { SignalKAccess } from './signalk-access'

export interface ChartInfo {
  id: string
  tileUrlTemplate: string
  minzoom: number
  maxzoom: number
}

export type ChartLookup =
  | { kind: 'ok'; chart: ChartInfo }
  | { kind: 'missing' } // chart (or the plugin serving it) is not installed
  | { kind: 'auth' } // the server wants a token; an access request is pending
  | { kind: 'invalid'; reason: string }
  | { kind: 'error'; reason: string }

/** A coastline line in mercator metres, flat [x0, y0, x1, y1, ...], y pointing north. */
export type MercatorLine = number[]

const COASTLINE_LAYER = 'coastline'

/**
 * Coastline lines from a Signal K vector chart resource, as used by signalk-distance-to-shore
 * (default chart `world-display-z0-z11-runtime-z12`, layer `coastline`, precise at zoom 12).
 */
export class ChartTileSource {
  private chart: ChartInfo | undefined
  private readonly cache = new Map<string, MercatorLine[]>()

  constructor(
    private readonly access: SignalKAccess,
    private readonly chartId: string,
    private readonly cacheLimit = 600
  ) {}

  async lookup(): Promise<ChartLookup> {
    let res: Response
    try {
      res = await this.access.get(`/signalk/v2/api/resources/charts/${encodeURIComponent(this.chartId)}`, 'application/json')
    } catch (e) {
      return { kind: 'error', reason: e instanceof Error ? e.message : String(e) }
    }
    if (res.status === 404) return { kind: 'missing' }
    if (res.status === 401 || res.status === 403) return { kind: 'auth' }
    if (!res.ok) return { kind: 'error', reason: `chart resource answered HTTP ${res.status}` }
    let r: Record<string, unknown>
    try {
      r = (await res.json()) as Record<string, unknown>
    } catch {
      return { kind: 'invalid', reason: 'chart resource is not JSON' }
    }
    if (String(r.format ?? '').toLowerCase() !== 'pbf') return { kind: 'invalid', reason: `chart is not a vector chart (format ${String(r.format)})` }
    const layers = (Array.isArray(r.layers) ? r.layers : Array.isArray(r.chartLayers) ? r.chartLayers : []).map((l) =>
      typeof l === 'string' ? l : typeof l === 'object' && l !== null ? String((l as { id?: unknown; name?: unknown }).id ?? (l as { name?: unknown }).name) : ''
    )
    if (!layers.includes(COASTLINE_LAYER)) return { kind: 'invalid', reason: 'chart has no coastline layer' }
    const template = typeof r.url === 'string' ? r.url : typeof r.tilemapUrl === 'string' ? r.tilemapUrl : ''
    if (!template.includes('{z}')) return { kind: 'invalid', reason: 'chart has no tile URL' }
    const minzoom = Number(r.minzoom)
    const maxzoom = Number(r.maxzoom)
    if (!Number.isFinite(minzoom) || !Number.isFinite(maxzoom)) return { kind: 'invalid', reason: 'chart has no zoom range' }
    this.chart = { id: this.chartId, tileUrlTemplate: template, minzoom, maxzoom }
    return { kind: 'ok', chart: this.chart }
  }

  /** Coastline of one XYZ tile in mercator metres. Empty for tiles without coastline. */
  async tile(z: number, x: number, y: number): Promise<MercatorLine[]> {
    const chart = this.chart
    if (!chart) throw new Error('chart not looked up')
    const key = `${z}/${x}/${y}`
    const hit = this.cache.get(key)
    if (hit) return hit
    const url = chart.tileUrlTemplate.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y))
    const res = await this.access.get(url, 'application/x-protobuf, application/vnd.mapbox-vector-tile, */*')
    let lines: MercatorLine[] = []
    if (res.status === 404 || res.status === 204) {
      lines = []
    } else if (!res.ok) {
      throw new Error(`chart tile ${key} answered HTTP ${res.status}`)
    } else {
      const raw = Buffer.from(await res.arrayBuffer())
      const data = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw
      const decoded = decodeLines(data, COASTLINE_LAYER)
      const b = tileBounds(z, x, y)
      const sx = (b.maxX - b.minX) / decoded.extent
      const sy = (b.maxY - b.minY) / decoded.extent
      lines = decoded.lines.map((l) => {
        const m = new Array<number>(l.length)
        for (let i = 0; i < l.length; i += 2) {
          m[i] = b.minX + (l[i] as number) * sx
          m[i + 1] = b.maxY - (l[i + 1] as number) * sy
        }
        return m
      })
    }
    this.cache.set(key, lines)
    while (this.cache.size > this.cacheLimit) this.cache.delete(this.cache.keys().next().value as string)
    return lines
  }
}
