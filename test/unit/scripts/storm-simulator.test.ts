import path from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain JavaScript without types
import { offset, readClip } from '../../../scripts/storm/clip.mjs'
// @ts-expect-error plain JavaScript without types
import { fromGrid, toGrid } from '../../../scripts/storm/dwd.mjs'
// @ts-expect-error plain JavaScript without types
import { toOperaGrid } from '../../../scripts/storm/opera.mjs'
// @ts-expect-error plain JavaScript without types
import { StormField, sweep } from '../../../scripts/storm/simulator.mjs'
import { distanceMeters } from '../../../src/geo/projection'

const SIZE = 61
const START = Date.UTC(2025, 0, 1)

/** Two pictures 5 minutes apart: a 5 x 5 km block 10 km north that moves 4 km east. */
function movingBlock() {
  const picture = (east: number) => {
    const p = new Uint8Array(SIZE * SIZE)
    for (let r = 38; r <= 42; r++) for (let c = 28 + east; c <= 32 + east; c++) p[r * SIZE + c] = 50
    return p
  }
  return new StormField({
    header: { size: SIZE, cellM: 1000, times: [START, START + 300_000] },
    frames: [picture(0), picture(4)]
  })
}

describe('storm simulator', () => {
  it('places the RADOLAN grid where DWD says it is', () => {
    const corner = fromGrid(0, 0)
    expect(corner.lat).toBeCloseTo(46.9526, 3)
    expect(corner.lon).toBeCloseTo(3.5889, 3)
    const g = toGrid(51, 9)
    expect(g.col).toBeCloseTo(450, 2)
    expect(g.row).toBeCloseTo(450, 2)
  })

  it('places the OPERA grid where its files say it is', () => {
    const upperLeft = toOperaGrid(67.0228327624372, -39.5357864125034)
    expect(upperLeft.col).toBeCloseTo(0, 3)
    expect(upperLeft.row).toBeCloseTo(0, 3)
    const lowerRight = toOperaGrid(31.987650276733, 29.421038635578)
    expect(lowerRight.col).toBeCloseTo(3800, 3)
    expect(lowerRight.row).toBeCloseTo(4400, 3)
  })

  it('offsets a position by the distance asked for', () => {
    const p = offset(53.5, 7.8, 30_000, -20_000)
    expect(distanceMeters({ lat: 53.5, lon: 7.8 }, p)).toBeCloseTo(Math.hypot(30_000, 20_000), 0)
  })

  it('moves rain between two pictures instead of fading it', () => {
    const half = movingBlock().truth(START + 150_000)
    expect(half).toHaveLength(1)
    expect(half[0].eastM).toBeCloseTo(2000, -2)
    expect(half[0].northM).toBeCloseTo(10_000, -2)
    expect(half[0].maxDbz).toBe(50)
  })

  it('sends the echo on the right bearing and at the right distance, with a turned bow', () => {
    const spokes = sweep(movingBlock(), START, { headingDeg: 90 })
    expect(spokes).toHaveLength(2048)
    const sum = (s: { data: Uint8Array }) => s.data.reduce((a: number, b: number) => a + b, 0)
    const north = spokes.find((s: { bearing: number }) => s.bearing === 0)
    expect(north.angle).toBe(1536) // north is 90 degrees to port
    const peak = north.data.indexOf(Math.max(...north.data))
    const metres = (peak * north.range) / 1024
    expect(metres).toBeGreaterThan(7000)
    expect(metres).toBeLessThan(13_000)
    expect(sum(spokes.find((s: { bearing: number }) => s.bearing === 1024))).toBe(0)
  })

  it('reads the clip in the repository', () => {
    const { header, frames } = readClip(path.join(__dirname, '../../../scripts/storm/clips/2025-07-02-east-frisia.storm.gz'))
    expect(frames).toHaveLength(28)
    expect(header.source).toContain('Deutscher Wetterdienst')
    expect(header.source).toContain('CC BY 4.0')
  })
})
