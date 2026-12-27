# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project
uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

Nothing is released yet. The first release follows the install and tuning on
the boat (plan 08). Until then this section lists what the first version
will contain.

### Added

- Reads the radar picture (spokes) from `mayara-server` over its Signal K
  radar API, with automatic discovery and reconnect. The byte legend Mayara
  reports is used as given, including the Doppler classes of a Navico HALO.
- A dual-range Navico HALO, which Mayara lists as two radars (A and B),
  needs no radar id: a setting picks range B (default), range A, or both
  ranges read into one picture. With range B, the plugin reads range A
  instead while B sends nothing (dual range not in use). A radar id in the config still picks one
  specific radar.
- Places each spoke on a world-fixed grid with Mayara's own bearing, and
  Signal K heading and position where Mayara does not send them.
- Masks out sea clutter, ARPA targets and areas shadowed behind strong
  echoes. Land is masked with the coastline chart of
  signalk-distance-to-shore when that plugin is installed. Without the chart
  land can show up as storm cells, and the plugin status says so. A
  stationary-echo mask can be switched on instead; it is off by default
  because it can hide long-lasting rain.
- Frames on a configurable cadence (responsive, balanced, relaxed), kept for
  about two hours.
- HTTP API under the plugin route: `/status`, the latest frame and the list
  of frame times, map tiles of relative echo intensity (colour and data PNG)
  and storm cells as GeoJSON.
- Optional weather mode switch: powers the radar, sets it transmitting and
  applies weather settings while it is on, and puts back only what it
  changed when it is turned off. Raises a Signal K notification while the
  plugin has the radar on (a setting, on by default).
- Provider adapter for signalk-storm-intelligence in
  `contrib/storm-intelligence/`.
- Storm simulator for testing: plays a real storm from DWD's weather radar
  through the plugin and Storm Intelligence (`docs/storm-simulator.md`).
