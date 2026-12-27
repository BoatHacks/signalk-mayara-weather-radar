# mayara-weather-radar Architecture

Status: DRAFT 0.1. Describes the intended structure. No code exists yet. Requirements live in [SPEC.md](SPEC.md); this file refers to them instead of repeating them.

## 1. Overview

A Signal K server plugin (Node, TypeScript) that runs in the same server process as `signalk-storm-intelligence` (SI). It consumes spokes from `mayara-server`, builds a world-fixed echo grid, and serves it as map tiles. SI reads those tiles through a generic local-tile provider adapter (SPEC 12, decision 2).

```
 HALO24 ──UDP multicast──> mayara-server ──HTTP/WS──┐
                                                    │ spokes (protobuf), capabilities,
                                                    │ controls, ARPA targets
                      ┌─────────────────────────────▼─────────────────────────────┐
                      │ mayara-weather-radar plugin (Signal K server process)      │
                      │                                                            │
                      │  MayaraClient ──> SpokeDecoder ──> Georeferencer           │
                      │       ▲                                  │                 │
                      │       │ controls                         ▼                 │
                      │  WeatherModeController          Accumulator + WorldGrid    │
                      │       ▲   │                              │ masks           │
                      │       │   │ notifications, PUT           ▼                 │
                      │  SignalKBridge ◄── heading/position   FrameStore (ring)    │
                      │       │                                  │                 │
                      │       │                            TileRenderer (PNG)      │
                      │       │                                  │                 │
                      │       └──────────────> HttpApi <─────────┘                 │
                      └──────────────────────────┬─────────────────────────────────┘
                                                 │ products, latest, tiles, status
                         SI generic local-tile adapter (in the same server)
```

Data flows one way (radar to tiles). The only upstream-facing writes come from `WeatherModeController`, and only while the weather switch is on (SPEC 13.3).

## 2. System Components

Each component has one job and talks to its neighbours through small typed interfaces, so it can be tested without the others.

### 2.1 MayaraClient

Discovers the radar (`GET .../radars`), reads capabilities and the legend, opens the spoke WebSocket (`.../radars/{id}/spokes`), and reads controls and ARPA targets. Reconnects with bounded exponential backoff. Reports connection state to the status reporter. Mayara URL and radar id come from config (SPEC 9); auto-discovery when exactly one radar is present. For a dual-range radar the range setting picks A or B; with both, a second `MayaraClient` (role `second`) reads the other range and `LivePipeline` feeds its spokes into the same accumulator, strongest echo per cell winning.

### 2.2 SpokeDecoder

Decodes `RadarMessage` protobuf frames into `Spoke` objects (`angle`, `bearing?`, `range`, `time?`, `lat?`, `lon?`, `data`). Applies the legend from capabilities to classify each byte as echo intensity or a Doppler class (SPEC 13.1). Pure function; the first thing tested against the real Mayara capture.

### 2.3 Georeferencer

Places each spoke sample on the map. Uses the spoke's own `bearing`, `lat`, `lon`, `time` when present; otherwise interpolates Signal K heading and position at the spoke's time (SPEC 13.2). Does not re-apply bearing alignment or antenna offsets. Refuses spokes when neither source is fresh (default 2 s for heading, 15 s for position). Pure geometry on top of `geo/projection`.

### 2.4 WorldGrid and Accumulator

- `WorldGrid`: a fixed-size raster (default 1024 x 1024 uint8) in Web Mercator coordinates, with a parallel quality raster (valid, clutter-masked, target-masked, shadowed, out of range; SPEC 4). It scrolls in whole-cell steps as the vessel moves, so a cell always means the same place on Earth.
- `Accumulator`: merges the spokes of the last N seconds (the frame window) into a working grid, using maximum per cell within the window, and closes a frame every frame interval. Frames are rebuilt from the window rather than accumulated forever, so storms moving across the grid do not leave trails.
- Moving the accumulator into a `worker_thread` is a known option if the main thread cannot keep up on a Pi. The interface is a message stream in and finished frames out so that move does not change callers.

### 2.5 Masks

Each mask is a small module that reads the grid and writes quality flags (SPEC 2 and 13):

- sea-clutter ring: configurable radius and decay around the vessel;
- land: from the coastline chart used by signalk-distance-to-shore (Signal K chart resource `world-display-z0-z11-runtime-z12`, vector tiles, layer `coastline`, zoom 12). Lines are rasterised onto a window around the vessel, land is the side left of each OSM coastline line (majority vote per area, ties count as sea), cells are flagged `Q_LAND`. The mask is rebuilt in the background as the vessel moves. On a secured server the plugin asks for read-only access through a Signal K access request and keeps the approved token in its data directory (`src/land/`);
- stationary-target persistence, off by default and never with the coastline chart: a slow-moving per-cell average in the world frame, flagging cells that stay bright for tens of minutes as land or fixed objects. It can also hide a storm that stands still, which is why the chart takes over when present;
- ARPA mask: Mayara targets and a margin around them;
- Doppler: classifies motion where the legend provides it, separating rain from fixed clutter;
- shadow: marks cells behind a strong, deep echo as "unknown", not clear.

Masks run in a fixed order and can each be switched off in config. They never delete the original echo value, so tuning is reversible.

### 2.6 FrameStore

In-memory ring buffer of finished frames (default about 2 hours), indexed by `observedAt`. `latest()` returns the newest completed observation. Evicts oldest first. No disk persistence in the MVP (SPEC 8).

### 2.7 TileRenderer

Turns a frame into 256 px PNG tiles for an XYZ request (`z/x/y`). Resamples from the Web Mercator grid, applies the palette, makes no-data and masked cells transparent, and encodes quality distinctly from echo. Pure JS PNG encoding (`pngjs`) so no native build is needed on the Pi. Tiles are rendered on demand and cached per frame, cache dropped when the frame is evicted.

### 2.8 HttpApi

Serves `products`, `latest`, `tiles/{product}/{time}/{z}/{x}/{y}.png` and `status` (SPEC 6.1). Transport and authentication are covered in 5.3.

### 2.9 WeatherModeController

Owns every write to the radar and the circuit switch. A small state machine:

```
 off ──switch on──> arming ──radar ready──> active ──switch off / stop──> restoring ──> off
                      │                       │                              │
                      └──timeout──> degraded  └──external change detected──> released (drop snapshot)
```

- On arming it persists a snapshot of the original state to disk (Mode, changed controls, power state, whether it switched the circuit) before changing anything, and never overwrites an existing snapshot.
- It switches the circuit on (if a path is configured), waits for the radar to appear, sets transmit and weather settings through Mayara.
- On restore it compares live values to what it set; if equal it undoes only what it did, otherwise it drops the snapshot and restores nothing (SPEC 13.3).
- Every write is logged, appears in `status`, and raises a notification (SPEC 13.4).
- With the switch off it contains no code path that writes.

### 2.10 SignalKBridge

The only component that touches the Signal K `app` object. Provides: heading and position subscriptions (fallback source), PUT to the circuit switch path, notification raising and clearing, plugin status. Everything else gets plain functions injected, which keeps the rest testable without a server.

### 2.11 Config

JSON-schema config for the plugin panel: Mayara URL and radar id, range and grid size, cadence preset and overrides, mask options, Doppler use, shadow detection, weather switch, circuit switch path, warm-up timeout, HTTP listener settings (5.3). Presets (Responsive, Balanced, Relaxed) are data, not code.

## 3. Data Models

TypeScript types mirror SPEC 4:

- `Spoke`, `LegendEntry` (decoder output).
- `Fix` (lat, lon, headingTrue, time, source: `spoke` or `signalk`).
- `GridSpec` (origin in mercator metres, cell size in mercator metres, width, height).
- `EchoFrame`: `observedAt`, `grid: Uint8Array`, `quality: Uint8Array`, `spec: GridSpec`, `rangeMeters`, `stats` (masked fractions).
- `ProductInfo` for the catalogue (id `echo`, provider id `mayara-weather-radar`).
- `ModeSnapshot` (persisted JSON) with version field, so its format can change safely.

Cell size is defined in ground metres at the anchor latitude and converted to mercator metres, so a "85 m cell" stays 85 m of ground at any latitude. Exact conversion is an early test in the grid plan.

## 4. Technology Stack

| Area | Choice | Why |
|---|---|---|
| Language | TypeScript, built with `tsc` to `dist/` | Matches the reference plugins and `@signalk/server-api` types |
| Runtime | Node 20+ (same as SI) | Server requirement |
| Signal K API | `@signalk/server-api` | Types for `app`, deltas, notifications |
| Spoke transport | `ws` | Node 20 has no stable global WebSocket |
| Protobuf | `protobufjs` with the vendored `RadarMessage.proto` | Small, pure JS, schema file is the contract |
| PNG | `pngjs` | Pure JS, no native build on the Pi |
| Tests | `vitest` | TS friendly, fast |
| Packaging | npm, `signalk-node-server-plugin` keyword, `files: ["dist"]` | App store discovery |
| Licence | Apache-2.0 | SPEC 13.8 |

Runtime dependencies are kept to three: `ws`, `protobufjs`, `pngjs`. The Signal K server API is types only. Anything else needs a reason.

## 5. Integration Points

### 5.1 mayara-server

REST under `/signalk/v2/api/vessels/self/radars`, spokes on `.../radars/{id}/spokes` (binary protobuf), controls on `.../controls`, targets on `.../targets`, power via the controls API. Contract source: Mayara's Signal K Radar API and OpenAPI document. The vendored `.proto` is checked against Mayara's in a test.

### 5.2 Signal K server

Plugin lifecycle (`start`, `stop`, `schema`), self heading and position via subscriptions, circuit switch via PUT, notifications under `notifications.*`, plugin status line. Reference implementation for API usage: `openwatersio/signalk-tides`.

### 5.3 Serving tiles to SI (decided: plugin route, revised in review D33)

When this was first decided, plugin routes registered with `registerWithRouter` were admin-gated, which would have forced SI's adapter to carry an admin token. Options considered:

1. **Own listener on 127.0.0.1.** A small `node:http` server bound to loopback on a configurable port. No token, not reachable from the network, no `express` dependency. SI's adapter fetches from `http://127.0.0.1:<port>`. Tile bounds reveal the vessel position, which is another reason not to expose it.
2. `registerWithRouter`: same server and port, simplest to deploy, but the adapter needs credentials and the upstream adapter must support them.
3. In-process hand-off (SI's adapter calls our code directly): no network, but couples two plugins to each other's internals and cannot be proposed upstream.

Originally decided: option 1. Revised: server-api 2.38 has `router.access('readonly')`, so the plugin route is open to read-only users. Option 2 is now the default: no extra port, and on a secured server SI's adapter sends a read-only token (`accessToken` setting, as an `Authorization` header). Option 1 stays selectable for servers where that is awkward. The adapter contract stays plain HTTP either way. Listener port 3910 (outside Signal K's 3000 and Mayara's 6502), configurable.

### 5.4 signalk-storm-intelligence

Not a code dependency. Interface is the HTTP contract of 2.8 plus the generic local-tile adapter proposed upstream (SPEC 12). Until accepted, a patched copy of SI adds that adapter. The adapter proposal is a separate piece of work in a separate repository (plan 07).

## 6. Security Considerations

- **Writes are gated.** With the weather switch off the plugin issues no control, power or circuit writes. The write code lives in one component (2.9) so this is easy to review and test.
- **Snapshot safety.** The snapshot is written before any change and never overwritten, so a crash cannot lose the original state. Restore only acts when live state matches what was set.
- **Transmit visibility.** Anything that turns the radar or its circuit on shows in `status` and raises a notification (SPEC 13.4). Unattended transmission guards (zone, max on-time) are deferred but can be added in 2.9 only.
- **Network exposure.** Tiles are served on the Signal K plugin route to read-only users by default, or on a loopback listener (5.3). Mayara is a trusted peer on the boat LAN; no credentials are stored by the plugin. If Mayara later needs auth, secrets go through Signal K's plugin config, never URLs or logs.
- **Input handling.** Spoke frames are untrusted bytes from the network: bounds checks on spoke length, range and angle, and a cap on frame size, so malformed data cannot crash the plugin or exhaust memory. Tile requests validate `z/x/y` and time.
- **No position leaks.** Metadata and logs do not include coordinates beyond what Signal K already holds; tiles need at least read-only access on a secured server. The read-only token for the coastline chart is stored in the plugin data directory with file mode 600 and only sent as a header.

## 7. File Structure

```
mayara-weather-radar/
  SPEC.md  ARCHITECTURE.md  IMPLEMENTATION_CHECKLIST.md  README.md  LICENSE
  package.json  tsconfig.json  vitest.config.ts  .gitattributes  .gitignore
  .github/workflows/        plugin-ci.yml (Signal K's shared plugin CI), publish.yml (OIDC publish, see npm-oidc-publish skill), mayara-replay.yml (manual, see SPEC 13.7)
  docs/plans/               one plan per work package (README.md is the index)
  src/
    index.ts                plugin entry: start, stop, schema
    config.ts               schema, presets, defaults
    proto/RadarMessage.proto  vendored from mayara-server
    mayara/                 client.ts, decoder.ts, legend.ts, controls.ts, targets.ts
    geo/                    projection.ts, georeferencer.ts
    grid/                   world-grid.ts, accumulator.ts, masks/*.ts
    frames/                 frame-store.ts
    render/                 tile-renderer.ts, palette.ts
    http/                   server.ts, routes.ts
    weather/                controller.ts, snapshot.ts
    sk/                     bridge.ts, notifications.ts
  test/
    unit/                   mirrors src/
    synthetic/              spoke generator (storm cell, clutter, ship, land)
    integration/            replay against local mayara-server
  scripts/                  fetch-mayara-fixture (downloads the HALO24 pcap)
  fixtures/private/         your own recordings (git-ignored)
```

## 8. Deployment

- Installed through the Signal K appstore or `npm install` in the server's data directory, then enabled in the plugin config. Published from GitHub releases with npm OIDC trusted publishing; no token or OTP in CI (see the `npm-oidc-publish` skill). The repo is public; first npm publication waits until the plugin is proven on the boat (plan 08).
- Needs a reachable `mayara-server` on the radar's wired network and Signal K heading and position (unless Mayara supplies them per spoke). Target host is the boat's server on tinarasia; Raspberry Pi class CPU is the performance budget (SPEC 13.5).
- No state outside the plugin's data directory except the mode snapshot, which lives there too.

## 9. Future Considerations

- Doppler radial velocity as a second product (SPEC 10.2). The product catalogue and tile route already take a product id, so this adds data, not structure.
- Move the accumulator to a worker thread if CPU requires it (2.4).
- Multiple separate radars: `MayaraClient` and `Accumulator` are instantiated per radar; the HTTP layer would take a radar id. (Dual-range on one radar already shares one accumulator.)
- Frame archive and replay for SI's offline playback; the `FrameStore` interface leaves room for a disk-backed implementation.
- Guards for unattended transmission (zone, max on-time) in the weather controller.
- Shared-lock protocol if another tool also starts writing radar controls.
