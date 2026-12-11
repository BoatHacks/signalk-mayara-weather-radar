# Implementation Plan: 08 Install and tuning

## Overview
Run it on the boat, find out what the real HALO24 does, and set the defaults that were deliberately left open.

## Relevant SPEC/ARCHITECTURE Sections
- SPEC 13.1 to 13.9 (every "verify" item)
- ARCHITECTURE 8

## Approach
Install `mayara-server` on tinarasia (or wherever the radar network is reachable), connect the HALO24, and run the plugin first with the weather switch off, then on. Record real weather with Mayara's recording API into `fixtures/private/`, and use those recordings to tune masks and presets.

Everything that changes the boat's running system (installing software, enabling the plugin, switching the radar circuit or transmitting) is done only when Tobi says so and is present. Nothing here is automated overnight.

## Test Strategy
- Manual acceptance on the boat, in order: plugin sees the radar; tiles look right against the chart; masks behave; SI tracks something real.
- Weather switch checked step by step: with a deliberately wrong snapshot, with the radar already transmitting, with a crash and restart.
- Performance on the actual host: CPU, memory, tile latency, spoke drop rate.

## Implementation Steps
- [ ] Install `mayara-server` and confirm the HALO24 appears
- [ ] Capture a recording on a clear day (clutter and land baseline)
- [ ] Check `bearing`, `lat`, `lon` per spoke, legend and Doppler classes (SPEC 13.1, 13.2)
- [ ] Find the weather Mode and control values (SPEC 13.3)
- [ ] Measure warm-up time and set the default timeout (SPEC 9)
- [ ] Confirm how the circuit switch is written and set the path
- [ ] Define the notification path and wording (SPEC 13.4)
- [ ] Measure performance and decide on the worker thread (plan 03)
- [ ] Capture real weather and tune persistence, ring and shadow defaults (plan 04)
- [ ] Fold results back into SPEC.md and remove resolved open questions

## Files to Create/Modify
SPEC.md, ARCHITECTURE.md, `src/config.ts` (defaults), `docs/install.md`

## Open items
- None beyond those listed; this plan is the one that closes them.
