# Storm Intelligence adapter: what it expects from this plugin

Storm Intelligence (SI) discovers radar providers only from its own `providers/` folder. The draft adapter in `contrib/storm-intelligence/` is meant to live there. This document is the contract between that adapter and this plugin. It was written from SI's code as of 2026-12 (`lib/provider-contract.js`, `lib/provider-registry.js`, `index.js`, `docs/radar-provider-specification.md`).

## How SI uses a provider

- **Map layer.** SI asks `latest(product)` for the newest observation and `tile(product, {z, x, y, bbox3857, ...}, time)` for PNG tiles, and caches them.
- **Storm cells.** Only a product that advertises `cells: true` and whose provider has `downloadRaw` and `cellsFromRaw` can be SI's storm source. Every `pollSeconds` (default 60) SI calls `latest`, then `downloadRaw(product, epochMs)` for a new frame, stores the bytes, and hands them to `cellsFromRaw`, which must return GeoJSON polygon features. SI then tracks those polygons over time (nearest centroid within `matchDistanceNm`), estimates their motion, and computes CPA, path threat and alarms.
- **Severity.** SI reads severity from feature properties named `severity`, `SSI`, `HRI`, `maxInd` and similar. A cell with none counts as severe. Our cells carry none on purpose: relative echo cannot be turned into a meteorological severity honestly.

## Plugin API used by the adapter

Base URL: `http://127.0.0.1:3000/plugins/signalk-mayara-weather-radar` by default (`baseUrl` setting in SI). If the plugin uses its loopback listener instead, set `http://127.0.0.1:3910`. On a secured Signal K server, put a read-only token in the `accessToken` setting; it is sent as an `Authorization: Bearer` header, never in the URL.

| Adapter call | Plugin request | Notes |
|---|---|---|
| `latest('ECHO')` | `GET /products/echo/latest` | `observedAt` in epoch ms. 404 before the first frame. |
| `timeline('ECHO')` | `GET /products/echo/times` | Newest first in the plugin, sorted oldest first by the adapter. |
| `tile('ECHO', {z,x,y}, time)` | `GET /tiles/echo/{epochMs}/{z}/{x}/{y}.png` | Exact time or 404, never a substitute. Zoom 4 to 14. |
| `downloadRaw('ECHO', epochMs)` | `GET /products/echo/cells/{epochMs}` | GeoJSON FeatureCollection, `application/geo+json`. |
| `cellsFromRaw('ECHO', buffer)` | none | Parses the stored GeoJSON, keeps closed polygons. |

## Cell features

```json
{
  "type": "Feature",
  "id": "c1",
  "properties": {
    "id": "c1",
    "observedAt": "2026-12-11T22:00:00.000Z",
    "areaKm2": 12.4,
    "echoMax": 231,
    "echoMean": 158,
    "dopplerApproaching": 0.12,
    "dopplerReceding": 0.0,
    "truncated": false,
    "outline": "convex-hull"
  },
  "geometry": { "type": "Polygon", "coordinates": [[[lon, lat], ...]] }
}
```

- A cell is a connected area (8-neighbour) of observed echo at or above `cells.minIntensity`, at least `cells.minAreaKm2` large, with sea clutter, ARPA targets and stationary echo left out.
- The outline is the convex hull of the cell's grid squares, so slightly larger than the echo. For distance and path checks that errs on the safe side.
- `truncated` means the cell touches the edge of radar range, a shadowed or an unobserved area, so it may be larger than shown.
- Ids are per frame only. SI assigns track ids.

## Known gaps

- Not yet run inside SI itself. The adapter is tested from this repository against the plugin's real HTTP listener, checking SI's contract rules (shape, latest semantics, exact historical time, refusing wrong content types).
- SI's default `matchDistanceNm` of 30 nm is wide for a radar that sees 24 nm. Lower it when using this source.
- SI's `warnSeverity` and `alarmSeverity` have no effect on our cells (no severity). Use the plugin's cell threshold and SI's warning and alarm distances instead.
