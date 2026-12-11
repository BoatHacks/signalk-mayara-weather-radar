/** Power states as Mayara reports them (its `power` control: 0 off, 1 standby, 2 transmit, 3 preparing, 4 fault). */
export type PowerState = 'off' | 'standby' | 'transmit' | 'preparing' | 'fault'

/** Radar control reads and writes. Only the weather mode controller holds one of these. */
export interface RadarControlPort {
  /** Undefined when the radar cannot be read (not discovered, Mayara down). */
  readPower(): Promise<PowerState | undefined>
  /** Undefined when the radar has no `mode` control or it cannot be read. */
  readMode(): Promise<number | undefined>
  setPower(state: 'standby' | 'transmit'): Promise<void>
  setMode(value: number): Promise<void>
}

/** The Signal K switch that powers the radar circuit. */
export interface CircuitPort {
  /** Undefined when the switch state is not known. */
  read(): boolean | undefined
  set(on: boolean): Promise<void>
}

/** The single "weather mode" notification (SPEC 13.4). */
export interface Notifier {
  raise(message: string): void
  clear(): void
}

/** One change the plugin made, with the value it found before. */
export type Change =
  | { kind: 'circuit'; path: string; was: false; set: true }
  | { kind: 'power'; was: 'standby'; set: 'transmit' }
  | { kind: 'mode'; was: number; set: number }

export interface Snapshot {
  version: 1
  createdAt: string
  radarId: string
  changes: Change[]
}

/**
 * Where the snapshot lives. `create` refuses to replace an existing snapshot, `append` only
 * adds, `keepOnly` only shrinks to entries already present. Nothing ever rewrites an original.
 */
export interface SnapshotStore {
  load(): Snapshot | undefined
  create(snapshot: Snapshot): void
  append(change: Change): void
  keepOnly(changes: Change[]): void
  remove(): void
}

export const HALO_MODES: Readonly<Record<string, number>> = {
  custom: 0,
  harbor: 1,
  harbour: 1,
  offshore: 2,
  buoy: 3,
  weather: 4,
  bird: 5,
  'bird+': 6
}

/**
 * Turns the configured mode name into the value Mayara expects. Accepts a HALO mode name
 * (case ignored) or a plain number. Empty means "do not touch the mode".
 */
export function resolveModeValue(name: string): number | undefined {
  const n = name.trim().toLowerCase()
  if (n === '') return undefined
  if (/^\d+$/.test(n)) return Number(n)
  return HALO_MODES[n]
}
