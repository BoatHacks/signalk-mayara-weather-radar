import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  MAX_FRAME_BYTES,
  MAX_SPOKES_PER_MESSAGE,
  decodeSpokes,
  encodeSpokeMessage
} from '../../../src/mayara/decoder'
import { RADAR_MESSAGE_PROTO } from '../../../src/mayara/schema'

const GEOMETRY = { spokesPerRevolution: 2048, maxSpokeLength: 1024 }
const bytes = (n: number, v = 1) => new Uint8Array(n).fill(v)

describe('schema', () => {
  it('embedded schema equals the vendored .proto file', () => {
    const file = readFileSync(join(__dirname, '../../../src/proto/RadarMessage.proto'), 'utf8').replace(/\r\n/g, '\n')
    expect(RADAR_MESSAGE_PROTO).toBe(file)
  })
})

describe('decodeSpokes', () => {
  it('round trips a spoke with every field', () => {
    const frame = encodeSpokeMessage([
      { angle: 100, bearing: 500, range: 5556, time: 1_700_000_000_123, lat: 43.5, lon: 16.25, data: bytes(64, 7) }
    ])
    const { spokes, rejected } = decodeSpokes(frame, GEOMETRY)
    expect(rejected).toEqual({})
    expect(spokes).toHaveLength(1)
    const s = spokes[0]!
    expect(s.angle).toBe(100)
    expect(s.bearing).toBe(500)
    expect(s.rangeM).toBe(5556)
    expect(s.timeMs).toBe(1_700_000_000_123)
    expect(s.lat).toBeCloseTo(43.5)
    expect(s.lon).toBeCloseTo(16.25)
    expect(Array.from(s.data)).toEqual(Array.from(bytes(64, 7)))
  })

  it('leaves optional fields undefined when the server does not send them', () => {
    const frame = encodeSpokeMessage([{ angle: 3, range: 1000, data: bytes(8) }])
    const s = decodeSpokes(frame, GEOMETRY).spokes[0]!
    expect(s.bearing).toBeUndefined()
    expect(s.timeMs).toBeUndefined()
    expect(s.lat).toBeUndefined()
    expect(s.lon).toBeUndefined()
  })

  it('treats a zero time as not sent, and a zero bearing as a real bearing', () => {
    const frame = encodeSpokeMessage([{ angle: 3, bearing: 0, range: 1000, time: 0, data: bytes(8) }])
    const s = decodeSpokes(frame, GEOMETRY).spokes[0]!
    expect(s.timeMs).toBeUndefined()
    expect(s.bearing).toBe(0)
  })

  it('accepts several spokes in one message', () => {
    const frame = encodeSpokeMessage([0, 1, 2].map((angle) => ({ angle, range: 1000, data: bytes(8) })))
    expect(decodeSpokes(frame, GEOMETRY).spokes.map((s) => s.angle)).toEqual([0, 1, 2])
  })

  it('rejects spokes with angle at or beyond spokesPerRevolution', () => {
    const frame = encodeSpokeMessage([
      { angle: 2047, range: 1000, data: bytes(8) },
      { angle: 2048, range: 1000, data: bytes(8) }
    ])
    const r = decodeSpokes(frame, GEOMETRY)
    expect(r.spokes.map((s) => s.angle)).toEqual([2047])
    expect(r.rejected).toEqual({ angleOutOfRange: 1 })
  })

  it('rejects bearing out of range', () => {
    const frame = encodeSpokeMessage([{ angle: 1, bearing: 2048, range: 1000, data: bytes(8) }])
    expect(decodeSpokes(frame, GEOMETRY).rejected).toEqual({ bearingOutOfRange: 1 })
  })

  it('rejects zero, negative-like and absurd ranges', () => {
    const frame = encodeSpokeMessage([
      { angle: 1, range: 0, data: bytes(8) },
      { angle: 2, range: 600_000, data: bytes(8) }
    ])
    expect(decodeSpokes(frame, GEOMETRY).rejected).toEqual({ rangeOutOfRange: 2 })
  })

  it('rejects empty and over-long data', () => {
    const frame = encodeSpokeMessage([
      { angle: 1, range: 1000, data: new Uint8Array(0) },
      { angle: 2, range: 1000, data: bytes(1025) },
      { angle: 3, range: 1000, data: bytes(1024) }
    ])
    const r = decodeSpokes(frame, GEOMETRY)
    expect(r.spokes.map((s) => s.angle)).toEqual([3])
    expect(r.rejected).toEqual({ emptyData: 1, spokeTooLong: 1 })
  })

  it('rejects impossible positions', () => {
    const frame = encodeSpokeMessage([
      { angle: 1, range: 1000, data: bytes(8), lat: 95, lon: 10 },
      { angle: 2, range: 1000, data: bytes(8), lat: 10, lon: 181 },
      { angle: 3, range: 1000, data: bytes(8), lat: Number.NaN, lon: 10 }
    ])
    expect(decodeSpokes(frame, GEOMETRY).rejected).toEqual({ positionOutOfRange: 3 })
  })

  it('drops a lone latitude or longitude instead of using half a position', () => {
    const frame = encodeSpokeMessage([{ angle: 1, range: 1000, data: bytes(8), lat: 43.5 }])
    const s = decodeSpokes(frame, GEOMETRY).spokes[0]!
    expect(s.lat).toBeUndefined()
    expect(s.lon).toBeUndefined()
  })

  it('never throws on malformed bytes', () => {
    for (const junk of [
      new Uint8Array([0xff, 0xff, 0xff]),
      new Uint8Array([0x12, 0xff, 0x01]),
      new Uint8Array([0x12, 0x05, 0x01])
    ]) {
      const r = decodeSpokes(junk, GEOMETRY)
      expect(r.spokes).toEqual([])
      expect(r.rejected).toEqual({ malformedFrame: 1 })
    }
  })

  it('returns nothing for an empty frame', () => {
    expect(decodeSpokes(new Uint8Array(0), GEOMETRY)).toEqual({ spokes: [], rejected: {} })
  })

  it('refuses oversize frames without decoding them', () => {
    const r = decodeSpokes(new Uint8Array(MAX_FRAME_BYTES + 1), GEOMETRY)
    expect(r.spokes).toEqual([])
    expect(r.rejected).toEqual({ frameTooLarge: 1 })
  })

  it('refuses messages with too many spokes', () => {
    const many = Array.from({ length: MAX_SPOKES_PER_MESSAGE + 1 }, () => ({
      angle: 1,
      range: 1000,
      data: bytes(1)
    }))
    const r = decodeSpokes(encodeSpokeMessage(many), GEOMETRY)
    expect(r.spokes).toEqual([])
    expect(r.rejected).toEqual({ tooManySpokes: 1 })
  })
})
