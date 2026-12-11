import * as protobuf from 'protobufjs'
import { RADAR_MESSAGE_PROTO } from './schema'

/** One radial of samples as sent by Mayara. See src/proto/RadarMessage.proto. */
export interface Spoke {
  /** Spoke index from the bow, clockwise, in [0, spokesPerRevolution). */
  angle: number
  /** Spoke index from true north when the server supplies it. */
  bearing?: number
  /** Range in metres of the last sample in `data`. */
  rangeM: number
  /** Milliseconds since the Unix epoch when the spoke was generated or received. */
  timeMs?: number
  /** Radar position when the spoke was generated. */
  lat?: number
  lon?: number
  /** Raw bytes, interpreted through the legend. */
  data: Uint8Array
}

export interface RadarGeometry {
  spokesPerRevolution: number
  maxSpokeLength: number
}

export interface DecodeResult {
  spokes: Spoke[]
  /** Spokes dropped as invalid, by reason. */
  rejected: Record<string, number>
}

/** Hard limits so a malformed or hostile frame cannot exhaust memory. */
export const MAX_FRAME_BYTES = 4 * 1024 * 1024
export const MAX_SPOKES_PER_MESSAGE = 4096
const MAX_RANGE_M = 500_000

const messageType = protobuf.parse(RADAR_MESSAGE_PROTO).root.lookupType('RadarMessage')

/** Test helper: encodes spokes the way Mayara does. */
export function encodeSpokeMessage(spokes: Array<Record<string, unknown>>): Uint8Array {
  const msg = messageType.create({ spokes })
  return messageType.encode(msg).finish()
}

type Raw = {
  angle?: number
  bearing?: number | null
  range?: number
  time?: number | { toNumber(): number } | null
  lat?: number | null
  lon?: number | null
  data?: Uint8Array
}

function toNumber(v: number | { toNumber(): number } | null | undefined): number | undefined {
  if (v === null || v === undefined) return undefined
  return typeof v === 'number' ? v : v.toNumber()
}

/**
 * Value of an optional field, or undefined when the server did not send it. protobufjs puts
 * a default (0, or a zero Long for 64 bit fields) on the prototype of absent fields, so
 * presence is an own property check, not a null check.
 */
function sent<T>(raw: Raw, key: keyof Raw): T | undefined {
  if (!Object.prototype.hasOwnProperty.call(raw, key)) return undefined
  const v = raw[key] as T | null | undefined
  return v === null ? undefined : v
}

function count(rejected: Record<string, number>, reason: string): void {
  rejected[reason] = (rejected[reason] ?? 0) + 1
}

/**
 * Decodes one WebSocket message. Never throws: a malformed frame yields no spokes and a
 * rejection count, because the bytes come from the network and are untrusted.
 */
export function decodeSpokes(frame: Uint8Array, geometry: RadarGeometry): DecodeResult {
  const rejected: Record<string, number> = {}
  if (frame.byteLength === 0) return { spokes: [], rejected }
  if (frame.byteLength > MAX_FRAME_BYTES) {
    count(rejected, 'frameTooLarge')
    return { spokes: [], rejected }
  }

  let decoded: { spokes?: Raw[] }
  try {
    decoded = messageType.decode(frame) as unknown as { spokes?: Raw[] }
  } catch {
    count(rejected, 'malformedFrame')
    return { spokes: [], rejected }
  }

  const raw = decoded.spokes ?? []
  if (raw.length > MAX_SPOKES_PER_MESSAGE) {
    count(rejected, 'tooManySpokes')
    return { spokes: [], rejected }
  }

  const spokes: Spoke[] = []
  for (const r of raw) {
    const angle = r.angle ?? 0
    if (!Number.isInteger(angle) || angle < 0 || angle >= geometry.spokesPerRevolution) {
      count(rejected, 'angleOutOfRange')
      continue
    }
    const bearing = sent<number>(r, 'bearing')
    if (bearing !== undefined && (!Number.isInteger(bearing) || bearing < 0 || bearing >= geometry.spokesPerRevolution)) {
      count(rejected, 'bearingOutOfRange')
      continue
    }
    const rangeM = r.range ?? 0
    if (!Number.isFinite(rangeM) || rangeM <= 0 || rangeM > MAX_RANGE_M) {
      count(rejected, 'rangeOutOfRange')
      continue
    }
    const data = r.data ?? new Uint8Array(0)
    if (data.length === 0) {
      count(rejected, 'emptyData')
      continue
    }
    if (data.length > geometry.maxSpokeLength) {
      count(rejected, 'spokeTooLong')
      continue
    }
    const lat = sent<number>(r, 'lat')
    const lon = sent<number>(r, 'lon')
    if ((lat !== undefined && !(lat >= -90 && lat <= 90)) || (lon !== undefined && !(lon >= -180 && lon <= 180))) {
      count(rejected, 'positionOutOfRange')
      continue
    }
    let timeMs = toNumber(sent<number | { toNumber(): number }>(r, 'time'))
    // A zero timestamp cannot be a real time: treat it as "not sent".
    if (timeMs === 0) timeMs = undefined
    if (timeMs !== undefined && (!Number.isFinite(timeMs) || timeMs < 0)) {
      count(rejected, 'timeInvalid')
      continue
    }

    const spoke: Spoke = { angle, rangeM, data }
    if (bearing !== undefined) spoke.bearing = bearing
    if (timeMs !== undefined) spoke.timeMs = timeMs
    // lat and lon only mean something together
    if (lat !== undefined && lon !== undefined) {
      spoke.lat = lat
      spoke.lon = lon
    }
    spokes.push(spoke)
  }
  return { spokes, rejected }
}
