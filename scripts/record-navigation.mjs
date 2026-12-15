#!/usr/bin/env node
// Records the boat's heading and position from Signal K while a radar capture runs, so the
// capture can be replayed with navigation data (scripts/replay-check.mjs --nav). See
// CONTRIBUTING.md, "Radar captures".
//
// Run it on the same machine as tcpdump, at the same time: both use that machine's clock,
// which is how the replay lines the two files up.
//
//   node record-navigation.mjs                          # http://localhost:3000, nav-<time>.ndjson
//   node record-navigation.mjs --url http://localhost:3000 --out nav.ndjson --hz 10 --seconds 600
//
// Stop with Ctrl-C, or give --seconds to stop by itself. If Signal K needs a login to read data, put a token in the environment
// (not on the command line, where other users can see it): SIGNALK_TOKEN=... node ...
//
// No dependencies; Node 18 or newer. It polls the REST API rather than using the WebSocket
// stream, so it works on every Node version Signal K runs on and with a token header.
//
// Output, one JSON object per line:
//   {"format":"signalk-mayara-weather-radar/navigation","version":1,...}   header
//   {"t":1765900000.123,"heading":123.4,"src":"headingTrue"}                degrees true
//   {"t":1765900000.125,"lat":53.18,"lon":5.27}                             degrees
// t is this machine's clock in seconds when the value was read, like a pcap timestamp.

import fs from 'node:fs'

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : 'true'])
    return acc
  }, [])
)
if (args.help) {
  console.log('usage: node record-navigation.mjs [--url http://localhost:3000] [--out nav.ndjson] [--hz 10] [--seconds N]')
  process.exit(0)
}
const base = (args.url ?? 'http://localhost:3000').replace(/\/+$/, '')
const hz = Math.min(20, Math.max(1, Number(args.hz ?? 10)))
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
const out = args.out ?? `nav-${stamp}.ndjson`
const token = process.env.SIGNALK_TOKEN
const headers = token ? { Authorization: `Bearer ${token}` } : {}
const url = `${base}/signalk/v1/api/vessels/self/navigation`

const deg = (rad) => (rad * 180) / Math.PI
const norm = (d) => ((d % 360) + 360) % 360
const now = () => Date.now() / 1000

const file = fs.createWriteStream(out, { flags: 'wx' })
let stopping = false
const write = (o) => {
  if (!stopping) file.write(JSON.stringify(o) + '\n')
}
write({ format: 'signalk-mayara-weather-radar/navigation', version: 1, source: base, startedAt: new Date().toISOString(), hz })

let headings = 0
let positions = 0
let errors = 0
let lastError = ''
let lastHeadingKey = ''
let lastPositionKey = ''
let headingSource = '-'

async function poll() {
  let nav
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(2000) })
    if (res.status === 401 || res.status === 403) throw new Error(`HTTP ${res.status}: Signal K wants a login, set SIGNALK_TOKEN`)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    nav = await res.json()
  } catch (e) {
    errors++
    lastError = e.message
    return
  }
  const t = Math.round(now() * 1000) / 1000

  // heading: true if Signal K has it, else magnetic plus variation
  const ht = nav?.headingTrue
  const hm = nav?.headingMagnetic
  const mv = nav?.magneticVariation
  let heading
  let src
  let key
  if (typeof ht?.value === 'number') {
    heading = norm(deg(ht.value))
    src = 'headingTrue'
    key = `${ht.timestamp}|${ht.value}`
  } else if (typeof hm?.value === 'number' && typeof mv?.value === 'number') {
    heading = norm(deg(hm.value + mv.value))
    src = 'headingMagnetic+magneticVariation'
    key = `${hm.timestamp}|${hm.value}|${mv.value}`
  }
  if (heading !== undefined && key !== lastHeadingKey) {
    lastHeadingKey = key
    headingSource = src
    write({ t, heading: Math.round(heading * 100) / 100, src })
    headings++
  }

  const p = nav?.position
  const lat = p?.value?.latitude
  const lon = p?.value?.longitude
  if (typeof lat === 'number' && typeof lon === 'number') {
    const pkey = `${p.timestamp}|${lat}|${lon}`
    if (pkey !== lastPositionKey) {
      lastPositionKey = pkey
      write({ t, lat, lon })
      positions++
    }
  }
}

console.log(`recording heading and position from ${base} to ${out}, ${hz} reads a second; ${Number(args.seconds) > 0 ? `stops after ${args.seconds} s` : 'Ctrl-C to stop'}`)
let busy = false
const timer = setInterval(async () => {
  if (busy) return
  busy = true
  try {
    await poll()
  } finally {
    busy = false
  }
}, 1000 / hz)

const report = setInterval(() => {
  console.log(`${new Date().toISOString().slice(11, 19)}  headings ${headings} (${headingSource}), positions ${positions}${errors ? `, errors ${errors}: ${lastError}` : ''}`)
}, 10_000)

function stop() {
  if (stopping) return
  stopping = true
  clearInterval(timer)
  clearInterval(report)
  file.end(() => {
    console.log(`stopped: ${headings} headings, ${positions} positions in ${out}`)
    if (headings === 0 || positions === 0) {
      console.log('warning: no heading or no position recorded; the capture cannot be placed on a map without both')
      if (lastError) console.log(`last error: ${lastError}`)
    }
    process.exit(0)
  })
}
if (Number(args.seconds) > 0) setTimeout(stop, Number(args.seconds) * 1000)
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
file.on('error', (e) => {
  console.error(`cannot write ${out}: ${e.message}`)
  process.exit(1)
})
