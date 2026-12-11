/**
 * Mayara sends one byte per sample. The radar's legend (from /capabilities) says what each
 * byte value means. This module turns the legend into three 256 entry lookup tables so the
 * hot path is a plain array read. No bit depth or colour table is hard coded: the legend
 * is authoritative (SPEC 13.1).
 */

export const MOTION_NONE = 0
export const MOTION_APPROACHING = 1
export const MOTION_RECEDING = 2

export interface PixelMap {
  /** Echo strength per byte value, 0 (none) to 255 (strongest). */
  intensity: Uint8Array
  /** MOTION_* per byte value. Non zero only for Doppler coloured pixels. */
  motion: Uint8Array
  /** 1 where the byte is not echo data at all (history trails, target borders, unknown). */
  ignore: Uint8Array
  /** True when the legend defines Doppler pixels. */
  hasDoppler: boolean
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function asIndex(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 256 ? v : undefined
}

/**
 * Builds the lookup tables from the `legend` object of a capabilities response.
 * Returns undefined when the legend is missing or cannot be used, so the caller can report
 * a clear error instead of guessing.
 */
export function parseLegend(raw: unknown): PixelMap | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.pixels) || raw.pixels.length === 0) return undefined
  const pixels = raw.pixels.slice(0, 256)

  let maxNormal = 0
  pixels.forEach((p, i) => {
    if (isRecord(p) && p.type === 'normal' && i > maxNormal) maxNormal = i
  })
  if (maxNormal === 0) return undefined

  const mediumIdx = asIndex(raw.mediumReturn)
  const mediumNormal = Math.min(mediumIdx ?? Math.ceil(maxNormal / 2), maxNormal)
  const scale = (i: number): number => Math.max(1, Math.round((i / maxNormal) * 255))

  const intensity = new Uint8Array(256)
  const motion = new Uint8Array(256)
  const ignore = new Uint8Array(256).fill(1)
  let hasDoppler = false

  pixels.forEach((p, i) => {
    const type = isRecord(p) ? p.type : undefined
    if (type === 'normal') {
      ignore[i] = 0
      intensity[i] = i === 0 ? 0 : scale(i)
    } else if (type === 'dopplerApproaching' || type === 'dopplerReceding') {
      hasDoppler = true
      ignore[i] = 0
      intensity[i] = scale(mediumNormal)
      motion[i] = type === 'dopplerApproaching' ? MOTION_APPROACHING : MOTION_RECEDING
    }
    // history, targetBorder and anything unknown stay ignored with zero intensity
  })

  return { intensity, motion, ignore, hasDoppler }
}
