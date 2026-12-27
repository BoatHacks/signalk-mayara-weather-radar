# Storm simulator

Plays a real thunderstorm as if the boat's radar were seeing it. The storm comes from DWD's weather radar (one is included, see [scripts/storm/clips](../scripts/storm/clips/README.md)); the simulator moves it smoothly between the 5-minute pictures and turns it into HALO-like sweeps: weaker with distance, hidden behind heavy rain, smeared sideways far out.

**Use it on a test system only.** The echoes look real to everything downstream, and Storm Intelligence raises alarms for them.

## Check without waiting

```sh
npm run build
node scripts/storm-check.mjs
node scripts/storm-check.mjs --si /path/to/signalk-storm-intelligence
```

Plays the whole storm (2 h 15 min) in under a minute on a simulated clock, and compares the cells with the storm in the weather radar data. With `--si`, an unpacked Storm Intelligence with its dependencies installed is copied to a temporary folder, gets our adapter, and has to track the storm too. `--ideal-radar` leaves out the losses from distance and rain, which separates errors of the plugin from effects of the radar.

## Live

```sh
node scripts/storm-sim.mjs --lat 53.509 --lon 7.789 --start 35
```

This stands in for `mayara-server` on `http://127.0.0.1:6502`. Set `--lat` and `--lon` to the boat's position and the storm goes there. `--start` skips minutes, `--speed` plays faster (the storm then also seems to move faster). In the plugin, set that URL and switch on passive collection.

## Results, 2026-12-27

Storm moving 17.0 m/s towards 60 degrees, closest point 6.5 nm; plugin defaults of that day, with the stationary-echo mask on. It has been off by default since (D26); `--stationary-mask` switches it on for the check.

| | True | Plugin's cells | Ideal radar | Storm Intelligence 2.6.1 |
|---|---|---|---|---|
| Speed | 17.0 m/s | 13.6 m/s | 16.9 m/s | 13.2 m/s (median) |
| Direction | 60 deg | 58 deg | 57 deg | off by 6 deg (median) |
| Position error (median) | | 3.0 km | 1.1 km | |

- The storm was found in all 49 frames while it was within 38 km, and Storm Intelligence tracked it in all of them. It warned 40 minutes before the closest point.
- **An approaching storm seems slower than it is**, here by 20 %. Far away only its near side is strong enough to show, and the rest appears as it comes closer. With the ideal radar the speed is right, so this comes from the radar and not from the plugin.
- **The stationary-echo mask can hide long-lasting rain.** With the ideal radar it took 21 % of the strong echo over the whole clip, and 43 % in the worst frame, all from the wide rain area after the storm. With normal losses it took almost nothing. The mask never runs with a coastline chart.
- **Storm Intelligence 2.5.9 (newest on npm) does not know where the boat is**: it reads Signal K's answer for the position wrongly, so it alarms for every cell with "0.0 NM away". 2.6.1 (GitHub only so far) reads it correctly. `--si-fix-position` repairs 2.5.9 in the temporary copy.

### With 48 nm range

Needs a larger clip (`scripts/storm/clip.mjs`, same day, 14:30 to 17:00, `--half-km 95`), then `--clip FILE --range-nm 48`.

- **No earlier warning.** The storm first showed as a cell at 15:15, about 23 nm away, the same minute as with 24 nm. Before that its echo was below the cell threshold (`minIntensity` 112).
- Speed 13.4 m/s (true 15.8), direction 59 deg (true 60), so about as good as with 24 nm although the cells are twice as large (174 m).
- With the ideal radar it was found in all 73 frames with the right speed, so at 48 nm the radar's sensitivity is the limit. That sensitivity is a guess here, and longer pulses at long range are not simulated: a real HALO may see further.
- The stationary-echo mask took up to 41 % of the strong echo with the ideal radar.

### La Ràpita, 6 November 2025

`node scripts/storm-check.mjs --clip scripts/storm/clips/2025-11-06-la-rapita.storm.gz`, with and without `--stationary-mask`. A hard case: the boat lies in rain for hours, and a core of up to 62 dBZ grows next to it.

- **The stationary-echo mask hid 62 % of the strong echo**, and all of it at 02:42. Storm Intelligence went from alarm to normal at that minute, with the storm over the boat.
- With the mask off (the default now, and always with a coastline chart) the alarm stayed on from 01:57 to 04:35.
- **Heavy rain at the boat hides what is behind it.** At 03:40 the strongest core, 17 km to the north-east, does not show at all. That area is correctly marked as hidden, not as clear.
- Storm Intelligence sees one large cell around the boat, so its speed and direction say little here. The check fails for this clip because it looks for single storms; read the numbers and do not expect "all checks passed".
- 48 nm range changes nothing: the rain nearby is the limit.

## What it cannot tell

- **Echo strength.** A HALO works at another wavelength and beam shape than a weather radar, and the strength of its rain echo is a guess here. Do not tune the cell threshold or the shadow mask with it; that needs real recordings (plan 08).
- **Fine structure.** The source has 1 km cells, the plugin's are about 87 m.
- Sea clutter, land, ships, Doppler and boat motion are not simulated.
