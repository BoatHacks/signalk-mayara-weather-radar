/** An ARPA target position relative to own ship, as needed to mask it out of the weather picture. */
export interface TargetPoint {
  /** True bearing from own ship, radians. */
  bearingRad: number
  /** Distance from own ship, metres. */
  distanceM: number
  status: string
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/**
 * Reads a GET /radars/{id}/targets response. Entries without a usable bearing and distance
 * are skipped. Never throws.
 */
export function parseTargets(raw: unknown): TargetPoint[] {
  if (!isRecord(raw) || !Array.isArray(raw.targets)) return []
  const out: TargetPoint[] = []
  for (const t of raw.targets) {
    if (!isRecord(t) || !isRecord(t.position)) continue
    const { bearing, distance } = t.position
    if (typeof bearing !== 'number' || !Number.isFinite(bearing)) continue
    if (typeof distance !== 'number' || !Number.isFinite(distance) || distance < 0) continue
    out.push({
      bearingRad: bearing,
      distanceM: distance,
      status: typeof t.status === 'string' ? t.status : 'unknown'
    })
  }
  return out
}
