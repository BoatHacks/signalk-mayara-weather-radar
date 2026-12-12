import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export type AccessState = 'none' | 'pending' | 'approved' | 'denied'

interface StoredAccess {
  clientId?: string
  token?: string
  requestHref?: string
}

export interface SignalKAccessOptions {
  /** e.g. http://127.0.0.1:3000 */
  baseUrl: string
  /** File for the client id, pending request and token. */
  stateFile: string
  description: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

/**
 * Read-only access to the local Signal K server's HTTP API. On a secured server a 401 starts a
 * Signal K device access request (Security > Access Requests in the admin UI); once approved
 * the token is kept in the plugin's data directory. The token is sent as a header only.
 */
export class SignalKAccess {
  private stored: StoredAccess
  private denied = false
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number

  constructor(private readonly o: SignalKAccessOptions) {
    this.fetchImpl = o.fetchImpl ?? fetch
    this.timeoutMs = o.timeoutMs ?? 10_000
    this.stored = this.load()
    if (!this.stored.clientId) {
      this.stored.clientId = randomUUID()
      this.save()
    }
  }

  state(): AccessState {
    if (this.stored.token) return 'approved'
    if (this.denied) return 'denied'
    return this.stored.requestHref ? 'pending' : 'none'
  }

  url(pathOrUrl: string): string {
    return new URL(pathOrUrl, this.o.baseUrl).toString()
  }

  /** GET with the token if there is one. A 401 clears a stale token and asks for access. */
  async get(pathOrUrl: string, accept: string): Promise<Response> {
    const headers: Record<string, string> = { accept }
    if (this.stored.token) headers.authorization = `Bearer ${this.stored.token}`
    const res = await this.fetchImpl(this.url(pathOrUrl), { headers, signal: AbortSignal.timeout(this.timeoutMs) })
    if (res.status === 401) {
      if (this.stored.token) {
        this.stored.token = undefined
        this.save()
      }
      await this.requestOrPoll()
    }
    return res
  }

  /** Starts an access request, or checks the pending one. Never throws. */
  async requestOrPoll(): Promise<AccessState> {
    if (this.denied || this.stored.token) return this.state()
    try {
      let reply: unknown
      if (this.stored.requestHref) {
        const res = await this.fetchImpl(this.url(this.stored.requestHref), { signal: AbortSignal.timeout(this.timeoutMs) })
        if (res.status === 404) {
          // the server forgot the request (restart): ask again next time
          this.stored.requestHref = undefined
          this.save()
          return this.state()
        }
        reply = await res.json()
      } else {
        const res = await this.fetchImpl(this.url('/signalk/v1/access/requests'), {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ clientId: this.stored.clientId, description: this.o.description, permissions: 'readonly' }),
          signal: AbortSignal.timeout(this.timeoutMs)
        })
        reply = await res.json()
      }
      this.handle(reply)
    } catch {
      // the server may be starting up; try again later
    }
    return this.state()
  }

  private handle(reply: unknown): void {
    if (typeof reply !== 'object' || reply === null) return
    const r = reply as { state?: string; href?: string; requestId?: string; accessRequest?: { permission?: string; token?: string } }
    if (r.state === 'PENDING') {
      this.stored.requestHref = r.href ?? (r.requestId ? `/signalk/v1/requests/${r.requestId}` : this.stored.requestHref)
    } else if (r.state === 'COMPLETED') {
      this.stored.requestHref = undefined
      if (r.accessRequest?.permission === 'APPROVED' && typeof r.accessRequest.token === 'string') {
        this.stored.token = r.accessRequest.token
      } else if (r.accessRequest?.permission === 'DENIED') {
        this.denied = true
      }
    }
    this.save()
  }

  private load(): StoredAccess {
    try {
      const v = JSON.parse(fs.readFileSync(this.o.stateFile, 'utf8')) as StoredAccess
      return typeof v === 'object' && v !== null ? v : {}
    } catch {
      return {}
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.o.stateFile), { recursive: true })
    const tmp = `${this.o.stateFile}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.stored, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, this.o.stateFile)
  }
}
