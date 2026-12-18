#!/bin/sh
# Installs the packages of this commit on a real Debian or Ubuntu with systemd, over those of
# the last release that had one package per server, then updates them, then removes them.
# Made for CI (the `install` job): it changes the machine it runs on. As root, after
# `make packages VERSION=9.9.9`.
set -eux

# `! command` never stops a script under `set -e`.
no() { ! "$@"; }
installed() { dpkg-query -W -f='${Status}' "$1" 2>/dev/null | grep -q 'ok installed'; }

V=9.9.9
OLD=1.4.2
SITE="$(mktemp -d)"
chmod 755 "$SITE"
mkdir "$SITE/v$V"
cp dist/packages/*_"$V"-1_*.deb "$SITE/v$V/"
(cd "$SITE/v$V" && sha256sum ./*.deb | sed "s|\./||" >SHA256SUMS)
openssl ecparam -name prime256v1 -genkey -noout -out "$SITE/key.pem"
openssl dgst -sha256 -sign "$SITE/key.pem" -out "$SITE/v$V/SHA256SUMS.sig" "$SITE/v$V/SHA256SUMS"
key="$(openssl pkey -in "$SITE/key.pem" -pubout -outform DER | base64 -w 0)"
python3 -m http.server 18999 --bind 127.0.0.1 --directory "$SITE" >/dev/null 2>&1 &
server=$!
trap 'kill $server; journalctl -u "nyx-*" --no-pager | tail -n 60' EXIT
# A copy of a script that takes this commit's packages instead of GitHub's.
local_copy() { sed -e "s|https://github.com/.*/releases/download|http://127.0.0.1:18999|" -e "s|^RELEASE_KEY=.*|RELEASE_KEY=\"$key\"|" -e "s/@VERSION@/$V/" "$1"; }

mkdir -p /etc/nyx
for s in monitor manager; do
  printf 'NYX_PB_EMAIL=admin@example.com\nNYX_PB_PASSWORD=install-test-1234\n' >"/etc/nyx/$s.env"
done
curl -fsSL "https://github.com/midnights-ra1n/nyx-stack/releases/download/v$OLD/install-server.sh" | sh -s -- monitor manager
i=0
until curl -fsS http://127.0.0.1:8081/api/health && curl -fsS http://127.0.0.1:8082/api/health; do
  i=$((i + 1)); [ "$i" -lt 60 ]; sleep 1
done
before="$(stat -c %i /var/lib/nyx/monitor/pb_data/data.db)"

# The move to the single package keeps the servers, their data and their settings.
local_copy packaging/install-server.sh >"$SITE/install.sh"
sh "$SITE/install.sh" monitor manager | tee "$SITE/out"
grep -E 'Monitor +http://[0-9.]+:8081' "$SITE/out"
for p in nyx-base nyx-monitor nyx-manager; do no installed "$p"; done
for s in nyx-monitor nyx-manager nyx-update.path; do systemctl is-active "$s"; systemctl is-enabled "$s"; done
no systemctl is-active nyx-db
[ "$(stat -c %i /var/lib/nyx/monitor/pb_data/data.db)" = "$before" ]
ls /var/backups/nyx/nyx-monitor-"$OLD"-1-*.tar.gz /var/backups/nyx/nyx-manager-"$OLD"-1-*.tar.gz
grep NYX_PB_EMAIL /etc/nyx/monitor.env

# The agent, against the monitor above, which does not know its token: refused, so it keeps
# trying and keeps reading this machine, systemd included.
apt-get install -y -qq "$PWD/dist/packages/nyx-agent_$V-1_$(dpkg --print-architecture).deb"
[ "$(nyx-agent version)" = "$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)" ]
nyx-agent configure --url http://127.0.0.1:8081 --token ci-token --key ci-key --kind vm
[ "$(stat -c %a /etc/nyx/agent.conf)" = 600 ]
systemctl enable --now nyx-agent

# Memory, for docs/architecture.md.
sleep 60
systemctl is-active nyx-agent
journalctl -u nyx-agent --no-pager | grep -q '401'
[ "$(systemctl show -P NRestarts nyx-agent)" = 0 ]
for s in nyx-monitor nyx-manager; do
  for pid in $(systemctl show -P MainPID "$s") $(pgrep -P "$(systemctl show -P MainPID "$s")"); do
    awk -v s="$s" '/^Name|^VmRSS|^RssAnon/ { l = l " " $2 } END { print s ":" l " kB (resident, private)" }' "/proc/$pid/status"
  done
done | tee "$SITE/memory"
# The CPU of systemd itself counts too: what the agent asks it is work for PID 1.
cost() {
  systemctl stop nyx-agent; sleep 5
  ticks() { awk '{ print $14 + $15 }' /proc/1/stat; }
  idle="$(ticks)"; sleep 60; idle=$(($(ticks) - idle))
  systemctl start nyx-agent; sleep 10
  used="$(systemctl show -P CPUUsageNSec nyx-agent)"; one="$(ticks)"; sleep 60
  echo "nyx-agent $1: $((($(systemctl show -P CPUUsageNSec nyx-agent) - used) / 1000000)) ms of CPU and $((($(ticks) - one - idle) * 10)) ms more for systemd over a minute, $(($(systemctl show -P MemoryCurrent nyx-agent) / 1024)) kB, $(systemctl list-units --type=service --all --no-legend | wc -l) services"
}
cost "$(nyx-agent version)" | tee -a "$SITE/memory"

# An agent in Rust, the last one released, moves to the one in Go by the monitor's order: same
# unit, same settings. Every host installed up to 1.5.2 goes through this once.
jar="$SITE/jar"
api() { curl -fsS -b "$jar" -c "$jar" -H 'content-type: application/json' "$@"; }
api -d '{"email":"ci@example.com","password":"install-test-1234"}' http://127.0.0.1:8081/api/auth/setup >/dev/null
host="$(api -d '{"name":"from-rust","kind":"vm"}' http://127.0.0.1:8081/api/hosts)"
of() { printf '%s' "$host" | python3 -c "import json, sys; print(json.load(sys.stdin)['$1'])"; }
curl -fsSL https://github.com/midnights-ra1n/nyx-stack/releases/download/v1.5.2/nyx-agent-linux-x86_64 -o "$SITE/rust-agent"
systemctl stop nyx-agent
install -m 755 "$SITE/rust-agent" /usr/bin/nyx-agent
nyx-agent configure --url http://127.0.0.1:8081 --token "$(of token)" --key "$(of key)" --kind vm
conf="$(sha256sum /etc/nyx/agent.conf)"
systemctl start nyx-agent
seen() { api http://127.0.0.1:8081/api/hosts | python3 -c "import json, sys; h = next(h for h in json.load(sys.stdin) if h['id'] == '$(of id)'); sys.exit(h['status'] == 'off')"; }
i=0; until seen; do i=$((i + 1)); [ "$i" -lt 30 ]; sleep 2; done
api -d '{"action":"update_agent"}' "http://127.0.0.1:8081/api/hosts/$(of id)/command"
i=0; until cmp -s /usr/bin/nyx-agent /usr/share/nyx/agents/nyx-agent-linux-x86_64; do i=$((i + 1)); [ "$i" -lt 60 ]; sleep 2; done
sleep 30 # the old one leaves, systemd waits 10 s and starts the new one
systemctl is-active nyx-agent
[ "$(readlink "/proc/$(systemctl show -P MainPID nyx-agent)/exe")" = /usr/bin/nyx-agent ]
[ "$(sha256sum /etc/nyx/agent.conf)" = "$conf" ]
seen
api http://127.0.0.1:8081/api/results | grep 'agent binary replaced'

nyx-agent uninstall
no systemctl is-active nyx-agent
[ ! -e /etc/nyx/agent.conf ] && [ -e /etc/nyx/monitor.env ]
[ -z "${GITHUB_STEP_SUMMARY:-}" ] || { echo '```'; cat "$SITE/memory"; echo '```'; } >>"$GITHUB_STEP_SUMMARY"

# The Update button: the same version again, through the updater's own checks.
local_copy packaging/update.sh >/usr/libexec/nyx/update.sh
echo "v$V" >/var/lib/nyx/update/request
i=0
until tail -n 1 /var/log/nyx/update.log | grep -E '	(ok|fail)	'; do i=$((i + 1)); [ "$i" -lt 120 ]; sleep 1; done
cat /var/log/nyx/update.log
tail -n 1 /var/log/nyx/update.log | grep '	ok	'
systemctl is-active nyx-monitor nyx-manager

# Removing stops everything and keeps the data.
apt-get remove -y -qq nyx-server
no systemctl is-active nyx-monitor
[ -f /var/lib/nyx/monitor/pb_data/data.db ]
echo "install.ci.sh: ok"
