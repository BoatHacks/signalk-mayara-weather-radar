import { toMercator, mercatorCellSize } from '../../src/geo/projection'
import type { EchoFrame } from '../../src/grid/frame'
import { Q_OBSERVED } from '../../src/grid/quality'

export interface TestFrame extends EchoFrame {
  /** Column and row of the cell containing the vessel. */
  vesselCol: number
  vesselRow: number
}

/**
 * A frame centred on the vessel, with every cell observed and no echo. Tests then paint
 * echoes with `set`. Row 0 is the southern edge, like real frames.
 */
export function blankFrame(opts: { lat?: number; lon?: number; size?: number; cellGroundM?: number; rangeM?: number } = {}): TestFrame {
  const lat = opts.lat ?? 0
  const lon = opts.lon ?? 0
  const size = opts.size ?? 128
  const cellM = mercatorCellSize(opts.cellGroundM ?? 100, lat)
  const v = toMercator(lat, lon)
  const originI = Math.floor(v.x / cellM) - size / 2
  const originJ = Math.floor(v.y / cellM) - size / 2
  const frame: TestFrame = {
    observedAt: 0,
    spec: { cellM, originI, originJ, size, anchorLat: lat },
    intensity: new Uint8Array(size * size),
    motion: new Uint8Array(size * size),
    quality: new Uint8Array(size * size).fill(Q_OBSERVED),
    vessel: { lat, lon },
    rangeM: opts.rangeM ?? (size / 2) * (opts.cellGroundM ?? 100),
    spokes: 2048,
    vesselCol: Math.floor(v.x / cellM) - originI,
    vesselRow: Math.floor(v.y / cellM) - originJ
  }
  return frame
}

export const idx = (f: EchoFrame, col: number, row: number): number => row * f.spec.size + col

export function setCell(f: EchoFrame, col: number, row: number, intensity: number, motion = 0): void {
  f.intensity[idx(f, col, row)] = intensity
  f.motion[idx(f, col, row)] = motion
}

export function flagsAt(f: EchoFrame, col: number, row: number): number {
  return f.quality[idx(f, col, row)] as number
}

/** Number of cells having any of `flag`. */
export function countFlag(f: EchoFrame, flag: number): number {
  let n = 0
  for (const q of f.quality) if ((q & flag) !== 0) n++
  return n
}
