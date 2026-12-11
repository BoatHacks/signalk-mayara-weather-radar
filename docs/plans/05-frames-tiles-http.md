# Implementation Plan: 05 Frames, tiles and HTTP

## Overview
Store finished frames, render them as map tiles, and serve products, latest, tiles and status.

## Relevant SPEC/ARCHITECTURE Sections
- SPEC 6.1 (HTTP), 8 (persistence), 9, 13.5
- ARCHITECTURE 2.6, 2.7, 2.8, 5.3

## Approach
- `FrameStore`: in-memory ring buffer (about 2 hours), newest-first access, eviction by age.
- `TileRenderer`: resample the mercator grid into 256 px XYZ tiles, apply a palette, make no-data and masked cells transparent, and keep quality distinct from echo. Pure JS PNG encoding (`pngjs`). Cache per frame, drop on eviction.
- `HttpApi`: `products`, `latest?product=echo`, `tiles/{product}/{time}/{z}/{x}/{y}.png`, `status`. A request for time T returns T or fails; it never substitutes the newest frame (SI provider spec section 8).
- **Transport (ARCHITECTURE 5.3):** default is a loopback-bound `node:http` listener on a configurable port; `registerWithRouter` stays selectable for setups where loopback is not possible. Decided.

## Test Strategy
- Unit: ring buffer eviction, latest semantics, time lookup (exact or fail), tile math for z/x/y at several latitudes and zoom levels, palette and transparency, request validation.
- Golden-image tests for a few synthetic frames (stored PNG compared byte for byte or by pixel).
- HTTP: spin up the listener on an ephemeral port in a test and request every route, including bad input.
- Manual: look at tiles in a browser against a map for sanity (not a test).

## Implementation Steps
- [x] `frames/frame-store.ts`
- [x] `render/palette.ts` and `render/tile-renderer.ts`
- [x] `http/routes.ts` and `http/server.ts` (loopback listener, router alternative)
- [x] Product catalogue (id `echo`, units text "relative echo intensity", attribution)
- [x] `status` with state, coverage, masked fractions, and weather-mode info once plan 06 lands

## Files to Create/Modify
`src/frames/*.ts`, `src/render/*.ts`, `src/http/*.ts`, `test/unit/render/*.test.ts`, `test/unit/http/*.test.ts`

## Open items
- None. Transport decided (loopback default, plugin route as alternative); default port 3910 is configurable.

## Status notes

- Done and unit tested: frame store, palette, tile renderer (`rgba` picture and `data` format), tile cache, read-only API (`http/api.ts` instead of `routes.ts`, one pure handler used by both transports), loopback listener, plugin-route alternative, product catalogue (`src/product.ts`), status object and status line (`src/runtime.ts`).
- The plugin now starts the tile service and reports status, but no frames reach it yet: the live pipeline (Mayara client, Signal K heading and position, accumulator, ARPA polling) is wired in plan 06 together with the spoke gating.
- Weather-mode fields in `status` follow in plan 06.
