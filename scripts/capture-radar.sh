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
#   --upload FILE   only share a bundle made earlier: upload it and open the issue, for
#                   when filebin.net was busy or the connection was down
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
UPLOAD_ONLY=""

die() { echo "[ERR] $*" >&2; exit 1; }
info() { echo "[i] $*"; }
ok() { echo "[OK] $*"; }
warn() { echo "[WARN] $*" >&2; }

# ---- sharing: filebin.net upload and a pre-filled GitHub issue ----
FILEBIN="${FILEBIN_URL:-https://filebin.net}"
ISSUE_BASE="https://github.com/$REPO/issues/new"

# Uploads $1 to filebin. Prints the link on stdout and returns 0, or explains on stderr and
# returns 1. filebin is a free service and is sometimes overloaded or down, so: a quick check
# first, short connect timeouts, and an abort when the upload crawls, instead of hanging.
upload_once() {
    local file="$1" name code bin
    name=$(basename "$file")
    code=$(curl -sS -o /dev/null -m 20 --connect-timeout 10 -w '%{http_code}' "$FILEBIN/" 2>/dev/null) || code=000
    if [[ ! "$code" =~ ^[23] ]]; then
        if [[ "$code" == 000 ]]; then warn "filebin.net cannot be reached (no connection or timed out)"
        else warn "filebin.net answers with HTTP $code; it is probably overloaded or down"; fi
        return 1
    fi
    bin="mayara-capture-$(date -u +%Y%m%d-%H%M%S)-$RANDOM$RANDOM"
    info "uploading $name; Ctrl-C cancels the upload, not the script" >&2
    local interrupted=0
    trap 'interrupted=1' INT
    # abort if slower than 10 kB/s for 2 minutes; at most 2 hours in all
    # no "Expect: 100-continue": some proxies stall on it
    local curl_rc=0
    code=$(curl -S --progress-bar --connect-timeout 20 --speed-limit 10240 --speed-time 120 -m 7200 \
        -H "Content-Type: application/gzip" -H "Expect:" --data-binary "@$file" \
        -o "$work_share/upload-response.txt" -w '%{http_code}' "$FILEBIN/$bin/$name") || curl_rc=$?
    # a curl error means the upload did not complete, whatever status line came before it
    if [[ $curl_rc -ne 0 ]]; then code=000; fi
    trap - INT
    if [[ $interrupted -eq 1 ]]; then warn "upload cancelled"; return 1; fi
    case "$code" in
        200|201) echo "$FILEBIN/$bin/$name"; return 0 ;;
        000) warn "the upload broke off (connection lost, timed out, or too slow)" ;;
        413) warn "filebin.net refuses a file this large (HTTP 413)" ; return 2 ;;
        429) warn "filebin.net is rate limiting uploads (HTTP 429); try again later" ;;
        5*) warn "filebin.net failed with HTTP $code; it is probably overloaded" ;;
        *) warn "filebin.net answered HTTP $code: $(head -c 200 "$work_share/upload-response.txt" 2>/dev/null)" ;;
    esac
    return 1
}

# Offers the upload (with retries) and the issue for bundle $1.
share_bundle() {
    local tarball="$1" mb summary link="" ans tries=0 rc
    mb=$(du -m "$tarball" | cut -f1)
    summary=$(tar -xzOf "$tarball" --wildcards '*/info.txt' 2>/dev/null | sed '/^--- /,$d') || summary=""
    work_share=$(mktemp -d)

    if [[ ! -t 0 ]]; then
        echo
        echo "No terminal, so no questions. Attach or link $tarball in a new issue:"
        echo "    $ISSUE_BASE"
        echo "To upload it later: bash $0 --upload $tarball"
        rm -rf "$work_share"
        return 0
    fi

    if [[ $OFFER_UPLOAD -eq 1 ]]; then
        echo
        echo "Upload the bundle to filebin.net so it can be linked from the issue?"
        echo "  - filebin.net is PUBLIC: anyone with the link can download it, including the"
        echo "    boat's track for the time of the recording."
        echo "  - filebin deletes files after about 6 days."
        echo "  - It sends $mb MB. On a metered connection (LTE, satellite) that costs data,"
        echo "    and a broken upload starts again from the beginning."
        read -r -p "Upload now? [Y/n] " ans || ans=""
        if [[ "${ans:-Y}" =~ ^[Yy]$ ]]; then
            # Ctrl-C during the upload only cancels the upload (see upload_once)
            trap ':' INT
            while :; do
                tries=$((tries + 1))
                rc=0
                link=$(upload_once "$tarball") || rc=$?
                if [[ $rc -eq 0 ]]; then ok "uploaded: $link"; break; fi
                link=""
                if [[ $rc -eq 2 || $tries -ge 3 ]]; then break; fi
                read -r -p "Try the upload again? [y/N] " ans || ans=""
                [[ "$ans" =~ ^[Yy]$ ]] || break
            done
            trap - INT
            if [[ -z "$link" ]]; then
                echo
                echo "The bundle is not uploaded, and is still here: $tarball"
                echo "  - try again later, without recording again:  bash $0 --upload $tarball"
                echo "  - or share it with any other file sharing service and put the link in the issue"
                if [[ $mb -lt 25 ]]; then
                    echo "  - or attach it to the issue directly; it is under GitHub's 25 MB limit"
                fi
            fi
        fi
    fi
    rm -rf "$work_share"

    echo
    read -r -p "Open a GitHub issue for the capture? [Y/n] " ans || ans=""
    if [[ ! "${ans:-Y}" =~ ^[Yy]$ ]]; then
        echo "When you are ready: $ISSUE_BASE"
        return 0
    fi

    local file_line body url
    if [[ -n "$link" ]]; then
        file_line="**Capture:** $link (filebin, deleted after about 6 days)"
    else
        file_line="**Capture:** $(basename "$tarball") ($mb MB), please link it here (GitHub attachments are limited to 25 MB)"
    fi
    body="$file_line

\`\`\`
$summary
\`\`\`

**Radar settings** (range, mode, gain; for a dual-range HALO what each range was doing; Doppler on or off):

**Weather** (showers, squalls, thunderstorms; roughly where, bearing and distance):

**Anything changed during the recording** (and roughly when):

**May we publish the capture** (for example as test data under Apache-2.0), or only use it privately for testing?
"
    url=$(node -e 'const [b, t, s] = process.argv.slice(1); console.log(`${b}?title=${encodeURIComponent(t)}&body=${encodeURIComponent(s)}`)' \
        "$ISSUE_BASE" "Radar capture: $(basename "$tarball" .tar.gz)" "$body")
    echo
    echo "Open this page, fill in the rest and submit it:"
    echo "    $url"
    if [[ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]] && command -v xdg-open >/dev/null; then
        xdg-open "$url" >/dev/null 2>&1 &
    fi
}


while [[ $# -gt 0 ]]; do
    case "$1" in
        --minutes) MINUTES="${2:?--minutes needs a number}"; shift 2 ;;
        --mayara) MAYARA="${2:?--mayara needs a URL}"; shift 2 ;;
        --signalk) SIGNALK="${2:?--signalk needs a URL}"; shift 2 ;;
        --iface) IFACE="${2:?--iface needs a name}"; shift 2 ;;
        --to) TO="${2:?--to needs a directory}"; shift 2 ;;
        --no-upload) OFFER_UPLOAD=0; shift ;;
        --upload) UPLOAD_ONLY="${2:?--upload needs a bundle file}"; shift 2 ;;
        -h|--help) sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) die "unknown argument: $1 (see --help)" ;;
    esac
done
[[ "$MINUTES" =~ ^[0-9]+$ && "$MINUTES" -ge 1 ]] || die "--minutes must be a whole number of 1 or more"
MAYARA="${MAYARA%/}"
SIGNALK="${SIGNALK%/}"

if [[ -n "$UPLOAD_ONLY" ]]; then
    command -v curl >/dev/null || die "curl is not installed: sudo apt install curl"
    command -v node >/dev/null || die "node is not installed: sudo apt install nodejs"
    [[ -f "$UPLOAD_ONLY" ]] || die "no such file: $UPLOAD_ONLY"
    tar -tzf "$UPLOAD_ONLY" >/dev/null 2>&1 || die "$UPLOAD_ONLY is not a .tar.gz bundle"
    OFFER_UPLOAD=1
    share_bundle "$UPLOAD_ONLY"
    exit 0
fi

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
node "$recorder" --url "$SIGNALK" --out "$bundle/nav.ndjson" --hz 10 < /dev/null > "$work/nav.log" 2>&1 &
nav_pid=$!
sleep 1
# Background jobs of a script ignore Ctrl-C, so both are stopped with SIGTERM below. tcpdump
# runs under sudo; it writes its own pid so it can be signalled directly, not through sudo.
sudo -n sh -c 'echo $ > "$1"; shift; exec tcpdump "$@"' sh "$work/tcpdump.pid" \
    -Z root -i "$IFACE" -nn -s 0 -w "$bundle/radar.pcap" "$filter" < /dev/null > /dev/null 2> "$work/tcpdump.log" &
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
# waits up to $2 seconds for background job $1 to end; true if it did
wait_for() {
    local i
    for ((i = 0; i < $2 * 5; i++)); do
        kill -0 "$1" 2>/dev/null || { wait "$1" 2>/dev/null || true; return 0; }
        sleep 0.2
    done
    return 1
}
info "stopping"
tcpdump_pid=$(cat "$work/tcpdump.pid" 2>/dev/null || true)
if [[ -n "$tcpdump_pid" ]]; then sudo -n kill -TERM "$tcpdump_pid" 2>/dev/null || true; fi
if ! wait_for "$dump_pid" 10; then
    warn "tcpdump did not stop, killing it"
    if [[ -n "$tcpdump_pid" ]]; then sudo -n kill -KILL "$tcpdump_pid" 2>/dev/null || true; fi
    sudo -n kill -KILL "$dump_pid" 2>/dev/null || true
    wait_for "$dump_pid" 5 || warn "tcpdump still running (pid ${tcpdump_pid:-?})"
fi
sleep 1
kill -TERM "$nav_pid" 2>/dev/null || true
if ! wait_for "$nav_pid" 10; then
    warn "the navigation recorder did not stop, killing it"
    kill -KILL "$nav_pid" 2>/dev/null || true
fi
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

share_bundle "$tarball"
