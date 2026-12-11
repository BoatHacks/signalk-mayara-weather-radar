import type { FrameStore } from '../frames/frame-store'
import type { EchoFrame } from '../grid/frame'
import { renderTile, type TileFormat } from './tile-renderer'

/**
 * Renders tiles on demand and keeps them per frame. Frames never change, so cached tiles are
 * always valid; they are dropped when the frame is evicted, and the whole cache is capped.
 */
export class TileService {
  private readonly cache = new Map<number, Map<string, Buffer>>()
  private tiles = 0

  constructor(
    private readonly store: FrameStore,
    private readonly maxTiles = 1500
  ) {}

  /** Tell the cache a frame is gone. Wire to FrameStore's onEvict. */
  forget(frame: EchoFrame): void {
    const m = this.cache.get(frame.observedAt)
    if (m) {
      this.tiles -= m.size
      this.cache.delete(frame.observedAt)
    }
  }

  /** The tile for exactly this observation time, or undefined if there is no such frame. */
  tile(observedAt: number, z: number, x: number, y: number, format: TileFormat): Buffer | undefined {
    const frame = this.store.at(observedAt)
    if (!frame) return undefined
    const key = `${format}/${z}/${x}/${y}`
    let perFrame = this.cache.get(observedAt)
    const hit = perFrame?.get(key)
    if (hit) return hit

    const png = renderTile(frame, z, x, y, format)
    if (!perFrame) {
      perFrame = new Map()
      this.cache.set(observedAt, perFrame)
    }
    perFrame.set(key, png)
    this.tiles++
    this.trim(observedAt)
    return png
  }

  private trim(keepFrame: number): void {
    while (this.tiles > this.maxTiles) {
      // drop the oldest frame's tiles first, but never the frame in use
      const oldest = [...this.cache.keys()].filter((k) => k !== keepFrame).sort((a, b) => a - b)[0]
      if (oldest === undefined) {
        const m = this.cache.get(keepFrame)
        if (m) {
          this.tiles -= m.size
          m.clear()
        }
        return
      }
      this.tiles -= (this.cache.get(oldest) as Map<string, Buffer>).size
      this.cache.delete(oldest)
    }
  }

  cachedTiles(): number {
    return this.tiles
  }
}
