#!/bin/sh
# Runs a command next to a real SNMP agent on 127.0.0.1:1161, for the test that reads one:
#   sh dev/snmpd.sh cargo test -p nyx-monitor snmp -- --ignored
# Needs net-snmp's snmpd (package snmpd on Debian and Ubuntu), not root.
set -eu
PATH="$PATH:/usr/sbin"

dir=$(mktemp -d)
cat > "$dir/snmpd.conf" <<EOF
agentaddress udp:127.0.0.1:1161
rocommunity public
dontLogTCPWrappersConnects yes
createUser nyx-sha SHA nyx-password AES nyx-privacy
createUser nyx-sha256 SHA-256 nyx-password AES nyx-privacy
rouser nyx-sha priv
rouser nyx-sha256 priv
EOF

# Its own folder for what it keeps, so that the users are made anew each time.
SNMP_PERSISTENT_DIR="$dir/state" snmpd -f -C -c "$dir/snmpd.conf" -Lf "$dir/log" -p "$dir/pid" &
pid=$!
# Waited for: it writes to its folder as it ends.
trap 'kill $pid 2>/dev/null || true; wait $pid 2>/dev/null || true; rm -rf "$dir"' EXIT

sleep 2
kill -0 $pid 2>/dev/null || { cat "$dir/log"; exit 1; }
code=0
CARGO_TERM_COLOR=never "$@" > "$dir/out" 2>&1 || code=$?
cat "$dir/out"
if [ $code != 0 ]; then
  cat "$dir/log"
  # On GitHub, shown on the page of the run, which anyone can read.
  [ -z "${GITHUB_ACTIONS:-}" ] || echo "::error::$(grep -E -A8 'panicked at|^error' "$dir/out" | head -40 | sed 's/%/%25/g' | awk '{printf "%s%%0A", $0}')"
fi
exit $code
