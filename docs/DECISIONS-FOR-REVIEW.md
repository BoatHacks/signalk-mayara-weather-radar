# Decisions made while Tobi was away

Written during the unattended build session that followed the plans. Each entry is a choice I made without asking, why, and how to undo it. Newest plan at the bottom. Review, then delete entries you have accepted or move the important ones into SPEC section 12.

**Current state (2026-12-13, evening):** plans 01 to 07 built, review decisions applied (below), 237 unit tests pass. CI is Signal K's shared plugin CI and green (D72). The repository is public as `BoatHacks/signalk-mayara-weather-radar` (D63 to D67). The plugin has run end to end against Mayara's real HALO captures (D68 to D71). Dual-range HALOs: range B by default, A or both selectable, with a fallback to A while B is silent (D73, D74, D76). A changelog is in place (D75). Plan 08 (install and tuning on the boat) is not started, and nothing is published to npm. Open for the boat, beyond plan 08 itself: whether Mayara puts position on the spokes (SPEC 13.2), whether putting range B into transmit through Mayara starts it while range A keeps running (SPEC 13.3), the land mask's speed on the Pi (D61), and a real weather screenshot (D71, D75).

## Review outcome (2026-12-12)

Tobi went through the six top entries. What was decided and what changed:

| Entry | Decision | Change made |
|---|---|---|
| D50 cells | Keep cells | SPEC markers now say "accepted". No code change. |
| D38 to D42 write rules | Accept as built | None. |
| D41 when to restore | Switch-off only | `stop()` no longer restores. Disabling or restarting the plugin with the switch on leaves the radar and the snapshot as they are; the next start resumes. Turning the switch off restores (the plugin restarts with the switch off and finds the snapshot). SPEC 13.3 updated. |
| D26 stationary mask | Use the land mask of signalk-distance-to-shore if installed | New land mask from its coastline chart, see D57 to D61. The stationary mask never runs with the chart, and is off by default since 2026-12-27. |
| D52 no severity | Ask the SI maintainers | No change; it is question 2 in the draft issue. |
| D33 transport | Plugin route default | `http.transport` now defaults to `pluginRoute`. Adapter default URL and an `accessToken` setting, see D62. |
| SI issue draft | Hold until it works | Not posted. |

One thing to know about D41: disabling the plugin in the admin UI with the switch on now leaves the radar in weather settings and transmitting. To hand the radar back, turn the weather switch off first (save the config), then disable the plugin if you like.

## Ground rules I kept to (during the unattended session)

- Commits only. **Nothing was pushed.** The branch is 8 commits ahead of `origin/main` (docs, then one per plan 01 to 07), plus this summary.
- No outreach to anyone (no issues, PRs or comments on OpenFairWind or Mayara).
- No changes to the boat, the radar, tinarasia, npm or GitHub settings. Plan 08 needs you present and is not started.
- Dependencies were installed with `npm install` on this PC only.
- Tests: I wrote tests with each plan. I ran the tests (and typecheck) **once at the end of each plan**, not after each small edit. If you want zero runs outside a release, say so and I will stop doing that.

## Plan 01: Scaffold and CI

**D1. Server API has a Radar API and a Notifications API (changes two assumptions).** The installed `@signalk/server-api` 2.38 contains:
- `RadarStatus = 'off' | 'standby' | 'transmit' | 'warming'`. The radar reports a `warming` state, so plan 06 should wait for status `transmit` instead of guessing a warm-up time. The warm-up timeout stays as the upper limit only. SPEC 13.9 "warm-up default" mostly goes away.
- A `NotificationsApi` (`raise`, `update`, `clear`) on `app.notifications`. Plan 06 will use it when present and fall back to a plain delta on `notifications.radar.weatherMode` when not. This supersedes the plain delta approach in SPEC 13.4. SPEC not rewritten yet.
- A server-side `RadarApi` that radar providers register with. We still talk to `mayara-server` directly (as decided), but this means a future option is to read radars through the server instead.

**D2. Cadence presets: window sizes.** You chose 30/60/300 s frame intervals. I set accumulation windows to Responsive 15 s, Balanced 30 s (as in SPEC), Relaxed 60 s. The two non-default windows are my guesses. Change in `src/config.ts` `CADENCE_PRESETS`.

**D3. Config defaults I picked.** Sea clutter radius 400 m (guess, tune at install), `maxFixAgeSec` 2 s (from the SPEC; split on 2026-12-24 into 2 s for heading and 15 s for position), warm-up timeout 300 s, `keepSec` 7200 (2 h). Weather switch off, circuit path empty, `modeName` empty (so Mode is not changed until we know the right value for the HALO24).

**D4. Config is nested and forgiving.** `resolveConfig` never throws: bad types fall back to defaults and numbers are clamped (for example listener port at least 1024). A hand-edited broken config therefore starts with defaults instead of failing. The cost is a typo in the config is silent. A later plan can log which keys were ignored.

**D5. Packaging.** Version `0.0.0`. `package-lock.json` is committed. Node engines `>=20`. CI tests on Node 20 and 22 (changed by D72: Node 22, 24 and 26); the publish workflow uses Node 24 with OIDC and is release-triggered only, so nothing publishes until the trusted publisher is configured. `LICENSE` copied from your `signalk-stowage-mgmt` repo (Apache-2.0 text).

**D6. Entry point uses `export =`** (CommonJS plugin style that Signal K expects) so the test loads it through a small default-export shim.

## Plan 02: Mayara client and spoke decoder

**D7. The spoke stream is gated, and passive collection is opt-in. (Important, please review.)** Signal K's radar API documentation says an open spoke stream tells Mayara "someone is watching", and Mayara uses that to decide whether an unwatched radar may stand down (`autoStandby`, a minute by default). A plugin that holds the stream open permanently would therefore keep your radar transmitting after you leave the boat, which defeats the very safeguard you cared about when we discussed unattended transmit.
What I built: `MayaraClient.startSpokes()` and `stopSpokes()`. The stream is opened only while the weather switch is on, or when the new setting `mayara.passiveCollection` is on (default **off**). REST reads and control writes do not count as watching, so status and control reads are always fine.
Consequence: with the weather switch off and passive collection off, the plugin does not produce weather data at all. If you operate the radar by hand and want weather from it, turn passive collection on, knowing the radar will then not stand down on its own. Added to SPEC section 5 and to the config schema.
Undo/change: flip the default in `src/config.ts` (`passiveCollection`), or remove the gate when wiring the plugin in plan 06.

**D8. How legend bytes become echo strength.** The byte is an index into the legend's `pixels`. Normal pixels get intensity proportional to their index (strongest normal pixel = 255, index 0 = no echo). Doppler pixels count as echo of medium strength (the legend's `mediumReturn` level) with a separate motion class. History trails, target borders and bytes outside the legend are ignored. All of this follows the Signal K radar API docs, not real HALO24 data. It is an assumption to check at install (plan 08).

**D9. Bug caught by the first test run.** protobufjs gives an absent 64 bit field a zero value, so a spoke without a timestamp looked like it was stamped 1970. The decoder now checks whether a field was actually sent, and treats a zero timestamp as unset. A zero bearing is still a real bearing (north).

**D10. Limits on untrusted input.** Frame at most 4 MiB, at most 4096 spokes per message, range at most 500 km, spoke length at most 8192 samples, spokes per revolution between 8 and 16384. The WebSocket library caps payloads at 8 MiB. These are my numbers, chosen to be far above the HALO24's real values (2048 spokes, 1024 samples) and low enough to be safe. Bad spokes are dropped and counted by reason (visible later in `/status`); nothing throws.

**D11. Reconnect.** 1 s doubling to 30 s with jitter. Resets on the first message after a connect.

**D12. Client has no write calls at all.** Controls and targets are plain GETs and returned untyped, because their real shape depends on the radar and I could not look at a live one. Writes arrive in plan 06 inside the weather controller only.

**D13. Not done, on purpose.** I wrote `scripts/fetch-mayara-fixture.mjs` but did **not run it** (it downloads Mayara's HALO24 capture) and did not install or start `mayara-server`. So the integration replay test and the findings about the real stream (SPEC 13.1 and 13.2 "verify") are still open. Everything here is verified against synthetic data only.

## Plan 03: Georeferencing and world grid

**D14. Exact end points instead of a flat approximation.** Placing samples with one local scale factor is off by roughly 200 m at 24 nm and 45 degrees latitude (more than two cells). Each spoke instead gets an exact great circle end point, converted to mercator, and its samples are placed along the straight line between start and end. Remaining error is a few tens of metres at the edge of range, well inside one 87 m cell. Tested against an independent great circle sampler at four latitudes.

**D15. Far range is widened.** With 2048 spokes, neighbouring spokes are further apart than one cell beyond about 15 nm, which would leave gaps. Samples are drawn as short strokes across the spoke where needed. A test checks that a ring at 40 km is one unbroken line.

**D16. Frame rules.** Only the last window of each interval is merged (30 s of every 60 s in the balanced preset). A frame needs at least one revolution of spokes and at least one observed cell, otherwise it is skipped and counted. After a long silence it does not emit a burst of catch-up frames.

**D17. Clock skew.** A spoke's own timestamp is only trusted when it is within 2 s of the arrival time. Otherwise arrival time is used. This guards against Mayara and Signal K running on machines with different clocks.

**D18. Grid housekeeping.** The window re-centres on the vessel once it is 8 cells (about 700 m) off centre. If the vessel moves more than 2 degrees of latitude, the grid restarts, because the cell size is fixed for one latitude.

**D19. Quality plane starts with one flag.** Only `observed` is set here. Masks (plan 04) add clutter, target, shadow and stationary flags. A cell with no flags is "not observed", which is deliberately different from "observed, no echo".

**D20. Two radii.** Ground distances use the mean Earth radius (6371008.8 m), mercator uses the Web Mercator radius (6378137 m). The 0.1 % difference is folded into the cell size, so a cell is the intended ground size.

**D21. Throughput.** About 112 ms per revolution on this PC, about 4.5 % of a core. The worker thread option from ARCHITECTURE 2.4 stays unused. Pi figures are not measured yet.

**D22. Tests.** Two failures on the first run were mistakes in my tests (a floating point zero, and a target whose near edge was inside the range limit I was testing). While writing a test I also found a real gap, a window where every sample is "not echo data" would have emitted an empty frame, and fixed it in the code (D16).

## Plan 04: Masks

**D23. Masks only flag, and only observed cells.** They run on a finished frame, set quality flags, never touch echo values, and never flag a cell the radar did not observe. A tile renderer (plan 05) decides how to draw flagged cells. This keeps tuning reversible.

**D24. Sea clutter is a hard radius, no decay.** SPEC 9 mentioned "radius and decay". I built only the radius (default 400 m), because without real sea clutter data a falloff curve would be invented. Add it at install if the ring edge looks harsh.

**D25. ARPA masking is small on purpose.** A disc of 200 m (never smaller than one cell) around tracked or acquiring targets; lost targets are ignored. A big storm cell that Mayara happens to auto-acquire as an ARPA target gets only that small disc masked, not the whole storm.

**D26. Stationary echo detection: please review, this can hide a real storm.** A running average per cell (15 minute time constant, setting `masks.persistenceMinutes`) of "was echo of at least 25 % strength". A cell flagged stationary after roughly 30 minutes of near-continuous echo, which is how land and fixed objects get filtered. The catch: a storm that really does stay over the same cells for half an hour (a slow or stalled squall) would also be flagged stationary. The echo values are kept, so the renderer or a later rule can still show it. Options if that worries you: longer time constant, switch the mask off, or only treat a cell as stationary if it also shows no Doppler motion (already the case when Doppler is on).
Update 2026-12-27: the storm simulator shows this happening with long-lasting rain, see [storm-simulator.md](storm-simulator.md). Up to 43 % of the strong echo was masked in the worst case (a radar without losses). It only matters without a coastline chart. With a real storm at La Ràpita (6 November 2025) and normal radar losses it masked 62 %, and Storm Intelligence dropped its alarm for some minutes while the storm was over the boat. 
Decided 2026-12-27 (Tobi): `masks.persistence` is off by default. Without a coastline chart land can then show up as storm cells and cause false alarms, which is safer than hiding a real storm. The status line says so and recommends the chart. The setting can still be switched on.
The averages live in memory only, so after every restart the land is relearned for about half an hour. A static land mask from chart data, or saving the averages to disk, would fix that; not built.

**D27. Doppler is used one way only.** A cell showing Doppler motion is proof it is not stationary. A cell without motion proves nothing, because I do not know whether the HALO24 marks drifting rain with a Doppler class. Unverified assumption, to check on real data.

**D28. Shadow constants are guesses.** Echo at or above 96/255 adds to a running "depth" along each ray, and once 4 km of full strength equivalent has been crossed, observed cells further out on that ray are flagged shadowed. Land and fixed echoes do count (land really blocks the beam); sea clutter and ARPA discs do not. Rays are one cell wide at maximum range.

**D29. Targets from Mayara use bearing and distance.** The ARPA position in the Signal K radar API gives true bearing and distance from own ship, so I place targets relative to the vessel position of the frame instead of using their latitude and longitude, which is only present with GPS.

**D30. New setting `masks.persistenceMinutes`** (default 15, allowed 1 to 240).

## Plan 05: Frames, tiles and HTTP

**D31. API paths.** Relative to the mount point (`http://127.0.0.1:3910` or `/plugins/signalk-mayara-weather-radar`): `GET /status`, `GET /products`, `GET /products/echo/latest`, `GET /products/echo/times`, `GET /tiles/echo/{observedAtMs}/{z}/{x}/{y}.png[?format=data]`. A tile is asked for by the exact frame time from `latest` or `times`; there is no "nearest frame" lookup, so a tile URL always means one picture. Zoom 4 to 14 is served, everything else 404.

**D32. Two tile formats.** `rgba` (default) is a picture: palette colours for echo, sea clutter, ships and stationary echo hidden, quiet shadowed cells grey, unobserved transparent. `data` is for programs: R intensity, G quality flags, B Doppler class, A 255 where observed. That keeps "no data" apart from "no echo" for anything that wants to compute on the tiles, and lets you see the masks at work. The palette is 8 bands of relative intensity, my own choice, deliberately not a dBZ colour scale so nobody mistakes it for calibrated rain.

**D33. Plugin route can be read-only now.** server-api 2.38 has `router.access('readonly')`, which I had not known when we chose the loopback listener. The plugin-route transport uses it when the server offers it (falling back to admin-only on older servers). Loopback stays the default, because Storm Intelligence fetching from the server side would still need a read-only token unless the server allows read-only access without login. Worth a second look on the boat: if your server allows that, the plugin route is the cleaner option and no extra port is needed.

**D34. No express types.** Instead of adding `@types/express` I typed the few request and response members used. Routes are explicit paths, not a wildcard, so they work on Express 4 and 5.

**D35. Tile cache.** Rendered tiles are kept per frame (frames never change) and dropped with the frame, capped at 1500 tiles in total (roughly 10 to 40 MB depending on content). Not measured on the Pi.

**D36. A busy port is a plugin error,** shown in the admin UI, and the plugin keeps running without the tile service. It does not try another port, because Storm Intelligence is configured with a fixed one.

**D37. Tests open a real socket.** The plugin entry test starts the plugin with defaults, which binds 127.0.0.1:3910 for a moment. If something else holds that port on a CI runner the test still passes (the error path is taken), it only logs.

## Plan 06: Weather mode controller and live wiring

**D38. Please review: how the controller writes.** The controller is the only code with write calls. With the weather switch on, it does this, in order, and stops early if the plugin is stopped:
1. If a circuit switch path is set and the switch reads "off": switch it on. If the switch state cannot be read, it is left alone.
2. Wait up to the warm-up time for Mayara to report the radar in standby or transmit.
3. If in standby: set transmit.
4. If a mode is configured and the radar has a `mode` control showing something else: set it.
Before each write, the change and the value found before are added to the snapshot file. If the snapshot cannot be written, the write does not happen.

**D39. Please review: the one write with the switch off.** With the switch off and no snapshot, there are no writes, proven by tests at controller and at plugin level (no PUT, no circuit write, no spoke stream). The single exception is turning the switch off: that restarts the plugin with the switch off, finds the snapshot, and undoes the plugin's own changes, under the same rule as on stop. Without that exception, turning the switch off could never restore anything.

**D40. Restore rule as built.** All or nothing: if any value the plugin set now reads differently, nothing is restored and the snapshot is deleted. "Preparing" counts as "transmit" (the radar on its way after our command). If the radar cannot be read at all (Mayara down, circuit off), nothing is undone, the snapshot is kept, and the next start tries again. If an undo write fails part way, the snapshot keeps only what is still to undo.

**D41. Restart with the switch still on.** If a snapshot is found and everything still matches, the plugin resumes without writing (no power cycle). If something differs, it lets go ("released") and writes nothing until the switch is turned off and on again. A normal plugin stop does restore, so a server restart with the switch on turns the radar back to standby and then on again. That is what SPEC says ("restore on stop"), but it means a short gap in the picture at every server restart. Alternative: do not restore on stop, only on switch-off. Your call.

**D42. Someone else changes the radar while active.** Checked every 15 s. The plugin lets go without writing, clears the notification, deletes the snapshot, and shows "released" in status. It does not fight the other user.

**D43. Mode setting.** `weatherSwitch.modeName` accepts HALO mode names (Custom, Harbour/Harbor, Offshore, Buoy, Weather, Bird, Bird+) or a number. Default stays empty (mode untouched). Weather = 4 comes from Mayara's source. I did not pick Weather as the default because I do not know yet whether HALO Weather mode is better or worse for our purpose (it is tuned for a human looking at rain on a screen, and may change gain and rain filtering in ways that matter for the masks).

**D44. Circuit switch writes keep the type the switch reports** (1/0 when it reports numbers, true/false otherwise), through a Signal K PUT. A PUT answered with status 400 or higher counts as failed. Unverified against the boat's switches.

**D45. Notification.** Raised only when the plugin actually changed something (not when the radar was already set up). Uses the server's notifications API when present, otherwise a plain delta on `notifications.radar.weatherMode` with state `warn`. Cleared on restore or release.

**D46. Stop and start do not overlap.** The plugin's stop is asynchronous (it may be restoring). A following start waits for it before the new controller looks at the snapshot.

**D47. Signal K navigation timing.** Heading and position are stamped with their arrival time, not the delta's timestamp, so they share one clock with spoke arrival times. Heading is converted from radians to degrees.

**D48. A corrupt snapshot file blocks writes.** It is reported as a plugin error, the file is left in place, and arming fails safely because a new snapshot cannot be created over it. You would delete it by hand after checking the radar.

**D49. Mayara write API, read not tried.** I read Mayara's docs and its REST tests on GitHub (reading only, nothing posted). Power is a numeric control (0 off, 1 standby, 2 transmit, 3 preparing, 4 fault); writes are `PUT .../radars/{id}/controls/{cid}` with `{"value": n}`. Mayara's REST API seems to have no authentication of its own, so anything on the boat network that can reach port 6502 could do the same.

## Plan 07: Storm Intelligence integration

**D50. Please review, the biggest change of the night: the plugin now outlines storm cells.** SPEC decision 1 said "provider, not cell detector: SI detects and tracks cells from our raster", and rejected publishing our own polygons because there was "no SI ingest hook". Reading SI's code shows the opposite. SI never looks for cells in raster tiles. Its storm alarm takes polygons from the storm source's `downloadRaw` + `cellsFromRaw` (that is how the Radar-DPC HRD product works), and SI's provider spec forbids an adapter from making cells up from a product that does not define them. Without cells from us, our radar could only be a map layer in SI, with no storm alarms.
So the plugin now defines cells as connected areas of observed, unmasked echo at or above a threshold (default 112 of 255), at least 2 km² large, outlined as a convex hull, served as GeoJSON per frame. SI still does all tracking, motion, CPA and threat logic, so decision 1's reason (do not duplicate SI's tracker) still holds. SPEC sections 1.1, 1.3, 2, 6.1, 9, 12 and 13.9 are updated and each change is marked "pending review". If you would rather keep the plugin raster-only, the cells code is one module and one route to drop, but then SI gives no storm alarms from the radar.

**D51. Adapter naming.** SI builds its settings form and the list of possible storm sources from each adapter file's static product catalogue, so a fully generic "local tiles" adapter would still need a fixed id and product. I kept the decided names (`mayara-weather-radar`, product `ECHO`) for the adapter file and made the provider class itself generic (any server with this API, configurable URL). The draft issue asks the maintainers whether they prefer a generic id like `local-radar`.

**D52. No severity on cells.** SI reads severity from properties like `severity` or `HRI` and treats cells without one as severe. Inventing a severity from relative echo would be the fabrication SPEC rule 4 forbids, so there is none. Consequence: in SI every one of our cells within its warning distance warns, and within its alarm distance alarms. The plugin's cell threshold and minimum area are the filter. Needs tuning on real weather; it may be noisy at first.

**D53. Adapter drafted here, not in a fork.** Forking SI on GitHub is creating something under your account, so I did not do it. The adapter lives in `contrib/storm-intelligence/` laid out as it would sit in an SI checkout, and is tested from this repo against the plugin's real listener. The draft issue (`docs/drafts/si-upstream-issue.md`) is written in your voice, without em dashes. Nothing was sent anywhere.

**D54. SI settings to change when using the radar** (documented in `docs/si-adapter.md`): `matchDistanceNm` default 30 is wide for 24 nm coverage; `pollSeconds` 60 matches the balanced preset, use 30 with the responsive preset (SI's minimum is 15).

**D55. New settings `cells.minIntensity` (default 112) and `cells.minAreaKm2` (default 2).** 112 is the "moderate" band of the tile palette. Both are guesses until real weather.

**D56. Open in plan 07:** the end-to-end run inside SI on a Mayara replay. Needs an SI checkout and the Mayara pcap download, which I did not do unattended.

## After the review (2026-12-12)

**D57. Land mask source.** The coastline chart that signalk-distance-to-shore uses: Signal K chart resource `world-display-z0-z11-runtime-z12` (setting `landMask.chartResourceId`), vector tiles, layer `coastline`, read at zoom 12 (its precise level, about 10 m). I read it through the Signal K resources API like distance-to-shore does, so it works whichever plugin serves the chart. If the resource is missing the status says "not-installed" and the stationary mask runs if it is switched on (off by default, D26); the plugin checks again every minute. Setting `landMask.enabled` turns the whole thing off.

**D58. Which side is land.** OSM coastlines run with land on the left. Every segment votes land for the cell on its left and sea for the cell on its right, and each area between coastlines takes the majority. Coastline cells themselves count as land (shore echo). An area with no votes, or a tie, counts as sea: wrongly hiding weather is the worse mistake. A window with no coastline is all sea, which is right at sea but wrong in the middle of a big island far from its shore (outside radar range, so harmless).

**D59. No new dependencies.** I wrote a small vector tile reader (about 90 lines, `src/land/mvt.ts`) on top of protobufjs, which was already a dependency, instead of adding `@mapbox/vector-tile` and `pbf`. It only reads line features of one layer.

**D60. Access on a secured server.** Like distance-to-shore: on HTTP 401 the plugin files a Signal K access request ("Mayara Weather Radar (reads the coastline chart for its land mask)", read-only). You approve it once under Security > Access Requests; the token goes into the plugin data directory (`signalk-access.json`, file mode 600) and is only sent as a header. Status shows "waiting-for-access" until then. A denied request is not repeated until the plugin restarts. Setting `landMask.signalKBaseUrl` (empty means `http://127.0.0.1:<PORT or 3000>`) is there for servers that only speak https.

**D61. Mask window and cost.** The mask covers the frame window plus 64 cells on each side and is rebuilt in the background once the frame window gets within 32 cells of its edge, so a moving boat never has a frame without land. At the default 24 NM range (1024 cells of about 87 m) the mask is about 100 km across, which is roughly 200 tiles at zoom 12 around 40 degrees north and 330 around 55 degrees (a zoom 12 tile is 9.8 km wide at the equator, less further north). They are fetched 4 at a time from the local server and cached (600 tiles), so a rebuild after moving 2.8 km only fetches the new edge. If that turns out slow on the Pi, reading zoom 11 (4 times fewer tiles, the simplified level of that chart) is a one-line change; I kept 12 because zoom 11 is described as simplified and I have not seen how much. The first frames after start run without the land mask while the tiles load. Not measured on the Pi yet; plan 08 item.

**D62. Plugin route default and the adapter.** The SI adapter now defaults to `http://127.0.0.1:3000/plugins/signalk-mayara-weather-radar` and has an optional `accessToken` setting (sent as `Authorization: Bearer`). On an unsecured server, or one with "allow read-only access" on, no token is needed. Side effect: the plugin entry test no longer opens a socket by default, which settles D37.

## Repository housekeeping (2026-12-12 to 2026-12-13)

All done at Tobi's request, each push and GitHub change confirmed first.

**D63. Renamed to `signalk-mayara-weather-radar`.** The GitHub repository now matches the npm package and plugin id. GitHub redirects the old URL. `package.json` repository, bugs and homepage links point at the new name. The local folder is still `mayara-weather-radar`.

**D64. Commit email rewritten.** All commits before the switch to public were rewritten so author and committer use the GitHub noreply address (`75011426+humppafreak@users.noreply.github.com`) instead of a personal one, then force-pushed. Only the email changed: trees, dates and messages are the same, hashes are new. The old CI run that referenced the previous history was deleted, and the global git config now uses the noreply address. A privacy check found nothing else to change: names, the boat name and the test coordinates (43.5 N 16.4 E) were kept on purpose.

**D65. Made public.** SPEC 13.9 and ARCHITECTURE 8 now say the repository is public and that the first npm publication waits until the plugin is proven on the boat (plan 08). This decisions log and the unposted SI issue draft (`docs/drafts/si-upstream-issue.md`) stay in the repository by choice.

**D66. Branch protection on `main`.** Same policy as the other public BoatHacks repositories: required checks `test (20)` and `test (22)` with the branch up to date, no force-push or deletion, review conversations resolved before merge, no required approvals, admins exempt (direct commits and force-pushes by the maintainer still work). If the Node matrix in `test.yml` changes, update the required check names, or contributor PRs will wait forever on a check that never reports. Changed by D72: the required check is now `plugin-ci / CI Status`.

**D67. GitHub Actions bumped to v7.** `actions/checkout` and `actions/setup-node` moved from v4 to the `@v7` major tags in both workflows. Their breaking changes do not apply here: they need runner 2.327.1 or newer (GitHub-hosted runners have it), and setup-node's automatic npm caching only starts when `package.json` has a `packageManager` field, which it does not. This removed the Node 20 deprecation warning. The test workflow passed on v7; the publish workflow first runs on v7 at the next release.

## Mayara replay (2026-12-13)

Done at Tobi's request ("download them and run the replay", option 1); each push confirmed first.

**D68. Replay in GitHub Actions.** Mayara's release binaries are built without `pcap-replay`, and this PC has no Rust, Docker or WSL, so the replay runs as a manual workflow, `.github/workflows/mayara-replay.yml` (Actions tab, "Run workflow"). It builds `mayara-server` v3.17.6 from a pinned commit, replays three captures one after another (the demo capture three times since D73 and D74: range A, the default B with its fallback, and both), and runs `scripts/replay-check.mjs` against each: the plugin's own client, decoder, pipeline and tile renderer, fed heading and position from the capture's NMEA (Mayara does not pass NMEA from a pcap to its own navigation data). Results go to the run summary and a `mayara-replay` artifact kept 30 days. It never runs on push, so CI and the required checks (D66) are unchanged. To follow a new Mayara release, change `MAYARA_SHA` in the workflow.

**D69. Dual-range HALO: use range A.** (Changed by D73: now a setting, default B.) Mayara lists a HALO as two radars, `nav1034A` and `nav1034B`, with the same scanner address. The plugin used to refuse to choose and wait for a configured radar id, so it would have sat idle on the boat. Now, when every radar listed shares one address, it takes the one whose id sorts first (A). A configured radar id still wins, and radars with different addresses still need one. Undo: revert `chooseRadar` in `src/mayara/capabilities.ts`.

**D70. What the real stream contains.** Written into SPEC 13.1 and 13.2: 2048 spokes of 1024 samples; legend 0 to 15 echo, 16 not echo, 17 and 18 Doppler; `bearing` and `time` on every spoke, no `lat`/`lon` in replay. Nothing in the plugin had to change for this: the legend-driven decoder and the Signal K position fallback handled it as designed.

**D71. Replay output is not weather.** The demo capture is about 6 s in the Wadden Sea near Harlingen. Its 9 storm cells are the Friesland coast, the Windpark Fryslan turbines and the ring Mayara draws at the end of every spoke in replay mode. The land mask is off in the replay (no chart there) and 6 s is far too short for the stationary mask. So the stitched picture from it (in git-ignored `replay-out/`) shows that real HALO data goes through end to end, but it is not a storm screenshot; I would not use it as one in the README.

## CI (2026-12-13)

**D72. Signal K's shared plugin CI.** At Tobi's request, `test.yml` (Node 20 and 22, Linux) is replaced by `.github/workflows/plugin-ci.yml`, which calls `SignalK/signalk-server/.github/workflows/plugin-ci.yml@master` like the other BoatHacks plugins. It builds once on Node 24, then installs and tests that build on Linux x64 and arm64 (the Pi) with Node 22, 24 and 26, and reports one aggregate check, `plugin-ci / CI Status`, which is now the only required check in branch protection (D66). The test command is `npm run typecheck && npm test`, so the typecheck from the old workflow still runs. Node 20 is no longer tested; `engines` still says `>=20`. It tracks `@master` rather than a pinned commit, so a change upstream can turn CI red without a change here.

## Dual-range choice (2026-12-13)

**D73. Range A, B or both, default B.** At Tobi's request, `mayara.dualRange` lets the user pick the range of a dual-range radar: `B` (the second range, default), `A`, or `both`. It applies only when no radar id is set; a configured radar id is used on its own. Details I chose:
- With `both`, range B is the main radar: the weather mode switch writes its controls, its legend and spokes per revolution set up the grid, and status reports it as `radar`. Range A is a second `MayaraClient` whose spokes go into the same grid, strongest echo per cell winning (the grid's existing rule). Its ARPA targets are added to the target mask. Status shows it under `radar.secondRange`.
- If range A is not found (a single-range radar) or has a different number of spokes per revolution, it is left out with a note in status, and range B works on its own. It is looked for once, when the plugin first finds the main radar; a plugin restart looks again.
- Mayara's captures only hold spokes for range A: on a HALO not running dual range, range B is listed but sends nothing (confirmed in replay for the demo capture).
- Replay with `both` (run 49114429859): range B silent, range A 71,328 spokes into the same grid, 5 frames in 90 s, the same as range A alone.

**D74. Fall back to range A while B is silent.** At Tobi's request. With the default `B`, range A stands by: found at start, stream closed. When range B has sent no spoke for 30 s while the plugin is collecting, range A's stream is opened and its spokes are used; as soon as B sends again, A is closed and back on standby. Status shows it under `radar.secondRange` (`mode: fallback`, `inUse`, a note). Choices I made:
- 30 s, fixed (`fallbackAfterMs` in code, not a setting). Long enough for a reconnect or a range change, short against a 60 s frame.
- The weather mode switch keeps controlling range B during the fallback. Moving its writes to A mid-session would make the switch-off restore put B's saved values onto A. Checked afterwards (SPEC 13.3): the ranges have separate controls and separate transmit states, so settings on B do not reach A's picture. That rarely matters: the switch puts range B into transmit, so B sends spokes and no fallback happens. The fallback is for the switch-off case (passive collection while only range A runs), where the plugin writes nothing. If B does not start transmitting with the switch on, the plugin falls back to A, whose picture then has no weather settings; status shows the fallback.
- With the radar in standby both ranges are silent, so A's stream opens too after 30 s. That changes nothing for Mayara: B's stream is already open and already counts as watching.
- The replay workflow now also runs the demo capture with the default setting, which checks the fallback on real data. Run 49114429859: range B silent, the fallback started after 31 s, range A gave 46,336 spokes and 3 frames in 90 s (two fewer than without the wait).

**D75. Changelog, and the shared CI's warnings.** `CHANGELOG.md` in Keep a Changelog format, like signalk-ais-statistics, with an `[Unreleased]` section listing what the first version will contain; the release routine turns it into the dated version. It is listed in `package.json` `files`, because npm does not always ship a changelog on its own. That cleared the shared CI's changelog warning. Two warnings stay, and neither fails CI:
- No `signalk.screenshots` in `package.json`. Waits for a real weather picture from the boat; the replay picture is not one (D71).
- "bundle.getSelfStream is not a function" from the shared CI's `plugin.start({})` check. Its own message calls this a missing method in its stand-in server, not a plugin bug, and asks for a report to signalk-server. Not reported (no outreach without Tobi).

**D76. Dual-range controls checked against the documentation.** Navico's HALO product brief, the Simrad GO XSE manual and Mayara's own control data agree that mode, gain, sea, rain and transmit are separate per range, while interference rejection and antenna speed are shared (details and sources in SPEC 13.3). Consequences, no code change:
- With the weather switch on, the plugin puts range B into transmit and gives it weather settings, while range A keeps the navigation settings. That is the intended split: B for weather, A for navigation.
- Weather mode on range B can slow the antenna, and so the update rate, of the navigation picture on range A (the antenna turns at the slower mode's speed, and Fast Scan is off when either range is in Weather mode).
- The fallback to A (D74) is for the switch-off case. With the switch on it only happens if range B fails to start, and then A's picture has no weather settings.
