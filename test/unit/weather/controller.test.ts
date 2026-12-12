import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { WeatherModeController, type WeatherControllerOptions } from '../../../src/weather/controller'
import { FileSnapshotStore, MemorySnapshotStore, parseSnapshot } from '../../../src/weather/snapshot'
import { resolveModeValue, type CircuitPort, type PowerState, type RadarControlPort, type Snapshot } from '../../../src/weather/types'

/** A pretend world: radar, circuit, snapshot, notification, and one ordered log of everything. */
function world(init: { power?: PowerState | undefined; mode?: number | undefined; circuit?: boolean | undefined } = {}) {
  const log: string[] = []
  const store = new MemorySnapshotStore()
  const s = {
    power: 'power' in init ? init.power : ('standby' as PowerState | undefined),
    mode: 'mode' in init ? init.mode : (0 as number | undefined),
    circuit: 'circuit' in init ? init.circuit : (true as boolean | undefined),
    /** Radar reachable only while the circuit is on (when a circuit is in play). */
    radarNeedsCircuit: true,
    /** Ticks the radar needs after power-up before it answers. */
    bootTicks: 0,
    failWrites: new Set<string>()
  }
  let now = 1_000_000
  let ticksSinceOn = 0
  const reachable = () => !s.radarNeedsCircuit || s.circuit !== false

  const radar: RadarControlPort = {
    async readPower() {
      return reachable() && ticksSinceOn >= s.bootTicks ? s.power : undefined
    },
    async readMode() {
      return reachable() && ticksSinceOn >= s.bootTicks ? s.mode : undefined
    },
    async setPower(p) {
      log.push(`write power ${p}`)
      if (s.failWrites.has('power')) throw new Error('power write refused')
      s.power = p
    },
    async setMode(v) {
      log.push(`write mode ${v}`)
      if (s.failWrites.has('mode')) throw new Error('mode write refused')
      s.mode = v
    }
  }
  const circuit: CircuitPort = {
    read: () => s.circuit,
    async set(on) {
      log.push(`write circuit ${on}`)
      if (s.failWrites.has('circuit')) throw new Error('circuit write refused')
      if (on && s.circuit === false) ticksSinceOn = 0
      s.circuit = on
    }
  }
  // log every snapshot change, so tests can check the snapshot is written before each write
  const origCreate = store.create.bind(store)
  const origAppend = store.append.bind(store)
  store.create = (x: Snapshot) => {
    log.push(`snapshot ${x.changes.map((c) => c.kind).join(',')}`)
    origCreate(x)
  }
  store.append = (c) => {
    log.push(`snapshot +${c.kind}`)
    origAppend(c)
  }
  const notes: string[] = []
  const notifier = { raise: (m: string) => notes.push(`raise ${m}`), clear: () => notes.push('clear') }

  const make = (opts: Partial<WeatherControllerOptions> = {}) =>
    new WeatherModeController({
      enabled: true,
      circuitPath: 'electrical.switches.radar.state',
      modeValue: 4,
      warmUpTimeoutMs: 60_000,
      pollMs: 5000,
      radarId: () => 'nav1',
      radar,
      circuit,
      store,
      notifier,
      now: () => now,
      sleep: async (ms) => {
        now += ms
        ticksSinceOn++
      },
      ...opts
    })

  const writes = () => log.filter((l) => l.startsWith('write'))
  return { s, log, writes, store, notes, make, ticks: () => ticksSinceOn }
}

/** The user turns the weather switch off: the plugin restarts with it off. */
async function switchOff(w: ReturnType<typeof world>) {
  const off = w.make({ enabled: false })
  await off.start()
  return off
}

describe('weather switch off', () => {
  it('issues no writes at all, whatever the radar state', async () => {
    for (const init of [{}, { power: 'transmit' as const }, { circuit: false }, { power: undefined }]) {
      const w = world(init)
      const c = w.make({ enabled: false })
      await c.start()
      await c.monitor()
      await c.stop()
      expect(w.writes()).toEqual([])
      expect(w.store.snapshot).toBeUndefined()
      expect(w.notes).toEqual([])
      expect(c.getState()).toBe('off')
    }
  })
})

describe('arming', () => {
  it('switches on the circuit, waits for the radar, sets transmit and mode, snapshot first each time', async () => {
    const w = world({ circuit: false, power: 'standby', mode: 1 })
    w.s.bootTicks = 3
    const c = w.make()
    await c.start()
    expect(c.getState()).toBe('active')
    expect(w.log).toEqual([
      'snapshot circuit',
      'write circuit true',
      'snapshot +power',
      'write power transmit',
      'snapshot +mode',
      'write mode 4'
    ])
    expect(w.store.snapshot?.changes).toEqual([
      { kind: 'circuit', path: 'electrical.switches.radar.state', was: false, set: true },
      { kind: 'power', was: 'standby', set: 'transmit' },
      { kind: 'mode', was: 1, set: 4 }
    ])
    expect(w.notes).toHaveLength(1)
    expect(w.notes[0]).toMatch(/^raise Radar set to weather use/)
    expect(c.status().changesByPlugin).toHaveLength(3)
  })

  it('changes nothing and raises no notification when the radar is already transmitting in weather mode', async () => {
    const w = world({ power: 'transmit', mode: 4 })
    const c = w.make()
    await c.start()
    expect(c.getState()).toBe('active')
    expect(w.writes()).toEqual([])
    expect(w.store.snapshot).toBeUndefined()
    expect(w.notes).toEqual([])
    await c.stop()
    expect(w.writes()).toEqual([])
  })

  it('already transmitting: only the mode is changed, and only the mode is restored', async () => {
    const w = world({ power: 'transmit', mode: 2 })
    const c = w.make()
    await c.start()
    expect(w.writes()).toEqual(['write mode 4'])
    await c.stop()
    await switchOff(w)
    expect(w.writes()).toEqual(['write mode 4', 'write mode 2'])
    expect(w.s.power).toBe('transmit')
  })

  it('never touches the circuit when no circuit path is set', async () => {
    const w = world({ circuit: false })
    w.s.radarNeedsCircuit = false
    const c = w.make({ circuitPath: '' })
    await c.start()
    await c.stop()
    expect(w.writes().some((l) => l.includes('circuit'))).toBe(false)
  })

  it('does not switch a circuit whose state is unknown', async () => {
    const w = world({ circuit: undefined })
    const c = w.make()
    await c.start()
    expect(w.writes().some((l) => l.includes('circuit'))).toBe(false)
  })

  it('leaves the mode alone when no mode is configured or the radar has none', async () => {
    const a = world({ mode: 1 })
    await a.make({ modeValue: undefined }).start()
    expect(a.writes()).toEqual(['write power transmit'])
    const b = world({ mode: undefined })
    await b.make().start()
    expect(b.writes()).toEqual(['write power transmit'])
  })

  it('reports degraded after the warm-up timeout and leaves things as they are', async () => {
    const w = world({ circuit: false })
    w.s.bootTicks = 1000
    const c = w.make({ warmUpTimeoutMs: 30_000 })
    await c.start()
    expect(c.getState()).toBe('degraded')
    expect(c.status().detail).toMatch(/not ready within 30 s/)
    expect(w.writes()).toEqual(['write circuit true'])
    expect(w.s.circuit).toBe(true)
    expect(w.notes).toHaveLength(1) // the circuit is on because of us, so say so
  })

  it('writes nothing if the snapshot cannot be saved', async () => {
    const w = world()
    w.store.create = () => {
      throw new Error('disk full')
    }
    const c = w.make()
    await c.start()
    expect(c.getState()).toBe('degraded')
    expect(w.writes()).toEqual([])
  })

  it('never replaces an existing snapshot', () => {
    const store = new MemorySnapshotStore()
    store.create({ version: 1, createdAt: 'a', radarId: 'r', changes: [{ kind: 'mode', was: 1, set: 4 }] })
    expect(() => store.create({ version: 1, createdAt: 'b', radarId: 'r', changes: [] })).toThrow()
    expect(store.snapshot?.createdAt).toBe('a')
  })
})

describe('plugin stop with the switch still on', () => {
  it('leaves the radar and the snapshot alone, and the next start resumes', async () => {
    const w = world({ circuit: false, power: 'standby', mode: 1 })
    const c = w.make()
    await c.start()
    w.log.length = 0
    await c.stop()
    expect(w.writes()).toEqual([])
    expect(w.store.snapshot?.changes).toHaveLength(3)
    const again = w.make()
    await again.start()
    expect(again.getState()).toBe('active')
    expect(w.writes()).toEqual([])
  })
})

describe('restoring on switch-off', () => {
  it('undoes everything in reverse order when nothing was touched', async () => {
    const w = world({ circuit: false, power: 'standby', mode: 1 })
    const c = w.make()
    await c.start()
    w.log.length = 0
    const off = await switchOff(w)
    expect(w.writes()).toEqual(['write mode 1', 'write power standby', 'write circuit false'])
    expect(w.store.snapshot).toBeUndefined()
    expect(w.notes.at(-1)).toBe('clear')
    expect(off.getState()).toBe('off')
  })

  it('restores nothing when someone changed any of it', async () => {
    for (const meddle of [
      (s: ReturnType<typeof world>['s']) => (s.mode = 2),
      (s: ReturnType<typeof world>['s']) => (s.power = 'standby'),
      (s: ReturnType<typeof world>['s']) => (s.circuit = false)
    ]) {
      const w = world({ circuit: false, power: 'standby', mode: 1 })
      const c = w.make()
      await c.start()
      meddle(w.s)
      w.log.length = 0
      await switchOff(w)
      expect(w.writes()).toEqual([])
      expect(w.store.snapshot).toBeUndefined()
    }
  })

  it('treats a radar still preparing after our transmit as matching', async () => {
    const w = world({ power: 'standby', mode: 4 })
    const c = w.make()
    await c.start()
    w.s.power = 'preparing'
    await switchOff(w)
    expect(w.writes()).toEqual(['write power transmit', 'write power standby'])
  })

  it('keeps the snapshot when the radar cannot be read, so the next start can retry', async () => {
    const w = world({ power: 'standby', mode: 4 })
    w.s.radarNeedsCircuit = false
    const c = w.make({ circuitPath: '' })
    await c.start()
    w.s.power = undefined
    const off = await switchOff(w)
    expect(off.getState()).toBe('degraded')
    expect(w.store.snapshot?.changes).toHaveLength(1)
    expect(w.writes()).toEqual(['write power transmit'])
  })

  it('keeps only what is still to undo when a restore write fails', async () => {
    const w = world({ circuit: false, power: 'standby', mode: 1 })
    const c = w.make()
    await c.start()
    w.s.failWrites.add('power')
    const off = await switchOff(w)
    expect(off.getState()).toBe('degraded')
    // mode was undone, power failed, circuit not reached
    expect(w.store.snapshot?.changes.map((x) => x.kind)).toEqual(['circuit', 'power'])
  })
})

describe('restart with a snapshot on disk', () => {
  function crashed(w: ReturnType<typeof world>) {
    w.store.snapshot = {
      version: 1,
      createdAt: '2026-12-11T20:00:00.000Z',
      radarId: 'nav1',
      changes: [
        { kind: 'circuit', path: 'electrical.switches.radar.state', was: false, set: true },
        { kind: 'power', was: 'standby', set: 'transmit' },
        { kind: 'mode', was: 1, set: 4 }
      ]
    }
  }

  it('switch still on and state matches: resumes without writing', async () => {
    const w = world({ circuit: true, power: 'transmit', mode: 4 })
    crashed(w)
    const c = w.make()
    await c.start()
    expect(c.getState()).toBe('active')
    expect(w.writes()).toEqual([])
    expect(w.notes).toHaveLength(1)
  })

  it('switch still on but state differs: lets go, writes nothing, later stop writes nothing', async () => {
    const w = world({ circuit: true, power: 'standby', mode: 4 })
    crashed(w)
    const c = w.make()
    await c.start()
    expect(c.getState()).toBe('released')
    await c.stop()
    expect(w.writes()).toEqual([])
    expect(w.store.snapshot).toBeUndefined()
  })

  it('switch now off and state matches: restores', async () => {
    const w = world({ circuit: true, power: 'transmit', mode: 4 })
    crashed(w)
    const c = w.make({ enabled: false })
    await c.start()
    expect(w.writes()).toEqual(['write mode 1', 'write power standby', 'write circuit false'])
    expect(c.getState()).toBe('off')
  })

  it('switch now off and state differs: drops the snapshot, writes nothing', async () => {
    const w = world({ circuit: true, power: 'transmit', mode: 2 })
    crashed(w)
    const c = w.make({ enabled: false })
    await c.start()
    expect(w.writes()).toEqual([])
    expect(w.store.snapshot).toBeUndefined()
  })

  it('waits for the radar to come up before judging, within the warm-up time', async () => {
    const w = world({ circuit: true, power: 'transmit', mode: 4 })
    w.s.bootTicks = 3
    crashed(w)
    const c = w.make({ enabled: false })
    await c.start()
    expect(w.writes()).toEqual(['write mode 1', 'write power standby', 'write circuit false'])
  })
})

describe('while active', () => {
  it('lets go without writing when someone changes the radar', async () => {
    const w = world({ power: 'standby', mode: 1 })
    const c = w.make()
    await c.start()
    await c.monitor()
    expect(c.getState()).toBe('active')
    w.s.mode = 3
    await c.monitor()
    expect(c.getState()).toBe('released')
    expect(w.notes.at(-1)).toBe('clear')
    w.log.length = 0
    await c.stop()
    expect(w.writes()).toEqual([])
  })

  it('stays active when the radar is briefly unreadable', async () => {
    const w = world({ power: 'standby', mode: 1 })
    w.s.radarNeedsCircuit = false
    const c = w.make({ circuitPath: '' })
    await c.start()
    w.s.power = undefined
    await c.monitor()
    expect(c.getState()).toBe('active')
  })
})

describe('stop during arming', () => {
  it('stops waiting, keeps what was done in the snapshot, and switch-off undoes it', async () => {
    const w = world({ circuit: false })
    w.s.bootTicks = 1_000_000
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    let sleeps = 0
    const c = w.make({
      sleep: async () => {
        sleeps++
        if (sleeps === 2) await gate
      }
    })
    const started = c.start()
    await new Promise((r) => setTimeout(r, 0))
    const stopping = c.stop()
    release()
    await started
    await stopping
    expect(w.writes()).toEqual(['write circuit true'])
    expect(w.store.snapshot?.changes.map((x) => x.kind)).toEqual(['circuit'])
    await switchOff(w)
    expect(w.writes()).toEqual(['write circuit true', 'write circuit false'])
    expect(w.store.snapshot).toBeUndefined()
  })
})

describe('mode names', () => {
  it('maps HALO mode names and numbers', () => {
    expect(resolveModeValue('Weather')).toBe(4)
    expect(resolveModeValue(' harbour ')).toBe(1)
    expect(resolveModeValue('Bird+')).toBe(6)
    expect(resolveModeValue('4')).toBe(4)
    expect(resolveModeValue('')).toBeUndefined()
    expect(resolveModeValue('rain')).toBeUndefined()
  })
})

describe('FileSnapshotStore', () => {
  it('creates, appends, shrinks and removes atomically, and refuses to replace', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mwr-snap-'))
    try {
      const st = new FileSnapshotStore(dir)
      expect(st.load()).toBeUndefined()
      st.create({ version: 1, createdAt: 'x', radarId: 'r', changes: [{ kind: 'power', was: 'standby', set: 'transmit' }] })
      expect(() => st.create({ version: 1, createdAt: 'y', radarId: 'r', changes: [] })).toThrow()
      st.append({ kind: 'mode', was: 1, set: 4 })
      expect(st.load()?.changes).toHaveLength(2)
      expect(() => st.keepOnly([{ kind: 'mode', was: 9, set: 4 }])).toThrow()
      st.keepOnly([{ kind: 'mode', was: 1, set: 4 }])
      expect(st.load()?.changes).toEqual([{ kind: 'mode', was: 1, set: 4 }])
      expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([])
      st.remove()
      expect(st.load()).toBeUndefined()
      fs.writeFileSync(path.join(dir, 'weather-mode-snapshot.json'), '{broken')
      expect(st.unreadable()).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects snapshots it does not understand', () => {
    expect(parseSnapshot({ version: 2, changes: [] })).toBeUndefined()
    expect(parseSnapshot({ version: 1, changes: [{ kind: 'power', was: 'transmit', set: 'standby' }] })).toBeUndefined()
    expect(parseSnapshot({ version: 1, changes: [{ kind: 'mode', was: 1, set: 4 }] })?.changes).toHaveLength(1)
  })
})
