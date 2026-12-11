/**
 * Short history of timestamped values (position or heading) so a spoke can be placed with
 * the value that was true when it was measured. Used only when Mayara does not stamp the
 * spoke itself.
 */

export type Lerp<T> = (a: T, b: T, t: number) => T

interface Entry<T> {
  timeMs: number
  value: T
}

export class FixTracker<T> {
  private entries: Entry<T>[] = []

  constructor(
    private readonly lerp: Lerp<T>,
    private readonly keepMs = 60_000
  ) {}

  push(timeMs: number, value: T): void {
    const last = this.entries[this.entries.length - 1]
    if (last && timeMs < last.timeMs) {
      // out of order: insert in place
      let i = this.entries.length
      while (i > 0 && (this.entries[i - 1] as Entry<T>).timeMs > timeMs) i--
      this.entries.splice(i, 0, { timeMs, value })
    } else {
      this.entries.push({ timeMs, value })
    }
    const cutoff = (this.entries[this.entries.length - 1] as Entry<T>).timeMs - this.keepMs
    while (this.entries.length > 2 && (this.entries[0] as Entry<T>).timeMs < cutoff) this.entries.shift()
  }

  latestTimeMs(): number | undefined {
    return this.entries[this.entries.length - 1]?.timeMs
  }

  /**
   * Value at `timeMs`: interpolated between neighbours that are close together, otherwise the
   * nearest fix if it is no more than maxAgeMs away, otherwise undefined.
   */
  at(timeMs: number, maxAgeMs: number): T | undefined {
    if (this.entries.length === 0) return undefined
    let before: Entry<T> | undefined
    let after: Entry<T> | undefined
    for (const e of this.entries) {
      if (e.timeMs <= timeMs) before = e
      else {
        after = e
        break
      }
    }
    if (before && after && after.timeMs - before.timeMs <= 2 * maxAgeMs) {
      const span = after.timeMs - before.timeMs
      return span === 0 ? before.value : this.lerp(before.value, after.value, (timeMs - before.timeMs) / span)
    }
    if (before && timeMs - before.timeMs <= maxAgeMs) return before.value
    if (after && after.timeMs - timeMs <= maxAgeMs) return after.value
    return undefined
  }
}

export const lerpNumber: Lerp<number> = (a, b, t) => a + (b - a) * t

/** Interpolates compass angles in degrees along the short way round. */
export const lerpAngleDeg: Lerp<number> = (a, b, t) => {
  const diff = ((((b - a) % 360) + 540) % 360) - 180
  return (((a + diff * t) % 360) + 360) % 360
}

export interface Position {
  lat: number
  lon: number
}

export const lerpPosition: Lerp<Position> = (a, b, t) => ({
  lat: a.lat + (b.lat - a.lat) * t,
  lon: a.lon + (((((b.lon - a.lon) % 360) + 540) % 360) - 180) * t
})
