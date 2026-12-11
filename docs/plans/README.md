# Implementation plans

One plan per work package, in build order. Each follows the shape of `plan-template` (overview, SPEC and ARCHITECTURE links, approach, tests, steps, files). Plans are working documents: change them when reality disagrees.

| # | Plan | Depends on | Outcome | Status |
|---|---|---|---|---|
| 01 | [Scaffold and CI](01-scaffold-and-ci.md) | none | Empty plugin that loads in Signal K, builds, has CI | done |
| 02 | [Mayara client and spoke decoder](02-mayara-client-and-decoder.md) | 01 | Real spokes decoded into typed objects | done |
| 03 | [Georeferencing and world grid](03-georeference-and-grid.md) | 02 | Spokes land in the right place; frames close on a timer | done |
| 04 | [Masks](04-masks.md) | 03 | Clutter, fixed targets, ships and shadow flagged | done |
| 05 | [Frames, tiles and HTTP](05-frames-tiles-http.md) | 03 | Tiles and metadata served to a client | done |
| 06 | [Weather mode controller](06-weather-mode-controller.md) | 02, 05 | Optional power, mode and circuit control with safe restore | done |
| 07 | [Storm Intelligence integration](07-si-integration.md) | 05 | SI tracks cells the plugin outlines (see D50) | done except the run inside SI |
| 08 | [Install and tuning](08-install-and-tuning.md) | all | Running on the boat, defaults set from real data | not started, needs Tobi |

Order notes: 04 and 05 can proceed in parallel once 03 is done. 06 needs 05 only for the status line and notifications, so it can start earlier against stubs. 07 includes work in another repository, so it is the first plan that touches code we do not own.

Open items that block a plan are listed in that plan and in SPEC section 13.9.
