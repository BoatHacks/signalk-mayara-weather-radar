import type { GridSpec } from '../grid/world-grid'
import type { MercatorLine } from './chart-source'

/**
 * Turns coastline lines into a land/sea raster for a grid window.
 *
 * Cells a coastline passes through are land (shore echo). The rest of the window splits into
 * areas separated by coastline. OpenStreetMap coastlines run with land on the left, so every
 * segment votes "land" for the cell just left of it and "sea" for the cell just right of it,
 * and each area takes the majority. Majority voting tolerates the odd reversed segment. An
 * area with no votes, or a tie, counts as sea (never masked): wrongly hiding weather is the
 * worse error. A window with no coastline at all is all sea.
 *
 * Returns 1 for land, 0 otherwise, row 0 at the southern edge.
 */
export function computeLandMask(spec: GridSpec, lines: MercatorLine[]): Uint8Array {
  const { size, cellM, originI, originJ } = spec
  const n = size * size
  const barrier = new Uint8Array(n)
  const landSeeds: number[] = []
  const seaSeeds: number[] = []

  const cellAt = (x: number, y: number): number => {
    const c = Math.floor(x / cellM) - originI
    const r = Math.floor(y / cellM) - originJ
    return c >= 0 && r >= 0 && c < size && r < size ? r * size + c : -1
  }

  const step = cellM / 2
  for (const line of lines) {
    for (let i = 0; i + 3 < line.length; i += 2) {
      const x0 = line[i] as number
      const y0 = line[i + 1] as number
      const x1 = line[i + 2] as number
      const y1 = line[i + 3] as number
      const len = Math.hypot(x1 - x0, y1 - y0)
      if (len === 0) continue
      const ux = (x1 - x0) / len
      const uy = (y1 - y0) / len
      // left of the direction of travel, with y north
      const lx = -uy * cellM
      const ly = ux * cellM
      const steps = Math.max(1, Math.ceil(len / step))
      for (let k = 0; k <= steps; k++) {
        const x = x0 + ((x1 - x0) * k) / steps
        const y = y0 + ((y1 - y0) * k) / steps
        const c = cellAt(x, y)
        if (c >= 0) barrier[c] = 1
        if (k < steps) {
          const mx = x + (ux * step) / 2
          const my = y + (uy * step) / 2
          const l = cellAt(mx + lx, my + ly)
          const s = cellAt(mx - lx, my - ly)
          if (l >= 0) landSeeds.push(l)
          if (s >= 0) seaSeeds.push(s)
        }
      }
    }
  }

  const land = new Uint8Array(n)
  let anyBarrier = false
  for (let i = 0; i < n; i++) {
    if (barrier[i]) {
      land[i] = 1
      anyBarrier = true
    }
  }
  if (!anyBarrier) return land

  // label areas between coastlines (4-neighbour, so a diagonal coastline still separates)
  const label = new Int32Array(n).fill(-1)
  const stack = new Int32Array(n)
  let areas = 0
  for (let start = 0; start < n; start++) {
    if (barrier[start] || label[start] !== -1) continue
    let top = 0
    stack[top++] = start
    label[start] = areas
    while (top > 0) {
      const idx = stack[--top] as number
      const r = Math.floor(idx / size)
      const c = idx - r * size
      const next = [c > 0 ? idx - 1 : -1, c < size - 1 ? idx + 1 : -1, r > 0 ? idx - size : -1, r < size - 1 ? idx + size : -1]
      for (const j of next) {
        if (j < 0 || barrier[j] || label[j] !== -1) continue
        label[j] = areas
        stack[top++] = j
      }
    }
    areas++
  }

  const votes = new Int32Array(areas)
  for (const s of landSeeds) if (!barrier[s]) votes[label[s] as number] = (votes[label[s] as number] as number) + 1
  for (const s of seaSeeds) if (!barrier[s]) votes[label[s] as number] = (votes[label[s] as number] as number) - 1
  for (let i = 0; i < n; i++) {
    const a = label[i] as number
    if (a >= 0 && (votes[a] as number) > 0) land[i] = 1
  }
  return land
}
