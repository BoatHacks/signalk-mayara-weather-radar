// Turns a storm clip into the picture a marine radar standing in the middle of it might
// send: true motion between the 5-minute pictures, then range, attenuation and beam width.
//
// The step from weather radar reflectivity to marine radar echo is an ESTIMATE. It has the
// right shape (weaker with distance, hidden behind heavy rain, smeared sideways far out) but
// its absolute level is a guess, so it must not be used to tune echo thresholds.

import { areas } from './dwd.mjs'

export const RADAR = {
  spokesPerRevolution: 2048,
  samplesPerSpoke: 1024,
  rangeM: 44_448, // 24 nm
  rpm: 24
}

export const MODEL = {
  /** Weakest rain that gives an echo at 10 km, dBZ. Guess. Rises with the square of distance. */
  detectDbzAt10Km: 10,
  /** dB per echo level (the HALO legend has 15 levels). Guess. */
  dbPerLevel: 3,
  /** Horizontal beam width, degrees. */
  beamDeg: 4,
  /** Vertical beam opening as a slope, and storm height: beyond h/slope rain fills only part of the beam. */
  beamSlope: 0.44,
  stormHeightM: 10_000,
  /** Random variation of the echo, dB either way. */
  speckleDb: 1.5
}

/** Shift in cells (east, north) that best maps picture a onto b, to a fraction of a cell. */
export function shiftBetween(a, b, size, max = 10) {
  const score = (dc, dr) => {
    let s = 0
    for (let r = Math.max(0, -dr); r < Math.min(size, size - dr); r++) {
      for (let c = Math.max(0, -dc); c < Math.min(size, size - dc); c++) {
        const x = a[r * size + c]
        const y = b[(r + dr) * size + c + dc]
        if (x > 25 && x !== 255 && y > 25 && y !== 255) s += (x - 25) * (y - 25)
      }
    }
    return s
  }
  let best = { s: 0, dc: 0, dr: 0 }
  for (let dr = -max; dr <= max; dr++) {
    for (let dc = -max; dc <= max; dc++) {
      const s = score(dc, dr)
      if (s > best.s) best = { s, dc, dr }
    }
  }
  if (best.s === 0) return undefined
  const peak = (lo, mid, hi) => (lo + hi - 2 * mid === 0 ? 0 : (lo - hi) / (2 * (lo + hi - 2 * mid)))
  const east = best.dc + peak(score(best.dc - 1, best.dr), best.s, score(best.dc + 1, best.dr))
  const north = best.dr + peak(score(best.dc, best.dr - 1), best.s, score(best.dc, best.dr + 1))
  return { east, north }
}

export class StormField {
  constructor({ header, frames }) {
    this.size = header.size
    this.cellM = header.cellM
    this.times = header.times
    this.frames = frames
    this.start = header.times[0]
    this.end = header.times.at(-1)
    // the composite sometimes stalls for one picture and catches up in the next: where a step
    // is far from the usual one, blend along the usual one
    const steps = frames.slice(1).map((f, k) => shiftBetween(frames[k], f, this.size))
    const median = (key) => {
      const v = steps.filter(Boolean).map((s) => s[key]).sort((a, b) => a - b)
      return v.length ? v[v.length >> 1] : 0
    }
    const usual = { east: median('east'), north: median('north') }
    this.shifts = steps.map((s) => (s && Math.hypot(s.east - usual.east, s.north - usual.north) <= 2 ? s : usual))
  }

  /** Reflectivity picture (dBZ per cell) at any time, moving the rain instead of fading it. */
  at(time) {
    const t = Math.min(this.end, Math.max(this.start, time))
    let k = 0
    while (k < this.times.length - 2 && this.times[k + 1] <= t) k++
    const f = (t - this.times[k]) / (this.times[k + 1] - this.times[k])
    const { east, north } = this.shifts[k]
    const { size } = this
    const out = new Float32Array(size * size)
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const a = this.read(this.frames[k], c - f * east, r - f * north)
        const b = this.read(this.frames[k + 1], c + (1 - f) * east, r + (1 - f) * north)
        out[r * size + c] = (1 - f) * a + f * b
      }
    }
    return out
  }

  /** Bilinear between cell centres. Outside the clip and without data: no rain. */
  read(grid, c, r) {
    const { size } = this
    const c0 = Math.floor(c)
    const r0 = Math.floor(r)
    if (c0 < 0 || r0 < 0 || c0 + 1 >= size || r0 + 1 >= size) return 0
    const v = (i) => (grid[i] === 255 ? 0 : grid[i])
    const i = r0 * size + c0
    const fc = c - c0
    const fr = r - r0
    return (v(i) * (1 - fc) + v(i + 1) * fc) * (1 - fr) + (v(i + size) * (1 - fc) + v(i + size + 1) * fc) * fr
  }

  /** The storms as they really are at a time: connected areas, as metres east and north of the middle. */
  truth(time, minDbz = 40, minKm2 = 15) {
    const picture = this.at(time)
    const mid = (this.size - 1) / 2 + 0.5
    return areas(picture, this.size, minDbz, minKm2).map((a) => ({
      eastM: (a.col - mid) * this.cellM,
      northM: (a.row - mid) * this.cellM,
      areaKm2: a.cells,
      maxDbz: Math.round(a.max)
    }))
  }
}

const BEARINGS = 512
const GATES = 256

/**
 * One revolution as Mayara would send it. `boat` is metres east/north of the clip's middle
 * plus heading in degrees; `seed` varies the speckle from sweep to sweep.
 */
export function sweep(field, time, boat = {}, seed = 0, radar = RADAR, model = MODEL) {
  const { eastM = 0, northM = 0, headingDeg = 0 } = boat
  const picture = field.at(time)
  const mid = (field.size - 1) / 2
  const gateM = radar.rangeM / GATES

  // received strength above detection, as linear power, per bearing and distance
  const power = new Float32Array(BEARINGS * GATES)
  for (let b = 0; b < BEARINGS; b++) {
    const th = (2 * Math.PI * b) / BEARINGS
    let lossDb = 0
    for (let g = 0; g < GATES; g++) {
      const d = (g + 0.5) * gateM
      const dbz = field.read(picture, mid + (eastM + d * Math.sin(th)) / field.cellM, mid + (northM + d * Math.cos(th)) / field.cellM)
      if (dbz <= 0) continue
      if (model.flat) {
        power[b * GATES + g] = 10 ** ((dbz - 20) / 10)
        continue
      }
      const rain = (10 ** (dbz / 10) / 256) ** (1 / 1.42)
      const fill = Math.min(1, model.stormHeightM / (d * model.beamSlope))
      const detect = model.detectDbzAt10Km + 20 * Math.log10(Math.max(d, 2000) / 10_000)
      power[b * GATES + g] = 10 ** ((dbz - lossDb + 10 * Math.log10(fill) - detect) / 10)
      // X-band loss in rain, there and back: about 0.01 R^1.21 dB per km each way
      lossDb += 2 * 0.01 * rain ** 1.21 * (gateM / 1000)
    }
  }

  const half = Math.max(0, Math.round((model.beamDeg / 360) * BEARINGS / 2))
  const level = new Float32Array(BEARINGS * GATES)
  for (let b = 0; b < BEARINGS; b++) {
    for (let g = 0; g < GATES; g++) {
      let s = 0
      for (let q = -half; q <= half; q++) s += power[((b + q + BEARINGS) % BEARINGS) * GATES + g]
      s /= 2 * half + 1
      level[b * GATES + g] = s > 0 ? (10 * Math.log10(s)) / model.dbPerLevel : -99
    }
  }

  const spr = radar.spokesPerRevolution
  const headingSpokes = Math.round((headingDeg / 360) * spr)
  const perGate = radar.samplesPerSpoke / GATES
  const spokes = []
  let rnd = (seed * 2654435761 + 12345) >>> 0
  for (let angle = 0; angle < spr; angle++) {
    const bearing = (((angle + headingSpokes) % spr) + spr) % spr
    const row = Math.floor((bearing * BEARINGS) / spr) * GATES
    const data = new Uint8Array(radar.samplesPerSpoke)
    for (let g = 0; g < GATES; g++) {
      const v = level[row + g]
      if (v < -1) continue
      for (let k = 0; k < perGate; k++) {
        rnd = (Math.imul(rnd, 1664525) + 1013904223) >>> 0
        const noise = ((rnd / 2 ** 32) * 2 - 1) * (model.speckleDb / model.dbPerLevel)
        data[g * perGate + k] = Math.max(0, Math.min(15, Math.round(v + noise)))
      }
    }
    spokes.push({ angle, bearing, range: radar.rangeM, data })
  }
  return spokes
}
