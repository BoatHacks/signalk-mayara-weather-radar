// A storm clip: a small cut-out of weather radar pictures around one point, in true
// east/north kilometres, so it can be placed anywhere on the map. File format: gzip of one
// JSON header line followed by the frames, one byte per cell (dBZ, 0 = none, 255 = no data).
//
// Make one from a DWD daily archive (see dwd.mjs):
//
//   node scripts/storm/clip.mjs --archive YW-250702.tar.gz --from 14:35 --to 17:00 \
//     --lat 53.6 --lon 8.6 --half-km 60 --out scripts/storm/clips/name.storm.gz

import fs from 'node:fs'
import zlib from 'node:zlib'
import { pathToFileURL } from 'node:url'
import { SIZE, readArchive, toGrid } from './dwd.mjs'

const RAD = Math.PI / 180
const EARTH_M = 6371008.8

/** Point eastM/northM away (straight distance and true bearing) from a position. */
export function offset(lat, lon, eastM, northM) {
  const d = Math.hypot(eastM, northM) / EARTH_M
  const b = Math.atan2(eastM, northM)
  const p1 = lat * RAD
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b))
  const l2 = lon * RAD + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2))
  return { lat: p2 / RAD, lon: l2 / RAD }
}

export function writeClip(file, header, frames) {
  const head = Buffer.from(JSON.stringify(header) + '\n')
  fs.writeFileSync(file, zlib.gzipSync(Buffer.concat([head, ...frames.map((f) => Buffer.from(f))]), { level: 9 }))
}

export function readClip(file) {
  const b = zlib.gunzipSync(fs.readFileSync(file))
  const nl = b.indexOf(10)
  const header = JSON.parse(b.subarray(0, nl).toString())
  if (header.format !== 'signalk-mayara-weather-radar/storm-clip' || header.version !== 1) throw new Error(`${file} is not a storm clip`)
  const n = header.size * header.size
  const frames = header.times.map((_, k) => new Uint8Array(b.subarray(nl + 1 + k * n, nl + 1 + (k + 1) * n)))
  if (frames.at(-1).length !== n) throw new Error(`${file} is cut short`)
  return { header, frames }
}

function main() {
  const arg = (n) => {
    const i = process.argv.indexOf(`--${n}`)
    if (i < 0 || !process.argv[i + 1]) throw new Error(`--${n} is missing`)
    return process.argv[i + 1]
  }
  const lat = Number(arg('lat'))
  const lon = Number(arg('lon'))
  const half = Number(arg('half-km'))
  const size = 2 * half + 1
  const composites = readArchive(arg('archive'), arg('from'), arg('to'))
  // where each clip cell lies in the composite; nearest cell, both are about 1 km
  const from = new Int32Array(size * size)
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const p = offset(lat, lon, (c - half) * 1000, (r - half) * 1000)
      const g = toGrid(p.lat, p.lon)
      const col = Math.floor(g.col)
      const row = Math.floor(g.row)
      from[r * size + c] = col >= 0 && row >= 0 && col < SIZE && row < SIZE ? row * SIZE + col : -1
    }
  }
  const frames = composites.map(({ dbz }) => Uint8Array.from(from, (i) => (i < 0 ? 255 : dbz[i])))
  const header = {
    format: 'signalk-mayara-weather-radar/storm-clip',
    version: 1,
    source: 'Deutscher Wetterdienst, RADOLAN YW 5-minute composite, CC BY 4.0; cut out, resampled and converted to dBZ',
    origin: { lat, lon },
    size,
    cellM: 1000,
    times: composites.map((c) => c.time)
  }
  writeClip(arg('out'), header, frames)
  console.log(`${frames.length} frames of ${size} x ${size} km, ${fs.statSync(arg('out')).size} bytes`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
