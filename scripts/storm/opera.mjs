// Makes a storm clip (see clip.mjs) from OPERA, the European radar composite: reflectivity on
// a 1 km grid every 5 minutes, open data (EUMETNET OPERA, CC BY 4.0). The files are
//
//   https://s3.waw3-1.cloudferro.com/openradar-archive/YYYY/MM/DD/OPERA/COMP/OPERA@YYYYMMDDTHHMM@0@DBZH.h5
//
// Put the ones you want in a folder. Reading them needs the npm package h5wasm, which this
// project does not depend on: install it in some other folder and run this from there.
//
//   node <repo>/scripts/storm/opera.mjs --dir FOLDER --lat 40.61 --lon 0.62 --half-km 56 --out FILE.storm.gz

import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { offset, writeClip } from './clip.mjs'

const RAD = Math.PI / 180
const A = 6378137
const F = 1 / 298.257223563
const E2 = F * (2 - F)
const E = Math.sqrt(E2)

// Lambert azimuthal equal area on the WGS84 ellipsoid (Snyder), centre 55 N 10 E
const q = (phi) => {
  const s = Math.sin(phi)
  return (1 - E2) * (s / (1 - E2 * s * s) - Math.log((1 - E * s) / (1 + E * s)) / (2 * E))
}
const QP = q(Math.PI / 2)
const PHI0 = 55 * RAD
const RQ = A * Math.sqrt(QP / 2)
const B0 = Math.asin(q(PHI0) / QP)
const D = (A * Math.cos(PHI0)) / Math.sqrt(1 - E2 * Math.sin(PHI0) ** 2) / (RQ * Math.cos(B0))

/** Position to the composite's grid: column to the east, row to the SOUTH from the top edge, in cells. */
export function toOperaGrid(lat, lon) {
  const b = Math.asin(q(lat * RAD) / QP)
  const l = (lon - 10) * RAD
  const k = RQ * Math.sqrt(2 / (1 + Math.sin(B0) * Math.sin(b) + Math.cos(B0) * Math.cos(b) * Math.cos(l)))
  const x = 1_950_000 + k * D * Math.cos(b) * Math.sin(l)
  const y = -2_100_000 + (k / D) * (Math.cos(B0) * Math.sin(b) - Math.sin(B0) * Math.cos(b) * Math.cos(l))
  return { col: x / 1000, row: -y / 1000 }
}

async function main() {
  const arg = (n) => {
    const i = process.argv.indexOf(`--${n}`)
    if (i < 0 || !process.argv[i + 1]) throw new Error(`--${n} is missing`)
    return process.argv[i + 1]
  }
  const folder = path.join(process.cwd(), 'node_modules/h5wasm')
  if (!fs.existsSync(folder)) throw new Error('run this from a folder where the npm package h5wasm is installed')
  const entry = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')).exports['./node'].import
  const { File, ready } = (await import(pathToFileURL(path.join(folder, typeof entry === 'string' ? entry : entry.default)).href)).default
  await ready
  const lat = Number(arg('lat'))
  const lon = Number(arg('lon'))
  const half = Number(arg('half-km'))
  const size = 2 * half + 1
  const cells = []
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const p = offset(lat, lon, (c - half) * 1000, (r - half) * 1000)
      const g = toOperaGrid(p.lat, p.lon)
      cells.push([Math.floor(g.row), Math.floor(g.col)])
    }
  }
  const lo = [0, 1].map((k) => cells.reduce((m, x) => Math.min(m, x[k]), Infinity))
  const hi = [0, 1].map((k) => cells.reduce((m, x) => Math.max(m, x[k]), -Infinity) + 1)
  const times = []
  const frames = []
  for (const name of fs.readdirSync(arg('dir')).filter((n) => n.endsWith('.h5')).sort()) {
    const f = new File(path.join(arg('dir'), name), 'r')
    const what = f.get('what').attrs
    const [, y, mo, d] = /^(\d{4})(\d\d)(\d\d)/.exec(what.date.value)
    const [, h, mi] = /^(\d\d)(\d\d)/.exec(what.time.value)
    const { xsize, ysize, xscale, projdef } = f.get('where').attrs
    if (!/laea.*lat_0=55.*lon_0=10.*x_0=1950000.*y_0=-2100000/.test(projdef.value) || Number(xscale.value) !== 1000)
      throw new Error(`${name}: not the 1 km OPERA grid`)
    if (lo[0] < 0 || lo[1] < 0 || hi[0] > Number(ysize.value) || hi[1] > Number(xsize.value)) throw new Error('outside the composite')
    const meta = f.get('dataset1/data1/what').attrs
    if (meta.quantity.value !== 'DBZH') throw new Error(`${name}: ${meta.quantity.value} instead of DBZH`)
    const num = (k) => Number(meta[k].value)
    const [gain, off, nodata, undetect] = [num('gain'), num('offset'), num('nodata'), num('undetect')]
    const data = f.get('dataset1/data1/data').slice([[lo[0], hi[0]], [lo[1], hi[1]]])
    const w = hi[1] - lo[1]
    frames.push(
      Uint8Array.from(cells, ([r, c]) => {
        const raw = Number(data[(r - lo[0]) * w + c - lo[1]])
        if (raw === nodata || Number.isNaN(raw)) return 255
        return raw === undetect ? 0 : Math.max(0, Math.min(75, Math.round(raw * gain + off)))
      })
    )
    times.push(Date.UTC(y, mo - 1, d, h, mi))
    f.close()
  }
  if (frames.length < 2) throw new Error('at least two files are needed')
  const header = {
    format: 'signalk-mayara-weather-radar/storm-clip',
    version: 1,
    source: 'EUMETNET OPERA, European radar composite (maximum reflectivity), CC BY 4.0; cut out, resampled and rounded to whole dBZ',
    origin: { lat, lon },
    size,
    cellM: 1000,
    times
  }
  writeClip(arg('out'), header, frames)
  const none = frames.reduce((s, x) => s + x.reduce((n, v) => n + (v === 255), 0), 0) / frames.length / (size * size)
  console.log(`${frames.length} frames of ${size} x ${size} km, ${(none * 100).toFixed(1)} % without data, ${fs.statSync(arg('out')).size} bytes`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
