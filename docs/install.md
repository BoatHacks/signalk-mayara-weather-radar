# Installing before the first release

The plugin is not on npm yet. These steps install it from a checkout, next to `mayara-server`, on a Linux machine that runs Signal K. They were rehearsed on 2026-12-24 on a Raspberry Pi Compute Module 5 with Signal K 2.38.0 in a container and Mayara 3.17.6 with its radar emulator. A real radar has not been tested yet: see [boat-day.md](boat-day.md).

## 1. Build a self-contained package

`npm install <file>` inside the Signal K folder also re-resolves the other plugins and may update them. To avoid that, build a folder that carries its own dependencies. In the checkout:

```bash
npm ci && npm run build
npm pack --ignore-scripts
mkdir -p /tmp/mwr && cd /tmp/mwr && echo '{"private":true}' > package.json
npm install --omit=dev --ignore-scripts <checkout>/signalk-mayara-weather-radar-*.tgz
mv node_modules/signalk-mayara-weather-radar plugin
mv node_modules plugin/node_modules
mv plugin signalk-mayara-weather-radar
tar -czf plugin.tgz signalk-mayara-weather-radar
```

## 2. Install it

On the Signal K machine, with `plugin.tgz` copied there:

```bash
tar -xzf plugin.tgz -C ~/.signalk/node_modules/
```

Restart Signal K. The plugin appears as **Mayara Weather Radar** in the plugin configuration.

It is not listed in `~/.signalk/package.json`, so installing or updating another plugin may remove it again. In that case repeat this step.

## 3. Mayara

Download the release for your machine from the [Mayara releases](https://github.com/MarineYachtRadar/mayara-server/releases) and compare its checksum with the one shown there.

To try everything without a radar, use the emulator:

```bash
./mayara-server --emulator --no-mdns --no-telemetry -p 6502 -n ws:127.0.0.1:3000
```

`-n` is the Signal K server; use its real port (often 80 or 3000). The emulator then sits at the boat's real position. It paints invented echoes, so keep Storm Intelligence off while it runs.

## 4. Settings

| Setting | Start with | Why |
|---|---|---|
| mayara-server URL | `http://127.0.0.1:6502` | |
| Collect radar data even when the weather switch is off | off | While it is on, Mayara keeps the radar transmitting. |
| Enable weather mode switch | off | While it is off, the plugin never writes to the radar. |
| Maximum age of position / heading | 15 s / 2 s (defaults) | See below. |

**Slow updates.** Some servers repeat an unchanged value only now and then; signalk-delta-squelch-plugin does so every 10 s by default. On the rehearsal server, position had gaps of 5.4 s at the berth. The default of 15 s for position allows for that. If Mayara puts no position or bearing on its spokes and Signal K's values are older than the limits, the plugin drops those spokes, and `noPosition` or `noHeading` in the status goes up. For position, raise the limit. For heading, make Signal K send `navigation.headingTrue` more often instead, because an old heading turns the whole picture.

## 5. Check

```bash
curl -s http://127.0.0.1:3000/plugins/signalk-mayara-weather-radar/status
```

With data coming in, `state` turns to `ok` after the first full frame interval (one minute by default, sometimes two). `landMask.state` is `ready` when signalk-distance-to-shore supplies the coastline. Without the chart, land can show up as storm cells and cause false alarms; the plugin's status line then says what is missing. On a secured server without read-only access for guests, this needs a login.

Measured in the rehearsal: Signal K went from about 13 % to 20 % of one core, memory stayed flat over 10 minutes, and tiles took 15 to 40 ms.

## Remove

Turn the weather switch off first and wait until the status says `off`, so that the radar gets its own settings back. Then:

```bash
rm -r ~/.signalk/node_modules/signalk-mayara-weather-radar
rm -r ~/.signalk/plugin-config-data/signalk-mayara-weather-radar*
```

Restart Signal K.
