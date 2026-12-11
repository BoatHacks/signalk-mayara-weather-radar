import type { FrameStore } from '../frames/frame-store'
import {
  MAX_ZOOM,
  MIN_ZOOM,
  PRODUCT_ATTRIBUTION,
  PRODUCT_DESCRIPTION,
  PRODUCT_ID,
  PRODUCT_TITLE,
  PROVIDER_ID,
  TILE_SIZE
} from '../product'
import { PALETTE_BANDS } from '../render/palette'
import { validTile } from '../render/tile-math'
import type { TileService } from '../render/tile-service'
import type { TileFormat } from '../render/tile-renderer'

export interface ApiResponse {
  status: number
  type: string
  body: Buffer | string
  /** Seconds the response may be cached. 0 means never. */
  maxAge?: number
}

export interface ApiContext {
  store: FrameStore
  tiles: TileService
  /** Storm cells of the frame observed at exactly this time, or undefined. */
  cells: (observedAt: number) => unknown
  /** Free form status object, produced by the plugin. */
  status: () => unknown
}

const json = (status: number, value: unknown, maxAge = 0): ApiResponse => ({
  status,
  type: 'application/json; charset=utf-8',
  body: JSON.stringify(value),
  maxAge
})

const notFound = (): ApiResponse => json(404, { error: 'not found' })

/**
 * Read-only API (ARCHITECTURE 2.7). Paths are relative to the mount point:
 *   GET /status
 *   GET /products
 *   GET /products/echo/latest
 *   GET /products/echo/times
 *   GET /products/echo/cells/{observedAtMs}   (GeoJSON FeatureCollection)
 *   GET /tiles/echo/{observedAtMs}/{z}/{x}/{y}.png[?format=data]
 * Unknown paths and anything else are 404. Pure function of the context, so it works for
 * both the loopback listener and the Signal K router.
 */
export function handleApi(ctx: ApiContext, pathname: string, query: URLSearchParams): ApiResponse {
  const parts = pathname.split('/').filter((p) => p.length > 0)

  if (parts.length === 1 && parts[0] === 'status') return json(200, ctx.status())

  if (parts[0] === 'products') {
    if (parts.length === 1) return json(200, { provider: PROVIDER_ID, products: [productInfo()] })
    if (parts[1] !== PRODUCT_ID) return notFound()
    if (parts.length === 3 && parts[2] === 'latest') {
      const f = ctx.store.latest()
      return f ? json(200, frameInfo(f.observedAt, ctx)) : json(404, { error: 'no data yet' })
    }
    if (parts.length === 3 && parts[2] === 'times') return json(200, { times: ctx.store.times() })
    if (parts.length === 4 && parts[2] === 'cells') {
      const t = /^\d+$/.test(parts[3] as string) ? Number(parts[3]) : NaN
      if (!Number.isSafeInteger(t)) return json(400, { error: 'bad time' })
      const cells = ctx.cells(t)
      return cells ? { ...json(200, cells), type: 'application/geo+json; charset=utf-8', maxAge: 300 } : json(404, { error: 'no frame at that time' })
    }
    return notFound()
  }

  if (parts[0] === 'tiles' && parts.length === 6 && parts[1] === PRODUCT_ID) {
    const m = /^(\d+)\.png$/.exec(parts[5] as string)
    const nums = [parts[2], parts[3], parts[4], m?.[1]].map((s) => (s !== undefined && /^\d+$/.test(s) ? Number(s) : NaN))
    const [t, z, x, y] = nums as [number, number, number, number]
    if (!m || !Number.isSafeInteger(t) || !validTile(z, x, y)) return json(400, { error: 'bad tile address' })
    if (z < MIN_ZOOM || z > MAX_ZOOM) return json(404, { error: 'zoom out of range' })
    const fmt = query.get('format')
    if (fmt !== null && fmt !== 'data' && fmt !== 'rgba') return json(400, { error: 'bad format' })
    const png = ctx.tiles.tile(t, z, x, y, (fmt ?? 'rgba') as TileFormat)
    if (!png) return json(404, { error: 'no frame at that time' })
    // a frame never changes, so its tiles can be cached for as long as the frame exists
    return { status: 200, type: 'image/png', body: png, maxAge: 300 }
  }

  return notFound()
}

function productInfo() {
  return {
    id: PRODUCT_ID,
    title: PRODUCT_TITLE,
    description: PRODUCT_DESCRIPTION,
    attribution: PRODUCT_ATTRIBUTION,
    tileSize: TILE_SIZE,
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    calibrated: false,
    cells: true,
    formats: {
      rgba: 'palette picture; masked cells transparent',
      data: 'R intensity 0..255, G quality flags, B Doppler class, A 255 where observed'
    },
    palette: PALETTE_BANDS.map((b) => ({ min: b.min, rgba: b.rgba, label: b.label }))
  }
}

function frameInfo(observedAt: number, ctx: ApiContext) {
  const f = ctx.store.at(observedAt)
  if (!f) return {}
  return {
    observedAt,
    observedAtIso: new Date(observedAt).toISOString(),
    vessel: f.vessel,
    rangeM: f.rangeM,
    cellM: f.spec.cellM,
    masks: f.masks ?? null,
    tilePath: `tiles/${PRODUCT_ID}/${observedAt}/{z}/{x}/{y}.png`,
    cellsPath: `products/${PRODUCT_ID}/cells/${observedAt}`
  }
}
