// Stands in for mayara-server and shows a real storm: serves the parts of Mayara's API this
// plugin uses, with radar sweeps made from a weather radar clip (scripts/storm/clips/).
//
//   npm run build
//   node scripts/storm-sim.mjs --lat 53.509 --lon 7.789 --heading 0
//
// then point the plugin's mayara-server URL at http://127.0.0.1:6502 and switch on passive
// collection. Put --lat/--lon where the boat is: the storm is moved there.
//
// Options: --port 6502, --clip FILE, --speed N (storm runs N times faster, and so appears to
// move N times faster), --start MIN (skip into the clip). The clip starts over at its end.
//
// ONLY for test systems. These echoes look real to everything downstream, and Storm
// Intelligence raises alarms for them. It listens on 127.0.0.1 only.
//
// Storm data: Deutscher Wetterdienst, CC BY 4.0, changed. See scripts/storm/simulator.mjs
// for what the picture can and cannot tell you.

import http from 'node:http'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { readClip } from './storm/clip.mjs'
import { RADAR, StormField, sweep } from './storm/simulator.mjs'

const require = createRequire(import.meta.url)
const { WebSocketServer } = require('ws')
const protobuf = require('protobufjs')
const here = path.dirname(fileURLToPath(import.meta.url))
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`)
  return i > 0 ? process.argv[i + 1] : d
}
const num = (n, d) => {
  const v = Number(arg(n, d))
  if (!Number.isFinite(v)) throw new Error(`--${n} must be a number`)
  return v
}

const clip = readClip(arg('clip', path.join(here, 'storm/clips/2025-07-02-east-frisia.storm.gz')))
const field = new StormField(clip)
const lat = num('lat', clip.header.origin.lat)
const lon = num('lon', clip.header.origin.lon)
const heading = num('heading', 0)
const speed = num('speed', 1)
const began = Date.now() - (num('start', 0) * 60_000) / speed
const stormTime = () => field.start + (((Date.now() - began) * speed) % (field.end - field.start))

const Message = protobuf.loadSync(path.join(here, '../src/proto/RadarMessage.proto')).lookupType('RadarMessage')
const ID = 'sim0001'
const BASE = '/signalk/v2/api/vessels/self/radars'
const controls = { power: { value: 2 }, mode: { value: 0 }, range: { value: RADAR.rangeM } }
const pixels = [
  ...Array.from({ length: 16 }, (_, i) => ({ type: 'normal', color: `#${(i * 17).toString(16).padStart(2, '0')}0000ff` })),
  { type: 'targetBorder', color: '#808080ff' },
  { type: 'dopplerApproaching', color: '#ff00ffff' },
  { type: 'dopplerReceding', color: '#00ff00ff' }
]
const capabilities = {
  maxRange: RADAR.rangeM,
  minRange: 50,
  spokesPerRevolution: RADAR.spokesPerRevolution,
  maxSpokeLength: RADAR.samplesPerSpoke,
  hasDoppler: true,
  legend: { pixels, lowReturn: 1, mediumReturn: 8, strongReturn: 13 }
}

const server = http.createServer((req, res) => {
  const json = (code, body) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  const p = new URL(req.url, 'http://x').pathname
  const control = p.startsWith(`${BASE}/${ID}/controls/`) ? p.slice(`${BASE}/${ID}/controls/`.length) : undefined
  if (req.method === 'PUT' && control in controls) {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      try {
        const { value } = JSON.parse(body)
        if (!Number.isFinite(value)) throw new Error()
        controls[control].value = value
        console.log(`${control} set to ${value}`)
        json(200, { state: 'COMPLETED', statusCode: 200 })
      } catch {
        json(400, { state: 'FAILED', statusCode: 400, message: 'value must be a number' })
      }
    })
    return
  }
  if (req.method !== 'GET') return json(405, {})
  if (p === BASE)
    return json(200, { version: '3.4.0', radars: { [ID]: { name: 'Storm simulator', brand: 'Simulator', model: 'Storm simulator', radarIpAddress: '127.0.0.1' } } })
  if (p === `${BASE}/${ID}/capabilities`) return json(200, capabilities)
  if (p === `${BASE}/${ID}/controls`) return json(200, controls)
  if (control in controls) return json(200, controls[control])
  if (p === `${BASE}/${ID}/targets`) return json(200, { targets: [] })
  return json(404, { error: 'not found' })
})
const wss = new WebSocketServer({ noServer: true })
server.on('upgrade', (req, sock, head) => {
  if (new URL(req.url, 'http://x').pathname !== `${BASE}/${ID}/spokes`) return sock.destroy()
  wss.handleUpgrade(req, sock, head, (ws) => wss.emit('connection', ws))
})

// one revolution, sent in 32 parts spread over the time it takes to turn
const turnMs = 60_000 / RADAR.rpm
const PARTS = 32
let part = 0
let spokes = []
let n = 0
setInterval(() => {
  if (controls.power.value !== 2 || wss.clients.size === 0) {
    part = 0
    return
  }
  if (part === 0) spokes = sweep(field, stormTime(), { headingDeg: heading }, n++)
  const each = RADAR.spokesPerRevolution / PARTS
  const time = Date.now()
  const msg = Message.encode(
    Message.create({ spokes: spokes.slice(part * each, (part + 1) * each).map((s) => ({ ...s, time, lat, lon })) })
  ).finish()
  for (const ws of wss.clients) if (ws.readyState === 1 && ws.bufferedAmount < 4e6) ws.send(msg)
  part = (part + 1) % PARTS
}, turnMs / PARTS)

setInterval(() => {
  const t = stormTime()
  const near = field.truth(t).sort((a, b) => Math.hypot(a.eastM, a.northM) - Math.hypot(b.eastM, b.northM))[0]
  const where = near
    ? `nearest storm ${(Math.hypot(near.eastM, near.northM) / 1852).toFixed(1)} nm at ${Math.round(((Math.atan2(near.eastM, near.northM) * 180) / Math.PI + 360) % 360)} deg, ${near.areaKm2} km2, ${near.maxDbz} dBZ`
    : 'no storm'
  console.log(`storm clock ${new Date(t).toISOString().slice(11, 19)}  ${where}`)
}, 30_000)

const port = num('port', 6502)
server.listen(port, '127.0.0.1', () => {
  console.log(`storm simulator on http://127.0.0.1:${port}, radar at ${lat}, ${lon}`)
  console.log(`${clip.frames.length} pictures, ${new Date(field.start).toISOString()} to ${new Date(field.end).toISOString()}`)
  console.log(clip.header.source)
  console.log('TEST DATA: do not connect this to a system that people rely on')
})
