# signalk-mayara-weather-radar

Signal K server plugin that turns a marine radar served by [Mayara](https://github.com/MarineYachtRadar/mayara-server) (developed against a Navico HALO24) into a weather radar source for [signalk-storm-intelligence](https://github.com/OpenFairWind/signalk-storm-intelligence).

**Status: pre-release, under construction.** Nothing here is ready to install. The plan and the reasoning are in the documents below.

## What it does

1. Reads spokes from `mayara-server`.
2. Places them on a world-fixed grid using the vessel's heading and position.
3. Masks sea clutter, ships, land and shadowed areas.
4. Serves the result as map tiles of **relative echo intensity**.
5. Lets Storm Intelligence track storm cells from those tiles.

Optionally, a weather mode switch can power the radar, set it transmitting and apply weather settings while you want weather data, and puts back only what it changed.

## Not a safety system

Marine radar is not a meteorological radar. The output is relative echo intensity, not rain rate or reflectivity, and areas behind heavy rain are shown as unknown. Treat it as a decision aid, never as a replacement for lookout, official warnings or marine radar interpretation.

## Documents

- [SPEC.md](SPEC.md): what it does and why, decisions, open questions
- [ARCHITECTURE.md](ARCHITECTURE.md): how it is built
- [docs/plans/](docs/plans/README.md): work packages in build order
- [IMPLEMENTATION_CHECKLIST.md](IMPLEMENTATION_CHECKLIST.md): working routine
- [docs/install.md](docs/install.md): installing it before the first release, and [docs/boat-day.md](docs/boat-day.md): checklist for the first test with a real radar
- [CONTRIBUTING.md](CONTRIBUTING.md): how to send radar captures, and how to contribute code

## Licence

Apache-2.0
