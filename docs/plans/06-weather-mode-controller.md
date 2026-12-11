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
- [ ] Define `ControlWriter` and `CircuitSwitch` interfaces (fakes first)
- [ ] `weather/snapshot.ts` (versioned, atomic write)
- [ ] `weather/controller.ts` state machine
- [ ] Mayara control writes (power, Mode, weather controls) in `mayara/controls.ts`
- [ ] `sk/notifications.ts` and `sk/bridge.ts` circuit PUT
- [ ] Status integration

## Files to Create/Modify
`src/weather/*.ts`, `src/mayara/controls.ts`, `src/sk/*.ts`, `test/unit/weather/*.test.ts`

## Open items
- Which Mode preset and control values count as weather on the HALO24 (found in plan 08).
- Final notification path and wording (provisional: `notifications.radar.weatherMode`, state `warn`; emission is a setting, default on).
- Circuit switch write mechanism and warm-up default (install time).
