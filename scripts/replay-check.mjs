// Runs the built plugin pipeline against a mayara-server that is replaying a capture, and
// writes what it saw to an output folder. Used by the "Mayara replay" workflow; can also be
// run by hand against any mayara-server:
//
//   npm run build
//   node scripts/replay-check.mjs --mayara http://127.0.0.1:6502 --seconds 90 \
//     --nmea fixtures/mayara/halo_and_0183.pcap --out replay-out
//
// --nmea: a pcap whose NMEA 0183 broadcast (UDP 10110) holds HDT heading and GLL position.
// mayara-server's --pcap replay does not pass those sentences to its own navigation code, so
// this script plays them to the pipeline the way Signal K would on the boat. Without --nmea,
// the pipeline only gets what Mayara puts on each spoke.
//
// --nav: instead of --nmea, a navigation file recorded next to the capture with
// scripts/record-navigation.mjs (heading and position from Signal K). Give --pcap with it,
// the capture mayara-server is replaying, so the two line up by their timestamps:
//
//   node scripts/replay-check.mjs --pcap radar.pcap.gz --nav nav.ndjson --out replay-out
//
// With --pcap, heading and position are played on the capture's timeline from its first
// packet and loop with it. Without --pcap they start with the first navigation sample.
//
// --save-nav FILE: write the navigation data that was loaded as a recording file, in the
// format of scripts/record-navigation.mjs. The replay workflow uses it to turn the demo
// capture's NMEA into a recording and test --nav with it.
//
// --dual-range A|B|both: the plugin's range choice for a dual-range HALO (default: the
// plugin default, B, which falls back to A while B is silent). Mayara's captures only hold
// spokes for range A.
//
// Exits non-zero if the radar is not found, no spokes arrive, or (with --expect-frames) no
// frame is published.

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import zlib from 'node:zlib'

const require = createRequire(import.meta.url)
const dist = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'dist')
const { resolveConfig } = require(path.join(dist, 'config.js'))
const { MayaraClient } = require(path.join(dist, 'mayara', 'client.js'))
const { LivePipeline } = require(path.join(dist, 'live.js'))
const { Runtime } = require(path.join(dist, 'runtime.js'))

// ---- arguments ----
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : 'true'])
    return acc
  }, [])
)
const mayaraUrl = args.mayara ?? 'http://127.0.0.1:6502'
const seconds = Number(args.seconds ?? 60)
const outDir = args.out ?? 'replay-out'
const expectFrames = args['expect-frames'] === 'true'
fs.mkdirSync(outDir, { recursive: true })
const log = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`)

// ---- pcap reading ----
// Calls onPacket(t, b, p, incl) for every record of a classic pcap (gzipped or not) and
// returns the first and last packet time in seconds.
function readPcap(file, onPacket) {
  let b = fs.readFileSync(file)
  if (b[0] === 0x1f && b[1] === 0x8b) b = zlib.gunzipSync(b)
  const magic = b.readUInt32LE(0)
  if (magic === 0x0a0d0d0a) throw new Error(`${file} is pcapng; save it as classic pcap`)
  if (![0xa1b2c3d4, 0xa1b23c4d, 0xd4c3b2a1, 0x4d3cb2a1].includes(magic)) throw new Error(`${file} is not a pcap file`)
  const le = magic === 0xa1b2c3d4 || magic === 0xa1b23c4d
  const nano = magic === 0xa1b23c4d || magic === 0x4d3cb2a1
  const u32 = (o) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o))
  const ethernet = u32(20) === 1
  let first
  let last
  let o = 24
  while (o + 16 <= b.length) {
    const t = u32(o) + u32(o + 4) / (nano ? 1e9 : 1e6)
    const incl = u32(o + 8)
    const p = o + 16
    o = p + incl
    first ??= t
    last = t
    if (onPacket) {
      if (!ethernet) throw new Error('only Ethernet captures are supported')
      onPacket(t, b, p, incl)
    }
  }
  if (first === undefined) throw new Error(`${file} holds no packets`)
  return { first, last }
}

// ---- NMEA from a capture ----
function readNmea(file) {
  const headings = []
  const positions = []
  const span = readPcap(file, (t, b, p, incl) => {
    let ip = p + 14
    if (b.readUInt16BE(p + 12) === 0x8100) ip += 4
    if (b[ip] >> 4 !== 4 || b[ip + 9] !== 17) return
    if ((b.readUInt16BE(ip + 6) & 0x3fff) !== 0) return // fragment
    const udp = ip + (b[ip] & 15) * 4
    if (b.readUInt16BE(udp + 2) !== 10110) return
    for (const line of b.subarray(udp + 8, p + incl).toString('latin1').split(/\r?\n/)) {
      const f = line.trim().replace(/\*[0-9A-F]{2}$/i, '').split(',')
      const type = f[0]?.slice(3)
      if (type === 'HDT' && f[1] !== '') headings.push({ t, deg: Number(f[1]) })
      if (type === 'GLL' && f[1] && f[3] && f[6] !== 'V') {
        // ddmm.mmmm, split numerically: some talkers drop the leading zeros (516.0582 = 5 deg 16.0582 min)
        const dm = (v) => Math.floor(Number(v) / 100) + (Number(v) % 100) / 60
        const lat = dm(f[1]) * (f[2] === 'S' ? -1 : 1)
        const lon = dm(f[3]) * (f[4] === 'W' ? -1 : 1)
        if (Number.isFinite(lat) && Number.isFinite(lon)) positions.push({ t, lat, lon })
      }
    }
  })
  return { headings: headings.filter((h) => Number.isFinite(h.deg)), positions, span }
}

// ---- navigation recorded from Signal K (scripts/record-navigation.mjs) ----
function readNav(file) {
  const headings = []
  const positions = []
  let header
  for (const [i, line] of fs.readFileSync(file, 'utf8').split(/\r?\n/).entries()) {
    if (!line.trim()) continue
    let o
    try {
      o = JSON.parse(line)
    } catch {
      throw new Error(`${file} line ${i + 1} is not JSON`)
    }
    if (o.format) header = o
    else if (Number.isFinite(o.t) && Number.isFinite(o.heading)) headings.push({ t: o.t, deg: o.heading })
    else if (Number.isFinite(o.t) && Number.isFinite(o.lat) && Number.isFinite(o.lon)) positions.push({ t: o.t, lat: o.lat, lon: o.lon })
  }
  if (header?.format !== 'signalk-mayara-weather-radar/navigation') throw new Error(`${file} is not a navigation recording`)
  if (header.version !== 1) throw new Error(`${file}: navigation recording version ${header.version} is not supported`)
  return { headings, positions }
}

if (args.nmea && args.nav) throw new Error('give --nmea or --nav, not both')
const nav = args.nmea ? readNmea(args.nmea) : args.nav ? readNav(args.nav) : undefined
if (nav) log(`navigation from ${args.nmea ? 'NMEA in capture' : 'recording'}: ${nav.headings.length} headings, ${nav.positions.length} positions`)
if (nav && args['save-nav']) {
  const lines = [{ format: 'signalk-mayara-weather-radar/navigation', version: 1, source: args.nmea ?? args.nav }]
  for (const h of nav.headings) lines.push({ t: h.t, heading: h.deg, src: 'headingTrue' })
  for (const p of nav.positions) lines.push({ t: p.t, lat: p.lat, lon: p.lon })
  lines.sort((a, b) => (a.t ?? -Infinity) - (b.t ?? -Infinity))
  fs.writeFileSync(args['save-nav'], lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  log(`navigation written to ${args['save-nav']}`)
}
// the replayed capture's timeline: from --pcap, else from the --nmea capture itself
const timeline = args.pcap ? readPcap(args.pcap) : nav?.span
if (nav && timeline) {
  const inside = (list) => list.filter((x) => x.t >= timeline.first && x.t <= timeline.last).length
  log(`capture runs ${(timeline.last - timeline.first).toFixed(1)} s; inside it: ${inside(nav.headings)} headings, ${inside(nav.positions)} positions`)
  if (inside(nav.headings) === 0 || inside(nav.positions) === 0)
    log('warning: the navigation data does not overlap the capture in time; were both recorded on the same machine and at the same time?')
}

// ---- raw REST answers, saved as findings ----
async function saveJson(name, urlPath) {
  try {
    const res = await fetch(mayaraUrl + urlPath, { signal: AbortSignal.timeout(5000) })
    const text = await res.text()
    fs.writeFileSync(path.join(outDir, name), text)
    return res.ok ? JSON.parse(text) : undefined
  } catch (e) {
    fs.writeFileSync(path.join(outDir, name), `error: ${e.message}`)
    return undefined
  }
}

// ---- the pipeline, configured as on the boat except for cadence ----
const config = resolveConfig({
  mayara: { url: mayaraUrl, passiveCollection: true, ...(args['dual-range'] ? { dualRange: args['dual-range'] } : {}) },
  http: { transport: 'pluginRoute' },
  landMask: { enabled: false },
  cadence: { preset: 'responsive', frameIntervalSec: 15, windowSec: 10 }
})
const clientLog = { debug: () => undefined, error: (m) => log(`client: ${m}`) }
const client = new MayaraClient({ baseUrl: mayaraUrl, dualRange: config.mayara.dualRange, log: clientLog })
const secondClient =
  config.mayara.dualRange !== 'A' ? new MayaraClient({ baseUrl: mayaraUrl, dualRange: 'both', role: 'second', log: clientLog }) : undefined
let secondSpokes = 0
secondClient?.onSpokes((spokes) => (secondSpokes += spokes.length))
const runtime = new Runtime(config)
const live = new LivePipeline({ config, client, secondClient, secondMode: config.mayara.dualRange === 'both' ? 'merge' : 'fallback', runtime, log, discoverRetryMs: 2000, targetPollMs: 5000 })

const spokeStats = { messages: 0, spokes: 0, withBearing: 0, withLatLon: 0, withTime: 0, ranges: new Set(), lengths: new Set(), maxByte: 0, angles: new Set(), first: null }
client.onSpokes((spokes) => {
  spokeStats.messages++
  for (const s of spokes) {
    spokeStats.spokes++
    if (s.bearing !== undefined) spokeStats.withBearing++
    if (s.lat !== undefined && s.lon !== undefined) spokeStats.withLatLon++
    if (s.timeMs !== undefined) spokeStats.withTime++
    spokeStats.ranges.add(s.rangeM)
    spokeStats.lengths.add(s.data.length)
    spokeStats.angles.add(s.angle)
    for (const v of s.data) if (v > spokeStats.maxByte) spokeStats.maxByte = v
    spokeStats.first ??= { angle: s.angle, bearing: s.bearing, rangeM: s.rangeM, timeMs: s.timeMs, lat: s.lat, lon: s.lon, length: s.data.length }
  }
})

const started = Date.now()
live.start()
live.setStreaming(true)

// heading and position, played on the capture's own timeline, looped like mayara --repeat
let navTimer
if (nav && nav.headings.length > 0 && nav.positions.length > 0) {
  // the latest sample at or before t; before the first sample, the first one
  const t0 = timeline ? timeline.first : Math.min(nav.headings[0].t, nav.positions[0].t)
  const span = (timeline ? timeline.last : Math.max(nav.headings.at(-1).t, nav.positions.at(-1).t)) - t0 + 0.5
  const at = (list, t) => list.reduce((best, x) => (x.t - t0 <= t ? x : best), list[0])
  navTimer = setInterval(() => {
    const t = ((Date.now() - started) / 1000) % span
    live.heading((at(nav.headings, t).deg * Math.PI) / 180)
    const p = at(nav.positions, t)
    live.position({ latitude: p.lat, longitude: p.lon })
  }, 100)
}

await new Promise((r) => setTimeout(r, 3000))
const radars = await saveJson('mayara-radars.json', '/signalk/v2/api/vessels/self/radars')
const radarId = client.getRadar()?.id
if (radarId) {
  await saveJson('mayara-radar.json', `/signalk/v2/api/vessels/self/radars/${encodeURIComponent(radarId)}`)
  await saveJson('mayara-controls.json', `/signalk/v2/api/vessels/self/radars/${encodeURIComponent(radarId)}/controls`)
}

await new Promise((r) => setTimeout(r, Math.max(0, seconds * 1000 - (Date.now() - started))))
if (navTimer) clearInterval(navTimer)

// ---- results ----
const status = runtime.status()
const latestRes = runtime.route('/products/echo/latest', new URLSearchParams())
const latest = latestRes.status === 200 ? JSON.parse(String(latestRes.body)) : null
const caps = client.getCapabilities()
const result = {
  mayara: mayaraUrl,
  ranForSeconds: Math.round((Date.now() - started) / 1000),
  radarsFound: radars ? Object.keys(radars).length : 0,
  dualRange: config.mayara.dualRange,
  radar: client.getRadar() ?? null,
  secondRange: secondClient ? { radar: secondClient.getRadar() ?? null, spokes: secondSpokes } : null,
  capabilities: caps
    ? { spokesPerRevolution: caps.spokesPerRevolution, maxSpokeLength: caps.maxSpokeLength, maxRangeM: caps.maxRangeM, hasDoppler: caps.hasDoppler, legend: caps.legend }
    : null,
  spokes: {
    ...spokeStats,
    ranges: [...spokeStats.ranges].sort((a, b) => a - b),
    lengths: [...spokeStats.lengths].sort((a, b) => a - b),
    distinctAngles: spokeStats.angles.size,
    angles: undefined
  },
  rejectedSpokes: client.getRejectTotals(),
  navigation: nav ? { from: args.nmea ? 'nmea' : 'recording', headings: nav.headings.length, positions: nav.positions.length, captureSeconds: timeline ? timeline.last - timeline.first : null } : null,
  pipeline: live.stats(),
  status,
  latest
}
fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(result, null, 2))

// tiles around the vessel, as SI would ask for them
let tiles = 0
let cells = null
if (latest?.observedAt && latest.vessel) {
  const { lat, lon } = latest.vessel
  for (const z of [10, 11, 12]) {
    const n = 2 ** z
    const cx = Math.floor(((lon + 180) / 360) * n)
    const r = (lat * Math.PI) / 180
    const cy = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)
    const reach = z === 10 ? 1 : z === 11 ? 2 : 3
    for (let dy = -reach; dy <= reach; dy++)
      for (let dx = -reach; dx <= reach; dx++) {
        for (const fmt of ['', '?format=data']) {
          const q = new URLSearchParams(fmt.slice(1))
          const res = runtime.route(`/tiles/echo/${latest.observedAt}/${z}/${cx + dx}/${cy + dy}.png`, q)
          if (res.status === 200) {
            fs.mkdirSync(path.join(outDir, 'tiles', fmt ? 'data' : 'rgba', String(z)), { recursive: true })
            fs.writeFileSync(path.join(outDir, 'tiles', fmt ? 'data' : 'rgba', String(z), `${cx + dx}-${cy + dy}.png`), res.body)
            if (!fmt) tiles++
          }
        }
      }
  }
  const c = runtime.route(`/products/echo/cells/${latest.observedAt}`, new URLSearchParams())
  if (c.status === 200) {
    fs.writeFileSync(path.join(outDir, 'cells.geojson'), c.body)
    cells = JSON.parse(String(c.body)).features.length
  }
}

live.stop()
await runtime.stop()

const frames = status.frames.produced
console.log('\n==== replay check ====')
console.log(`radar:        ${result.radar ? `${result.radar.name} (${result.radar.brand} ${result.radar.model ?? ''})` : 'NOT FOUND'}`)
console.log(`dual range:   ${config.mayara.dualRange}${result.secondRange ? `; second range ${result.secondRange.radar?.id ?? 'not found'}, ${secondSpokes} spokes` : ''}`)
console.log(`capabilities: ${caps ? `${caps.spokesPerRevolution} spokes/rev, ${caps.maxSpokeLength} samples, max ${caps.maxRangeM} m, doppler ${caps.hasDoppler}` : '-'}`)
console.log(`spokes:       ${spokeStats.spokes} in ${spokeStats.messages} messages, ${spokeStats.angles.size} distinct angles`)
console.log(`  bearing:    ${spokeStats.withBearing}, lat/lon: ${spokeStats.withLatLon}, time: ${spokeStats.withTime}`)
console.log(`  ranges m:   ${result.spokes.ranges.join(', ') || '-'}; lengths: ${result.spokes.lengths.join(', ') || '-'}; max byte ${spokeStats.maxByte}`)
console.log(`rejected:     ${JSON.stringify(result.rejectedSpokes)}`)
console.log(`frames:       ${frames}; latest ${latest ? new Date(latest.observedAt).toISOString() : '-'}`)
console.log(`tiles saved:  ${tiles}; cells: ${cells ?? '-'}`)
console.log(`state:        ${status.state}: ${status.reason}`)
console.log(`output:       ${path.resolve(outDir)}`)

let fail = ''
if (!result.radar) fail = 'radar not found'
else if (spokeStats.spokes + secondSpokes === 0) fail = 'no spokes decoded'
else if (expectFrames && !latest) fail = 'no frame published'
if (fail) {
  console.error(`FAIL: ${fail}`)
  process.exit(1)
}
process.exit(0)
