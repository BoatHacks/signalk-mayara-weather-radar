// Reads DWD's open 5-minute rain radar composite (RADOLAN "YW": rain per 5 minutes on a
// 900 x 900 km grid of about 1 km cells) from the daily .tar.gz files at
// https://opendata.dwd.de/climate_environment/CDC/grids_germany/5_minutes/radolan/recent/
// Data: Deutscher Wetterdienst, CC BY 4.0.

import fs from 'node:fs'
import zlib from 'node:zlib'

export const SIZE = 900
const RAD = Math.PI / 180

// RADOLAN's polar stereographic projection on a sphere: true at 60 N, central meridian 10 E.
// Coordinates in km; the lower left corner of the 900 x 900 grid is a published constant.
const EARTH_KM = 6370.04
const X0 = -523.4622
const Y0 = -4658.645

/** Position to grid coordinates: column to the east, row to the north, in cells. */
export function toGrid(lat, lon) {
  const m = (1 + Math.sin(60 * RAD)) / (1 + Math.sin(lat * RAD))
  const r = EARTH_KM * m * Math.cos(lat * RAD)
  return { col: r * Math.sin((lon - 10) * RAD) - X0, row: -r * Math.cos((lon - 10) * RAD) - Y0 }
}

/** Grid coordinates to a position. */
export function fromGrid(col, row) {
  const x = col + X0
  const y = row + Y0
  const k = EARTH_KM * (1 + Math.sin(60 * RAD))
  const r2 = x * x + y * y
  return { lat: Math.asin((k * k - r2) / (k * k + r2)) / RAD, lon: 10 + Math.atan2(x, -y) / RAD }
}

/** One composite: observation time and reflectivity in dBZ per cell (0 = no rain, 255 = no data). */
export function parseYw(buf) {
  const end = buf.indexOf(3)
  const header = buf.subarray(0, end).toString('latin1')
  const m = /^YW(\d\d)(\d\d)(\d\d)\d{5}(\d\d)(\d\d)/.exec(header)
  if (!m || !/E-02INT +5GP *900x *900/.test(header)) throw new Error(`not a 900x900 RADOLAN YW file: ${header.slice(0, 80)}`)
  const [day, hour, minute, month, year] = m.slice(1).map(Number)
  const data = buf.subarray(end + 1)
  if (data.length !== SIZE * SIZE * 2) throw new Error(`RADOLAN file has ${data.length} data bytes`)
  const dbz = new Uint8Array(SIZE * SIZE)
  for (let i = 0; i < dbz.length; i++) {
    const v = data.readUInt16LE(i * 2)
    if (v & 0x2000) dbz[i] = 255
    else if (!(v & 0xc000)) dbz[i] = rainToDbz((v & 0xfff) * 0.01 * 12)
  }
  return { time: Date.UTC(2000 + year, month - 1, day, hour, minute), dbz }
}

/** DWD's standard relation Z = 256 R^1.42, R in mm/h. Rounded to whole dBZ, at least 0. */
export function rainToDbz(mmPerHour) {
  if (mmPerHour <= 0) return 0
  return Math.max(0, Math.min(75, Math.round(10 * Math.log10(256 * mmPerHour ** 1.42))))
}

/** The composites in a daily archive, oldest first, between two "HH:MM" times (UTC). */
export function readArchive(file, from = '00:00', to = '23:55') {
  const tar = zlib.gunzipSync(fs.readFileSync(file))
  const out = []
  const lo = from.replace(':', '')
  const hi = to.replace(':', '')
  for (let o = 0; o + 512 <= tar.length && tar[o] !== 0; ) {
    const name = tar.subarray(o, o + 100).toString('latin1').replace(/\0.*$/s, '')
    const size = parseInt(tar.subarray(o + 124, o + 136).toString('latin1'), 8)
    const hhmm = /-\d{6}(\d{4})-dwd/.exec(name)?.[1]
    if (hhmm && hhmm >= lo && hhmm <= hi) out.push(parseYw(tar.subarray(o + 512, o + 512 + size)))
    o += 512 + Math.ceil(size / 512) * 512
  }
  if (out.length === 0) throw new Error(`${file}: no composites between ${from} and ${to}`)
  return out.sort((a, b) => a.time - b.time)
}

/** Connected areas (8 neighbours) at or above minDbz, with centroid (cells), area and peak. */
export function areas(dbz, width, minDbz, minCells = 1) {
  const seen = new Uint8Array(dbz.length)
  const found = []
  for (let s = 0; s < dbz.length; s++) {
    if (seen[s] || dbz[s] < minDbz || dbz[s] === 255) continue
    const stack = [s]
    seen[s] = 1
    let n = 0
    let sc = 0
    let sr = 0
    let max = 0
    while (stack.length) {
      const i = stack.pop()
      const c = i % width
      const r = (i - c) / width
      n++
      sc += c + 0.5
      sr += r + 0.5
      if (dbz[i] > max) max = dbz[i]
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const c2 = c + dc
          const j = (r + dr) * width + c2
          if (c2 < 0 || c2 >= width || j < 0 || j >= dbz.length) continue
          if (seen[j] || dbz[j] < minDbz || dbz[j] === 255) continue
          seen[j] = 1
          stack.push(j)
        }
      }
    }
    if (n >= minCells) found.push({ col: sc / n, row: sr / n, cells: n, max })
  }
  return found
}
