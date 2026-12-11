# Implementation Plan: 01 Scaffold and CI

## Overview
Create the empty but real plugin: it builds, loads in a Signal K server, shows its config schema, and has CI. Nothing radar-specific yet.

## Relevant SPEC/ARCHITECTURE Sections
- ARCHITECTURE 4 (stack), 7 (file structure), 8 (deployment)
- SPEC 9 (configuration), 13.8 (licence)

## Approach
TypeScript with `tsc` to `dist/`, `vitest`, `files: ["dist"]`, `prepare` builds. The config schema is defined now (every setting from SPEC 9, with presets as data) so later plans only read it. `start` logs and sets a plugin status; `stop` is a clean no-op. Licence Apache-2.0 like the other BoatHacks plugins. The publish workflow uses npm OIDC trusted publishing (see the `npm-oidc-publish` skill), but is not triggered yet: first publication waits for the decision on making the repo public, and a brand-new npm package needs the one-time manual first publish before OIDC can be configured.

## Test Strategy
- Unit: config defaults and presets resolve correctly (preset plus override).
- Smoke: plugin object has `id`, `name`, `schema`, `start`, `stop`; loads against a minimal fake `app`.
- CI runs build and the suite on push and pull request.

## Implementation Steps
- [x] `package.json` (name, `signalk-node-server-plugin` keyword, `files`, scripts, Apache-2.0, repository)
- [x] `tsconfig.json`, `vitest.config.ts`, `.gitignore` (node_modules, dist, `*.tgz`, `fixtures/private/`)
- [x] `src/index.ts` and `src/config.ts` with schema and presets
- [x] `LICENSE` (Apache-2.0), short `README.md` (what it is, status: pre-release, safety note that it is not a safety system)
- [x] `.github/workflows/test.yml`; `publish.yml` present but release-triggered only
- [x] Package and plugin id: `signalk-mayara-weather-radar` (unscoped, decided). Check the name is free on npm before the first publish

## Files to Create/Modify
`package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `LICENSE`, `README.md`, `src/index.ts`, `src/config.ts`, `test/unit/config.test.ts`, `.github/workflows/*.yml`

## Open items
- None. Name decided; first publication waits until the repo decision after plan 08.
