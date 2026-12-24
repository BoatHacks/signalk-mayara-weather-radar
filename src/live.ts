import { cellSizeMeters, effectiveCadence, type PluginConfig } from './config'
import { Accumulator } from './grid/accumulator'
import type { MayaraClient } from './mayara/client'
import { parseTargets, type TargetPoint } from './mayara/targets'
import type { Runtime } from './runtime'

const METERS_PER_NM = 1852
const RAD_TO_DEG = 180 / Math.PI

export interface LiveOptions {
  config: PluginConfig
  client: MayaraClient
  /**
   * The other range of a dual-range radar. Used only when it is found and has the same spokes
   * per revolution as the main radar. See `secondMode`.
   */
  secondClient?: MayaraClient
  /**
   * merge: read the second range into the same grid all the time ("both").
   * fallback: read it only while the main range sends no spokes (range B silent, use A).
   * Default merge.
   */
  secondMode?: 'merge' | 'fallback'
  /** Fallback: how long the main range must be silent before the second one is used, ms. */
  fallbackAfterMs?: number
  runtime: Runtime
  log?: (msg: string) => void
  now?: () => number
  /** Retry discovery after this long, ms. */
  discoverRetryMs?: number
  /** How often ARPA targets are read while streaming, ms. */
  targetPollMs?: number
}

/**
 * Wires the live chain: Mayara discovery, spoke stream, Signal K heading and position,
 * accumulator, ARPA targets, and hands finished frames to the runtime (ARCHITECTURE 2.1).
 *
 * The spoke stream is opened only through `setStreaming`, because an open stream keeps
 * Mayara from standing the radar down (SPEC 5). The plugin decides when that is wanted.
 */
export class LivePipeline {
  private acc: Accumulator | undefined
  private targets: TargetPoint[] = []
  /** The second range is found and usable. */
  private secondOk = false
  private secondNote = ''
  /** Fallback mode: the second range is being read because the main one is silent. */
  private fallbackActive = false
  /** Last main-range spoke, or when streaming started if none since. */
  private lastMainSpokeMs = 0
  private wantStream = false
  private stopped = false
  private timers: ReturnType<typeof setInterval>[] = []
  private retry: ReturnType<typeof setTimeout> | undefined
  private readonly unsubscribe: (() => void)[] = []
  private readonly log: (msg: string) => void
  private readonly now: () => number

  constructor(private readonly o: LiveOptions) {
    this.log = o.log ?? (() => undefined)
    this.now = o.now ?? Date.now
  }

  start(): void {
    this.unsubscribe.push(
      this.o.client.onSpokes((spokes) => {
        this.lastMainSpokeMs = this.now()
        if (this.fallbackActive) this.endFallback('main range sends spokes again')
        this.acc?.addSpokes(spokes, this.now())
      })
    )
    if (this.o.secondClient) {
      this.unsubscribe.push(
        this.o.secondClient.onSpokes((spokes) => {
          if (this.mode() === 'merge' || this.fallbackActive) this.acc?.addSpokes(spokes, this.now())
        })
      )
    }
    this.unsubscribe.push(
      this.o.client.onState((state, detail) => {
        if (state === 'backoff') this.o.runtime.setState('degraded', `radar stream lost${detail ? `: ${detail}` : ''}`)
      })
    )
    this.timers.push(
      setInterval(() => {
        this.acc?.tick(this.now())
        this.checkFallback()
      }, 1000)
    )
    this.timers.push(setInterval(() => void this.pollTargets(), this.o.targetPollMs ?? 10_000))
    for (const t of this.timers) t.unref?.()
    void this.discover()
  }

  /** Feed from Signal K `navigation.headingTrue` (radians). */
  heading(rad: unknown): void {
    if (typeof rad === 'number' && Number.isFinite(rad)) {
      this.acc?.headings.push(this.now(), (((rad * RAD_TO_DEG) % 360) + 360) % 360)
    }
  }

  /** Feed from Signal K `navigation.position`. */
  position(pos: unknown): void {
    if (typeof pos !== 'object' || pos === null) return
    const { latitude, longitude } = pos as { latitude?: unknown; longitude?: unknown }
    if (typeof latitude !== 'number' || typeof longitude !== 'number') return
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return
    this.acc?.positions.push(this.now(), { lat: latitude, lon: longitude })
  }

  /** Opens or closes the spoke stream. */
  setStreaming(on: boolean): void {
    this.wantStream = on
    if (!this.acc) return
    if (on) {
      this.lastMainSpokeMs = this.now()
      this.o.client.startSpokes()
      if (this.secondOk && this.mode() === 'merge') this.o.secondClient?.startSpokes()
    } else {
      this.fallbackActive = false
      this.o.client.stopSpokes()
      this.o.secondClient?.stopSpokes()
      this.acc.reset()
      this.o.runtime.setState('waiting', 'not collecting: weather switch off and passive collection off')
    }
  }

  isStreaming(): boolean {
    return this.wantStream && this.acc !== undefined
  }

  stats() {
    return {
      radar: this.o.client.getRadar() ?? null,
      connection: this.o.client.getState(),
      secondRange: this.o.secondClient
        ? {
            radar: this.secondOk ? (this.o.secondClient.getRadar() ?? null) : null,
            connection: this.o.secondClient.getState(),
            mode: this.mode(),
            inUse: this.secondOk && (this.mode() === 'merge' || this.fallbackActive),
            note: this.secondNote
          }
        : null,
      streaming: this.isStreaming(),
      accumulator: this.acc?.stats() ?? null,
      rejectedSpokes: mergeCounts(this.o.client.getRejectTotals(), this.o.secondClient?.getRejectTotals()),
      arpaTargets: this.targets.length
    }
  }

  stop(): void {
    this.stopped = true
    for (const t of this.timers) clearInterval(t)
    this.timers = []
    if (this.retry) clearTimeout(this.retry)
    for (const u of this.unsubscribe) u()
    this.o.client.stopSpokes()
    this.o.secondClient?.stopSpokes()
  }

  private async discover(): Promise<void> {
    if (this.stopped) return
    try {
      const { radar, capabilities } = await this.o.client.discover()
      if (this.stopped) return
      const c = this.o.config
      const cadence = effectiveCadence(c)
      this.acc = new Accumulator(
        {
          cellGroundM: cellSizeMeters(c),
          size: c.grid.size,
          maxRangeM: Math.min(c.grid.maxRangeNm * METERS_PER_NM, capabilities.maxRangeM || Infinity),
          windowMs: cadence.windowSec * 1000,
          intervalMs: cadence.frameIntervalSec * 1000,
          maxHeadingAgeMs: c.georeference.maxHeadingAgeSec * 1000,
          maxPositionAgeMs: c.georeference.maxPositionAgeSec * 1000,
          spokesPerRevolution: capabilities.spokesPerRevolution
        },
        capabilities.legend,
        (frame) => this.o.runtime.ingestFrame(frame, this.targets)
      )
      this.log(`radar ${radar.name} (${radar.id}) found, ${capabilities.spokesPerRevolution} spokes per revolution`)
      await this.discoverSecond(capabilities.spokesPerRevolution)
      if (this.stopped) return
      this.o.runtime.setState('waiting', this.wantStream ? 'waiting for the first frame' : 'not collecting: weather switch off and passive collection off')
      this.setStreaming(this.wantStream)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      this.o.runtime.setState('waiting', `radar not found yet: ${msg}`)
      this.retry = setTimeout(() => void this.discover(), this.o.discoverRetryMs ?? 10_000)
      this.retry.unref?.()
    }
  }

  private mode(): 'merge' | 'fallback' {
    return this.o.secondMode ?? 'merge'
  }

  /** Called every second: switch to the second range once the main one has been silent long enough. */
  checkFallback(): void {
    if (this.mode() !== 'fallback' || this.fallbackActive || !this.secondOk || !this.isStreaming()) return
    const silentMs = this.now() - this.lastMainSpokeMs
    if (silentMs < (this.o.fallbackAfterMs ?? 30_000)) return
    this.fallbackActive = true
    this.secondNote = `main range silent for ${Math.round(silentMs / 1000)} s, reading this range instead`
    this.log(`second range: ${this.secondNote}`)
    this.o.secondClient?.startSpokes()
  }

  private endFallback(why: string): void {
    this.fallbackActive = false
    this.secondNote = `standby: ${why}`
    this.log(`second range ${this.secondNote}`)
    this.o.secondClient?.stopSpokes()
  }

  /** Finds the second range ("both" or fallback). Without it the main radar still works on its own. */
  private async discoverSecond(spokesPerRevolution: number): Promise<void> {
    const second = this.o.secondClient
    if (!second) return
    this.secondOk = false
    try {
      const { radar, capabilities } = await second.discover()
      if (capabilities.spokesPerRevolution !== spokesPerRevolution) {
        this.secondNote = `not used: ${capabilities.spokesPerRevolution} spokes per revolution, main radar has ${spokesPerRevolution}`
      } else {
        this.secondOk = true
        this.secondNote = this.mode() === 'fallback' ? 'standby: used only while the main range is silent' : ''
        this.log(`second range ${radar.name} (${radar.id}) found, read into the same grid`)
        return
      }
    } catch (e) {
      this.secondNote = `not used: ${e instanceof Error ? e.message : String(e)}`
    }
    this.log(`second range ${this.secondNote}`)
  }

  private async pollTargets(): Promise<void> {
    if (!this.isStreaming() || !this.o.config.masks.arpa) return
    try {
      const lists = [parseTargets(await this.o.client.getTargets())]
      if (this.secondOk && this.o.secondClient && (this.mode() === 'merge' || this.fallbackActive)) {
        try {
          lists.push(parseTargets(await this.o.secondClient.getTargets()))
        } catch {
          // the main radar's targets are enough
        }
      }
      this.targets = lists.flat()
    } catch {
      // keep the last list; a missing target list only weakens one mask
    }
  }
}

function mergeCounts(a: Record<string, number>, b?: Record<string, number>): Record<string, number> {
  const out = { ...a }
  for (const [k, n] of Object.entries(b ?? {})) out[k] = (out[k] ?? 0) + n
  return out
}
