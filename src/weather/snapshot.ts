import fs from 'node:fs'
import path from 'node:path'
import type { Change, Snapshot, SnapshotStore } from './types'

const FILE = 'weather-mode-snapshot.json'

function sameChange(a: Change, b: Change): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function isChange(v: unknown): v is Change {
  if (typeof v !== 'object' || v === null) return false
  const c = v as Record<string, unknown>
  if (c.kind === 'circuit') return typeof c.path === 'string' && c.was === false && c.set === true
  if (c.kind === 'power') return c.was === 'standby' && c.set === 'transmit'
  if (c.kind === 'mode') return Number.isFinite(c.was) && Number.isFinite(c.set)
  return false
}

/** Parses a stored snapshot. Anything unrecognised gives undefined. */
export function parseSnapshot(raw: unknown): Snapshot | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const s = raw as Record<string, unknown>
  if (s.version !== 1 || !Array.isArray(s.changes) || !s.changes.every(isChange)) return undefined
  return {
    version: 1,
    createdAt: typeof s.createdAt === 'string' ? s.createdAt : '',
    radarId: typeof s.radarId === 'string' ? s.radarId : '',
    changes: s.changes as Change[]
  }
}

/** Snapshot in the plugin's data directory, written atomically (temp file, then rename). */
export class FileSnapshotStore implements SnapshotStore {
  private readonly file: string

  constructor(dir: string) {
    this.file = path.join(dir, FILE)
  }

  /** A snapshot file exists but could not be read: the controller must not guess. */
  unreadable(): boolean {
    return fs.existsSync(this.file) && this.load() === undefined
  }

  load(): Snapshot | undefined {
    try {
      return parseSnapshot(JSON.parse(fs.readFileSync(this.file, 'utf8')))
    } catch {
      return undefined
    }
  }

  create(snapshot: Snapshot): void {
    if (fs.existsSync(this.file)) throw new Error('a weather mode snapshot already exists, not replacing it')
    this.write(snapshot)
  }

  append(change: Change): void {
    const s = this.load()
    if (!s) throw new Error('no snapshot to add to')
    this.write({ ...s, changes: [...s.changes, change] })
  }

  keepOnly(changes: Change[]): void {
    const s = this.load()
    if (!s) return
    if (!changes.every((c) => s.changes.some((o) => sameChange(o, c)))) {
      throw new Error('keepOnly may only drop entries')
    }
    if (changes.length === 0) this.remove()
    else this.write({ ...s, changes })
  }

  remove(): void {
    fs.rmSync(this.file, { force: true })
  }

  private write(s: Snapshot): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, this.file)
  }
}

/** In memory, for tests. Same rules as the file store. */
export class MemorySnapshotStore implements SnapshotStore {
  snapshot: Snapshot | undefined
  load(): Snapshot | undefined {
    return this.snapshot ? structuredClone(this.snapshot) : undefined
  }
  create(s: Snapshot): void {
    if (this.snapshot) throw new Error('a weather mode snapshot already exists, not replacing it')
    this.snapshot = structuredClone(s)
  }
  append(c: Change): void {
    if (!this.snapshot) throw new Error('no snapshot to add to')
    this.snapshot.changes.push(structuredClone(c))
  }
  keepOnly(changes: Change[]): void {
    if (!this.snapshot) return
    if (!changes.every((c) => this.snapshot?.changes.some((o) => sameChange(o, c)))) {
      throw new Error('keepOnly may only drop entries')
    }
    if (changes.length === 0) this.snapshot = undefined
    else this.snapshot.changes = structuredClone(changes)
  }
  remove(): void {
    this.snapshot = undefined
  }
}
