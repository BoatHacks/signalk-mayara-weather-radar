import type { Spoke } from '../mayara/decoder'
import { FixTracker, type Position } from './fix-tracker'
import { destination, toMercator, toRad } from './projection'

export type GeoFailure = 'noPosition' | 'noHeading'

/** A spoke placed in Web Mercator space: a straight segment from the radar to the last sample. */
export interface GeoSpoke {
  /** Mercator position of the radar. */
  x0: number
  y0: number
  /** Mercator position of the last sample. */
  x1: number
  y1: number
  /** Radar position. */
  lat: number
  lon: number
  /** Ground range in metres of the last sample. */
  rangeM: number
  /** Number of samples in the spoke. */
  length: number
  /** Angular width of one spoke in radians. */
  spokeWidthRad: number
}

export interface GeoContext {
  spokesPerRevolution: number
  positions: FixTracker<Position>
  /** True heading in degrees. */
  headings: FixTracker<number>
  maxHeadingAgeMs: number
  maxPositionAgeMs: number
}

/**
 * Places a spoke on the map (SPEC 13.2). Mayara's own bearing, lat and lon are used when it
 * sent them; otherwise Signal K position and heading, looked up at the spoke's time.
 * Mayara's bearing alignment and antenna offsets are not applied again: they are radar
 * controls and are already in the data.
 */
export function georeferenceSpoke(spoke: Spoke, timeMs: number, ctx: GeoContext): GeoSpoke | GeoFailure {
  const spr = ctx.spokesPerRevolution

  let lat: number
  let lon: number
  if (spoke.lat !== undefined && spoke.lon !== undefined) {
    lat = spoke.lat
    lon = spoke.lon
  } else {
    const p = ctx.positions.at(timeMs, ctx.maxPositionAgeMs)
    if (!p) return 'noPosition'
    lat = p.lat
    lon = p.lon
  }

  let bearingRad: number
  if (spoke.bearing !== undefined) {
    bearingRad = (spoke.bearing * 2 * Math.PI) / spr
  } else {
    const heading = ctx.headings.at(timeMs, ctx.maxHeadingAgeMs)
    if (heading === undefined) return 'noHeading'
    bearingRad = toRad(heading) + (spoke.angle * 2 * Math.PI) / spr
  }

  const end = destination(lat, lon, bearingRad, spoke.rangeM)
  const start = toMercator(lat, lon)
  const stop = toMercator(end.lat, end.lon)

  // If the end point wrapped across the antimeridian, unwrap it so the segment stays short.
  let x1 = stop.x
  const half = Math.PI * 6378137
  if (x1 - start.x > half) x1 -= 2 * half
  else if (start.x - x1 > half) x1 += 2 * half

  return {
    x0: start.x,
    y0: start.y,
    x1,
    y1: stop.y,
    lat,
    lon,
    rangeM: spoke.rangeM,
    length: spoke.data.length,
    spokeWidthRad: (2 * Math.PI) / spr
  }
}
