# mayara-weather-radar Specification

Status: DRAFT 0.1 (brainstorm, nothing implemented yet)

## 1. Introduction

### 1.1 Purpose

A Signal K server plugin that turns the vessel's own marine radar (a Navico HALO24, served by `mayara-server`) into a **weather radar source** for `signalk-storm-intelligence` (SI).

SI today only ingests shore-based radar mosaics (Radar-DPC, DWD, RainViewer). Those are coarse, delayed and unavailable offshore. A boat radar sees precipitation within tens of miles in near real time with no internet, which is exactly where and when storm warnings matter.

The plugin:

1. Receives raw spokes from Mayara.
2. Georeferences them with own-ship heading and position into a world-fixed grid.
3. Filters out everything that is not precipitation (sea clutter, ships, land, fixed targets).
4. Serves the result as geo-referenced precipitation tiles in the shape SI's radar provider contract expects.
5. Outlines storm cells (connected areas of strong echo) as polygons for each frame, because SI takes cells only as polygons from its source (revised in plan 07, accepted: docs/DECISIONS-FOR-REVIEW.md D50).
6. Lets SI's existing tracker, CPA/TCPA and threat logic do the tracking and threat inference.

### 1.2 Background

- Mayara translates vendor radar protocols into the Signal K Radar API: `GET /signalk/v2/api/vessels/self/radars`, capabilities, binary protobuf spokes at `.../radars/{id}/spokes`, and controls over the Signal K delta stream. It also does ARPA target tracking.
- SI separates acquisition from inference. A radar provider adapts an upstream source into temporal raster products (`products()`, `latest(product)`, `tile(product, tileRequest, time)`; see SI `docs/radar-provider-specification.md`). Providers are discovered from SI's own `providers/` directory only.
- A marine radar is not a meteorological radar. It is X-band (strong attenuation in heavy rain), has a wide beam, is not calibrated to reflectivity, and is tilted by vessel motion. Output is a **relative precipitation intensity**, never dBZ or mm/h. See 2.

### 1.3 Terminology

| Term | Meaning |
|---|---|
| Spoke | One radial of echo intensity samples at one bearing, from Mayara |
| Sweep | One full antenna rotation (about 360 degrees of spokes) |
| World grid | Fixed lat/lon-anchored raster the sweeps are accumulated into |
| Provider | A data source as SI sees it, with a stable machine id (SI's built-ins: `radar-dpc`, `dwd`, `rainviewer`). Ours: `mayara-weather-radar` |
| Product | One image layer offered by a provider, with its own id. SI refers to it as `provider:PRODUCT`. Ours: a single product `echo` (SI reference `mayara-weather-radar:ECHO`) |
| Echo | The `echo` product's content: relative radar echo intensity, 0..255, not rain rate or reflectivity |
| Shadow | Region behind heavy rain where X-band energy is attenuated, so "no echo" does not mean "no weather" |
| SI | `signalk-storm-intelligence` |
| Cell | A connected area of strong, unmasked echo in one frame, outlined as a polygon by this plugin. SI tracks cells across frames; this plugin does not (revised in plan 07, accepted: docs/DECISIONS-FOR-REVIEW.md D50) |

## 2. Domain Rules

1. **Honest semantics.** The product is relative intensity. Metadata must say so and must not claim dBZ or rain rate. This follows SI provider spec section 5 (units refer to the source quantity).
2. **No-data is not zero.** Shadowed, out-of-range and masked areas are no-data (transparent plus a separate quality layer), not clear air. This follows SI provider spec section 10.
3. **Only observations.** The product has no nowcast frames. `latest()` returns the most recent completed accumulation.
4. **No fabrication.** Cells are outlined only from observed, unmasked echo, with the rule documented in the product metadata. No severity or rain rate is attached. Tracking across frames belongs to SI (revised in plan 07, accepted: docs/DECISIONS-FOR-REVIEW.md D50).
5. **Georeferencing needs a valid attitude.** Without fresh heading and position the plugin stops publishing new frames instead of smearing returns.
6. **Not a safety system.** Same disclaimer as SI. The radar is a decision aid, not a replacement for lookout or official warnings.

## 3. State / Lifecycle Model

Plugin states: `idle` (no radar or no heading/position), `acquiring` (spokes flowing, grid filling), `live` (frames publishing), `degraded` (stale heading/position, radar dropped, or heavy masking), `error`.

A frame is **published** when a configurable number of sweeps (default: enough for roughly 30 s) have been merged. Each frame has an `observedAt` (end of the accumulation window).

## 4. Data Model

- **EchoFrame**: `observedAt`, `bounds` (lat/lon), `resolutionMeters`, `rangeMeters`, intensity raster (uint8), quality raster (uint8: valid, clutter-masked, target-masked, shadowed, out of range).
- **Product** `echo` (provider `mayara-weather-radar`): kind raster, quantity "relative echo intensity", units "dimensionless (0..255)", cadence = frame interval, attribution "Own-ship radar via Mayara".
- **Tile**: 256 px PNG in web-mercator XYZ for a requested frame, as SI's chart interface consumes.
- Published to Signal K for diagnostics (not for SI): coverage radius, last frame time, masked fraction.

## 5. Sources / Inputs

| Input | Source | Used for |
|---|---|---|
| Spokes (protobuf) | Mayara `.../radars/{id}/spokes` WebSocket | Echo intensity per bearing and range |
| Radar capabilities and range | Mayara `.../capabilities` | Range, spoke length, Doppler support |
| ARPA targets | Mayara via Signal K | Mask ships and solid targets |
| Doppler channel | Mayara spokes, HALO Doppler mode | Separate rain from stationary clutter, optional radial velocity |
| `navigation.headingTrue`, `navigation.position` | Signal K | Georeference each spoke at its timestamp |
| `navigation.speedOverGround`, `navigation.courseOverGroundTrue` | Signal K | Motion compensation across a sweep |

Spoke stream gating: Mayara treats an open spoke stream as "someone is watching" and keeps the radar from standing down (`autoStandby`). The plugin therefore opens the stream only while the weather switch is on, or when the user has turned on passive collection (default off), and closes it otherwise. REST reads and control writes do not count as watching.

Failure behaviour: if the radar drops, publish nothing new and report `degraded`. Old frames stay available but are not labelled as latest beyond a configurable age.

## 6. API Specification

### 6.1 Public methods / HTTP

The plugin serves these routes. The base URL depends on the transport (ARCHITECTURE 5.3): the Signal K plugin route `/plugins/signalk-mayara-weather-radar` by default (open to read-only users), or a loopback listener as an alternative. The paths below are relative to that base.

- `GET /products` : product catalogue (id, kind, quantity, units, bounds, zoom range, attribution).
- `GET /products/echo/latest` : latest observation frame time and metadata (`observedAt`, vessel position, `rangeM`, mask counts, tile and cells paths).
- `GET /products/echo/times` : stored observation times.
- `GET /products/echo/cells/{time}` : storm cells of that frame as a GeoJSON FeatureCollection (revised in plan 07, accepted: docs/DECISIONS-FOR-REVIEW.md D50).
- `GET /tiles/echo/{time}/{z}/{x}/{y}.png[?format=data]`. `{time}` is an exact frame time in epoch milliseconds; there is no nearest-frame lookup.
- `GET /status` : state, coverage, masking stats, weather-mode info.

SI is meant to consume these through a **generic local-tile provider adapter** (see 12, decision 1). This API is the contract that adapter reads, and it is deliberately free of anything radar-specific so the adapter can be proposed upstream.

### 6.2 Events / Streaming

Signal K deltas for diagnostics only, under `environment.radar.weather.*` (exact paths TBD, see 13).

## 7. User Interface

MVP: Signal K plugin config panel only (settings below) plus a small status read-out. A coverage preview image for tuning the clutter mask is a post-MVP candidate.

## 8. Persistence

In-memory world grid and a short ring buffer of recent frames (for SI's playback and tracking). Optional on-disk frame archive is post-MVP. SI handles its own storage and offline playback.

## 9. Configuration

- Mayara URL and radar id (auto-discover when there is one radar).
- Dual-range radar (a Navico HALO, which Mayara lists as two radars A and B): range B (default), range A, or both read into one picture. Applies only when no radar id is set. With B, if range B sends no spokes for 30 s (for example when dual range is not in use), the plugin reads range A until B sends again. With B and with both, range B is the main radar: the weather mode switch controls it, also during the fallback, and range A is used only when it has the same spokes per revolution.
- Grid resolution and max range to use.
- Sweeps per frame, frame interval, max frame age.
- Sea-clutter ring radius (m) and decay.
- Land mask: from the coastline chart of signalk-distance-to-shore when that is installed (on by default, chart resource id configurable). Without it, land is not masked and the status line says so; a persistence-based mask for stationary returns can be switched on, but it can hide long-lasting rain, so it is off by default. ARPA mask on/off.
- Doppler use on/off.
- Shadow detection on/off.
- Cadence preset: Responsive (30 s frames), Balanced (60 s, default), Relaxed (5 min). Each sets frame interval and accumulation window; both stay individually overridable.
- Storm cells: minimum echo strength (default 112 of 255) and minimum area (default 2 km²). These decide what SI sees as a cell, and so what can raise its alarms (revised in plan 07, accepted: D50).
- Weather mode switch (off by default): see 13.3.
- Radar circuit switch path: the Signal K path of the switch that powers the radar circuit (for example a path under `electrical.switches`), set by the user. Optional. When it is empty the plugin never touches the circuit, whatever the weather switch says, and only uses Mayara's standby/transmit control.
- Weather-mode notification: on or off (default on). A single Signal K notification while the plugin has the radar on (see 13.4).
- Tile server: transport (Signal K plugin route by default, or a loopback listener) and the loopback port (default 3910). See ARCHITECTURE 5.3.
- Warm-up timeout: how long to wait after powering the circuit or leaving standby before expecting spokes, and when to give up and report `degraded`. A configurable value. The default is chosen after installation (see 13.9).
- Radar gain/sea/rain settings are otherwise the user's responsibility in Mayara. The plugin warns when settings look unsuitable for weather.

## 10. MVP Scope

### 10.1 MVP Features

1. Connect to Mayara, read capabilities, stream spokes of one radar.
2. Georeference with Signal K heading and position, accumulate into a world grid.
3. Sea-clutter mask, ARPA target mask, land mask (coastline chart; without it optionally stationary echo), shadow flagging.
4. Serve products, latest, tiles and status over HTTP.
5. Validate end to end against SI by running SI against the plugin through the generic local-tile adapter (patched copy of SI until upstream accepts it).
6. Deterministic tests from a recorded spoke fixture (Mayara pcap or spoke capture) so development does not need the radar.

### 10.2 Post-MVP / Deferred

- Doppler-derived radial velocity as a second product (note: only cells' radial component).
- Pitch/roll compensation if a source is available.
- Multiple separate radars (dual-range on one radar is supported, see section 9).
- Frame archive and replay.
- A coverage and mask tuning preview UI.
- Proposing an SI hook for externally supplied cell polygons.

## 11. References

- `OpenFairWind/signalk-storm-intelligence`: `docs/radar-provider-specification.md`, `docs/data-provider-onboarding.md`, `lib/provider-registry.js`.
- `MarineYachtRadar/mayara-server`: `DEVELOPER.md`, Signal K Radar API (`radar_api.md` in signalk-server docs).
- `docs/navico-setup.md` in mayara-server (HALO24 setup).

## 12. Design Decisions

1. **Provider and cell outliner, not tracker** (revised in plan 07, accepted: docs/DECISIONS-FOR-REVIEW.md D50). The plugin supplies the raster and outlines each frame's cells as polygons; SI does tracking, CPA/TCPA and threat inference. Reason: SI has no cell detection on raster tiles. Its storm source must advertise `cells` and deliver polygons through `downloadRaw` and `cellsFromRaw` (see SI `index.js` `processStorm`), and SI's provider spec forbids an adapter from making cells up from a product that does not define them. So the product defines them. Originally decided: raster only, with SI detecting cells. That was based on the wrong assumption that SI detects cells itself.
2. **Upstream a generic local-tile provider.** SI loads providers only from its own `providers/` folder, so an external plugin cannot register one. We propose a small generic adapter (configurable local URL for products, latest and tiles) rather than a radar-specific one, which keeps it acceptable upstream. Until merged, run a patched copy. Rejected: forking with a Mayara-specific adapter (permanent maintenance burden). As drafted in plan 07: the provider class reads any server with this plugin's API from a configurable URL, but SI builds its settings and storm source list from each adapter's static product catalogue, so the adapter file itself carries an id and product (`mayara-weather-radar:ECHO`). See D51.
3. **Spokes, not ARPA.** ARPA tracks discrete solid targets, not diffuse precipitation. ARPA is used only as a mask.
4. **World-fixed grid via Signal K heading/position.** Lets cells persist as the boat moves and produces frames SI can track across time. Cost: depends on good heading and position data and their latency.
5. **Relative intensity only.** No attempt to calibrate to rain rate. Calibration across gain, range and attenuation is not defensible.

## 13. Open Questions and Defaults

Each item has a working default so implementation can start. "Verify" marks what needs the real radar or a capture.

### 13.1 Spoke format and Doppler

Known from Mayara's `RadarMessage.proto`: each spoke carries `angle` (spoke index from the bow, clockwise), optional `bearing` (index from true north), `range` (metres of the last sample), optional `time` (ms since epoch), optional `lat`/`lon` of the radar, and `data` (one byte per sample). Spokes per revolution, maximum spoke length and a **legend** (lookup for each byte value) come from `/radars/{id}/capabilities`.

**Default:** the legend is authoritative. Classify each byte through the legend into echo intensity versus Doppler classes instead of assuming a fixed bit depth. Do not hardcode HALO24 numbers.
**Verify:** how Doppler classes appear in the legend and whether they share the spoke stream (they appear to). Use Mayara's `navico-halo24.pcap.gz` capture for this.
**Found in replay (2026-12-13):** Mayara v3.17.6 replaying its own HALO captures (see 13.7). The HALO24 reports 2048 spokes per revolution, 1024 samples per spoke, Doppler supported. Its legend has 16 echo levels (bytes 0 to 15), byte 16 a type the plugin does not count as echo, byte 17 Doppler approaching and byte 18 Doppler receding, all in the same spoke stream; higher bytes are unused. The demo capture's spokes reach byte 18, so Doppler pixels are really there, but no storm cell in it held any (a harbour scene, no weather). The HALO20+ capture reports the same layout. Mayara lists a dual-range HALO as two radars, ids ending in A and B with the same scanner address; with no radar id configured the plugin uses range B by default, or A, or both (section 9). These captures hold spokes for range A only.

### 13.2 Georeferencing and heading latency

**Default:** per spoke, use Mayara's own `bearing`, `lat`, `lon` and `time` when present. This sidesteps clock alignment, and a HALO needs heading anyway for Doppler (Mayara forwards heading, position and speed to the radar). If they are absent, fall back to Signal K heading and position, interpolated at the spoke's `time`. If neither is fresh (default limit 2 s for heading, 15 s for position), stop publishing new frames (rule 5).
Do not re-apply bearing alignment or antenna offsets. Those are radar controls (`BearingAlignment`, `AntennaForward/Starboard`) already applied upstream.
**Verify:** whether Mayara fills `bearing` and `lat`/`lon` for the HALO24 in our setup.
**Found in replay (2026-12-13):** every HALO24 and HALO20+ spoke carries `bearing` and `time`, none carries `lat`/`lon`. So the bearing comes from Mayara and the position from Signal K, looked up at the spoke's time. In replay Mayara stamps `time` as received now, and it got no position of its own, so whether `lat`/`lon` appear on the boat (where Mayara has position) is still a plan 08 check. Either way works.

**Found on the boat's server with Mayara's emulator (2026-12-24):** signalk-delta-squelch-plugin repeats an unchanged value only every 10 s, so at the berth `headingTrue` arrived every 10 to 15 s and position had gaps of 5.4 s. That exceeded the single 2 s limit used until then, although the values were right. **Decided (2026-12-24):** separate limits, 15 s for position (`maxPositionAgeSec`; at 20 kn about 150 m, under two cells) and 2 s for heading (`maxHeadingAgeSec`), because an old heading turns the whole picture and Mayara sends the bearing itself.

### 13.3 Radar settings that affect weather

The HALO24 exposes `Mode` (HALO presets), `Gain`, `Sea`, `SeaState`, `Rain`, `InterferenceRejection`, `NoiseRejection`, `TargetBoost`, `ScanSpeed` and Doppler controls through `/radars/{id}/controls`. Sea and rain filters can remove weather echoes.

**Decided:** the plugin reads controls and reports in `status` when settings look unsuitable for weather (for example auto sea gain, high rain filter). It also offers an **optional weather mode switch**, off by default. When enabled, on start it records the current `Mode` and any control it changes, switches to the configured weather settings, and **restores the recorded values when the switch is turned off**. Stopping or restarting the plugin with the switch on leaves the radar as it is; the next start resumes from the snapshot (decided in review, D41).
Safeguards: persist the recorded values to disk so a crash or server restart can still restore them on the next start; never overwrite a recorded snapshot with weather settings; log every write.
**Visibility, not blocking:** while the switch has the radar in weather settings, `/status` shows "weather mode set by plugin" with the original and current values, so anyone wondering why the picture changed can find out. The plugin does not refuse to act because another client is connected or ARPA targets are tracked.
**Power authority (decided):** while the weather switch is on, the plugin may also change the radar's standby/transmit state through Mayara, and may switch on the radar's power circuit (a Signal K switch, exact path configurable, TBD). Its aim is to have the radar transmitting in weather settings for as long as the switch is on. The switch is the user's explicit grant of this authority, and with it off the plugin never writes any control or power state.
**Restore rule:** on switch-off (including a start with the switch off and a snapshot on disk), restore the saved originals only if the radar's `Mode`, the controls we changed, and the power state we set still equal the values we set (regardless of snapshot age). If anything differs, someone else changed it: drop the snapshot and restore nothing. Restoring power means undoing only what we did: if we switched the circuit on, switch it off; if we moved the radar from standby to transmit, return it to standby; if it was already transmitting, leave it transmitting.
**Verify:** which `Mode` preset and control values count as "weather" on the HALO24, and whether to recommend one in the docs.
**Dual range (checked 2026-12-13):** on a HALO the two ranges are controlled separately. Navico's HALO product brief says dual range gives "independent displays, controls" and that use modes "operate independently in Dual Range mode"; the Simrad GO XSE manual (p. 99) gives Offshore on range A and Weather on range B as an example. Mayara agrees: it serves a full control set for each range, and in the demo capture range A was transmitting (mode 1, 8 NM, auto gain) while range B was in standby with mode 0. So weather settings written to range B change range B only. Two settings are shared: interference rejection "can affect" both ranges, and the antenna turns at the slower of the two modes' speeds, with Fast Scan off when either range is in Weather mode. A weather switch on range B can therefore slow the antenna for the navigation picture on range A. Because range B has its own transmit state, the switch puts range B into transmit, so range B sends spokes and the fallback to range A (section 9) only happens with the switch off, or if range B fails to transmit. **Verify on the boat:** that putting range B into transmit through Mayara starts it while range A keeps running.

**Checked against Mayara's emulator (2026-12-24)** with `scripts/weather-switch-check.mjs`: standby to transmit and back, plugin restart, radar already transmitting, settings changed by someone else, rejected writes, Mayara lost during restore, and a stand-in circuit switch. The emulator has no `mode` control, so mode changes still need the real radar.

### 13.4 Signal K diagnostics

**Decided:** no Signal K data paths in the MVP. Status is HTTP-only (`/status`). The one exception is a Signal K notification when the plugin has turned radar transmit or the radar circuit on (see 13.3 and the open items). It is a single notification at `notifications.radar.weatherMode` (default path, provisional), state `warn` with a visual method while the plugin has the radar on, cleared to `normal` on restore or release. The message says what was switched and why. Whether it is emitted at all is a setting (see section 9). Exact path and wording get confirmed at install. Revisit more diagnostics when a real need appears (for example a notification when masking is heavy).

### 13.5 Pi budget: range and resolution

**Default:** max range 24 nm, world grid 1024 x 1024 uint8 (about 1 MB, cell size about 85 m at that range), frames rendered to 256 px PNG tiles on demand and cached per frame. Use a pure-JS PNG encoder (`pngjs`) so no native build is needed on the Pi.
**Verify:** measure on tinarasia's hardware. Cell size and range are config, so tuning does not change the design.

### 13.6 Frame cadence for SI's tracker

**Decided:** configurable presets. Responsive: 30 s frames. Balanced (default): accumulate 30 s (roughly a dozen sweeps), publish every 60 s. Relaxed: 5 min frames. Ring buffer sized to about 2 hours in every preset. Interval and accumulation window are individually overridable.
**Verify:** run SI's kinematic tracker on a replayed recording (Mayara has a recording and playback API) and confirm stable track identities. Done with the storm simulator (13.7): the storm kept its track in 48 of 49 frames, with the default match distance and with 5 nm. Note: SI acquires every `pollSeconds` (default 60, minimum 15) and matches tracks within `matchDistanceNm` (default 30), which is wide for 24 nm own-ship coverage and probably needs lowering.

### 13.7 Development fixtures

**Decided:**
- **Unit tests:** synthetic spokes generated in test code: a storm cell of known size moving at known speed and heading, plus sea clutter, a ship and land. Expected grids and tile output are exact. Includes georeferencing cases (own-ship moving, turning).
- **Integration tests:** replay Mayara's captures (Apache-2.0) through `mayara-server` built with its `pcap-replay` feature, in the manual GitHub workflow `mayara-replay.yml` with `scripts/replay-check.mjs`. Not part of CI; the first, uncached Rust build takes about 8 minutes. Captures, none committed:
  - `demo/samples/halo_and_0183.pcap`: HALO24 spokes plus NMEA 0183 heading and position, about 6 s near Harlingen (NL). The only one that gives frames; the workflow fails if it does not.
  - `testdata/pcap/navico-halo20plus.pcap.gz`: spokes, no NMEA, so no position and no frames.
  - `testdata/pcap/navico-halo24.pcap.gz`: control and status traffic only, no spokes.
  In replay mode Mayara draws a circle at the end of every spoke. The plugin sees it as a ring of strong echo and reports it as a storm cell: ignore that cell in replay results.
- **Contributed captures:** `scripts/capture-radar.sh` does it in one go and offers a filebin.net upload and a pre-filled GitHub issue (modelled on the Signal K universal installer's `signalk bug-report`); the workflow's capture-script step runs it on the demo traffic and replays the bundle. By hand, [CONTRIBUTING.md](CONTRIBUTING.md) asks for a filtered tcpdump capture on the Mayara host plus a navigation recording from `scripts/record-navigation.mjs` (heading and position read from Signal K, timestamped with the same machine's clock). `replay-check.mjs --pcap FILE --nav FILE` lines the two up on the capture's timeline. The workflow's `demo-nav-file` run tests that path with the demo capture's NMEA saved as a recording (`--save-nav`).
- **Own recordings:** once the radar is on the boat, record real storms with Mayara's recording API (`/radars/recordings/...`) as private regression data and for tuning masks. Kept outside the public tree or under `fixtures/private/` (git-ignored) until we decide what is shareable.
- **Storm simulator:** a real storm from DWD's weather radar turned into HALO-like sweeps, live (`scripts/storm-sim.mjs`) or as a check of plugin and SI on a simulated clock (`scripts/storm-check.mjs`). Results and limits: [docs/storm-simulator.md](docs/storm-simulator.md).
No real radar is needed for development.

### 13.8 Licence

**Default:** Apache-2.0. It matches the other BoatHacks plugins and SI, and does not block upstreaming the generic adapter.

### 13.9 Still truly open

- Whether SI's maintainers accept the adapter (draft in `contrib/storm-intelligence/`, draft issue text in `docs/drafts/`; nothing sent). Fall back to a patched copy.
- How SI should treat cells without severity: it treats them as severe, so every cell within its warning distance warns. The plugin's cell threshold and minimum area (section 9) are the only filter. Needs real weather to judge.
- Install-time items: circuit switch write mechanism, warm-up default, weather Mode and control values, final notification path and wording (plan 08).
- Repo visibility and first npm publication: the repo is public; first npm publication waits until it works on the boat (after plan 08).
- Whether the HALO24 weather performance is good enough through a mast mounted dome in heavy motion (pitch and roll smear). Only real-weather data answers this.
- Product id `echo` is neutral, but the human-readable title and units in metadata must still say "relative echo intensity" so nobody reads it as rain rate or dBZ.
- Exact weather-mode control values (13.3).
- Power handling details for the weather switch (authority itself is decided in 13.3). The circuit switch path is a user setting (section 9), so it is not a design question. Still to settle: the write mechanism for that switch (Signal K PUT, to be confirmed against how the boat's switches work), and the warm-up timeout default, which we pick once the system is installed and the real HALO24 warm-up time is known.
- Transmit safety (a radar that starts transmitting by itself puts RF energy out near the mast, and some harbours and anchorages restrict transmission). Decided: whenever the plugin has turned transmit or the radar circuit on, `/status` shows it (what, when, why) and a Signal K notification is raised. Not adopted for the MVP: a "never transmit when" guard (position zone, switch or speed threshold) and a maximum on-time. They can be added later without changing the design.
