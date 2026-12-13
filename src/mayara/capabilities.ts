import { parseLegend, type PixelMap } from './legend'
import type { RadarGeometry } from './decoder'

export interface Capabilities extends RadarGeometry {
  /** Maximum range the radar supports, metres. */
  maxRangeM: number
  hasDoppler: boolean
  legend: PixelMap
}

export interface RadarSummary {
  id: string
  name: string
  brand: string
  model?: string
  /** The scanner's address; the two ranges of a dual-range radar share it. */
  address?: string
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function intInRange(v: unknown, min: number, max: number): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : undefined
}

/** Validates a GET /radars/{id}/capabilities response. Throws an Error naming what is wrong. */
export function parseCapabilities(raw: unknown): Capabilities {
  if (!isRecord(raw)) throw new Error('capabilities response is not an object')

  const spokesPerRevolution = intInRange(raw.spokesPerRevolution, 8, 16384)
  if (spokesPerRevolution === undefined) throw new Error('capabilities: invalid spokesPerRevolution')
  const maxSpokeLength = intInRange(raw.maxSpokeLength, 1, 8192)
  if (maxSpokeLength === undefined) throw new Error('capabilities: invalid maxSpokeLength')
  const maxRangeM = typeof raw.maxRange === 'number' && raw.maxRange > 0 ? raw.maxRange : undefined
  if (maxRangeM === undefined) throw new Error('capabilities: invalid maxRange')

  const legend = parseLegend(raw.legend)
  if (!legend) throw new Error('capabilities: missing or unusable legend')

  return {
    spokesPerRevolution,
    maxSpokeLength,
    maxRangeM,
    hasDoppler: raw.hasDoppler === true && legend.hasDoppler,
    legend
  }
}

/** Reads the radar list of a GET /radars response. Entries that do not look right are skipped. */
export function parseRadarList(raw: unknown): RadarSummary[] {
  if (!isRecord(raw) || !isRecord(raw.radars)) throw new Error('radar list response has no radars object')
  const out: RadarSummary[] = []
  for (const [id, info] of Object.entries(raw.radars)) {
    if (!isRecord(info)) continue
    const summary: RadarSummary = {
      id,
      name: typeof info.name === 'string' ? info.name : id,
      brand: typeof info.brand === 'string' ? info.brand : 'unknown'
    }
    if (typeof info.model === 'string') summary.model = info.model
    if (typeof info.radarIpAddress === 'string') summary.address = info.radarIpAddress
    out.push(summary)
  }
  return out
}

/** Which range of a dual-range radar to use: the first (A), the second (B) or both. */
export type DualRangeChoice = 'A' | 'B' | 'both'

/**
 * Chooses the radars to read, main one first.
 *
 * A configured radar id picks exactly that radar. Otherwise the only radar found is used.
 * Mayara lists a dual-range radar (Navico HALO) as two radars, ids ending in A and B, with
 * the same scanner address; then `dualRange` decides: A, B, or both with B as the main one
 * (the one the weather mode switch controls).
 */
export function chooseRadars(radars: RadarSummary[], configuredId: string, dualRange: DualRangeChoice = 'B'): RadarSummary[] {
  if (configuredId) {
    const found = radars.find((r) => r.id === configuredId)
    if (!found) throw new Error(`radar "${configuredId}" not found (available: ${radars.map((r) => r.id).join(', ') || 'none'})`)
    return [found]
  }
  if (radars.length === 0) throw new Error('no radar found on mayara-server')
  if (radars.length === 1) return [radars[0] as RadarSummary]
  const address = radars[0]?.address
  if (radars.length === 2 && address && radars.every((r) => r.address === address)) {
    const [a, b] = [...radars].sort((x, y) => x.id.localeCompare(y.id)) as [RadarSummary, RadarSummary]
    if (dualRange === 'A') return [a]
    if (dualRange === 'B') return [b]
    return [b, a]
  }
  throw new Error(`several radars found (${radars.map((r) => r.id).join(', ')}); set the radar id in the plugin config`)
}

/** The main radar to read; see chooseRadars. */
export function chooseRadar(radars: RadarSummary[], configuredId: string, dualRange: DualRangeChoice = 'B'): RadarSummary {
  return chooseRadars(radars, configuredId, dualRange)[0] as RadarSummary
}
