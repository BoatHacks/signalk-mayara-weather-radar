# Boat day: first test with a real HALO24

Checklist for [plan 08](plans/08-install-and-tuning.md). Install first, see [install.md](install.md). Commands use Signal K on port 80 and the radar on `eth0`; adjust them.

**Before the radar transmits: nobody aloft or near the dome, and someone at the plotter who can put the radar in standby.**

## Stop at any time

1. Put the radar in standby on the plotter.
2. Disable the plugin in Signal K. While it holds the data stream open, Mayara may keep the radar transmitting.
3. Stop `mayara-server`.

## 1. Mayara finds the radar (plugin disabled)

- [ ] Power the radar. Note how long it takes from power-on until the plotter offers transmit: this sets the warm-up timeout (default 300 s).
- [ ] `./mayara-server --brand navico --interface eth0 --no-mdns --no-telemetry -p 6502 -n ws:127.0.0.1:80`
- [ ] `curl -s http://127.0.0.1:6502/signalk/v2/api/vessels/self/radars` lists the HALO, normally twice (A and B), with the scanner's address.
- [ ] The radar did not change state because Mayara started.
- [ ] Save `.../radars/<id>/controls` for A and B. These are the values to go back to.

## 2. Picture (weather switch off)

- [ ] On the plotter, set the radar to transmit at the longest useful range.
- [ ] Enable the plugin, with "Collect radar data even when the weather switch is off" **on**.
- [ ] After two minutes, `/status` says `ok`, and `spokesUsed` goes up.
- [ ] `noPosition` and `noHeading` stay at 0. If not, Mayara sends no position on the spokes: raise the maximum age to 15 s and write it down.
- [ ] `secondRange` shows whether B sends data or the plugin fell back to A.
- [ ] The tiles line up with the coast on the chart. A constant rotation points to bearing alignment, a changing one to heading.
- [ ] Land is masked, ships are masked, the ring around the boat is not too large.
- [ ] Note CPU load and rejected spokes after 10 minutes.

## 3. Capture

- [ ] `bash capture-radar.sh --minutes 10 --signalk http://localhost:80 --iface eth0 --no-upload`
- [ ] The summary shows packets, headings and positions. Upload later, not over LTE.

## 4. Ranges A and B

- [ ] With A transmitting and B in standby, set B to transmit through Mayara. Does A keep running, and does the plotter's picture change?
- [ ] Change the mode on B. Does A's picture change?

## 5. Weather switch

- [ ] Set "Collect radar data even when the weather switch is off" back to **off**, and leave the circuit switch path empty.
- [ ] Radar in standby. Turn the weather switch on: the radar transmits, and `weatherMode.changesByPlugin` says so.
- [ ] Restart Signal K: the radar stays as it is, and the state returns to `active`.
- [ ] Turn the switch off: the radar goes to standby, and the controls match those saved in step 1.
- [ ] Turn it on again, then change the radar on the plotter: within 15 s the state is `released`, and the plugin does not change it back.
- [ ] Repeat with a mode name set (`Weather`), the part the emulator could not test.
- [ ] Only then set the circuit switch path, and repeat on and off.

## 6. Before leaving

- [ ] Weather switch off, passive collection off, radar controls as saved in step 1.
- [ ] Write the results into SPEC 13 and plan 08.
- [ ] Real rain in range: make another capture. That is what tuning needs most.
