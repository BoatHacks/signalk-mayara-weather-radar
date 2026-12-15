#!/usr/bin/env bash
# Records a radar capture for signalk-mayara-weather-radar in one go: the radar's network
# traffic (tcpdump), the boat's heading and position from Signal K (record-navigation.mjs)
# and Mayara's view of the radar, packed into one .tar.gz. Afterwards it offers to upload
# the bundle to filebin.net and to open a GitHub issue with the link filled in.
# See CONTRIBUTING.md, "Radar captures".
#
# Run it on the machine mayara-server runs on (usually the Signal K Raspberry Pi):
#
#   curl -fsSLO https://raw.githubusercontent.com/BoatHacks/signalk-mayara-weather-radar/main/scripts/capture-radar.sh
#   bash capture-radar.sh
#
# Options:
#   --minutes N     stop after N minutes (default 10); Ctrl-C stops earlier
#   --mayara URL    mayara-server (default http://localhost:6502)
#   --signalk URL   Signal K server (default http://localhost:3000)
#   --iface NAME    network interface facing the radar (default: the route to the radar)
#   --to DIR        where to put the bundle (default: current directory)
#   --no-upload     do not offer the filebin.net upload
#
# Needs: bash, tcpdump, node 18 or newer, curl, sudo (for tcpdump). Linux only.
# If Signal K only lets logged-in users read data, set SIGNALK_TOKEN in the environment.

set -euo pipefail

REPO="BoatHacks/signalk-mayara-weather-radar"
RAW="https://raw.githubusercontent.com/$REPO/main/scripts"
MINUTES=10
MAYARA="http://localhost:6502"
SIGNALK="http://localhost:3000"
IFACE=""
TO="$PWD"
OFFER_UPLOAD=1

die() { echo "[ERR] $*" >&2; exit 1; }
info() { echo "[i] $*"; }
ok() { echo "[OK] $*"; }
warn() { echo "[WARN] $*" >&2; }

while [[ $# -gt 0 ]]; do
    case "$1" in
        --minutes) MINUTES="${2:?--minutes needs a number}"; shift 2 ;;
        --mayara) MAYARA="${2:?--mayara needs a URL}"; shift 2 ;;
        --signalk) SIGNALK="${2:?--signalk needs a URL}"; shift 2 ;;
        --iface) IFACE="${2:?--iface needs a name}"; shift 2 ;;
        --to) TO="${2:?--to needs a directory}"; shift 2 ;;
        --no-upload) OFFER_UPLOAD=0; shift ;;
        -h|--help) sed -n '2,23p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) die "unknown argument: $1 (see --help)" ;;
    esac
done
[[ "$MINUTES" =~ ^[0-9]+$ && "$MINUTES" -ge 1 ]] || die "--minutes must be a whole number of 1 or more"
MAYARA="${MAYARA%/}"
SIGNALK="${SIGNALK%/}"

# ---- checks ----
[[ "$(uname -s)" == Linux ]] || die "this script runs on Linux; see CONTRIBUTING.md for Windows and macOS"
command -v tcpdump >/dev/null || die "tcpdump is not installed: sudo apt install tcpdump"
command -v curl >/dev/null || die "curl is not installed: sudo apt install curl"
command -v node >/dev/null || die "node is not installed (needed to record heading and position): sudo apt install nodejs"
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 18 ? 0 : 1)' \
    || die "node $(node --version) is too old, 18 or newer is needed"
mkdir -p -- "$TO" && [[ -w "$TO" ]] || die "cannot write to $TO"

# ---- the radar, as Mayara sees it ----
stamp=$(date -u +%Y%m%dT%H%M%SZ)
# next to the bundle, not in /tmp: /tmp is often in RAM on a Pi, and captures are big
work=$(mktemp -d "$TO/.mayara-capture.XXXXXX")
bundle_name="mayara-capture-$stamp"
bundle="$work/$bundle_name"
mkdir -p "$bundle"
cleanup() { rm -rf "$work"; }
trap cleanup EXIT

info "asking mayara-server at $MAYARA for the radar"
curl -fsS -m 10 "$MAYARA/signalk/v2/api/vessels/self/radars" -o "$bundle/mayara-radars.json" \
    || die "mayara-server does not answer at $MAYARA; is it running? (use --mayara URL)"

# one line per radar: id <tab> address <tab> brand model
radars=$(node -e '
const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).radars ?? {}
for (const [id, x] of Object.entries(r)) console.log([id, x.radarIpAddress ?? "", `${x.brand ?? ""} ${x.model ?? ""}`.trim()].join("\t"))
' "$bundle/mayara-radars.json") || die "cannot read Mayara's radar list"
[[ -n "$radars" ]] || die "mayara-server shows no radar; wait until it has found the radar and try again"
echo "$radars" | while IFS=$'\t' read -r id addr model; do echo "    $id  ${addr:-no address}  $model"; done

for id in $(cut -f1 <<<"$radars"); do
    enc=$(node -e 'console.log(encodeURIComponent(process.argv[1]))' "$id")
    curl -fsS -m 10 "$MAYARA/signalk/v2/api/vessels/self/radars/$enc" -o "$bundle/mayara-radar-$id.json" || true
    curl -fsS -m 10 "$MAYARA/signalk/v2/api/vessels/self/radars/$enc/controls" -o "$bundle/mayara-controls-$id-start.json" || true
done

addrs=$(cut -f2 <<<"$radars" | grep -v '^$' | sort -u || true)
if [[ -z "$IFACE" ]]; then
    first_addr=$(head -n1 <<<"$addrs")
    [[ -n "$first_addr" ]] || die "Mayara shows no radar address; give the interface with --iface"
    IFACE=$(ip -o route get "$first_addr" 2>/dev/null | sed -n 's/.* dev \([^ ]*\).*/\1/p' | head -n1)
    [[ -n "$IFACE" ]] || die "cannot find the interface towards $first_addr; give it with --iface"
fi
ip link show "$IFACE" >/dev/null 2>&1 || die "no network interface called $IFACE"

filter="multicast or udp port 10110"
for a in $addrs; do filter+=" or host $a"; done
info "interface $IFACE, filter: $filter"

# ---- disk space: a transmitting HALO sends about 1 to 2 MB a second per range ----
need_mb=$((MINUTES * 60 * 2 * 2))
free_mb=$(df -Pm -- "$work" | awk 'NR==2 {print $4}')
if [[ -n "$free_mb" && "$free_mb" -lt "$need_mb" ]]; then
    warn "only $free_mb MB free in $TO; $MINUTES minutes can need up to about $need_mb MB"
    warn "use fewer --minutes, or --to a disk with more room"
    [[ -t 0 ]] || exit 1
    read -r -p "Go on anyway? [y/N] " ans || ans=""
    [[ "$ans" =~ ^[Yy]$ ]] || exit 1
fi

# ---- the navigation recorder ----
here=$(cd "$(dirname "$0")" && pwd)
if [[ -f "$here/record-navigation.mjs" ]]; then
    recorder="$here/record-navigation.mjs"
else
    recorder="$work/record-navigation.mjs"
    info "downloading record-navigation.mjs"
    curl -fsSL -m 30 "$RAW/record-navigation.mjs" -o "$recorder" || die "cannot download $RAW/record-navigation.mjs"
fi

# ---- record ----
info "tcpdump needs root; sudo may ask for your password now"
sudo -v || die "sudo failed"

echo
echo "Recording for $MINUTES minutes. Press Ctrl-C to stop earlier."
echo "Best: start with the radar in standby and switch it to transmit after a few seconds."
echo

stopping=0
on_int() { stopping=1; }
trap on_int INT TERM

# the recorder first, so heading and position are there from the first radar packet
node "$recorder" --url "$SIGNALK" --out "$bundle/nav.ndjson" --hz 10 > "$work/nav.log" 2>&1 &
nav_pid=$!
sleep 1
# Background jobs of a script ignore Ctrl-C, so both are stopped with SIGTERM below. tcpdump
# runs under sudo; it writes its own pid so it can be signalled directly, not through sudo.
sudo -n sh -c 'echo $ > "$1"; shift; exec tcpdump "$@"' sh "$work/tcpdump.pid" \
    -Z root -i "$IFACE" -nn -s 0 -w "$bundle/radar.pcap" "$filter" < /dev/null 2> "$work/tcpdump.log" &
dump_pid=$!

started=$(date +%s)
end=$((started + MINUTES * 60))
while [[ $stopping -eq 0 && $(date +%s) -lt $end ]]; do
    if ! kill -0 "$dump_pid" 2>/dev/null; then
        warn "tcpdump stopped by itself:"; cat "$work/tcpdump.log" >&2; break
    fi
    sleep 5
    elapsed=$(( $(date +%s) - started ))
    size=$(du -m "$bundle/radar.pcap" 2>/dev/null | cut -f1 || echo 0)
    printf '\r    %d:%02d recorded, capture %s MB   ' $((elapsed / 60)) $((elapsed % 60)) "${size:-0}"
done
echo
trap - INT TERM

# tcpdump first, then the recorder, so the navigation covers the whole capture
if [[ -s "$work/tcpdump.pid" ]]; then sudo -n kill -TERM "$(cat "$work/tcpdump.pid")" 2>/dev/null || true; fi
wait "$dump_pid" 2>/dev/null || true
sleep 1
kill -TERM "$nav_pid" 2>/dev/null || true
wait "$nav_pid" 2>/dev/null || true
duration=$(( $(date +%s) - started ))
sudo chown "$(id -u):$(id -g)" "$bundle/radar.pcap" 2>/dev/null || true

[[ -s "$bundle/radar.pcap" ]] || die "the capture is empty; see the tcpdump output above"

# Mayara's controls after the capture too, so changes during it show
for id in $(cut -f1 <<<"$radars"); do
    enc=$(node -e 'console.log(encodeURIComponent(process.argv[1]))' "$id")
    curl -fsS -m 10 "$MAYARA/signalk/v2/api/vessels/self/radars/$enc/controls" -o "$bundle/mayara-controls-$id-end.json" || true
done

# ---- what was recorded ----
packets=$({ tcpdump -r "$bundle/radar.pcap" -nn 2>/dev/null || true; } | wc -l)
nmea=$({ tcpdump -r "$bundle/radar.pcap" -nn 'udp port 10110' 2>/dev/null || true; } | wc -l)
headings=0
positions=0
if [[ -f "$bundle/nav.ndjson" ]]; then
    headings=$(grep -c '"heading"' "$bundle/nav.ndjson" || true)
    positions=$(grep -c '"lat"' "$bundle/nav.ndjson" || true)
fi
heading_src=$(grep -o '"src":"[^"]*"' "$bundle/nav.ndjson" 2>/dev/null | tail -n1 | cut -d'"' -f4 || true)

{
    echo "capture-radar.sh bundle"
    echo "recorded:      $stamp, $duration s"
    echo "host:          $(uname -m), $(uname -r)"
    echo "interface:     $IFACE"
    echo "filter:        $filter"
    echo "mayara:        $MAYARA"
    echo "signalk:       $SIGNALK"
    echo "packets:       $packets ($nmea NMEA 0183 on UDP 10110)"
    echo "navigation:    $headings headings (${heading_src:-none}), $positions positions"
    echo "radars:"
    echo "$radars" | sed 's/^/  /'
    echo
    echo "--- tcpdump"
    cat "$work/tcpdump.log"
    echo
    echo "--- navigation recorder"
    cat "$work/nav.log"
} > "$bundle/info.txt"

info "compressing"
tarball="$TO/$bundle_name.tar.gz"
tar -C "$work" -czf "$tarball" "$bundle_name"
mb=$(du -m "$tarball" | cut -f1)

echo
ok "bundle ready: $tarball ($mb MB)"
echo "    $packets packets in $duration s; $headings headings and $positions positions from Signal K"
if [[ $headings -eq 0 || $positions -eq 0 ]]; then
    warn "no heading or no position from Signal K; see the recorder output in info.txt"
    if [[ $nmea -gt 0 ]]; then
        echo "    The capture does hold NMEA 0183 on UDP 10110, which may be enough."
    fi
    if grep -q 'wants a login' "$work/nav.log"; then
        echo "    Signal K wants a login: set SIGNALK_TOKEN, or allow read-only access under Security."
    fi
fi
echo
echo "The bundle holds the radar traffic, Mayara's radar settings, and the boat's heading"
echo "and position for the whole recording (also in any NMEA in the capture). It can also"
echo "hold MAC addresses and device names announced on the network. Nothing else from the"
echo "Signal K host is recorded."

# ---- upload and issue ----
issue_base="https://github.com/$REPO/issues/new"
if [[ ! -t 0 ]]; then
    echo
    echo "No terminal, so no questions. Attach or link $tarball in a new issue:"
    echo "    $issue_base"
    exit 0
fi

link=""
if [[ $OFFER_UPLOAD -eq 1 ]]; then
    echo
    echo "Upload the bundle to filebin.net so it can be linked from the issue?"
    echo "  - filebin.net is PUBLIC: anyone with the link can download it, including the"
    echo "    boat's track for the time of the recording."
    echo "  - filebin deletes files after about 6 days."
    echo "  - It sends $mb MB. On a metered connection (LTE, satellite) that costs data."
    read -r -p "Upload now? [Y/n] " ans || ans=""
    if [[ "${ans:-Y}" =~ ^[Yy]$ ]]; then
        bin="mayara-capture-$(date -u +%Y%m%d-%H%M%S)-$RANDOM$RANDOM"
        info "uploading, this can take a while"
        if curl -fS --progress-bar -m 3600 -H "Content-Type: application/gzip" \
            --data-binary "@$tarball" "https://filebin.net/$bin/$(basename "$tarball")" -o /dev/null; then
            link="https://filebin.net/$bin/$(basename "$tarball")"
            ok "uploaded: $link"
        else
            warn "upload failed; the bundle is still at $tarball"
            warn "share it some other way (any file sharing service) and put the link in the issue"
        fi
    fi
fi

echo
read -r -p "Open a GitHub issue for the capture? [Y/n] " ans || ans=""
if [[ ! "${ans:-Y}" =~ ^[Yy]$ ]]; then
    echo "When you are ready: $issue_base"
    exit 0
fi

if [[ -n "$link" ]]; then
    file_line="**Capture:** $link (filebin, deleted after about 6 days)"
else
    file_line="**Capture:** $(basename "$tarball"), please link it here (GitHub attachments are limited to 25 MB)"
fi
body="$file_line

Recorded $stamp, $duration s, $mb MB. $headings headings and $positions positions from Signal K, $nmea NMEA 0183 packets.
Radar as Mayara lists it:
\`\`\`
$radars
\`\`\`

**Radar settings** (range, mode, gain; for a dual-range HALO what each range was doing; Doppler on or off):

**Weather** (showers, squalls, thunderstorms; roughly where, bearing and distance):

**Anything changed during the recording** (and roughly when):

**May we publish the capture** (for example as test data under Apache-2.0), or only use it privately for testing?
"
url=$(node -e 'const [b, t, s] = process.argv.slice(1); console.log(`${b}?title=${encodeURIComponent(t)}&body=${encodeURIComponent(s)}`)' \
    "$issue_base" "Radar capture: $stamp" "$body")
echo
echo "Open this page, fill in the rest and submit it:"
echo "    $url"
if [[ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]] && command -v xdg-open >/dev/null; then
    xdg-open "$url" >/dev/null 2>&1 &
fi
