/**
 * Plugin configuration: types, defaults, cadence presets, JSON schema, and
 * resolution of the raw stored config into a complete, validated object.
 * See SPEC section 9.
 */

import type { DualRangeChoice } from './mayara/capabilities'

export type CadencePresetName = 'responsive' | 'balanced' | 'relaxed'

export interface CadencePreset {
  /** Seconds between published frames. */
  frameIntervalSec: number
  /** Seconds of spokes merged into one frame. */
  windowSec: number
}

export const CADENCE_PRESETS: Record<CadencePresetName, CadencePreset> = {
  responsive: { frameIntervalSec: 30, windowSec: 15 },
  balanced: { frameIntervalSec: 60, windowSec: 30 },
  relaxed: { frameIntervalSec: 300, windowSec: 60 }
}

export type HttpTransport = 'loopback' | 'pluginRoute'

export interface PluginConfig {
  mayara: {
    /** Base URL of mayara-server, e.g. http://localhost:6502 */
    url: string
    /** Radar id; empty means use the only radar found. */
    radarId: string
    /** Dual-range radar (Navico HALO) and no radar id: use range A, range B or both. */
    dualRange: DualRangeChoice
    /**
     * Open the spoke stream even while the weather switch is off. Mayara keeps the radar
     * transmitting for as long as anyone holds a spoke stream open, so this stops the radar
     * standing down on its own when you leave. Off by default.
     */
    passiveCollection: boolean
  }
  grid: {
    /** Maximum range used for the world grid, nautical miles. */
    maxRangeNm: number
    /** Grid width and height in cells. */
    size: number
  }
  cadence: {
    preset: CadencePresetName
    /** Overrides the preset when set. */
    frameIntervalSec: number | null
    /** Overrides the preset when set. */
    windowSec: number | null
    /** Seconds of frames kept in memory. */
    keepSec: number
  }
  georeference: {
    /**
     * Maximum age of a Signal K heading, seconds. Short: an old heading turns the picture.
     * Only used when Mayara sends no bearing.
     */
    maxHeadingAgeSec: number
    /**
     * Maximum age of a Signal K position, seconds. Longer: servers may repeat an unchanged
     * position only every 10 s, and the boat moves about two cells at most in this time.
     * Only used when Mayara sends no position.
     */
    maxPositionAgeSec: number
  }
  masks: {
    seaClutter: boolean
    /** Radius of the sea clutter ring around the vessel, metres. */
    seaClutterRadiusM: number
    arpa: boolean
    /** Without a coastline chart, treat echo that never moves as land. Off: it also hides lasting rain (D26). */
    persistence: boolean
    /** Time constant for learning which echoes never move (land, fixed objects), minutes. */
    persistenceMinutes: number
    doppler: boolean
    shadow: boolean
  }
  landMask: {
    /** Use the coastline chart of signalk-distance-to-shore when it is installed. */
    enabled: boolean
    /** Signal K chart resource with a `coastline` line layer. */
    chartResourceId: string
    /** Local Signal K server; empty means http://127.0.0.1 on the server's own port. */
    signalKBaseUrl: string
  }
  cells: {
    /** Echo at or above this relative intensity (0..255) can be part of a storm cell. */
    minIntensity: number
    /** Smaller echo areas are not reported as cells, square kilometres. */
    minAreaKm2: number
  }
  weatherSwitch: {
    /** Master switch. When false the plugin never writes to the radar or circuit. */
    enabled: boolean
    /** Signal K path of the switch that powers the radar circuit. Empty: never touched. */
    circuitSwitchPath: string
    /**
     * Name of the radar Mode to set while the switch is on. Empty: Mode is not changed.
     * The right value for a HALO24 is established at install (plan 08).
     */
    modeName: string
    /** Seconds to wait for the radar to become ready before reporting degraded. */
    warmUpTimeoutSec: number
    /** Raise a Signal K notification while the plugin has the radar on. */
    notify: boolean
  }
  http: {
    transport: HttpTransport
    port: number
  }
}

export const DEFAULT_CONFIG: PluginConfig = {
  mayara: { url: 'http://localhost:6502', radarId: '', dualRange: 'B', passiveCollection: false },
  grid: { maxRangeNm: 24, size: 1024 },
  cadence: { preset: 'balanced', frameIntervalSec: null, windowSec: null, keepSec: 7200 },
  georeference: { maxHeadingAgeSec: 2, maxPositionAgeSec: 15 },
  masks: {
    seaClutter: true,
    seaClutterRadiusM: 400,
    arpa: true,
    persistence: false,
    persistenceMinutes: 15,
    doppler: true,
    shadow: true
  },
  landMask: { enabled: true, chartResourceId: 'world-display-z0-z11-runtime-z12', signalKBaseUrl: '' },
  cells: { minIntensity: 112, minAreaKm2: 2 },
  weatherSwitch: {
    enabled: false,
    circuitSwitchPath: '',
    modeName: '',
    warmUpTimeoutSec: 300,
    notify: true
  },
  http: { transport: 'pluginRoute', port: 3910 }
}

export const METERS_PER_NM = 1852

/** Frame cadence after applying overrides to the chosen preset. */
export interface EffectiveCadence extends CadencePreset {
  preset: CadencePresetName
  keepSec: number
}

export function effectiveCadence(config: PluginConfig): EffectiveCadence {
  const base = CADENCE_PRESETS[config.cadence.preset]
  return {
    preset: config.cadence.preset,
    frameIntervalSec: config.cadence.frameIntervalSec ?? base.frameIntervalSec,
    windowSec: config.cadence.windowSec ?? base.windowSec,
    keepSec: config.cadence.keepSec
  }
}

/** Ground size of one grid cell in metres, from range and grid size (grid spans +/- range). */
export function cellSizeMeters(config: PluginConfig): number {
  return (2 * config.grid.maxRangeNm * METERS_PER_NM) / config.grid.size
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function pickString(v: unknown, fallback: string): string {
  return typeof v === 'string' ? v.trim() : fallback
}

function pickBool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback
}

function pickNumber(v: unknown, fallback: number, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback
  return Math.min(max, Math.max(min, v))
}

function pickOptionalNumber(v: unknown, min: number, max: number): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  return Math.min(max, Math.max(min, v))
}

function pickEnum<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback
}

/**
 * Turns whatever the server stored into a complete config. Unknown keys are ignored,
 * wrong types fall back to defaults, numbers are clamped to sane limits. Never throws.
 */
export function resolveConfig(raw: unknown): PluginConfig {
  const d = DEFAULT_CONFIG
  const r = isRecord(raw) ? raw : {}
  const mayara = isRecord(r.mayara) ? r.mayara : {}
  const grid = isRecord(r.grid) ? r.grid : {}
  const cadence = isRecord(r.cadence) ? r.cadence : {}
  const geo = isRecord(r.georeference) ? r.georeference : {}
  const masks = isRecord(r.masks) ? r.masks : {}
  const ws = isRecord(r.weatherSwitch) ? r.weatherSwitch : {}
  const cells = isRecord(r.cells) ? r.cells : {}
  const land = isRecord(r.landMask) ? r.landMask : {}
  const http = isRecord(r.http) ? r.http : {}

  return {
    mayara: {
      url: pickString(mayara.url, d.mayara.url).replace(/\/+$/, '') || d.mayara.url,
      radarId: pickString(mayara.radarId, d.mayara.radarId),
      dualRange: pickEnum(mayara.dualRange, ['A', 'B', 'both'] as const, d.mayara.dualRange),
      passiveCollection: pickBool(mayara.passiveCollection, d.mayara.passiveCollection)
    },
    grid: {
      maxRangeNm: pickNumber(grid.maxRangeNm, d.grid.maxRangeNm, 1, 96),
      size: Math.round(pickNumber(grid.size, d.grid.size, 128, 4096))
    },
    cadence: {
      preset: pickEnum(cadence.preset, ['responsive', 'balanced', 'relaxed'] as const, d.cadence.preset),
      frameIntervalSec: pickOptionalNumber(cadence.frameIntervalSec, 5, 3600),
      windowSec: pickOptionalNumber(cadence.windowSec, 2, 600),
      keepSec: pickNumber(cadence.keepSec, d.cadence.keepSec, 300, 86400)
    },
    georeference: {
      maxHeadingAgeSec: pickNumber(geo.maxHeadingAgeSec, d.georeference.maxHeadingAgeSec, 0.2, 60),
      maxPositionAgeSec: pickNumber(geo.maxPositionAgeSec, d.georeference.maxPositionAgeSec, 0.2, 60)
    },
    masks: {
      seaClutter: pickBool(masks.seaClutter, d.masks.seaClutter),
      seaClutterRadiusM: pickNumber(masks.seaClutterRadiusM, d.masks.seaClutterRadiusM, 0, 5000),
      arpa: pickBool(masks.arpa, d.masks.arpa),
      persistence: pickBool(masks.persistence, d.masks.persistence),
      persistenceMinutes: pickNumber(masks.persistenceMinutes, d.masks.persistenceMinutes, 1, 240),
      doppler: pickBool(masks.doppler, d.masks.doppler),
      shadow: pickBool(masks.shadow, d.masks.shadow)
    },
    landMask: {
      enabled: pickBool(land.enabled, d.landMask.enabled),
      chartResourceId: pickString(land.chartResourceId, d.landMask.chartResourceId) || d.landMask.chartResourceId,
      signalKBaseUrl: pickString(land.signalKBaseUrl, d.landMask.signalKBaseUrl).replace(/\/+$/, '')
    },
    cells: {
      minIntensity: Math.round(pickNumber(cells.minIntensity, d.cells.minIntensity, 1, 255)),
      minAreaKm2: pickNumber(cells.minAreaKm2, d.cells.minAreaKm2, 0.1, 1000)
    },
    weatherSwitch: {
      enabled: pickBool(ws.enabled, d.weatherSwitch.enabled),
      circuitSwitchPath: pickString(ws.circuitSwitchPath, d.weatherSwitch.circuitSwitchPath),
      modeName: pickString(ws.modeName, d.weatherSwitch.modeName),
      warmUpTimeoutSec: pickNumber(ws.warmUpTimeoutSec, d.weatherSwitch.warmUpTimeoutSec, 10, 1800),
      notify: pickBool(ws.notify, d.weatherSwitch.notify)
    },
    http: {
      transport: pickEnum(http.transport, ['loopback', 'pluginRoute'] as const, d.http.transport),
      port: Math.round(pickNumber(http.port, d.http.port, 1024, 65535))
    }
  }
}

/** JSON schema for the Signal K admin UI plugin configuration screen. */
export function configSchema(): object {
  const d = DEFAULT_CONFIG
  return {
    type: 'object',
    properties: {
      mayara: {
        type: 'object',
        title: 'Mayara server',
        properties: {
          url: { type: 'string', title: 'mayara-server URL', default: d.mayara.url },
          radarId: {
            type: 'string',
            title: 'Radar id',
            description: 'Leave empty to use the only radar found. A radar id set here is used on its own, and the dual-range setting below does not apply.',
            default: d.mayara.radarId
          },
          dualRange: {
            type: 'string',
            title: 'Dual-range radar: which range to use',
            description:
              'For a radar with two ranges, such as a Navico HALO, which Mayara lists as two radars (A and B). ' +
              'Range B: if B sends nothing for 30 s (dual range not in use), range A is read until B sends again. ' +
              'Both reads the two ranges into one picture. In every case except range A, the weather mode switch controls range B.',
            enum: ['B', 'A', 'both'],
            enumNames: ['Range B (second)', 'Range A (first)', 'Both ranges'],
            default: d.mayara.dualRange
          },
          passiveCollection: {
            type: 'boolean',
            title: 'Collect radar data even when the weather switch is off',
            description:
              'Mayara keeps the radar transmitting while any client holds the spoke stream open. ' +
              'With this on, the plugin keeps it open and the radar will not stand down by itself. ' +
              'Leave off unless you want weather data from a radar you operate by hand.',
            default: d.mayara.passiveCollection
          }
        }
      },
      grid: {
        type: 'object',
        title: 'Grid',
        properties: {
          maxRangeNm: { type: 'number', title: 'Maximum range (nm)', default: d.grid.maxRangeNm },
          size: { type: 'integer', title: 'Grid size (cells per side)', default: d.grid.size }
        }
      },
      cadence: {
        type: 'object',
        title: 'Frame cadence',
        properties: {
          preset: {
            type: 'string',
            title: 'Preset',
            enum: ['responsive', 'balanced', 'relaxed'],
            enumNames: ['Responsive (30 s frames)', 'Balanced (60 s frames)', 'Relaxed (5 min frames)'],
            default: d.cadence.preset
          },
          frameIntervalSec: { type: 'number', title: 'Frame interval override (s)' },
          windowSec: { type: 'number', title: 'Accumulation window override (s)' },
          keepSec: { type: 'number', title: 'History kept in memory (s)', default: d.cadence.keepSec }
        }
      },
      georeference: {
        type: 'object',
        title: 'Georeferencing',
        properties: {
          maxHeadingAgeSec: {
            type: 'number',
            title: 'Maximum age of heading (s)',
            description: 'Used only when Mayara sends no bearing. Keep this short: an old heading turns the whole picture.',
            default: d.georeference.maxHeadingAgeSec
          },
          maxPositionAgeSec: {
            type: 'number',
            title: 'Maximum age of position (s)',
            description: 'Used only when Mayara sends no position. Some servers repeat an unchanged position only every 10 s.',
            default: d.georeference.maxPositionAgeSec
          }
        }
      },
      masks: {
        type: 'object',
        title: 'Masks',
        properties: {
          seaClutter: { type: 'boolean', title: 'Mask sea clutter near the vessel', default: d.masks.seaClutter },
          seaClutterRadiusM: {
            type: 'number',
            title: 'Sea clutter radius (m)',
            default: d.masks.seaClutterRadiusM
          },
          arpa: { type: 'boolean', title: 'Mask ARPA targets', default: d.masks.arpa },
          persistence: { type: 'boolean', title: 'Without a coastline chart: mask echo that never moves', description: 'Hides land and fixed objects, but also a storm or long-lasting rain that stays in place. Not used while the coastline chart is available.', default: d.masks.persistence },
          persistenceMinutes: {
            type: 'number',
            title: 'Stationary echo learning time (minutes)',
            description: 'Echoes that stay put for about twice this long are treated as land or fixed objects.',
            default: d.masks.persistenceMinutes
          },
          doppler: { type: 'boolean', title: 'Use Doppler to separate rain from clutter', default: d.masks.doppler },
          shadow: { type: 'boolean', title: 'Mark shadowed areas as unknown', default: d.masks.shadow }
        }
      },
      landMask: {
        type: 'object',
        title: 'Land mask',
        description: 'Uses the coastline chart of signalk-distance-to-shore when installed. Recommended: without it, land can show up as storm cells and cause false alarms.',
        properties: {
          enabled: { type: 'boolean', title: 'Use the coastline chart when installed', default: d.landMask.enabled },
          chartResourceId: { type: 'string', title: 'Coastline chart resource id', default: d.landMask.chartResourceId },
          signalKBaseUrl: {
            type: 'string',
            title: 'Signal K server URL for chart access',
            description: 'Leave empty for this server on 127.0.0.1. Set an https URL if Signal K only serves https.',
            default: d.landMask.signalKBaseUrl
          }
        }
      },
      cells: {
        type: 'object',
        title: 'Storm cells',
        description: 'Cells are what Storm Intelligence tracks. Every cell counts as severe there, so these two settings decide what raises its alarms.',
        properties: {
          minIntensity: {
            type: 'integer',
            title: 'Minimum echo strength (1 to 255, relative)',
            default: d.cells.minIntensity
          },
          minAreaKm2: { type: 'number', title: 'Minimum cell area (square km)', default: d.cells.minAreaKm2 }
        }
      },
      weatherSwitch: {
        type: 'object',
        title: 'Weather mode switch',
        description:
          'When enabled, the plugin may switch on the radar circuit, set transmit and apply weather settings, ' +
          'and restores only what it changed when it stops. When disabled the plugin never writes to the radar.',
        properties: {
          enabled: { type: 'boolean', title: 'Enable weather mode switch', default: d.weatherSwitch.enabled },
          circuitSwitchPath: {
            type: 'string',
            title: 'Radar circuit switch (Signal K path)',
            description: 'Leave empty if the plugin must never switch the radar circuit.',
            default: d.weatherSwitch.circuitSwitchPath
          },
          modeName: {
            type: 'string',
            title: 'Radar mode to use for weather',
            description: 'HALO mode name (Custom, Harbour, Offshore, Buoy, Weather, Bird, Bird+) or the number Mayara uses. Leave empty to leave the radar mode unchanged.',
            default: d.weatherSwitch.modeName
          },
          warmUpTimeoutSec: {
            type: 'number',
            title: 'Warm-up timeout (s)',
            default: d.weatherSwitch.warmUpTimeoutSec
          },
          notify: {
            type: 'boolean',
            title: 'Raise a notification while the plugin has the radar on',
            default: d.weatherSwitch.notify
          }
        }
      },
      http: {
        type: 'object',
        title: 'Tile server',
        properties: {
          transport: {
            type: 'string',
            title: 'Transport',
            description: 'The plugin route is reachable for read-only users; on a secured server Storm Intelligence needs a read-only token for it. The loopback listener needs no login but opens a port on 127.0.0.1.',
            enum: ['pluginRoute', 'loopback'],
            enumNames: ['Signal K plugin route (read-only users)', 'Loopback listener (127.0.0.1)'],
            default: d.http.transport
          },
          port: { type: 'integer', title: 'Loopback port (loopback transport only)', default: d.http.port }
        }
      }
    }
  }
}
