# Implementation Plan: 03 Georeferencing and world grid

## Overview
Place every spoke sample at the right spot on a world-fixed grid, keep the grid anchored as the boat moves, and close a frame on a timer from the samples of the last window.

## Relevant SPEC/ARCHITECTURE Sections
- SPEC 2 (rule 5), 3 (lifecycle), 4 (data model), 13.2, 13.5, 13.6
- ARCHITECTURE 2.3 (Georeferencer), 2.4 (WorldGrid, Accumulator), 3

## Approach
The grid is in Web Mercator metres so tile rendering later is a straight resample. Cell size is defined in ground metres at the anchor latitude and converted, so a cell stays about 85 m of ground at any latitude. The grid scrolls in whole cells as the vessel moves. A frame is built from the window's spokes only (max per cell), not accumulated forever. Position and heading come from the spoke when present, otherwise from Signal K interpolated at the spoke time, and nothing is published when neither is fresh (default 2 s). The accumulator sits behind a message-style interface so it can move to a worker thread if the Pi needs it.

## Test Strategy
Mostly unit, driven by the synthetic spoke generator with known answers:
- a point target at a known bearing and range lands in the expected cell;
- own ship moving and turning during a sweep: a fixed target stays in the same cell;
- a storm cell moving at a known speed shows the expected displacement between frames;
- grid scroll preserves content and does not smear;
- stale or missing heading or position produces no frame and a `degraded` state;
- mercator conversion and the latitude-dependent cell size at several latitudes, including high latitudes and the dateline.

Manual, on target hardware: sustained HALO24 spoke rate with grid updates, to decide whether the worker thread is needed.

## Implementation Steps
- [x] `geo/projection.ts` (lat/lon to mercator, ground distance, bearing and range to offset)
- [x] `geo/georeferencer.ts` with fix source selection and freshness rule
- [x] `grid/world-grid.ts` with scrolling
- [x] `grid/accumulator.ts` with window, frame close, interval from the cadence preset
- [x] Synthetic spoke generator in `test/synthetic/`
- [x] Measure throughput and record it in this plan

## Files to Create/Modify
`src/geo/*.ts`, `src/grid/world-grid.ts`, `src/grid/accumulator.ts`, `test/synthetic/*.ts`, `test/unit/geo/*.test.ts`, `test/unit/grid/*.test.ts`

## Open items
- Worker thread: decided by the throughput measurement.

## Status notes

- Done: projection, fix tracker, georeferencer, world grid, accumulator, synthetic scene generator, tests (geometry checked against an independent great circle sampler at latitudes 0, 45, -33.9 and 62).
- Throughput measured on the development PC (not the boat hardware): a full HALO24 revolution (2048 spokes x 1024 samples) takes about 112 ms, about 4.5 % of one core at 24 rpm. No worker thread needed for now. Re-measure on the Pi in plan 08.
