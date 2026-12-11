import type { ServerAPI } from '@signalk/server-api'
import type { CircuitPort, Notifier } from '../weather/types'

export const NOTIFICATION_PATH = 'notifications.radar.weatherMode'

/** Reads a switch value as on or off. Accepts booleans, 0/1 and "on"/"off"; anything else is unknown. */
export function switchIsOn(raw: unknown): boolean | undefined {
  const v = typeof raw === 'object' && raw !== null && 'value' in raw ? (raw as { value: unknown }).value : raw
  if (typeof v === 'boolean') return v
  if (v === 0 || v === 1) return v === 1
  if (v === 'on' || v === 'off') return v === 'on'
  return undefined
}

/**
 * The radar circuit as a Signal K switch: read with getSelfPath, written with a Signal K PUT.
 * The written value keeps the type the switch reports (number or boolean). How the boat's
 * switches really behave is confirmed at install (SPEC 13.9).
 */
export class SignalKCircuit implements CircuitPort {
  constructor(
    private readonly app: Pick<ServerAPI, 'getSelfPath' | 'putSelfPath'>,
    private readonly path: string
  ) {}

  read(): boolean | undefined {
    return switchIsOn(this.app.getSelfPath(this.path))
  }

  async set(on: boolean): Promise<void> {
    const raw = this.app.getSelfPath(this.path)
    const current = typeof raw === 'object' && raw !== null && 'value' in raw ? (raw as { value: unknown }).value : raw
    const value = typeof current === 'number' ? (on ? 1 : 0) : on
    const result = await this.app.putSelfPath(this.path, value, () => undefined)
    const r = result as { state?: string; statusCode?: number; message?: string } | undefined
    if (r && typeof r.statusCode === 'number' && r.statusCode >= 400) {
      throw new Error(`switching ${this.path} failed: ${r.message ?? r.statusCode}`)
    }
  }
}

type NotificationsCapable = { notifications?: { raise: (o: never) => string; clear: (id: string) => void } }

/**
 * The single weather-mode notification. Uses the server's notifications API when present,
 * otherwise a plain notification delta. Does nothing when switched off in the settings.
 */
export class SignalKNotifier implements Notifier {
  private id: string | undefined
  private raisedByDelta = false

  constructor(
    private readonly app: Pick<ServerAPI, 'handleMessage'> & NotificationsCapable,
    private readonly pluginId: string,
    private readonly enabled: boolean
  ) {}

  raise(message: string): void {
    if (!this.enabled) return
    const api = this.app.notifications
    if (api && typeof api.raise === 'function') {
      try {
        if (this.id) api.clear(this.id)
        this.id = api.raise({ state: 'warn', message, path: NOTIFICATION_PATH } as never)
        return
      } catch {
        // notification manager disabled: fall through to a delta
      }
    }
    this.delta({ state: 'warn', method: ['visual'], message })
    this.raisedByDelta = true
  }

  clear(): void {
    if (!this.enabled) return
    if (this.id) {
      try {
        this.app.notifications?.clear(this.id)
      } catch {
        // ignore
      }
      this.id = undefined
    }
    if (this.raisedByDelta) {
      this.delta({ state: 'normal', method: [], message: 'Radar no longer in weather use by this plugin' })
      this.raisedByDelta = false
    }
  }

  private delta(value: Record<string, unknown>): void {
    this.app.handleMessage(this.pluginId, {
      updates: [{ values: [{ path: NOTIFICATION_PATH, value }] }]
    } as never)
  }
}
