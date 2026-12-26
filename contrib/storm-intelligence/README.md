# Storm Intelligence adapter (draft)

Draft provider adapter for [signalk-storm-intelligence](https://github.com/OpenFairWind/signalk-storm-intelligence). Storm Intelligence only loads providers from its own `providers/` folder, so this cannot be installed from here. The files are laid out as they would sit in a Storm Intelligence checkout:

- `providers/mayara-weather-radar.js`: adapter definition (id, product catalogue, settings)
- `lib/local-radar-provider.js`: the provider, which reads this plugin's HTTP API

Nothing here has been sent upstream. See `docs/si-adapter.md` for what the adapter expects from the plugin, and `docs/drafts/` for the draft of an upstream issue.

Use Storm Intelligence 2.6.1 or later: 2.5.9 and probably older ones misread the boat's position and alarm for every cell. `scripts/storm-check.mjs --si <folder>` plays a storm through the adapter and the whole of Storm Intelligence, see [docs/storm-simulator.md](../../docs/storm-simulator.md).

Tested from this repository by `test/unit/contrib/si-adapter.test.ts`, against the plugin's real HTTP listener.
