import { fromMercator, mercatorPerGround, toMercator } from '../geo/projection'
import type { EchoFrame } from '../grid/frame'
import { Q_CLUTTER_MASKED, Q_LAND, Q_OBSERVED, Q_SHADOWED, Q_STATIONARY, Q_TARGET_MASKED } from '../grid/quality'
import { MOTION_APPROACHING, MOTION_RECEDING } from '../mayara/legend'

export interface CellOptions {
  /** Relative echo at or above this belongs to a cell. */
  minIntensity: number
  /** Smaller components are dropped, square kilometres of ground. */
  minAreaKm2: number
  /** At most this many cells per frame, largest first. */
  maxCells?: number
}

export interface CellProperties {
  /** Index of the cell in this frame. Not a track id: tracking is Storm Intelligence's job. */
  id: string
  observedAt: string
  areaKm2: number
  /** Strongest and mean relative echo, 0..255. Not dBZ. */
  echoMax: number
  echoMean: number
  /** Share of the cell's cells with Doppler approaching or receding colour. */
  dopplerApproaching: number
  dopplerReceding: number
  /** True when the cell reaches the edge of radar range or shadow: its real extent may be larger. */
  truncated: boolean
  /** How the polygon was made. */
  outline: 'convex-hull'
}

export interface CellFeature {
  type: 'Feature'
  id: string
  properties: CellProperties
  geometry: { type: 'Polygon'; coordinates: [number, number][][] }
}

export interface CellCollection {
  type: 'FeatureCollection'
  observedAt: string
  units: 'relative echo intensity (uncalibrated)'
  features: CellFeature[]
}

const NOT_WEATHER = Q_CLUTTER_MASKED | Q_TARGET_MASKED | Q_STATIONARY | Q_LAND

/**
 * Finds storm cells: connected areas (8-neighbour) of observed weather echo at or above a
 * threshold, ignoring sea clutter, ARPA targets and stationary echo. Each cell becomes a
 * GeoJSON polygon (convex hull of its grid cells, so slightly larger than the echo, which
 * errs on the safe side for distance and path checks).
 */
export function extractCells(frame: EchoFrame, opts: CellOptions): CellCollection {
  const { size, cellM, originI, originJ } = frame.spec
  const groundCell = cellM / mercatorPerGround(frame.spec.anchorLat)
  const cellAreaKm2 = (groundCell * groundCell) / 1e6
  const minCells = Math.max(1, Math.ceil(opts.minAreaKm2 / cellAreaKm2))
  const observedAt = new Date(frame.observedAt).toISOString()

  const { intensity, quality, motion } = frame
  const isEcho = (idx: number): boolean => {
    const q = quality[idx] as number
    return (q & Q_OBSERVED) !== 0 && (q & NOT_WEATHER) === 0 && (intensity[idx] as number) >= opts.minIntensity
  }

  // range limit in grid cells from the vessel, to flag cells that touch the edge of coverage
  const v = toMercator(frame.vessel.lat, frame.vessel.lon)
  const vCol = v.x / cellM - originI
  const vRow = v.y / cellM - originJ
  const edgeCells = (frame.rangeM * mercatorPerGround(frame.spec.anchorLat)) / cellM - 1.5

  const label = new Int32Array(size * size)
  const stack = new Int32Array(size * size)
  type Comp = { cells: number[]; max: number; sum: number; appr: number; rec: number; truncated: boolean }
  const comps: Comp[] = []

  for (let start = 0; start < size * size; start++) {
    if (label[start] !== 0 || !isEcho(start)) continue
    const id = comps.length + 1
    const comp: Comp = { cells: [], max: 0, sum: 0, appr: 0, rec: 0, truncated: false }
    let top = 0
    stack[top++] = start
    label[start] = id
    while (top > 0) {
      const idx = stack[--top] as number
      comp.cells.push(idx)
      const v = intensity[idx] as number
      comp.sum += v
      if (v > comp.max) comp.max = v
      const m = motion[idx] as number
      if (m === MOTION_APPROACHING) comp.appr++
      else if (m === MOTION_RECEDING) comp.rec++
      const row = Math.floor(idx / size)
      const col = idx - row * size
      if (!comp.truncated && Math.hypot(col + 0.5 - vCol, row + 0.5 - vRow) >= edgeCells) comp.truncated = true
      for (let dr = -1; dr <= 1; dr++) {
        const r = row + dr
        if (r < 0 || r >= size) {
          comp.truncated = true
          continue
        }
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue
          const c = col + dc
          if (c < 0 || c >= size) {
            comp.truncated = true
            continue
          }
          const n = r * size + c
          if (label[n] !== 0) continue
          if (isEcho(n)) {
            label[n] = id
            stack[top++] = n
          } else if (!comp.truncated) {
            const q = quality[n] as number
            if ((q & Q_OBSERVED) === 0 || (q & Q_SHADOWED) !== 0) comp.truncated = true
          }
        }
      }
    }
    comps.push(comp)
  }

  const kept = comps
    .filter((c) => c.cells.length >= minCells)
    .sort((a, b) => b.cells.length - a.cells.length)
    .slice(0, opts.maxCells ?? 200)

  const features: CellFeature[] = kept.map((c, k) => {
    const n = c.cells.length
    const id = `c${k + 1}`
    return {
      type: 'Feature',
      id,
      properties: {
        id,
        observedAt,
        areaKm2: round(n * cellAreaKm2, 2),
        echoMax: c.max,
        echoMean: Math.round(c.sum / n),
        dopplerApproaching: round(c.appr / n, 3),
        dopplerReceding: round(c.rec / n, 3),
        truncated: c.truncated,
        outline: 'convex-hull'
      },
      geometry: { type: 'Polygon', coordinates: [hullRing(c.cells, size, cellM, originI, originJ)] }
    }
  })

  return { type: 'FeatureCollection', observedAt, units: 'relative echo intensity (uncalibrated)', features }
}

const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d

/**
 * Convex hull (monotone chain) of the corners of the given grid cells, as a closed,
 * counter-clockwise lon/lat ring (RFC 7946 exterior ring order).
 */
function hullRing(cells: number[], size: number, cellM: number, originI: number, originJ: number): [number, number][] {
  // only the leftmost and rightmost cell of each row can be on the hull
  const rows = new Map<number, [number, number]>()
  for (const idx of cells) {
    const row = Math.floor(idx / size)
    const col = idx - row * size
    const r = rows.get(row)
    if (!r) rows.set(row, [col, col])
    else {
      if (col < r[0]) r[0] = col
      if (col > r[1]) r[1] = col
    }
  }
  const pts: [number, number][] = []
  for (const [row, [c0, c1]] of rows) {
    pts.push([c0, row], [c0, row + 1], [c1 + 1, row], [c1 + 1, row + 1])
  }
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lower: [number, number][] = []
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2] as [number, number], lower[lower.length - 1] as [number, number], p) <= 0) lower.pop()
    lower.push(p)
  }
  const upper: [number, number][] = []
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i] as [number, number]
    while (upper.length >= 2 && cross(upper[upper.length - 2] as [number, number], upper[upper.length - 1] as [number, number], p) <= 0) upper.pop()
    upper.push(p)
  }
  const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)]
  // grid columns grow east and rows grow north, so this is counter-clockwise on the map too
  const ring = hull.map(([c, r]) => {
    const g = fromMercator((originI + c) * cellM, (originJ + r) * cellM)
    return [round(g.lon, 6), round(g.lat, 6)] as [number, number]
  })
  ring.push(ring[0] as [number, number])
  return ring
}
