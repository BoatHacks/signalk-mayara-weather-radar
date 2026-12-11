# Implementation Plan: 06 Weather mode controller

## Overview
The optional weather switch: while on, the plugin may switch on the radar circuit, set transmit, and apply weather settings, then undo only what it did. This is the riskiest component and the only place that writes to the radar.

## Relevant SPEC/ARCHITECTURE Sections
- SPEC 9 (circuit switch path, warm-up timeout), 13.3, 13.4, 13.9
- ARCHITECTURE 2.9, 2.10, 6

## Approach
A state machine: `off`, `arming`, `active`, `restoring`, `released`, `degraded`.

- **Snapshot first.** Before any change, write a versioned JSON snapshot (Mode, changed controls, power state, whether the circuit was switched) to the plugin's data directory. Never overwrite an existing snapshot.
- **Arming.** If a circuit switch path is configured, switch it on; wait for the radar to appear in Mayara within the warm-up timeout; set transmit and weather settings through Mayara. If the timeout passes, report `degraded` and leave state as is.
- **Restore.** On switch-off, stop, or restart with a snapshot present: compare live values to what we set. If equal, undo only what we did (circuit off if we switched it on, standby if we moved it from standby, leave transmitting if it already was). If anything differs, someone else changed it: drop the snapshot, restore nothing.
- **Visibility.** Every write is logged, appears in `status` (what, when, why), and raises a Signal K notification. Clearing the notification happens on restore or release.
- **No write path with the switch off.** All writes live in this one component, behind the switch check.
- Circuit write mechanism: Signal K PUT via the `SignalKBridge`; the exact call is confirmed against the boat's switches at install (SPEC 13.9).

## Test Strategy
Pure state machine tests with fake Mayara and fake Signal K bridge:
- every transition, including crash simulation (snapshot present at start, state matches versus differs);
- already transmitting: nothing changed, nothing restored beyond our own changes;
- warm-up timeout;
- external change during `active` moves to `released` without writing;
- switch off: zero writes ever issued (assert call counts on the fakes);
- snapshot is written before the first write and never overwritten;
- circuit path empty: no circuit calls at all.
These tests are the main safety evidence for the plugin, so they are written first.

## Implementation Steps
- [x] Define `ControlWriter` and `CircuitSwitch` interfaces (fakes first)
- [x] `weather/snapshot.ts` (versioned, atomic write)
- [x] `weather/controller.ts` state machine
- [x] Mayara control writes (power, Mode, weather controls) in `mayara/controls.ts`
- [x] `sk/notifications.ts` and `sk/bridge.ts` circuit PUT
- [x] Status integration

## Files to Create/Modify
`src/weather/*.ts`, `src/mayara/controls.ts`, `src/sk/*.ts`, `test/unit/weather/*.test.ts`

## Open items
- Which Mode preset and control values count as weather on the HALO24 (found in plan 08).
- Final notification path and wording (provisional: `notifications.radar.weatherMode`, state `warn`; emission is a setting, default on).
- Circuit switch write mechanism and warm-up default (install time).

## Status notes

- Done and unit tested: ports (`weather/types.ts`), snapshot store (file and memory), controller state machine, Mayara control reads and writes (`mayara/controls.ts`), Signal K circuit switch and notification (`sk/bridge.ts`), status integration.
- Also done here, because the controller needs it: the live pipeline (`src/live.ts`) that connects Mayara discovery, the spoke stream, Signal K heading and position, the accumulator, ARPA polling and the runtime, and the spoke stream gating. The plugin now runs end to end, but nothing of it has seen a real radar yet.
- The Mayara write API was read from Mayara's own docs and REST tests (PUT `.../controls/{id}` with `{"value": n}`; power 1 standby, 2 transmit; HALO `mode` list with Weather = 4). Not tried against a real Mayara.
- Mutation check: disabling the "someone changed it" comparison makes 4 controller tests fail.
- Open for plan 08: circuit switch write behaviour on the boat, warm-up time, whether Weather mode is the right setting, notification wording.
