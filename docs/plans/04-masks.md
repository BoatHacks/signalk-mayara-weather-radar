# Implementation Plan: 04 Masks

## Overview
Flag everything in the grid that is not precipitation, and mark areas we cannot see as unknown rather than clear.

## Relevant SPEC/ARCHITECTURE Sections
- SPEC 2 (rules 1, 2), 4 (quality raster), 9 (config), 13.1
- ARCHITECTURE 2.5

## Approach
Each mask is a small module that reads the grid and writes quality flags. The echo values are never deleted, so tuning is reversible. Fixed order: sea-clutter ring, ARPA targets, stationary persistence, Doppler classification, shadow. Each can be switched off in config.

- **Sea clutter:** radius around the vessel with a decay, configurable.
- **ARPA:** Mayara targets plus a margin; the plugin only reads targets.
- **Stationary persistence:** slow per-cell average in the world frame. Cells that stay bright for tens of minutes are treated as land or fixed objects. Parameters need real data, so defaults are conservative.
- **Doppler:** uses the legend's Doppler classes where present, to separate moving rain from stationary returns and to help the persistence mask.
- **Shadow:** a cell behind a strong, deep echo along the same bearing becomes "unknown". X-band attenuation means the true state there is not known.

## Test Strategy
Synthetic grids with known answers: a ship (ARPA mask), land (persistence), a clutter ring, a deep storm with a shadow behind it, and a moving cell that must not be treated as land. Boundary tests for the ring radius and persistence thresholds. A "masks off" case that proves the echo layer is unchanged.

## Implementation Steps
- [ ] Mask interface and runner with ordering and per-mask switches
- [ ] Clutter ring
- [ ] ARPA mask
- [ ] Persistence grid and mask
- [ ] Doppler classification (depends on what plan 02 finds in the legend)
- [ ] Shadow detection
- [ ] Mask statistics into the frame (feeds `status`)

## Files to Create/Modify
`src/grid/masks/*.ts`, `src/grid/accumulator.ts` (hook), `test/unit/masks/*.test.ts`

## Open items
- Persistence thresholds and shadow depth rules are tuned in plan 08 from real recordings.
