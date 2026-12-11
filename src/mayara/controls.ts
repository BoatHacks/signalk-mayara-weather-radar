import type { PowerState, RadarControlPort } from '../weather/types'

const API_BASE = '/signalk/v2/api/vessels/self/radars'
const POWER_BY_NUMBER: readonly PowerState[] = ['off', 'standby', 'transmit', 'preparing', 'fault']
const POWER_VALUE = { standby: 1, transmit: 2 } as const

/** Reads Mayara's power value, which may come as a number or a name. */
export function parsePower(raw: unknown): PowerState | undefined {
  const v = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>).value : raw
  if (typeof v === 'number' && Number.isInteger(v)) return POWER_BY_NUMBER[v]
  if (typeof v === 'string') {
    const s = v.toLowerCase()
    if (/^\d$/.test(s)) return POWER_BY_NUMBER[Number(s)]
    return (POWER_BY_NUMBER as readonly string[]).includes(s) ? (s as PowerState) : undefined
  }
  return undefined
}

export interface MayaraControlsOptions {
  baseUrl: string
  /** Current radar id, from the read-only client's discovery. Undefined until discovered. */
  radarId: () => string | undefined
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

/**
 * Control reads and writes through Mayara's REST API (`GET/PUT .../radars/{id}/controls/{cid}`,
 * body `{"value": ...}`). Only the weather mode controller gets one of these. Reads never
 * throw: a failed read is "unknown".
 */
export class MayaraControls implements RadarControlPort {
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number

  constructor(private readonly o: MayaraControlsOptions) {
    this.baseUrl = o.baseUrl.replace(/\/+$/, '')
    this.fetchImpl = o.fetchImpl ?? fetch
    this.timeoutMs = o.timeoutMs ?? 5000
  }

  private url(cid: string): string | undefined {
    const id = this.o.radarId()
    if (!id) return undefined
    return `${this.baseUrl}${API_BASE}/${encodeURIComponent(id)}/controls/${cid}`
  }

  private async read(cid: string): Promise<unknown> {
    const url = this.url(cid)
    if (!url) return undefined
    try {
      const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(this.timeoutMs), headers: { accept: 'application/json' } })
      if (!res.ok) return undefined
      return await res.json()
    } catch {
      return undefined
    }
  }

  private async write(cid: string, value: number): Promise<void> {
    const url = this.url(cid)
    if (!url) throw new Error('radar not discovered, cannot set ' + cid)
    const res = await this.fetchImpl(url, {
      method: 'PUT',
      signal: AbortSignal.timeout(this.timeoutMs),
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ value })
    })
    if (!res.ok) throw new Error(`setting ${cid} answered HTTP ${res.status}`)
  }

  async readPower(): Promise<PowerState | undefined> {
    return parsePower(await this.read('power'))
  }

  async readMode(): Promise<number | undefined> {
    const raw = await this.read('mode')
    const v = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>).value : undefined
    if (typeof v === 'number' && Number.isFinite(v)) return v
    if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v)
    return undefined
  }

  setPower(state: 'standby' | 'transmit'): Promise<void> {
    return this.write('power', POWER_VALUE[state])
  }

  setMode(value: number): Promise<void> {
    return this.write('mode', value)
  }
}
