import type { EchoFrame } from '../grid/frame'

/**
 * Finished frames in memory, newest last, kept for `keepMs` of observation time
 * (ARCHITECTURE 2.6). Frames are immutable once added: tiles for a given time never change.
 */
export class FrameStore {
  private frames: EchoFrame[] = []

  constructor(
    private readonly keepMs: number,
    private readonly onEvict?: (frame: EchoFrame) => void
  ) {}

  add(frame: EchoFrame): void {
    const last = this.frames[this.frames.length - 1]
    if (last && frame.observedAt <= last.observedAt) {
      // keep times strictly increasing so a time identifies exactly one frame
      const existing = this.frames.findIndex((f) => f.observedAt === frame.observedAt)
      if (existing >= 0) return
      this.frames.push(frame)
      this.frames.sort((a, b) => a.observedAt - b.observedAt)
    } else {
      this.frames.push(frame)
    }
    const newest = (this.frames[this.frames.length - 1] as EchoFrame).observedAt
    while (this.frames.length > 1 && (this.frames[0] as EchoFrame).observedAt < newest - this.keepMs) {
      const gone = this.frames.shift() as EchoFrame
      this.onEvict?.(gone)
    }
  }

  /** The most recent observation, or undefined when there is none yet. */
  latest(): EchoFrame | undefined {
    return this.frames[this.frames.length - 1]
  }

  /** The frame observed at exactly this time. Never a nearby one. */
  at(observedAt: number): EchoFrame | undefined {
    return this.frames.find((f) => f.observedAt === observedAt)
  }

  /** Observation times, newest first. */
  times(): number[] {
    return this.frames.map((f) => f.observedAt).reverse()
  }

  size(): number {
    return this.frames.length
  }

  clear(): void {
    for (const f of this.frames) this.onEvict?.(f)
    this.frames = []
  }
}
