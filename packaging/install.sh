#!/bin/sh
# Nyx agent installer. Served by nyx-monitor at /install.sh; the "Add host" dialog
# in the UI generates the full command line.
#
#   curl -fsSL https://monitor/install.sh | sudo sh -s -- \
#     --url https://monitor --token TOKEN --key KEY --kind vm|lxc|physical|proxmox|vps [--ct-autoinstall] [--dns 1.1.1.1,1.0.0.1] [--relay-key HEX] [--dir /mnt/POOL/nyx-agent]
#
# On TrueNAS SCALE the system is read-only and replaced by each upgrade: the agent lives on a
# data pool (--dir, or .nyx-agent on the first pool), and a Post Init script of TrueNAS puts
# its service back after each upgrade.
set -eu

URL="" TOKEN="" KEY="" KIND="" CT="" BIN="" DNS="" RELAY="" DIR=""
while [ $# -gt 0 ]; do
  case "$1" in
    --url) URL="$2"; shift 2 ;;
    --token) TOKEN="$2"; shift 2 ;;
    --key) KEY="$2"; shift 2 ;;
    --kind) KIND="$2"; shift 2 ;;
    --binary) BIN="$2"; shift 2 ;; # already downloaded (a container without curl)
    --ct-autoinstall) CT="--ct-autoinstall"; shift ;;
    --dns) DNS="$2"; shift 2 ;; # resolve the monitor through these servers, not the system's
    --relay-key) RELAY="$2"; shift 2 ;; # the monitor sits behind the Cloudflare relay
    --dir) DIR="$2"; shift 2 ;; # TrueNAS: where on a data pool the agent lives
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
[ -n "$URL" ] && [ -n "$TOKEN" ] && [ -n "$KEY" ] && [ -n "$KIND" ] || {
  echo "--url, --token, --key and --kind are required" >&2; exit 2; }
[ "$(id -u)" -eq 0 ] || { echo "run as root" >&2; exit 1; }

case "$(uname -m)" in
  x86_64 | amd64) ARCH=x86_64 ;;
  aarch64 | arm64) ARCH=aarch64 ;;
  *) echo "unsupported architecture $(uname -m)" >&2; exit 1 ;;
esac

TRUENAS=""
[ -x /usr/bin/midclt ] && [ -f /etc/version ] && TRUENAS=1

# SMART is mandatory on bare metal, so a missing smartmontools is fixed here. TrueNAS has it.
# A host added as a VM may be bare metal: the agent corrects that, so its disks are watched too.
SMART_KIND="$KIND"
[ "$KIND" = vm ] && [ "$(systemd-detect-virt 2>/dev/null)" = none ] && SMART_KIND=physical
case "$SMART_KIND" in
  physical | proxmox)
    if ! command -v smartctl >/dev/null 2>&1; then
      if command -v apt-get >/dev/null 2>&1; then
        apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends smartmontools
      elif command -v dnf >/dev/null 2>&1; then
        dnf -y -q install smartmontools
      else
        echo "install smartmontools by hand: SMART monitoring needs it" >&2
      fi
    fi ;;
esac

if [ -n "$TRUENAS" ]; then
  if [ -z "$DIR" ]; then
    POOL="$(zpool list -H -o name | grep -vx boot-pool | head -n 1)"
    [ -n "$POOL" ] || { echo "no data pool: create one, or pass --dir /mnt/POOL/nyx-agent" >&2; exit 1; }
    DIR="/mnt/$POOL/.nyx-agent"
  fi
  case "$DIR" in /mnt/?*) ;; *) echo "--dir must be on a data pool, under /mnt" >&2; exit 2 ;; esac
  mkdir -p "$DIR"
  BIN_PATH="$DIR/nyx-agent" CONFIG="$DIR/agent.conf"
else
  BIN_PATH=/usr/local/bin/nyx-agent CONFIG=""
fi

TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
if [ -n "$BIN" ]; then cp "$BIN" "$TMP"; else curl -fsSL "$URL/agent/v1/binary/nyx-agent-linux-$ARCH" -o "$TMP"; fi
install -m 0755 "$TMP" "$BIN_PATH"

"$BIN_PATH" configure --url "$URL" --token "$TOKEN" --key "$KEY" --kind "$KIND" $CT ${DNS:+--dns "$DNS"} ${RELAY:+--relay-key "$RELAY"} ${CONFIG:+--config "$CONFIG"}

if [ -n "$TRUENAS" ]; then
  # Run at each boot by TrueNAS: an upgrade brings a new system without the service.
  cat > "$DIR/start.sh" <<START
#!/bin/sh
mkdir -p /etc/nyx
ln -sf "$CONFIG" /etc/nyx/agent.conf
cat > /etc/systemd/system/nyx-agent.service <<'UNIT'
[Unit]
Description=Nyx host agent
After=network-online.target middlewared.service
Wants=network-online.target

[Service]
ExecStart=$BIN_PATH run --config $CONFIG
Restart=always
RestartSec=10
RuntimeDirectory=nyx-agent
Nice=10
IOSchedulingClass=idle
CPUWeight=20
KillMode=process

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable nyx-agent
systemctl restart nyx-agent
START
  chmod 0755 "$DIR/start.sh"
  if [ "$(midclt call initshutdownscript.query '[["comment", "=", "Nyx agent"]]')" = "[]" ]; then
    midclt call initshutdownscript.create "{\"type\": \"SCRIPT\", \"script\": \"$DIR/start.sh\", \"when\": \"POSTINIT\", \"enabled\": true, \"comment\": \"Nyx agent\"}" >/dev/null
  fi
  "$DIR/start.sh"
  echo "nyx-agent installed on TrueNAS in $DIR ($KIND), reporting to $URL"
  exit 0
fi

cat > /etc/systemd/system/nyx-agent.service <<'UNIT'
[Unit]
Description=Nyx host agent
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=/usr/local/bin/nyx-agent run
Restart=always
RestartSec=10
RuntimeDirectory=nyx-agent
# Yield to real work on the host.
Nice=10
IOSchedulingClass=idle
CPUWeight=20
# A system upgrade started by the agent must survive the agent restarting.
KillMode=process

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable --now nyx-agent
systemctl restart nyx-agent
echo "nyx-agent installed ($KIND), reporting to $URL"
