/**
 * Synthetic radar scenes for tests: echoes fixed in the world, a vessel that may move and
 * turn, and spokes generated from that. Sampling uses great circle distance on the sphere,
 * independent of the mercator code under test.
 */
import { destination, distanceMeters } from '../../src/geo/projection'
import type { Spoke } from '../../src/mayara/decoder'
import { parseLegend, type PixelMap } from '../../src/mayara/legend'

export interface Circle {
  lat: number
  lon: number
  radiusM: number
  /** Legend byte written where the circle is. */
  value: number
}

export interface Vessel {
  lat: number
  lon: number
  headingDeg: number
}

export interface RadarSpec {
  spokesPerRevolution: number
  samplesPerSpoke: number
  rangeM: number
}

export interface SweepOptions {
  /** Include Mayara's true bearing on each spoke. */
  withBearing?: boolean
  /** Include Mayara's radar position on each spoke. */
  withPosition?: boolean
  /** Spoke timestamp. */
  timeMs?: number
}

/** 16 normal levels: byte 0 is no echo, byte 15 is the strongest (intensity 255). */
export function testPixelMap(): PixelMap {
  const pixels = Array.from({ length: 16 }, () => ({ type: 'normal', color: '#000000ff' }))
  return parseLegend({ pixels }) as PixelMap
}

export const ECHO_BYTE = 15

/** One full revolution. `vessel` may be a function of the spoke index to model movement during the sweep. */
export function sweep(
  scene: Circle[],
  vessel: Vessel | ((spokeIndex: number) => Vessel),
  radar: RadarSpec,
  options: SweepOptions = {}
): Spoke[] {
  const spokes: Spoke[] = []
  for (let a = 0; a < radar.spokesPerRevolution; a++) {
    const v = typeof vessel === 'function' ? vessel(a) : vessel
    const trueBearingDeg = (v.headingDeg + (a * 360) / radar.spokesPerRevolution) % 360
    const data = new Uint8Array(radar.samplesPerSpoke)
    for (let k = 0; k < radar.samplesPerSpoke; k++) {
      const r = ((k + 1) / radar.samplesPerSpoke) * radar.rangeM
      const p = destination(v.lat, v.lon, (trueBearingDeg * Math.PI) / 180, r)
      for (const c of scene) {
        if (distanceMeters(p, c) <= c.radiusM) {
          data[k] = c.value
          break
        }
      }
    }
    const spoke: Spoke = { angle: a, rangeM: radar.rangeM, data }
    if (options.withBearing) {
      spoke.bearing = Math.round((trueBearingDeg / 360) * radar.spokesPerRevolution) % radar.spokesPerRevolution
    }
    if (options.withPosition) {
      spoke.lat = v.lat
      spoke.lon = v.lon
    }
    if (options.timeMs !== undefined) spoke.timeMs = options.timeMs
    spokes.push(spoke)
  }
  return spokes
}

/** A single bright sample at a given range on every spoke: a ring around the radar. */
export function ringSweep(
  vessel: Vessel,
  radar: RadarSpec,
  ringRangeM: number,
  value: number
): Spoke[] {
  const k = Math.round((ringRangeM / radar.rangeM) * radar.samplesPerSpoke) - 1
  const spokes: Spoke[] = []
  for (let a = 0; a < radar.spokesPerRevolution; a++) {
    const data = new Uint8Array(radar.samplesPerSpoke)
    data[k] = value
    spokes.push({
      angle: a,
      bearing: Math.round(((vessel.headingDeg + (a * 360) / radar.spokesPerRevolution) % 360) / 360 * radar.spokesPerRevolution) % radar.spokesPerRevolution,
      lat: vessel.lat,
      lon: vessel.lon,
      rangeM: radar.rangeM,
      data
    })
  }
  return spokes
}
