// Exercises the weather mode switch of the built plugin against mayara-server's radar
// emulator, including the failures that must never leave a radar in the wrong state:
//
//   mayara-server --emulator --no-mdns --no-telemetry -p 6502
//   npm run build
//   node scripts/weather-switch-check.mjs --mayara http://127.0.0.1:6502
//
// The plugin runs in this process with a stand-in Signal K app, so no Signal K server is
// involved. It talks to Mayara through a small proxy that can reject writes or drop the
// connection. The script refuses to run against anything but the emulator, because it
// switches the radar between standby and transmit.
//
// Exits non-zero if any check fails. The emulator has no `mode` control, so only the power
// part of the switch and a stand-in circuit switch are covered here.

import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const mayara = new URL(arg('mayara', 'http://127.0.0.1:6502'))
const root = arg('plugin', path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'))
const createPlugin = require(path.join(root, 'dist', 'index.js'))

const RADARS = '/signalk/v2/api/vessels/self/radars'
const CIRCUIT = 'electrical.switches.radar.state'
const STANDBY = 1
const TRANSMIT = 2
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---- only ever the emulator ----
const { radars } = await (await fetch(new URL(RADARS, mayara))).json()
const ids = Object.keys(radars)
if (ids.length !== 1 || radars[ids[0]].brand !== 'Emulator') {
  console.error('This check changes radar power and only runs against mayara-server --emulator.')
  process.exit(2)
}
const powerUrl = new URL(`${RADARS}/${ids[0]}/controls/power`, mayara)
const getPower = async () => (await (await fetch(powerUrl)).json()).value
const setPower = async (value) => {
  await fetch(powerUrl, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value }) })
}

// ---- proxy with faults ----
const fault = { down: false, rejectWrites: false }
const writes = []
const sockets = new Set()
const proxy = http.createServer((req, res) => {
  if (fault.down) return void req.socket.destroy()
  if (req.method === 'PUT') {
    writes.push(req.url)
    if (fault.rejectWrites) return void res.writeHead(503).end()
  }
  const up = http.request(
    { host: mayara.hostname, port: mayara.port, path: req.url, method: req.method, headers: req.headers },
    (r) => {
      res.writeHead(r.statusCode, r.headers)
      r.pipe(res)
    }
  )
  up.on('error', () => res.destroy())
  req.pipe(up)
})
proxy.on('connection', (s) => {
  sockets.add(s)
  s.on('close', () => sockets.delete(s))
})
proxy.on('upgrade', (req, sock, head) => {
  if (fault.down) return void sock.destroy()
  const up = net.connect(Number(mayara.port), mayara.hostname, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`]
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`)
    up.write(lines.join('\r\n') + '\r\n\r\n')
    up.write(head)
    up.pipe(sock)
    sock.pipe(up)
  })
  up.on('error', () => sock.destroy())
  sock.on('error', () => up.destroy())
  sock.on('close', () => up.destroy())
})
await new Promise((r) => proxy.listen(0, '127.0.0.1', r))
const goDown = () => {
  fault.down = true
  for (const s of sockets) s.destroy()
}

// ---- one independent boat per run ----
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mwr-switch-'))
const snapshotFile = path.join(dir, 'weather-mode-snapshot.json')
const hasSnapshot = () => fs.existsSync(snapshotFile)
let circuit = 0
let running

function boot(enabled, { useCircuit = false } = {}) {
  const app = {
    debug() {},
    error() {},
    setPluginStatus() {},
    setPluginError() {},
    getDataDirPath: () => dir,
    getSelfPath: (p) => (p === CIRCUIT ? { value: circuit } : undefined),
    putSelfPath: async (p, value) => {
      if (p === CIRCUIT) circuit = value
      return { state: 'COMPLETED', statusCode: 200 }
    },
    handleMessage() {},
    streambundle: { getSelfStream: () => ({ onValue: () => () => undefined }) }
  }
  const plugin = createPlugin(app)
  let status
  plugin.registerWithRouter({
    get: (p, h) => {
      if (p === '/status') status = h
    }
  })
  plugin.start(
    {
      mayara: { url: `http://127.0.0.1:${proxy.address().port}` },
      landMask: { enabled: false },
      weatherSwitch: { enabled, warmUpTimeoutSec: 10, notify: false, circuitSwitchPath: useCircuit ? CIRCUIT : '' }
    },
    () => undefined
  )
  running = {
    stop: () => plugin.stop(),
    weather() {
      let body
      const res = { status: () => res, type: () => res, set: () => res, json: (b) => (body = b), send: (b) => (body = b) }
      status({ originalUrl: '/plugins/signalk-mayara-weather-radar/status' }, res)
      return (typeof body === 'object' && !Buffer.isBuffer(body) ? body : JSON.parse(String(body))).weatherMode
    }
  }
  return running
}
const halt = async () => {
  running?.stop()
  await sleep(300)
}
/**
 * Waits for the switch to reach one of the states, and returns the last state seen. The
 * plugin reports "off" for a moment at start, before it looks at the snapshot, so "off"
 * only counts once start-up had time to begin.
 */
async function until(states, seconds = 20) {
  await sleep(500)
  const end = Date.now() + seconds * 1000
  let s
  do {
    s = running.weather().state
    if (states.includes(s)) return s
    await sleep(100)
  } while (Date.now() < end)
  return s
}

let failed = 0
const check = (what, got, want) => {
  const ok = got === want
  if (!ok) failed++
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}: ${got}${ok ? '' : ` (expected ${want})`}`)
}
const fresh = async (power) => {
  await halt()
  Object.assign(fault, { down: false, rejectWrites: false })
  fs.rmSync(snapshotFile, { force: true })
  await setPower(power)
  await sleep(300)
  writes.length = 0
}

const scenarios = {
  'switch off never writes': async () => {
    await fresh(STANDBY)
    boot(false)
    await sleep(2000)
    check('writes', writes.length, 0)
    check('power', await getPower(), STANDBY)
  },
  'on, plugin restart, off': async () => {
    await fresh(STANDBY)
    boot(true)
    check('state', await until(['active', 'degraded']), 'active')
    check('power', await getPower(), TRANSMIT)
    check('snapshot', hasSnapshot(), true)
    await halt()
    check('power after plugin stop', await getPower(), TRANSMIT)
    writes.length = 0
    boot(true)
    check('state after restart', await until(['active', 'degraded', 'released']), 'active')
    check('writes on resume', writes.length, 0)
    await halt()
    boot(false)
    check('state after switch off', await until(['off', 'degraded']), 'off')
    check('power', await getPower(), STANDBY)
    check('snapshot', hasSnapshot(), false)
  },
  'already transmitting is left alone': async () => {
    await fresh(TRANSMIT)
    boot(true)
    check('state', await until(['active', 'degraded']), 'active')
    check('snapshot', hasSnapshot(), false)
    await halt()
    boot(false)
    await sleep(1500)
    check('power', await getPower(), TRANSMIT)
    check('writes', writes.length, 0)
  },
  'someone else takes the radar to standby': async () => {
    await fresh(STANDBY)
    boot(true)
    await until(['active'])
    await setPower(STANDBY)
    writes.length = 0
    check('state', await until(['released'], 20), 'released')
    check('writes', writes.length, 0)
    check('snapshot', hasSnapshot(), false)
  },
  'write rejected while switching on': async () => {
    await fresh(STANDBY)
    fault.rejectWrites = true
    boot(true)
    check('state', await until(['active', 'degraded']), 'degraded')
    check('power', await getPower(), STANDBY)
    fault.rejectWrites = false
    await halt()
    boot(false)
    check('state after switch off', await until(['off', 'degraded'], 15), 'off')
    check('power', await getPower(), STANDBY)
    check('snapshot', hasSnapshot(), false)
  },
  'write rejected while switching off, then retried': async () => {
    await fresh(STANDBY)
    boot(true)
    await until(['active'])
    await halt()
    fault.rejectWrites = true
    boot(false)
    check('state', await until(['off', 'degraded'], 15), 'degraded')
    check('snapshot kept', hasSnapshot(), true)
    await halt()
    fault.rejectWrites = false
    boot(false)
    check('state on next start', await until(['off', 'degraded'], 15), 'off')
    check('power', await getPower(), STANDBY)
  },
  'Mayara gone while switching off, then back': async () => {
    await fresh(STANDBY)
    boot(true)
    await until(['active'])
    await halt()
    goDown()
    boot(false)
    check('state', await until(['off', 'degraded'], 20), 'degraded')
    check('snapshot kept', hasSnapshot(), true)
    await halt()
    fault.down = false
    boot(false)
    check('state on next start', await until(['off', 'degraded'], 20), 'off')
    check('power', await getPower(), STANDBY)
  },
  'radar circuit switched on and off again': async () => {
    await fresh(STANDBY)
    circuit = 0
    boot(true, { useCircuit: true })
    check('state', await until(['active', 'degraded']), 'active')
    check('circuit', circuit, 1)
    await halt()
    boot(false, { useCircuit: true })
    check('state after switch off', await until(['off', 'degraded']), 'off')
    check('circuit', circuit, 0)
    check('power', await getPower(), STANDBY)
  }
}

const before = await getPower()
try {
  for (const [name, run] of Object.entries(scenarios)) {
    console.log(name)
    await run()
  }
} finally {
  await halt()
  await setPower(before)
  fs.rmSync(dir, { recursive: true, force: true })
}
console.log(failed ? `${failed} check(s) failed` : 'all checks passed')
process.exit(failed ? 1 : 0)
