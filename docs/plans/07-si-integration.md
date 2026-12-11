# Implementation Plan: 07 Storm Intelligence integration

## Overview
Get Storm Intelligence (SI) to read our tiles and track cells from them. Includes work in a repository we do not own.

## Relevant SPEC/ARCHITECTURE Sections
- SPEC 1.1, 6.1, 12 (decisions 1 and 2), 13.9
- ARCHITECTURE 5.3, 5.4

## Approach
SI discovers radar providers only from its own `providers/` directory, so an outside plugin cannot register one. We propose a small generic provider adapter upstream: it reads a product catalogue, a latest-frame JSON and XYZ tiles from a configurable local URL, and contains nothing radar-specific. Our HTTP API is shaped to what that adapter needs.

Sequence:
1. Write the adapter against SI's provider contract in a fork or branch (`providers/`, `settingsSchema`, `defaults`, `create`).
2. Run SI with it against our plugin on replayed Mayara recordings. Check that its tracker keeps stable track identities and that CPA/TCPA outputs are plausible.
3. Open an issue or draft pull request upstream explaining the adapter. Until it is accepted, run the patched copy.

Anything that goes to the OpenFairWind project (an issue, a pull request, a comment) is outward facing and written under Tobi's name, so drafts are shown first and nothing is posted without an explicit yes.

## Test Strategy
- Adapter: SI's deterministic provider tests (metadata, latest observation semantics, no future nowcast, historical time returns T or fails, malformed responses).
- End to end: replayed recording into our plugin, SI reading it, assert tracks appear and persist across frames.
- Compare cadence presets (30 s, 60 s, 5 min) on the same recording (closes SPEC 13.6 "verify").

## Implementation Steps
- [ ] Read SI's `provider-contract.js` and an existing provider in full
- [ ] Generic local-tile adapter in a fork
- [ ] End-to-end run on a replay
- [ ] Draft the upstream issue or PR text and show Tobi
- [ ] Record the outcome in SPEC 12 and 13.9

## Files to Create/Modify
In this repo: `docs/si-adapter.md` (what the adapter expects from us), SPEC 12 and 13.9. In the SI fork: `providers/<generic-local-tiles>.js` plus its tests.

## Open items
- Whether SI's maintainers accept the adapter. Fallback is the patched copy.
- Whether SI's tracker accepts a product of "relative echo intensity" without extra metadata; check how it uses units.
