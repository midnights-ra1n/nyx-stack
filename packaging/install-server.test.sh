#!/bin/sh
# Runs install-server.sh with the system commands replaced by stubs that write down
# how they were called.
set -eu

dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT
mkdir "$dir/bin"
sed 's/@VERSION@/1.4.0/' packaging/install-server.sh >"$dir/install.sh"
stub() { printf '#!/bin/sh\n%s\n' "$2" >"$dir/bin/$1" && chmod +x "$dir/bin/$1"; }
stub id 'echo 0'
stub uname 'echo x86_64'
stub apt-get 'echo "apt-get $*" >>"$CALLS"'
stub curl 'while [ "$1" != -o ]; do shift; done; echo package >"$2"; echo "curl $(basename "$2")" >>"$CALLS"'
stub sha256sum 'cat >/dev/null; exit "${SUM_EXIT:-0}"'
export PATH="$dir/bin:$PATH" CALLS="$dir/calls"

run() { : >"$CALLS"; sh "$@" >/dev/null 2>&1 && echo ok || echo failed; }
expect() { printf '%s\n' "$1" | grep -q "$2" || { printf 'expected %s in:\n%s\n' "$2" "$1" >&2; exit 1; }; }
refuse() { ! printf '%s\n' "$1" | grep -q "$2" || { printf 'did not expect %s in:\n%s\n' "$2" "$1" >&2; exit 1; }; }

# The copy in the repository has no version: only a release's copy installs.
expect "$(run packaging/install-server.sh monitor)" failed
expect "$(run "$dir/install.sh" grafana)" failed
refuse "$(cat "$CALLS")" curl

# A server brings nyx-base along, once, and everything goes to apt in one command.
expect "$(run "$dir/install.sh" monitor manager monitor)" ok
expect "$(cat "$CALLS")" 'curl nyx-base_1.4.0-1_amd64.deb'
expect "$(grep install "$CALLS")" 'nyx-base_1.4.0-1_amd64.deb .*nyx-monitor_1.4.0-1_amd64.deb .*nyx-manager_1.4.0-1_amd64.deb$'
[ "$(grep -c 'curl nyx-monitor' "$CALLS")" -eq 1 ]

# The external database alone needs no nyx-base.
expect "$(run "$dir/install.sh" db)" ok
refuse "$(cat "$CALLS")" nyx-base

# A file that does not match SHA256SUMS installs nothing.
expect "$(SUM_EXIT=1 run "$dir/install.sh" monitor)" failed
refuse "$(cat "$CALLS")" 'apt-get install'
echo "install-server.sh: ok"
