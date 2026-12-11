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
5. Lets SI's existing tracker, CPA/TCPA and threat logic do the storm-cell inference.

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
| Rain product | The plugin's single raster product: relative precipitation intensity, 0..255 |
| Shadow | Region behind heavy rain where X-band energy is attenuated, so "no echo" does not mean "no weather" |
| SI | `signalk-storm-intelligence` |
| Cell | A storm cell as tracked by SI (this plugin does not track cells) |

## 2. Domain Rules

1. **Honest semantics.** The product is relative intensity. Metadata must say so and must not claim dBZ or rain rate. This follows SI provider spec section 5 (units refer to the source quantity).
2. **No-data is not zero.** Shadowed, out-of-range and masked areas are no-data (transparent plus a separate quality layer), not clear air. This follows SI provider spec section 10.
3. **Only observations.** The product has no nowcast frames. `latest()` returns the most recent completed accumulation.
4. **No fabrication.** The plugin does not invent storm cells. Cell detection and tracking belong to SI.
5. **Georeferencing needs a valid attitude.** Without fresh heading and position the plugin stops publishing new frames instead of smearing returns.
6. **Not a safety system.** Same disclaimer as SI. The radar is a decision aid, not a replacement for lookout or official warnings.

## 3. State / Lifecycle Model

Plugin states: `idle` (no radar or no heading/position), `acquiring` (spokes flowing, grid filling), `live` (frames publishing), `degraded` (stale heading/position, radar dropped, or heavy masking), `error`.

A frame is **published** when a configurable number of sweeps (default: enough for roughly 30 s) have been merged. Each frame has an `observedAt` (end of the accumulation window).

## 4. Data Model

- **RainFrame**: `observedAt`, `bounds` (lat/lon), `resolutionMeters`, `rangeMeters`, intensity raster (uint8), quality raster (uint8: valid, clutter-masked, target-masked, shadowed, out of range).
- **Product** `rain-relative`: kind raster, quantity "relative echo intensity", units "dimensionless (0..255)", cadence = frame interval, attribution "Own-ship radar via Mayara".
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

Failure behaviour: if the radar drops, publish nothing new and report `degraded`. Old frames stay available but are not labelled as latest beyond a configurable age.

## 6. API Specification

### 6.1 Public methods / HTTP

The plugin serves, on the Signal K server under its plugin route:

- `GET /plugins/mayara-weather-radar/products` : product catalogue (id, kind, quantity, units, bounds, zoom range, attribution).
- `GET /plugins/mayara-weather-radar/latest?product=rain-relative` : latest observation frame time and metadata (`observedAt`, `bounds`, `rangeMeters`).
- `GET /plugins/mayara-weather-radar/tiles/{product}/{time}/{z}/{x}/{y}.png`.
- `GET /plugins/mayara-weather-radar/status` : state, coverage, masking stats.

SI is meant to consume these through a **generic local-tile provider adapter** (see 12, decision 1). This API is the contract that adapter reads, and it is deliberately free of anything radar-specific so the adapter can be proposed upstream.

### 6.2 Events / Streaming

Signal K deltas for diagnostics only, under `environment.radar.weather.*` (exact paths TBD, see 13).

## 7. User Interface

MVP: Signal K plugin config panel only (settings below) plus a small status read-out. A coverage preview image for tuning the clutter mask is a post-MVP candidate.

## 8. Persistence

In-memory world grid and a short ring buffer of recent frames (for SI's playback and tracking). Optional on-disk frame archive is post-MVP. SI handles its own storage and offline playback.

## 9. Configuration

- Mayara URL and radar id (auto-discover when there is one radar).
- Grid resolution and max range to use.
- Sweeps per frame, frame interval, max frame age.
- Sea-clutter ring radius (m) and decay.
- Persistence-based mask for stationary returns, ARPA mask on/off.
- Doppler use on/off.
- Shadow detection on/off.
- Radar gain/sea/rain settings are the user's responsibility in Mayara. The plugin may warn when settings look unsuitable for weather, but does not change them in MVP.

## 10. MVP Scope

### 10.1 MVP Features

1. Connect to Mayara, read capabilities, stream spokes of one radar.
2. Georeference with Signal K heading and position, accumulate into a world grid.
3. Sea-clutter mask, ARPA/stationary target mask, shadow flagging.
4. Serve products, latest, tiles and status over HTTP.
5. Validate end to end against SI by running SI against the plugin through the generic local-tile adapter (patched copy of SI until upstream accepts it).
6. Deterministic tests from a recorded spoke fixture (Mayara pcap or spoke capture) so development does not need the radar.

### 10.2 Post-MVP / Deferred

- Doppler-derived radial velocity as a second product (note: only cells' radial component).
- Pitch/roll compensation if a source is available.
- Multiple radars, dual-range.
- Frame archive and replay.
- A coverage and mask tuning preview UI.
- Proposing an SI hook for externally supplied cell polygons.

## 11. References

- `OpenFairWind/signalk-storm-intelligence`: `docs/radar-provider-specification.md`, `docs/data-provider-onboarding.md`, `lib/provider-registry.js`.
- `MarineYachtRadar/mayara-server`: `DEVELOPER.md`, Signal K Radar API (`radar_api.md` in signalk-server docs).
- `docs/navico-setup.md` in mayara-server (HALO24 setup).

## 12. Design Decisions

1. **Provider, not cell detector.** The plugin supplies the raster and SI does tracking and threat inference. Reason: SI already has the tracker, CPA/TCPA and ensemble logic. Duplicating it here would diverge. Rejected: publishing own polygons (duplicate logic, no SI ingest hook).
2. **Upstream a generic local-tile provider.** SI loads providers only from its own `providers/` folder, so an external plugin cannot register one. We propose a small generic adapter (configurable local URL for products, latest and tiles) rather than a radar-specific one, which keeps it acceptable upstream. Until merged, run a patched copy. Rejected: forking with a Mayara-specific adapter (permanent maintenance burden).
3. **Spokes, not ARPA.** ARPA tracks discrete solid targets, not diffuse precipitation. ARPA is used only as a mask.
4. **World-fixed grid via Signal K heading/position.** Lets cells persist as the boat moves and produces frames SI can track across time. Cost: depends on good heading and position data and their latency.
5. **Relative intensity only.** No attempt to calibrate to rain rate. Calibration across gain, range and attenuation is not defensible.

## 13. Open Questions

- Which Signal K paths for diagnostics, if any, and what Mayara exposes for the "rain" control mode on the HALO24 (some sea/rain filters remove weather echoes).
- Spoke sample format and intensity bit depth on the HALO24 through Mayara, and whether Doppler spokes arrive interleaved or as a second stream (needs real data; mayara-server is not installed yet).
- Max useful range and resolution that keep tile generation within a Raspberry Pi 5 budget (tinarasia hardware to confirm).
- Frame cadence SI's tracker expects (SI doc says provider-nominal; needs a test against its kinematic tracker).
- Heading latency compensation: how to timestamp-align a heading from Signal K with spokes from Mayara.
- Licence for the repo (SI is Apache-2.0; relevant if we upstream the generic adapter).
