#!/bin/sh
# Runs install-server.sh against a throwaway root, with the system commands replaced by
# stubs that write down how they were called. Answers come from a file, not a terminal.
set -eu

dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT
mkdir "$dir/bin"
sed 's/@VERSION@/1.5.0/' packaging/install-server.sh >"$dir/install.sh"
stub() { printf '#!/bin/sh\n%s\n' "$2" >"$dir/bin/$1" && chmod +x "$dir/bin/$1"; }
stub id 'echo 0'
stub uname 'echo x86_64'
stub ip 'echo "1.1.1.1 via 192.168.1.1 dev eth0 src 192.168.1.10 uid 0"'
stub ufw 'case "$1" in status) echo "Status: ${UFW:-inactive}" ;; *) echo "ufw $*" >>"$CALLS" ;; esac'
stub dpkg-query 'case "$3" in "$OLD_PKG") echo 1.4.2-1 ;; *) exit 1 ;; esac'
stub systemctl 'case "$1" in is-enabled) case " $ENABLED " in *" $3 "*) ;; *) exit 1 ;; esac ;; *) echo "systemctl $*" >>"$CALLS" ;; esac'
stub apt-get 'echo "apt-get $*" >>"$CALLS"; case "$*" in *nyx-server*) exit "${APT_EXIT:-0}" ;; esac'
stub curl 'case "$*" in *api/health*) exit "${HEALTH_EXIT:-0}" ;; esac; while [ "$1" != -o ]; do shift; done; echo file >"$2"; echo "curl $(basename "$2")" >>"$CALLS"'
stub openssl 'exit "${SIG_EXIT:-0}"'
stub sha256sum 'cat >/dev/null; exit "${SUM_EXIT:-0}"'
stub sleep ''
export PATH="$dir/bin:$PATH" CALLS="$dir/calls" NYX_ROOT="$dir/root" NYX_TTY="$dir/answers" NYX_WAIT=2 ENABLED="" OLD_PKG=none

# run <answers, or - for no terminal> [servers]: output in $dir/out, prints ok or failed.
run() {
  rm -rf "$NYX_ROOT" "$NYX_TTY"
  mkdir -p "$NYX_ROOT/etc/nyx" "$NYX_ROOT/var/lib/nyx/monitor/pb_data"
  echo 'PRETTY_NAME="Debian 13"' >"$NYX_ROOT/etc/os-release"
  echo db >"$NYX_ROOT/var/lib/nyx/monitor/pb_data/data.db"
  [ "$1" = - ] || printf "$1" >"$NYX_TTY"
  shift
  : >"$CALLS"
  env $WITH sh "$dir/install.sh" "$@" >"$dir/out" 2>&1 && echo ok || echo failed
}
WITH=""
fail() { printf '%s\n--- output\n' "$1" >&2; cat "$dir/out" >&2; echo "--- calls" >&2; cat "$CALLS" >&2; exit 1; }
is() { [ "$1" = "$2" ] || fail "expected $2, got $1"; }
said() { grep -qF -- "$1" "$dir/out" || fail "expected the output to say: $1"; }
did() { grep -qF -- "$1" "$CALLS" || fail "expected the call: $1"; }
not() { ! grep -qF -- "$1" "$CALLS" || fail "did not expect the call: $1"; }
url() { cat "$NYX_ROOT/etc/nyx/$1.env" 2>/dev/null || true; }

# The copy in the repository has no version: only a release's copy installs.
! sh packaging/install-server.sh monitor >/dev/null 2>&1
is "$(run - grafana)" failed
is "$(run -)" failed
said "No terminal"
is "$(wc -c <"$CALLS" | tr -d ' ')" 0

# Without questions: every named server, started in order, with its address at the end.
is "$(run - monitor manager monitor)" ok
did "nyx-server_1.5.0-1_amd64.deb"
did "systemctl enable --now nyx-manager"
not "nyx-db"
said "Monitor   http://192.168.1.10:8081"
said "Manager   http://192.168.1.10:8082"
is "$(url monitor)" "NYX_PUBLIC_URL=http://192.168.1.10:8081"

# Enter everywhere: the monitor alone. The firewall is off, so nothing is asked about it.
is "$(run '\n\n\n')" ok
did "systemctl enable --now nyx-monitor"
not "nyx-manager"

# Both with the shared database, an address refused then corrected, ports opened but 8090.
WITH="UFW=active"
is "$(run '9\n3\ny\nhttp://a b;reboot\nhttps://monitor.example.com/\n\n\n\n')" ok
WITH=""
said "Please type an address"
is "$(url monitor)" "NYX_PUBLIC_URL=https://monitor.example.com"
said "https://monitor.example.com (its public address)"
did "ufw allow 8081/tcp"
did "ufw allow 8082/tcp"
not "8090"
is "$(grep -n 'enable --now nyx-db' "$CALLS" | cut -d: -f1)" "$(($(grep -n 'enable --now nyx-monitor' "$CALLS" | cut -d: -f1) - 1))"

# "No" at the end installs nothing.
is "$(run '1\n\nn\n')" ok
not curl
# So does a terminal that closes.
is "$(run '1\n')" failed
not curl

# From the packages of 1.4: stopped and saved first, settings kept, the manager added.
ENABLED=nyx-monitor OLD_PKG=nyx-monitor
is "$(run - manager)" ok
did "systemctl disable --now nyx-monitor"
[ "$(grep -n 'disable --now nyx-monitor' "$CALLS" | cut -d: -f1)" -lt "$(grep -n 'apt-get install.*nyx-server' "$CALLS" | cut -d: -f1)" ] || fail "stopped after the install"
did "systemctl enable --now nyx-monitor"
did "systemctl enable --now nyx-manager"
is "$(url monitor)" ""
tar -tzf "$NYX_ROOT"/var/backups/nyx/nyx-monitor-1.4.2-1-*.tar.gz | grep -q pb_data/data.db || fail "no snapshot"
# With questions, the default is to upgrade only.
is "$(run '\n\n')" ok
said "Nyx is installed here already: Monitor."
not "nyx-manager"

# A failed install starts what it stopped.
WITH="APT_EXIT=1"
is "$(run - monitor)" failed
did "systemctl enable --now nyx-monitor"
said "Started nyx-monitor again"
ENABLED="" OLD_PKG=none

# A wrong signature or checksum installs nothing. No answer is a failure, with where to look.
for w in SIG_EXIT=1 SUM_EXIT=1; do
  WITH="$w"
  is "$(run - monitor)" failed
  said "nothing was installed"
  not "nyx-server_1.5.0-1_amd64.deb -"
  not "apt-get install"
done
WITH="HEALTH_EXIT=1"
is "$(run - monitor)" failed
said "journalctl -u nyx-monitor"
echo "install-server.sh: ok"
