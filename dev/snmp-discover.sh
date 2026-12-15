#!/bin/sh
# Walks the subtrees an SNMP probe could use and says which ones answer, with a sample of
# each, so a probe is built from what the device really exposes. Needs net-snmp
# (apt install snmp / dnf install net-snmp-utils). Run it where the probe will run: devices
# that trust one host only (TP-Link ER605) refuse every other source address.
#
#   NYX_SNMP_AUTH_PASS=... sh dev/snmp-discover.sh 192.168.50.1 [user] [MD5|SHA] [authNoPriv|authPriv]
#
# With authPriv, NYX_SNMP_PRIV_PASS and NYX_SNMP_PRIV_PROTO (AES by default) too.
# The passwords go through a private snmp.conf, never the command line, where `ps` would
# show them. The full walk is kept in ./snmp-walk-<target>.txt; nothing else is written.
set -eu

target=${1:?usage: NYX_SNMP_AUTH_PASS=... $0 <target> [user] [MD5|SHA] [authNoPriv|authPriv]}
user=${2:-midnights}
auth=${3:-MD5}
level=${4:-authNoPriv}
: "${NYX_SNMP_AUTH_PASS:?set NYX_SNMP_AUTH_PASS}"
command -v snmpbulkwalk >/dev/null || { echo "snmpbulkwalk not found: install net-snmp" >&2; exit 1; }

conf=$(mktemp -d)
trap 'rm -rf "$conf"' EXIT INT TERM
umask 077
{
  echo "defVersion 3"
  echo "defSecurityName $user"
  echo "defSecurityLevel $level"
  echo "defAuthType $auth"
  echo "defAuthPassphrase $NYX_SNMP_AUTH_PASS"
  if [ "$level" = authPriv ]; then
    echo "defPrivType ${NYX_SNMP_PRIV_PROTO:-AES}"
    echo "defPrivPassphrase ${NYX_SNMP_PRIV_PASS:?set NYX_SNMP_PRIV_PASS}"
  fi
} >"$conf/snmp.conf"
export SNMPCONFPATH="$conf"

out="snmp-walk-$target.txt"
: >"$out"

# -On numeric OIDs, -Cc tolerates the non-increasing OIDs some agents send, -t/-r bound a hang.
walk() { snmpbulkwalk -On -Cc -t 3 -r 1 "$target" "$1" 2>&1; }

printf '%-22s %-30s %6s  %s\n' OID SUBTREE ROWS SAMPLE
for pair in \
  "1.3.6.1.2.1.1 system" \
  "1.3.6.1.2.1.2 interfaces" \
  "1.3.6.1.2.1.31.1.1 ifXTable" \
  "1.3.6.1.2.1.25 HOST-RESOURCES" \
  "1.3.6.1.4.1.2021 UCD-SNMP" \
  "1.3.6.1.4.1.11863 TP-Link" \
  "1.3.6.1.2.1.4 IP" \
  "1.3.6.1.2.1.6 TCP" \
  "1.3.6.1.2.1.7 UDP" \
  "1.3.6.1.2.1.10 transmission" \
  "1.3.6.1.2.1.17 BRIDGE"; do
  oid=${pair%% *} name=${pair#* }
  res=$(walk "$oid") || true
  printf '## %s %s\n%s\n' "$oid" "$name" "$res" >>"$out"
  rows=$(printf '%s\n' "$res" | grep -c '^\.' || true)
  if [ "$rows" -eq 0 ]; then
    sample=$(printf '%s\n' "$res" | grep -v '^No log handling' | tail -1 | cut -c1-60)
    printf '%-22s %-30s %6s  %s\n' "$oid" "$name" 0 "${sample:-empty}"
  else
    sample=$(printf '%s\n' "$res" | grep '^\.' | head -1 | cut -c1-90)
    printf '%-22s %-30s %6s  %s\n' "$oid" "$name" "$rows" "$sample"
  fi
done

# The name of every interface by index: the probe works by name, so this is the table that matters.
echo
echo "Interfaces (index, ifName, ifOperStatus, ifHighSpeed Mb/s, ifHCInOctets):"
names=$(walk 1.3.6.1.2.1.31.1.1.1.1 | grep '^\.' || true)
printf '%s\n' "$names" | while read -r o _ _ name; do
  [ -n "$o" ] || continue
  i=${o##*.}
  get() { snmpget -On -Ov -Oq -t 3 -r 1 "$target" "$1.$i" 2>/dev/null || echo "?"; }
  printf '  %-4s %-22s %-6s %-6s %s\n' "$i" "$(echo "$name" | tr -d '"')" "$(get 1.3.6.1.2.1.2.2.1.8)" "$(get 1.3.6.1.2.1.31.1.1.1.15)" "$(get 1.3.6.1.2.1.31.1.1.1.6)"
done

echo
echo "Full walk in $out (no password in it). Send it along with this summary."
