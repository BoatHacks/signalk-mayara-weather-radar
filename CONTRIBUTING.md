# Contributing

Thanks for helping. The most useful contribution right now is **radar captures**: recordings of a real radar on a real boat, especially with rain or showers on the screen. The plugin is developed against a handful of short public captures, and none of them has weather in it.

Code contributions are welcome too, see [Code](#code) below.

## Radar captures

A capture is a pcap file of the radar's network traffic. `mayara-server` can replay it (`mayara-server --pcap FILE`), so the plugin sees the same spokes it would see on your boat. That is how this project tests against real data without a radar on the desk.

### What is most useful

In order of value:

1. **Weather:** rain showers, squall lines or thunderstorm cells within radar range, with the radar transmitting for at least 5 minutes, so cells can be seen moving.
2. **A clear day** in the same place: the clutter and land baseline to compare against.
3. **Dual range on a HALO:** range B in Weather mode while range A runs your normal navigation picture.
4. Any radar Mayara supports that is not a Navico HALO24, even without weather.

The capture needs the boat's **heading and position** for the same time span, or the plugin cannot place the echoes on a map. See [Heading and position](#heading-and-position).

### The easy way: capture-radar.sh

On the machine `mayara-server` runs on (usually the Signal K Raspberry Pi), with Mayara showing your radar:

```sh
curl -fsSLO https://raw.githubusercontent.com/BoatHacks/signalk-mayara-weather-radar/main/scripts/capture-radar.sh
bash capture-radar.sh
```

It does everything below in one go:

1. asks Mayara for the radar, its address and its settings, and finds the network interface that leads to it;
2. records the radar traffic with tcpdump (it asks for your sudo password for that) and, at the same time, heading and position from Signal K;
3. stops after 10 minutes, or earlier with Ctrl-C, and packs everything into `mayara-capture-<time>.tar.gz` in the current directory;
4. offers to upload the bundle to filebin.net, and to open a GitHub issue with the link and a short questionnaire filled in.

It needs `tcpdump` (`sudo apt install tcpdump`), `curl` and Node 18 or newer. Options:

| Option | Default | |
|---|---|---|
| `--minutes N` | 10 | Stop after N minutes |
| `--mayara URL` | `http://localhost:6502` | Your mayara-server |
| `--signalk URL` | `http://localhost:3000` | Your Signal K server |
| `--iface NAME` | the route to the radar | Interface facing the radar |
| `--to DIR` | current directory | Where the bundle goes; needs room for the capture twice over |
| `--no-upload` | | Do not offer the filebin.net upload |

**About the upload:** filebin.net is public, so anyone with the link can download the bundle, including your boat's track for the time of the recording. Files there are deleted after about 6 days. The bundle is large (tens to hundreds of MB), which matters on LTE or satellite. Answer "n" to keep it to yourself and share it some other way.

If Signal K only lets logged-in users read data, see [Heading and position](#heading-and-position).

The rest of this section is the same thing by hand, for other systems or if the script does not fit your setup.

### Before you start

- `mayara-server` should be running and showing your radar. Capture on the machine it runs on (usually the Signal K Raspberry Pi), on the network interface that faces the radar. Because Mayara has joined the radar's multicast groups, the switch delivers the spokes to that machine even if IGMP snooping is on.
- Find the interface name and the radar's IP address:

  ```sh
  ip -br addr
  curl -s http://localhost:6502/signalk/v2/api/vessels/self/radars | grep -o '"radarIpAddress":"[^"]*"'
  ```

  Adjust the port if your Mayara does not listen on 6502.

### The command

On Linux (Raspberry Pi OS, Debian, Ubuntu), with `tcpdump` installed (`sudo apt install tcpdump`):

```sh
sudo tcpdump -i eth0 -nn -s 0 -w "radar-$(date -u +%Y%m%dT%H%M%SZ).pcap" \
  'multicast or udp port 10110 or host 192.168.1.50'
```

Replace `eth0` with your interface and `192.168.1.50` with your radar's address. Stop the capture with Ctrl-C.

What the parts do:

| Part | Why |
|---|---|
| `-s 0` | Keeps whole packets. Spoke packets are large and are useless when cut short. |
| `-w ...pcap` | Writes classic pcap, which Mayara and the replay script read. Do not convert it to pcapng. |
| `multicast` | Navico radars send spokes, status reports and heading on multicast groups (`236.6.7.x`, `239.238.55.73`). Other brands use multicast too. |
| `udp port 10110` | NMEA 0183 over UDP, if your network has it: the heading and position. |
| `host <radar ip>` | The radar's unicast traffic, for brands and models that use it. |

**Please do not drop the filter.** Without it, the capture also records everything else on the Signal K host, including web traffic to the Signal K admin pages, which can carry login tokens.

On Windows or macOS with Wireshark installed, `dumpcap` does the same. `-P` makes it write pcap instead of pcapng:

```sh
dumpcap -i <interface> -P -f "multicast or udp port 10110 or host 192.168.1.50" -w radar.pcap
```

### During the capture

- Start with the radar transmitting, or better, start the capture first and then switch the radar from standby to transmit, so the start-up is recorded.
- Leave it transmitting for at least 5 minutes on one range. Weather moves slowly; a short capture shows a picture, not a track.
- Changing range or gain once or twice is fine. Write down roughly when you did it.
- Sizes: a transmitting HALO sends roughly 1 to 2 MB of spokes per second and range, so 5 minutes is several hundred MB before compression. Keep an eye on free disk space on the Pi.

### Heading and position

Mayara's replay does not carry the boat's navigation data, so it has to be recorded next to the capture. Run the recorder in a second terminal on the **same machine** as tcpdump, started just before it and stopped just after it. Both files use that machine's clock, which is how the replay lines them up.

The recorder is a single file with no dependencies (Node 18 or newer, which every Signal K server has):

```sh
curl -fsSLO https://raw.githubusercontent.com/BoatHacks/signalk-mayara-weather-radar/main/scripts/record-navigation.mjs
node record-navigation.mjs
```

It reads heading and position from Signal K on `http://localhost:3000` ten times a second and writes them to `nav-<time>.ndjson` until you press Ctrl-C. Options:

| Option | Default | |
|---|---|---|
| `--url` | `http://localhost:3000` | Your Signal K server |
| `--out` | `nav-<UTC time>.ndjson` | Output file; an existing file is never overwritten |
| `--seconds` | until Ctrl-C | Stop by itself after this many seconds |
| `--hz` | 10 | Reads a second, 1 to 20 |

Every 10 seconds it prints how many headings and positions it has, and where the heading comes from: `headingTrue`, or `headingMagnetic` plus `magneticVariation` if there is no true heading. If it reports errors with "wants a login", your Signal K server only lets logged-in users read data. Either turn on "Allow Readonly Access" in the Signal K admin under Security for the time of the recording, or pass a token you already have (for example a device token) in the environment, not on the command line:

```sh
SIGNALK_TOKEN=... node record-navigation.mjs
```

Send the `.ndjson` file together with the capture.

If your network already broadcasts NMEA 0183 heading (`HDT`) and position (`GLL`) on UDP port 10110, the tcpdump filter above records those too, and the replay can use them directly. Running the recorder as well does no harm. To check:

```sh
tcpdump -nn -A -r radar-*.pcap 'udp port 10110' | grep -E 'HDT|GLL' | head
```

A capture without any navigation data is still useful for checking the spoke stream, so send it anyway and say so.

### Privacy

A capture and its navigation recording contain your boat's position for the whole time, plus MAC addresses, and anything else multicast on your network (for example device names announced over mDNS). Only send what you are happy to share. If you want the position hidden, say so: we can use a capture privately for testing without ever publishing it.

### Sending it

`capture-radar.sh` does this for you. By hand:

1. Compress the capture afterwards, not during it: `gzip radar-*.pcap`. The navigation file is small; compress it too if you like.
2. Open an issue in this repository titled "Radar capture: ..." with:
   - radar model and firmware, and the display or MFD if any;
   - range, mode (Harbour, Offshore, Weather and so on) and gain settings;
   - for a dual-range HALO: what each range was doing;
   - Doppler on or off;
   - the weather, and where the cells were (bearing and distance) if you noticed;
   - whether heading and position are in a navigation recording, in the capture as NMEA, or missing;
   - **whether we may publish the file** (for example as test data under this repository's Apache-2.0 licence) or only use it privately.
3. GitHub accepts attachments up to 25 MB. For anything bigger, put a download link in the issue instead (any file sharing service).

Captures are not committed to this repository by default; see [SPEC.md](SPEC.md) section 13.7 for how they are used in tests.

More on capturing radar traffic in general, including other ways to reach the radar network, is in Mayara's guide: [docs/capturing-traffic.md](https://github.com/MarineYachtRadar/mayara-server/blob/main/docs/capturing-traffic.md).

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
- Add a line under `[Unreleased]` in [CHANGELOG.md](CHANGELOG.md) for anything a user would notice.
- Bigger changes: open an issue first, so we can agree on the approach before you spend time on it.

By contributing you agree that your contribution is licensed under the Apache License 2.0, like the rest of the project.
