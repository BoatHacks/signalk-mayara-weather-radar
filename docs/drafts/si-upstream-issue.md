# Draft: issue for OpenFairWind/signalk-storm-intelligence

Status: draft for Tobi. Not posted. Edit freely, it is meant to sound like you.

---

**Title:** Own-ship radar as a radar provider (local adapter)

Hi,

I'm working on a Signal K plugin that turns a boat's own marine radar into a source for Storm Intelligence. It reads spokes from mayara-server (in my case a Navico HALO24), puts them on a world-fixed grid using heading and position, masks sea clutter, ARPA targets and land, and serves the result as XYZ tiles. The point is having something offshore, where the shore mosaics don't reach or come in late.

Since SI only loads providers from its own `providers/` folder, an outside plugin can't register one. So I'd like to propose a small adapter that reads a local HTTP API (for example the plugin route `http://127.0.0.1:3000/plugins/signalk-mayara-weather-radar`, with an optional read-only token):

- `latest` and `timeline` from the plugin's frame list
- `tile` for an exact frame time (404 otherwise, never a substitute frame)
- `downloadRaw` returns the plugin's own cell polygons for that frame as GeoJSON, `cellsFromRaw` parses them, so it can be the storm source

A few things I'd like your opinion on before I open a PR:

1. Units. A marine radar isn't calibrated, so the product says "relative echo intensity (uncalibrated)", not dBZ. Is that OK for the map layer and the storm source?
2. Severity. The cells carry no severity field, because I can't honestly derive one from relative echo. As far as I can see SI then treats every cell as severe, so the warning and alarm distances do all the work. Would you rather have a different way to mark "severity unknown"?
3. Naming. Right now the adapter is `providers/mayara-weather-radar.js` with product `ECHO`, but the provider class itself would work for any local source with the same API. Would you prefer a generic id like `local-radar`?
4. Tracking. Own-ship coverage is about 24 nm, and the default `matchDistanceNm` is 30. Should the adapter suggest a smaller value somehow, or is that just a docs thing?

The adapter has tests against a running instance of my plugin (shape, latest semantics, exact time or fail, rejecting wrong content types). Happy to port them to your test setup.

Thanks for SI, it's a really nice piece of work.
