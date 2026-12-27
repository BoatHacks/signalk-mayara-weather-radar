// Plays a real storm (scripts/storm/clips/) through this plugin and, with --si, through
// Storm Intelligence with our adapter, and compares what they report with the storm itself.
// Two hours of storm take about half a minute: the clock is simulated.
//
//   npm run build
//   node scripts/storm-check.mjs [--si <unpacked signalk-storm-intelligence with node_modules>]
//
// More options: --si-fix-position repairs how Storm Intelligence 2.5.9 reads the boat's
// position (in the copy), --stationary-mask turns the stationary-echo mask on, which is
// off by default and never runs with a coastline chart (the simulated sea has no land), --storm-dbz N sets what counts as the storm to follow
// (40; higher separates the core from wide rain), --match-nm N sets its "maximum cell movement", --ideal-radar leaves
// out range and rain losses, --range-nm N sets the range (24; more needs a larger --clip), --verbose prints every frame.
//
// The Storm Intelligence folder is copied to a temporary folder, not changed. Exits non-zero
// if a check fails. The echo strengths are estimated (see storm/simulator.mjs): this checks
// places, motion and wiring, not thresholds.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { offset, readClip } from './storm/clip.mjs'
import { MODEL, RADAR as HALO, StormField, sweep } from './storm/simulator.mjs'

const require = createRequire(import.meta.url)
const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`)
  return i > 0 ? process.argv[i + 1] : d
}
const flag = (n) => process.argv.includes(`--${n}`)
const dist = (...p) => require(path.join(root, 'dist', ...p))
const { cellSizeMeters, effectiveCadence, resolveConfig } = dist('config.js')
const { Accumulator } = dist('grid', 'accumulator.js')
const { parseLegend } = dist('mayara', 'legend.js')
const { Runtime } = dist('runtime.js')
const { startListener } = dist('http', 'server.js')

const clip = readClip(arg('clip', path.join(here, 'storm/clips/2025-07-02-east-frisia.storm.gz')))
const field = new StormField(clip)
const boat = clip.header.origin
const RADAR = { ...HALO, rangeM: Number(arg('range-nm', 24)) * 1852 }
if (field.size * field.cellM < 2 * RADAR.rangeM) throw new Error('the clip is smaller than the radar range: make a larger one with storm/clip.mjs')
const REACH_M = 0.855 * RADAR.rangeM // storms whose middle is closer than this should be seen
const KN = 1852 / 3600

// a radar that sees all rain equally well, to tell errors of the plugin from effects of range and rain
const model = flag('ideal-radar') ? { ...MODEL, flat: true } : MODEL

// ---- simulated clock, for this plugin and for Storm Intelligence ----
const realNow = Date.now
let clock = realNow() - (field.end - field.start) - 60_000
const clockStart = clock
Date.now = () => clock
const stormTime = (t) => field.start + (t - clockStart)

// ---- the plugin, with its default settings ----
const config = resolveConfig({ landMask: { enabled: false }, masks: { persistence: flag('stationary-mask') }, grid: { maxRangeNm: RADAR.rangeM / 1852 } })
const cadence = effectiveCadence(config)
const legend = parseLegend({ pixels: Array.from({ length: 16 }, () => ({ type: 'normal' })) })
const runtime = new Runtime(config, () => clock)
let frame
const acc = new Accumulator(
  {
    cellGroundM: cellSizeMeters(config),
    size: config.grid.size,
    maxRangeM: Math.min(config.grid.maxRangeNm * 1852, RADAR.rangeM),
    windowMs: cadence.windowSec * 1000,
    intervalMs: cadence.frameIntervalSec * 1000,
    maxHeadingAgeMs: config.georeference.maxHeadingAgeSec * 1000,
    maxPositionAgeMs: config.georeference.maxPositionAgeSec * 1000,
    spokesPerRevolution: RADAR.spokesPerRevolution
  },
  legend,
  (f) => {
    runtime.ingestFrame(f, [])
    frame = f
  }
)

// ---- Storm Intelligence with our adapter ----
let si
if (arg('si')) {
  if (!fs.existsSync(path.join(arg('si'), 'providers')) || !fs.existsSync(path.join(arg('si'), 'node_modules')))
    throw new Error(`${arg('si')} is not an unpacked signalk-storm-intelligence with its dependencies installed`)
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'mwr-si-'))
  fs.cpSync(arg('si'), copy, { recursive: true })
  for (const f of ['providers/mayara-weather-radar.js', 'lib/local-radar-provider.js'])
    fs.copyFileSync(path.join(root, 'contrib/storm-intelligence', f), path.join(copy, f))
  // Storm Intelligence 2.5.9 takes getSelfPath's answer for the bare value, but signalk-server
  // hands out { value, timestamp, ... }. So it never knows where the boat is.
  if (flag('si-fix-position')) {
    const file = path.join(copy, 'index.js')
    const code = fs.readFileSync(file, 'utf8')
    const fixed = code.replace(/function vessel\(\) \{[^\n]*/, "function vessel() { const v = (p) => app.getSelfPath?.(p)?.value; return { position: v('navigation.position') || null, sog: v('navigation.speedOverGround'), cog: v('navigation.courseOverGroundTrue') } }")
    if (fixed === code) throw new Error('this Storm Intelligence version has no vessel() line to fix')
    fs.writeFileSync(file, fixed)
  }
  const listener = await startListener(runtime.apiContext(), 0)
  // as signalk-server answers getSelfPath: the whole node, or its .value when asked for that
  const self = {
    'navigation.position': { value: { latitude: boat.lat, longitude: boat.lon } },
    'navigation.speedOverGround': { value: 0 },
    'navigation.courseOverGroundTrue': { value: 0 }
  }
  const notes = []
  const errors = []
  const app = {
    debug() {},
    error: (m) => errors.push(String(m)),
    setPluginStatus() {},
    setPluginError: (m) => errors.push(String(m)),
    getDataDirPath: () => path.join(copy, 'data'),
    getSelfPath: (p) => (p.endsWith('.value') ? self[p.slice(0, -6)]?.value : self[p]),
    handleMessage: (_id, d) => {
      for (const u of d.updates) for (const v of u.values ?? []) if (v.path.startsWith('notifications.')) notes.push({ t: clock, ...v.value })
    },
    registerResourceProvider() {}
  }
  const plugin = require(path.join(copy, 'index.js'))(app)
  const routes = {}
  const router = { get: (p, h) => (routes[`GET ${p}`] = h), post: (p, h) => (routes[`POST ${p}`] = h) }
  plugin.registerWithRouter(router)
  const key = 'mayara-weather-radar:ECHO'
  plugin.start({
    enabledProviders: ['mayara-weather-radar'],
    providerSettings: { 'mayara-weather-radar': { baseUrl: `http://127.0.0.1:${listener.port}` } },
    displayLayers: [key],
    acquisitionTargets: [key],
    prefetchTargets: [key],
    stormSource: key,
    backgroundEnabled: false,
    prefetchEnabled: false,
    weatherApiObservationsEnabled: false,
    onboardEnvironmentEnabled: false,
    matchDistanceNm: Number(arg('match-nm', 5))
  })
  const call = async (route) => {
    let body
    let code = 200
    const res = { status: (c) => ((code = c), res), json: (b) => (body = b), set: () => res, send: (b) => (body = b) }
    await routes[route]({ params: {}, query: {} }, res)
    return { code, body }
  }
  si = {
    notes,
    errors,
    async step() {
      const r = await call('POST /acquire')
      if (r.code !== 200) errors.push(`acquire: ${JSON.stringify(r.body).slice(0, 200)}`)
      return (await call('GET /cells')).body.cells
    },
    async stop() {
      plugin.stop()
      await listener.close()
      fs.rmSync(copy, { recursive: true, force: true })
    }
  }
}

// ---- the storm, followed through the clip: the one that comes closest to the boat ----
const metres = ([lon, lat]) => ({
  eastM: ((lon - boat.lon) * Math.PI * 6371008.8 * Math.cos((boat.lat * Math.PI) / 180)) / 180,
  northM: ((lat - boat.lat) * Math.PI * 6371008.8) / 180
})
const gap = (a, b) => Math.hypot(a.eastM - b.eastM, a.northM - b.northM)
const STEP = cadence.frameIntervalSec * 1000
const passes = []
for (let t = field.start; t <= field.end; t += STEP) {
  const now = field.truth(t, Number(arg('storm-dbz', 40)))
  const used = new Set()
  for (const p of passes.filter((p) => p.at(-1).t === t - STEP)) {
    const next = now.filter((s) => !used.has(s) && gap(s, p.at(-1)) < 4000).sort((a, b) => gap(a, p.at(-1)) - gap(b, p.at(-1)))[0]
    if (next) {
      used.add(next)
      p.push({ t, ...next })
    }
  }
  for (const s of now) if (!used.has(s)) passes.push([{ t, ...s }])
}
const inReach = (p) => p.filter((s) => Math.hypot(s.eastM, s.northM) <= REACH_M)
const storm = passes.sort((a, b) => inReach(b).length - inReach(a).length)[0]
const seen = new Map(inReach(storm).map((s) => [s.t, s]))
/** Least-squares motion of a list of {t, eastM, northM}. */
function motion(list) {
  const mean = (k) => list.reduce((s, x) => s + x[k], 0) / list.length
  const mt = mean('t')
  const den = list.reduce((s, x) => s + (x.t - mt) ** 2, 0) / 1000
  const slope = (k) => list.reduce((s, x) => s + (x.t - mt) * (x[k] - mean(k)), 0) / den
  const east = slope('eastM')
  const north = slope('northM')
  return { east, north, speed: Math.hypot(east, north), course: ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360 }
}
const real = motion([...seen.values()])

// ---- run ----
const rows = []
acc.tick(clock)
let n = 0
while (stormTime(clock) + STEP <= field.end) {
  const close = clock + STEP
  // two sweeps, at the start and the end of the window
  for (const before of [cadence.windowSec * 1000 - 1000, 3000]) {
    clock = close - before
    const p = offset(boat.lat, boat.lon, 0, 0)
    acc.addSpokes(
      sweep(field, stormTime(clock), {}, n++, RADAR, model).map((s) => ({ angle: s.angle, bearing: s.bearing, rangeM: s.range, timeMs: clock, lat: p.lat, lon: p.lon, data: s.data })),
      clock
    )
  }
  clock = close
  frame = undefined
  acc.tick(clock)
  if (!frame) throw new Error('no frame was made')
  const cells = runtime.cells(frame.observedAt).features.map((f) => {
    const ring = f.geometry.coordinates[0].slice(1).map(metres)
    const mid = { eastM: ring.reduce((s, p) => s + p.eastM, 0) / ring.length, northM: ring.reduce((s, p) => s + p.northM, 0) / ring.length }
    return { ...mid, areaKm2: f.properties.areaKm2, echoMax: f.properties.echoMax }
  })
  const siCells = si ? (await si.step()).map((c) => ({ id: c.trackId, ...metres(c.centroid), motion: c.motion, state: c.state, distanceM: c.distanceMeters })) : []
  // how much of the strong echo the "never moves" mask took away
  let strong = 0
  let taken = 0
  for (let i = 0; i < frame.intensity.length; i++) {
    if (frame.intensity[i] < config.cells.minIntensity) continue
    strong++
    if (frame.quality[i] & 16) taken++
  }
  rows.push({ strong, taken, t: stormTime(clock), truth: seen.get(stormTime(clock)), cells, siCells, stationary: frame.masks.stationary, shadowed: frame.masks.shadowed })
}

// ---- results ----
let failed = 0
const report = (ok, text) => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`)
}
const median = (v) => [...v].sort((a, b) => a - b)[v.length >> 1]
const turn = (a, b) => Math.abs(((a - b + 540) % 360) - 180)
const hhmm = (t) => new Date(t).toISOString().slice(11, 16)
const nearest = (list, s) => list.map((c) => ({ c, d: gap(c, s) })).sort((a, b) => a.d - b.d)[0]

const withStorm = rows.filter((r) => r.truth)
const closest = withStorm.reduce((a, b) => (Math.hypot(a.truth.eastM, a.truth.northM) < Math.hypot(b.truth.eastM, b.truth.northM) ? a : b))
console.log(`storm: in reach ${hhmm(withStorm[0].t)} to ${hhmm(withStorm.at(-1).t)}, moving ${real.speed.toFixed(1)} m/s (${(real.speed / KN).toFixed(0)} kn) towards ${real.course.toFixed(0)} deg, closest ${(Math.hypot(closest.truth.eastM, closest.truth.northM) / 1852).toFixed(1)} nm at ${hhmm(closest.t)}`)
if (flag('verbose')) {
  for (const r of rows) {
    const c = r.truth && nearest(r.cells, r.truth)
    const s = r.truth && nearest(r.siCells, r.truth)
    console.log(
      hhmm(r.t), r.truth ? `true (${(r.truth.eastM / 1000).toFixed(0)},${(r.truth.northM / 1000).toFixed(0)}) km ${r.truth.areaKm2} km2` : '-',
      `| cells ${r.cells.length}`, c ? `off ${(c.d / 1000).toFixed(1)} km ${c.c.areaKm2} km2` : '', `| stationary ${r.stationary} shadowed ${r.shadowed}`,
      s ? `| SI ${s.c.id} ${s.c.motion.speed.toFixed(1)} m/s ${s.c.motion.course?.toFixed(0)} deg n=${s.c.motion.samples} ${s.c.state}` : ''
    )
  }
}

console.log('\nplugin')
const MATCH_M = 10_000
const found = withStorm.filter((r) => (nearest(r.cells, r.truth)?.d ?? Infinity) < MATCH_M)
report(found.length / withStorm.length >= 0.8, `storm found as a cell in ${found.length} of ${withStorm.length} frames`)
const off = median(found.map((r) => nearest(r.cells, r.truth).d))
report(off < 5000, `cell middle is ${(off / 1000).toFixed(1)} km from the storm's (median)`)
const seenMotion = motion(found.map((r) => ({ t: r.t, ...nearest(r.cells, r.truth).c })))
// far away only the near part of a storm is strong enough, so it seems to approach more slowly;
// the ideal radar has no such excuse
const slack = flag('ideal-radar') ? 0.07 : 0.25
report(Math.abs(seenMotion.speed - real.speed) < slack * real.speed && turn(seenMotion.course, real.course) < 15, `motion of those cells ${seenMotion.speed.toFixed(1)} m/s towards ${seenMotion.course.toFixed(0)} deg`)
const share = (list) => list.reduce((s, r) => s + r.taken, 0) / Math.max(1, list.reduce((s, r) => s + r.strong, 0))
report(share(withStorm) < 0.02, `strong echo wrongly masked as "never moves": ${(share(withStorm) * 100).toFixed(1)} % while the storm passes`)
const worst = rows.filter((r) => r.strong > 1000).reduce((a, b) => (b.taken / b.strong > a.taken / a.strong ? b : a), { taken: 0, strong: 1 })
console.log(`     whole clip ${(share(rows) * 100).toFixed(1)} %, worst frame ${((worst.taken / worst.strong) * 100).toFixed(0)} %${worst.t ? ` at ${hhmm(worst.t)}` : ''}`)

if (si) {
  await si.stop()
  console.log('\nStorm Intelligence')
  report(si.errors.length === 0, `errors: ${si.errors.length}${si.errors.length ? ` (first: ${si.errors[0]})` : ''}`)
  const tracked = withStorm.map((r) => ({ r, s: nearest(r.siCells, r.truth) })).filter((x) => x.s && x.s.d < MATCH_M)
  report(tracked.length / withStorm.length >= 0.8, `storm tracked in ${tracked.length} of ${withStorm.length} frames, under ${new Set(tracked.map((x) => x.s.c.id)).size} track id(s)`)
  const settled = tracked.filter((x) => x.s.c.motion.samples >= 5)
  if (settled.length) {
    const speed = median(settled.map((x) => x.s.c.motion.speed))
    const err = median(settled.map((x) => turn(x.s.c.motion.course, real.course)))
    report(Math.abs(speed - real.speed) < 0.3 * real.speed, `speed ${speed.toFixed(1)} m/s (median; true ${real.speed.toFixed(1)})`)
    report(err < 30, `direction off by ${err.toFixed(0)} deg (median)`)
  } else report(false, 'no track lasted long enough to have a motion')
  const placed = tracked.filter((x) => Number.isFinite(x.s.c.distanceM)).length
  report(placed === tracked.length, `distance to the boat known in ${placed} of ${tracked.length} frames`)
  const states = si.notes.filter((x, i, a) => i === 0 || x.state !== a[i - 1].state).map((x) => `${hhmm(stormTime(x.t))} ${x.state}`)
  const first = si.notes.find((x) => x.state === 'warn' || x.state === 'alarm')
  report(first && stormTime(first.t) < closest.t, `warned ${first ? `at ${hhmm(stormTime(first.t))}, ${Math.round((closest.t - stormTime(first.t)) / 60000)} min before the closest point: "${first.message}"` : 'never'}`)
  console.log(`     states: ${states.join(', ') || 'none'}`)
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed')
process.exit(failed ? 1 : 0)
