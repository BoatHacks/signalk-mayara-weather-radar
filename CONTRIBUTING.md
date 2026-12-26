# Contributing

Thanks for helping. The most useful contribution right now is **radar captures**: recordings of a real radar on a real boat, especially with rain or showers on the screen. The plugin is developed against a handful of short public captures, and none of them has weather in it.

Code contributions are welcome too, see [Code](#code) below.

## Radar captures

A capture is a pcap file of the radar's network traffic, plus the boat's heading and position for the same time. `mayara-server` can replay the pcap (`mayara-server --pcap FILE`), so the plugin sees the same spokes it would see on your boat. That is how this project tests against real data without a radar on the desk.

### What is most useful

In order of value:

1. **Weather:** rain showers, squall lines or thunderstorm cells within radar range. Weather moves slowly, so record at least 5 minutes; a short capture shows a picture, not a track.
2. **A clear day** in the same place: the clutter and land baseline to compare against.
3. **Dual range on a HALO:** range B in Weather mode while range A runs your normal navigation picture.
4. Any radar Mayara supports that is not a Navico HALO24, even without weather.

### Recording with capture-radar.sh

On the machine `mayara-server` runs on (usually the Signal K Raspberry Pi), with Mayara showing your radar:

```sh
curl -fsSLO https://raw.githubusercontent.com/BoatHacks/signalk-mayara-weather-radar/main/scripts/capture-radar.sh
bash capture-radar.sh
```

The script:

1. asks Mayara for the radar, its address and its settings, and finds the network interface that leads to it;
2. records the radar traffic with tcpdump (it asks for your sudo password for that) and, at the same time, heading and position from Signal K;
3. stops after 10 minutes, or earlier with Ctrl-C, and packs everything into `mayara-capture-<time>.tar.gz` in the current directory;
4. offers to upload the bundle to filebin.net, then to open a GitHub issue with the link and a short questionnaire filled in.

It needs Linux, `tcpdump` (`sudo apt install tcpdump`), `curl` and Node 18 or newer. Options:

| Option | Default | |
|---|---|---|
| `--minutes N` | 10 | Stop after N minutes |
| `--mayara URL` | `http://localhost:6502` | Your mayara-server |
| `--signalk URL` | `http://localhost:3000` | Your Signal K server |
| `--iface NAME` | the route to the radar | Interface facing the radar |
| `--to DIR` | current directory | Where the bundle goes |
| `--no-upload` | | Do not offer the filebin.net upload |
| `--upload FILE` | | Only share a bundle made earlier: upload it and open the issue |

**Disk space:** a transmitting HALO sends roughly 1 to 2 MB a second per range, so 10 minutes can be over a GB before compression, and the script needs room for the capture and the bundle at once. It warns before it starts if space looks short.

**Signal K login:** if Signal K only lets logged-in users read data, the script says so at the end and the bundle has no heading or position. Either turn on "Allow Readonly Access" in the Signal K admin under Security for the time of the recording, or pass a token you already have (for example a device token) in the environment, not on the command line:

```sh
SIGNALK_TOKEN=... bash capture-radar.sh
```

**The upload:** filebin.net is public, so anyone with the link can download the bundle, including your boat's track for the time of the recording. Files there are deleted after about 6 days. The bundle is tens to hundreds of MB, which matters on LTE or satellite. Answer "n" to keep it to yourself and share it some other way; the issue then asks you to link it.

filebin.net is a free service and is sometimes overloaded or down. The script checks it first, gives up on an upload that stalls, and offers to try again. If it still fails, the bundle stays where it is and nothing is lost: upload it later, from the same machine or any other Linux machine, without recording again:

```sh
bash capture-radar.sh --upload mayara-capture-<time>.tar.gz
```

### During the recording

- Start the recording with the radar in standby and switch it to transmit after a few seconds, so the start-up is recorded.
- Stay on one range for most of the recording. Changing range or gain once or twice is fine; note roughly when in the issue.
- Fill in the questionnaire in the issue: radar settings, the weather and roughly where the cells were, and **whether we may publish the capture** (for example as test data under this repository's Apache-2.0 licence) or only use it privately.

### Privacy

A capture contains your boat's position for the whole recording, MAC addresses, and anything else multicast on your network (for example device names announced over mDNS). The tcpdump filter keeps out everything else on the Signal K host, including web traffic that can carry login tokens. Only send what you are happy to share. If you want the position kept private, say so: we can use a capture for testing without ever publishing it.

Captures are not committed to this repository by default; see [SPEC.md](SPEC.md) section 13.7 for how they are used in tests.

### By hand

For Windows or macOS, or if the script does not fit your setup. Mayara's own guide covers other ways to reach the radar network: [docs/capturing-traffic.md](https://github.com/MarineYachtRadar/mayara-server/blob/main/docs/capturing-traffic.md).

**1. Find the interface and the radar's address.** Capture on the machine Mayara runs on: Mayara has joined the radar's multicast groups, so the switch delivers the spokes there even with IGMP snooping on.

```sh
ip -br addr
curl -s http://localhost:6502/signalk/v2/api/vessels/self/radars | grep -o '"radarIpAddress":"[^"]*"'
```

**2. Start the navigation recorder** in one terminal. It is a single file with no dependencies and reads heading and position from Signal K ten times a second until Ctrl-C (`--url`, `--out`, `--seconds` and `--hz` change the defaults; `SIGNALK_TOKEN` works as above):

```sh
curl -fsSLO https://raw.githubusercontent.com/BoatHacks/signalk-mayara-weather-radar/main/scripts/record-navigation.mjs
node record-navigation.mjs
```

Run it on the **same machine** as the capture: both files use that machine's clock, which is how the replay lines them up.

**3. Start the capture** in a second terminal, replacing `eth0` and `192.168.1.50`:

```sh
sudo tcpdump -i eth0 -nn -s 0 -w "radar-$(date -u +%Y%m%dT%H%M%SZ).pcap" \
  'multicast or udp port 10110 or host 192.168.1.50'
```

On Windows or macOS with Wireshark installed, `dumpcap` does the same; `-P` makes it write pcap instead of pcapng:

```sh
dumpcap -i <interface> -P -f "multicast or udp port 10110 or host 192.168.1.50" -w radar.pcap
```

| Part | Why |
|---|---|
| `-s 0` | Keeps whole packets. Spoke packets are large and are useless when cut short. |
| `-w ...pcap` | Classic pcap, which Mayara and the replay script read. Do not convert it to pcapng. |
| `multicast` | Navico radars send spokes, status reports and heading on multicast groups (`236.6.7.x`, `239.238.55.73`). Other brands use multicast too. |
| `udp port 10110` | NMEA 0183 over UDP, if your network has it. HDT heading and GLL position there are enough for the replay even without the recorder. |
| `host <radar ip>` | The radar's unicast traffic, for brands and models that use it. |

**Please do not drop the filter**: without it the capture records everything else on the Signal K host too.

**4. Stop** the capture with Ctrl-C first, then the recorder.

**5. Send it:** compress the capture (`gzip radar-*.pcap`; afterwards, not during the capture), then open an issue titled "Radar capture: ..." with the radar model and firmware, the points from [During the recording](#during-the-recording), and the two files. GitHub accepts attachments up to 25 MB; for anything bigger, put a download link in the issue (any file sharing service).

A capture without any heading or position is still useful for checking the spoke stream, so send it anyway and say so.

## Code

Read [SPEC.md](SPEC.md) and [ARCHITECTURE.md](ARCHITECTURE.md) first. The work is split into plans in [docs/plans/](docs/plans/README.md), and [IMPLEMENTATION_CHECKLIST.md](IMPLEMENTATION_CHECKLIST.md) describes the working routine.

```sh
npm install
npm run typecheck
npm test
npm run build
```

- Pull requests run Signal K's shared plugin CI (Node 22, 24 and 26 on Linux x64 and arm64), and it must pass before merging.
- Add or update tests with the change. Tests use synthetic spokes and need no radar.
- No storm around? [docs/storm-simulator.md](docs/storm-simulator.md) plays a recorded one through the plugin and Storm Intelligence.
- Add a line under `[Unreleased]` in [CHANGELOG.md](CHANGELOG.md) for anything a user would notice.
- Bigger changes: open an issue first, so we can agree on the approach before you spend time on it.

By contributing you agree that your contribution is licensed under the Apache License 2.0, like the rest of the project.
