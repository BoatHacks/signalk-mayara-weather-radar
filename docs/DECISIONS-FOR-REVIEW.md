# Decisions made while Tobi was away

Written during the unattended build session that followed the plans. Each entry is a choice I made without asking, why, and how to undo it. Newest plan at the bottom. Review, then delete entries you have accepted or move the important ones into SPEC section 12.

## Ground rules I kept to

- Commits only. **Nothing was pushed.** The branch is ahead of `origin/main` by one commit per plan plus the docs commit.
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

**D3. Config defaults I picked.** Sea clutter radius 400 m (guess, tune at install), `maxFixAgeSec` 2 s (from the SPEC), warm-up timeout 300 s, `keepSec` 7200 (2 h). Weather switch off, circuit path empty, `modeName` empty (so Mode is not changed until we know the right value for the HALO24).

**D4. Config is nested and forgiving.** `resolveConfig` never throws: bad types fall back to defaults and numbers are clamped (for example listener port at least 1024). A hand-edited broken config therefore starts with defaults instead of failing. The cost is a typo in the config is silent. A later plan can log which keys were ignored.

**D5. Packaging.** Version `0.0.0`. `package-lock.json` is committed. Node engines `>=20`. CI tests on Node 20 and 22; the publish workflow uses Node 24 with OIDC and is release-triggered only, so nothing publishes until the trusted publisher is configured. `LICENSE` copied from your `signalk-stowage-mgmt` repo (Apache-2.0 text).

**D6. Entry point uses `export =`** (CommonJS plugin style that Signal K expects) so the test loads it through a small default-export shim.
