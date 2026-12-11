import type { Change, CircuitPort, Notifier, PowerState, RadarControlPort, Snapshot, SnapshotStore } from './types'

export type WeatherState = 'off' | 'arming' | 'active' | 'restoring' | 'released' | 'degraded'

export interface WeatherControllerOptions {
  /** The weather switch. False: never write anything, except undoing a snapshot left from before. */
  enabled: boolean
  /** Signal K path of the radar circuit switch. Empty: never touch the circuit. */
  circuitPath: string
  /** Value for Mayara's `mode` control, or undefined to leave the mode alone. */
  modeValue: number | undefined
  /** How long to wait for the radar to be readable and ready, ms. */
  warmUpTimeoutMs: number
  /** Time between readiness checks while waiting, ms. */
  pollMs?: number
  radarId: () => string
  radar: RadarControlPort
  circuit: CircuitPort | undefined
  store: SnapshotStore
  notifier: Notifier
  log?: (msg: string) => void
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

export interface WeatherEvent {
  at: string
  what: string
}

type Verdict = 'match' | 'differs' | 'unknown'

const describe = (c: Change): string => {
  switch (c.kind) {
    case 'circuit':
      return `radar circuit ${c.path} switched on`
    case 'power':
      return 'radar moved from standby to transmit'
    case 'mode':
      return `radar mode changed from ${c.was} to ${c.set}`
  }
}

/**
 * The only component that writes to the radar or its circuit (SPEC 13.3, ARCHITECTURE 2.9).
 *
 * Every change is added to the snapshot on disk before it is made. On switch-off or stop, the
 * changes are undone in reverse order, but only when the radar still shows exactly what the
 * plugin set. If anyone changed any of it, nothing is restored and the snapshot is dropped.
 * With the switch off and no snapshot present, no write call exists on any path.
 */
export class WeatherModeController {
  private state: WeatherState = 'off'
  private detail = 'weather switch off'
  private readonly events: WeatherEvent[] = []
  private stopping = false
  private busy: Promise<void> = Promise.resolve()
  private readonly log: (msg: string) => void
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly pollMs: number

  constructor(private readonly o: WeatherControllerOptions) {
    this.log = o.log ?? (() => undefined)
    this.now = o.now ?? Date.now
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
    this.pollMs = o.pollMs ?? 5000
  }

  getState(): WeatherState {
    return this.state
  }

  status() {
    const snap = this.o.store.load()
    return {
      switch: this.o.enabled ? 'on' : 'off',
      state: this.state,
      detail: this.detail,
      changesByPlugin: snap ? snap.changes.map(describe) : [],
      since: snap?.createdAt ?? null,
      recent: [...this.events]
    }
  }

  /** Runs once at plugin start. Resolves when arming, resuming or restoring has finished. */
  start(): Promise<void> {
    return this.serial(async () => {
      const snap = this.o.store.load()
      if (snap && snap.changes.length > 0) {
        if (this.o.enabled) await this.resume(snap)
        else await this.restore(snap, 'weather switch is off')
        return
      }
      if (snap) this.o.store.remove()
      if (this.o.enabled) await this.arm()
      else this.set('off', 'weather switch off')
    })
  }

  /**
   * Checks that the radar still shows what the plugin set. If anyone changed it, the plugin
   * lets go: no more writes until the switch is turned off and on again. Never writes.
   */
  monitor(): Promise<void> {
    return this.serial(async () => {
      if (this.state !== 'active' || this.stopping) return
      const snap = this.o.store.load()
      if (!snap || snap.changes.length === 0) return
      const v = await this.verify(snap)
      if (v === 'differs') this.release('radar settings were changed by someone else')
    })
  }

  /** Plugin stop or switch-off: undo what the plugin did, if it is still as the plugin left it. */
  async stop(): Promise<void> {
    this.stopping = true
    await this.busy
    const snap = this.o.store.load()
    if (snap && snap.changes.length > 0 && this.state !== 'released') {
      // stopping must not wait out a whole warm-up period
      try {
        await this.restore(snap, 'plugin stopping', Math.min(this.o.warmUpTimeoutMs, 10_000))
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        this.set('degraded', `restore failed (${msg}), will retry on next start`)
        this.event(this.detail)
      }
    }
  }

  // ---- internals ----

  private serial(fn: () => Promise<void>): Promise<void> {
    const run = this.busy.then(fn).catch((e: unknown) => {
      const msg = e instanceof Error ? e.message : String(e)
      this.set('degraded', msg)
      this.event(`error: ${msg}`)
    })
    this.busy = run
    return run
  }

  private set(state: WeatherState, detail: string): void {
    this.state = state
    this.detail = detail
  }

  private event(what: string): void {
    this.log(what)
    this.events.push({ at: new Date(this.now()).toISOString(), what })
    if (this.events.length > 20) this.events.shift()
  }

  /** Records a change in the snapshot first, then makes it. Throws if the snapshot cannot be written. */
  private async change(c: Change, write: () => Promise<void>): Promise<void> {
    const snap = this.o.store.load()
    if (snap) this.o.store.append(c)
    else {
      this.o.store.create({
        version: 1,
        createdAt: new Date(this.now()).toISOString(),
        radarId: this.o.radarId(),
        changes: [c]
      })
    }
    this.event(`weather switch: ${describe(c)}`)
    await write()
  }

  private async arm(): Promise<void> {
    this.set('arming', 'getting the radar ready for weather')
    const { circuit, circuitPath } = this.o

    if (circuitPath !== '' && circuit) {
      const on = circuit.read()
      if (on === false) {
        await this.change({ kind: 'circuit', path: circuitPath, was: false, set: true }, () => circuit.set(true))
      } else if (on === undefined) {
        this.event(`circuit ${circuitPath} state unknown, not switching it`)
      }
    }

    const power = await this.waitForRadar(this.o.warmUpTimeoutMs)
    if (this.stopping) return
    if (power === undefined) {
      this.set('degraded', `radar not ready within ${Math.round(this.o.warmUpTimeoutMs / 1000)} s`)
      this.event(this.detail)
      this.notifyIfChanged()
      return
    }

    if (power === 'standby') {
      await this.change({ kind: 'power', was: 'standby', set: 'transmit' }, () => this.o.radar.setPower('transmit'))
    }

    if (this.o.modeValue !== undefined) {
      const mode = await this.o.radar.readMode()
      if (mode === undefined) this.event('radar has no readable mode control, mode left alone')
      else if (mode !== this.o.modeValue) {
        const target = this.o.modeValue
        await this.change({ kind: 'mode', was: mode, set: target }, () => this.o.radar.setMode(target))
      }
    }

    if (this.stopping) return
    this.set('active', this.o.store.load() ? 'radar in weather use, set by this plugin' : 'radar was already set up, nothing changed')
    this.notifyIfChanged()
  }

  /** Waits until the radar is readable and in standby or transmit. Undefined on timeout or stop. */
  private async waitForRadar(timeoutMs: number): Promise<'standby' | 'transmit' | undefined> {
    const deadline = this.now() + timeoutMs
    for (;;) {
      const p = await this.o.radar.readPower()
      if (p === 'standby' || p === 'transmit') return p
      if (this.stopping || this.now() >= deadline) return undefined
      await this.sleep(this.pollMs)
    }
  }

  private async resume(snap: Snapshot): Promise<void> {
    this.set('arming', 'found settings from before a restart, checking them')
    const v = await this.verifyWaiting(snap, this.o.warmUpTimeoutMs)
    if (v === 'match') {
      this.set('active', 'radar in weather use, set by this plugin (resumed after restart)')
      this.event('resumed weather mode after restart')
      this.notifyIfChanged()
    } else if (v === 'differs') {
      this.release('radar settings changed while the plugin was not running')
    } else {
      this.set('degraded', 'could not read the radar to check settings from before a restart')
      this.event(this.detail)
    }
  }

  private release(reason: string): void {
    this.o.store.remove()
    this.o.notifier.clear()
    this.set('released', `${reason}; left as is until the weather switch is turned off and on`)
    this.event(`released: ${reason}`)
  }

  private async restore(snap: Snapshot, why: string, waitMs = this.o.warmUpTimeoutMs): Promise<void> {
    this.set('restoring', `undoing plugin changes (${why})`)
    const v = await this.verifyWaiting(snap, waitMs)
    if (v === 'differs') {
      this.o.store.remove()
      this.o.notifier.clear()
      this.set('off', 'radar settings were changed by someone else, nothing restored')
      this.event('restore skipped: settings changed by someone else')
      return
    }
    if (v === 'unknown') {
      this.set('degraded', 'could not read the radar, plugin changes not undone yet (will retry on next start)')
      this.event(this.detail)
      return
    }

    const remaining = [...snap.changes]
    for (const c of [...snap.changes].reverse()) {
      try {
        if (c.kind === 'mode') await this.o.radar.setMode(c.was)
        else if (c.kind === 'power') await this.o.radar.setPower('standby')
        else await this.o.circuit?.set(false)
        remaining.splice(remaining.indexOf(c), 1)
        this.event(`restored: ${describe(c)} undone`)
      } catch (e) {
        this.o.store.keepOnly(remaining)
        const msg = e instanceof Error ? e.message : String(e)
        this.set('degraded', `restore failed (${msg}), will retry on next start`)
        this.event(this.detail)
        return
      }
    }
    this.o.store.remove()
    this.o.notifier.clear()
    this.set('off', 'plugin changes undone')
  }

  private async verifyWaiting(snap: Snapshot, timeoutMs: number): Promise<Verdict> {
    const deadline = this.now() + timeoutMs
    for (;;) {
      const v = await this.verify(snap)
      if (v !== 'unknown' || this.now() >= deadline) return v
      await this.sleep(this.pollMs)
    }
  }

  /** Compares live values with what the plugin set. Reads only. */
  private async verify(snap: Snapshot): Promise<Verdict> {
    let unknown = false
    for (const c of snap.changes) {
      let live: boolean | PowerState | number | undefined
      let ok: boolean
      if (c.kind === 'circuit') {
        live = this.o.circuit?.read()
        ok = live === true
      } else if (c.kind === 'power') {
        live = await this.o.radar.readPower()
        // "preparing" is the radar on its way to transmit after our command
        ok = live === 'transmit' || live === 'preparing'
      } else {
        live = await this.o.radar.readMode()
        ok = live === c.set
      }
      if (live === undefined) unknown = true
      else if (!ok) return 'differs'
    }
    return unknown ? 'unknown' : 'match'
  }

  private notifyIfChanged(): void {
    const snap = this.o.store.load()
    if (!snap || snap.changes.length === 0) return
    this.o.notifier.raise(`Radar set to weather use by mayara-weather-radar: ${snap.changes.map(describe).join(', ')}`)
  }
}
