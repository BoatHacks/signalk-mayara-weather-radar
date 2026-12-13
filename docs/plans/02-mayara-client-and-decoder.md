# Implementation Plan: 02 Mayara client and spoke decoder

## Overview
Connect to `mayara-server`, read capabilities and legend, and turn the binary spoke stream into typed spokes with classified samples.

## Relevant SPEC/ARCHITECTURE Sections
- SPEC 5 (inputs), 13.1 (spoke format and Doppler), 13.7 (fixtures)
- ARCHITECTURE 2.1 (MayaraClient), 2.2 (SpokeDecoder), 5.1

## Approach
Vendor Mayara's `RadarMessage.proto` and decode with `protobufjs`. Treat the legend from `/capabilities` as authoritative: no hard-coded bit depth. Spoke bytes are untrusted input, so the decoder validates angle, range, length and frame size before anything else sees them. The client reconnects with bounded backoff and reports its state. Decoder and legend mapping are pure functions, tested without a network.

## Test Strategy
- Unit: decode hand-built protobuf frames (valid, truncated, oversized, out-of-range angle); legend classification with a synthetic legend containing Doppler classes.
- Contract: a test compares the vendored `.proto` with Mayara's copy when the script has downloaded it.
- Integration (not in CI by default): replay `navico-halo24.pcap.gz` through a local `mayara-server`, assert spokes per revolution, spoke length and legend shape. Records what the real HALO24 stream actually contains (closes SPEC 13.1 and part of 13.2 "verify").

## Implementation Steps
- [x] Vendor the proto and a check that the embedded copy matches the vendored file (comparison against upstream happens when the fixture script has been run)
- [x] `legend.ts`: byte to class mapping
- [x] `decoder.ts` with bounds checks
- [x] `client.ts`: discovery, capabilities, spoke WebSocket (`ws`), reconnect, state events
- [x] controls and targets reads (in `client.ts`, read-only; writes arrive in plan 06)
- [x] `scripts/fetch-mayara-fixture.mjs` written, NOT run (downloads a file; run by hand)
- [x] Write down what the real capture shows in SPEC 13.1 and 13.2 (done 2026-12-13 from the GitHub Actions replay, see the status notes)

## Files to Create/Modify
`src/proto/RadarMessage.proto`, `src/mayara/*.ts`, `scripts/fetch-mayara-fixture.*`, `test/unit/mayara/*.test.ts`, `test/integration/replay.test.ts`, SPEC.md (findings)

## Open items
- Whether Mayara fills `bearing`, `lat`, `lon` on a HALO24 and how Doppler classes appear in the legend. Answered by the replay: `bearing` and `time` yes, `lat`/`lon` no (in replay); legend in SPEC 13.1.
- Whether `lat`/`lon` appear on the boat, where Mayara has a position. Plan 08.

## Status notes

- Done and unit tested: legend, decoder, capabilities parsing, client (discovery, reconnect, gating, read-only REST).
- Integration replay (2026-12-13): no Rust toolchain on the dev PC, so it runs as the manual workflow `.github/workflows/mayara-replay.yml` with `scripts/replay-check.mjs` instead of `test/integration/replay.test.ts`. It builds `mayara-server` v3.17.6 (pinned commit) with `pcap-replay`, replays three captures and runs the plugin's client, decoder and pipeline against them. Third run (49108719185): the demo capture gave 73,024 spokes, 5 frames, tiles and cells. Two bugs found and fixed: dual-range A/B radars (D69) and the script's NMEA position parsing.
- Built from the Signal K radar API documentation, not from a real HALO24 stream. Details that could differ on real hardware: the exact `controls` and `targets` response shapes (kept untyped on purpose), and whether `bearing`, `lat`, `lon` are filled.
