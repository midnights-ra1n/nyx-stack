#!/bin/sh
# Installs, completes or upgrades the Nyx servers on this machine, from the release this
# copy is attached to. Debian, Ubuntu, RHEL, Fedora and Alma, x86_64 and arm64, systemd.
#
# With questions (what to install, the address, the firewall):
#
#   curl -fsSL https://github.com/midnights-ra1n/nyx-stack/releases/latest/download/install-server.sh | sudo sh
#
# Without any, for scripts: name the servers, among monitor, manager and db (the optional
# shared database).
#
#   curl -fsSL .../install-server.sh | sudo sh -s -- monitor manager
#
# What it does, in this order. No server is touched before step 3:
#   1. looks at the system and at what Nyx is installed already;
#   2. downloads the package and checks it against the release's signed checksums;
#   3. on an upgrade, stops the servers and saves their databases to /var/backups/nyx;
#   4. installs the package with apt or dnf;
#   5. writes NYX_PUBLIC_URL to /etc/nyx/<server>.env, for a server that was not here;
#   6. starts the servers, waits for them to answer, and shows their addresses.
set -eu

VERSION="@VERSION@" # written by the release workflow
REPO="https://github.com/midnights-ra1n/nyx-stack/releases/download"
# Public half of the key that signs every release's SHA256SUMS, see docs/security.md.
RELEASE_KEY="MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAENC7LZSlEK6hw+P4YV0+TEgu4VNTZ+PWKCIEQhEpZDPi8aEByZ9uiv8xxeeJQcRvAgoYh3k8fsY5BXbrldrI0yQ=="
# NYX_ROOT, NYX_TTY and NYX_WAIT only exist for packaging/install-server.test.sh.
ROOT="${NYX_ROOT:-}"
TTY="${NYX_TTY:-/dev/tty}"
WAIT="${NYX_WAIT:-90}" # tries, two seconds apart

fail() { printf '\nError: %s\n' "$1" >&2; exit 1; }
step() { printf '\n==> %s\n' "$1"; }
has() { case " $1 " in *" $2 "*) ;; *) return 1 ;; esac; }

# ask <question> <default>: the answer, in $REPLY. The script itself comes through stdin,
# so answers are read from the terminal (file descriptor 3).
ask() {
  printf '%s [%s]: ' "$1" "$2"
  IFS= read -r REPLY <&3 || fail "no answer: nothing was installed"
  [ -n "$REPLY" ] || REPLY="$2"
}
yes() {
  ask "$1 (y/n)" "$2"
  case "$REPLY" in [Yy]*) ;; *) return 1 ;; esac
}

label() { case "$1" in monitor) echo Monitor ;; manager) echo Manager ;; db) echo Database ;; esac; }
env_of() { echo "$ROOT/etc/nyx/$1.env"; }
# The last `KEY=value` of a server's settings file, as systemd reads it.
setting() { [ ! -f "$(env_of "$1")" ] || sed -n "s/^$2=//p" "$(env_of "$1")" | tail -n 1 | tr -d "\"'"; }
port() {
  bind="$(setting "$1" NYX_BIND)"
  if [ -n "$bind" ]; then echo "${bind##*:}"; else case "$1" in monitor) echo 8081 ;; manager) echo 8082 ;; db) echo 8090 ;; esac; fi
}
# The address other machines reach this one on. `ip route get` only reads the routing
# table: it sends nothing.
address() {
  a="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1)"
  [ -n "$a" ] || a="$(hostname -I 2>/dev/null | cut -d' ' -f1)"
  echo "${a:-localhost}"
}

choose() {
  if [ -n "$HERE" ]; then
    echo "Nyx is installed here already:$(for r in $HERE; do printf ' %s' "$(label "$r")"; done)."
    echo
  fi
  echo "What do you want on this machine?"
  echo
  echo "  1) Monitor    dashboards, hosts, probes, alerts, status pages       port 8081"
  echo "  2) Manager    inventory, IP addresses, network map, tasks, backups  port 8082"
  echo "  3) Both"
  echo "  4) Shared database alone, for servers on other machines (advanced)  port 8090"
  [ -z "$HERE" ] || echo "  5) Only upgrade what is installed"
  echo
  while :; do
    ask "Your choice" "$([ -n "$HERE" ] && echo 5 || echo 1)"
    case "$REPLY" in
      1) ROLES=monitor ;;
      2) ROLES=manager ;;
      3) ROLES="monitor manager" ;;
      4) ROLES=db ;;
      5) [ -n "$HERE" ] || { echo "Please answer 1, 2, 3 or 4."; continue; }; ROLES="$HERE" ;;
      *) echo "Please answer with one of the numbers above."; continue ;;
    esac
    break
  done
  if [ "$ROLES" = "monitor manager" ] && ! has "$HERE" db; then
    echo
    echo "Each server has its own built-in database and its own accounts. They can share one"
    echo "database and one set of accounts instead. The built-in ones suit most installs."
    ! yes "Install the shared database too?" n || ROLES="db $ROLES"
  fi
}

choose_urls() {
  for r in $ROLES; do
    [ "$r" != db ] && ! has "$HERE" "$r" && [ -z "$(setting "$r" NYX_PUBLIC_URL)" ] || continue
    echo
    echo "Address of the $(label "$r"): the one people open$([ "$r" != monitor ] || echo " and agents call"). Keep the default, or"
    echo "type your own if a reverse proxy serves it, such as https://$r.example.com."
    while :; do
      ask "Address" "http://$IP:$(port "$r")"
      # It ends up in a settings file: a plain URL, nothing else.
      if printf '%s' "$REPLY" | grep -Eq '^https?://[][A-Za-z0-9._:/-]+$'; then break; fi
      echo "Please type an address that starts with http:// or https://."
    done
    eval "URL_$r=\${REPLY%/}" # read back below, as ${URL_monitor}
  done
}

firewall() {
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q '^Status: active'; then echo ufw
  elif command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then echo firewalld; fi
}
open_port() {
  if [ "$FIREWALL" = ufw ]; then ufw allow "$1/tcp" >/dev/null
  else firewall-cmd --quiet --permanent --add-port="$1/tcp" && firewall-cmd --quiet --reload; fi
}

# Databases at rest, named and pruned like those of update.sh.
snapshot() {
  install -d -m 700 "$ROOT/var/backups/nyx"
  for r in $HERE; do
    [ -d "$ROOT/var/lib/nyx/$r/pb_data" ] || continue
    snap="$ROOT/var/backups/nyx/nyx-$r-${OLD:-unknown}-$(date -u +%Y%m%d-%H%M%S).tar.gz"
    echo "Saving the database of nyx-$r to $snap"
    (umask 077 && tar -czf "$snap" -C "$ROOT/var/lib/nyx/$r" --exclude=pb_data/backups pb_data)
    ls -t "$ROOT/var/backups/nyx/nyx-$r"-*.tar.gz | tail -n +4 | xargs -r rm -f
  done
}

STOPPED=""
TMP=""
finish() {
  code=$?
  [ -z "$TMP" ] || rm -rf "$TMP"
  [ "$code" -ne 0 ] || return 0
  # Whatever version is installed now beats leaving the servers down.
  for s in $STOPPED; do systemctl enable --now "$s" >/dev/null 2>&1 && echo "Started $s again" >&2 || true; done
}

main() {
  echo "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-beta\.[0-9]+)?$' ||
    fail "this copy has no version: download it from a release"
  ROLES=""
  for r in "$@"; do
    case "$r" in monitor | manager | db) ;; *) echo "unknown server: $r (monitor, manager or db)" >&2; exit 2 ;; esac
    has "$ROLES" "$r" || ROLES="$ROLES $r"
  done
  ROLES="${ROLES# }"
  ASK=""
  if [ -z "$ROLES" ]; then
    ( : <"$TTY" ) 2>/dev/null || { echo "No terminal to ask questions on. Name the servers: install-server.sh monitor|manager|db ..." >&2; exit 2; }
    exec 3<"$TTY"
    ASK=1
  fi
  [ "$(id -u)" -eq 0 ] || fail "run it as root: put sudo before sh"
  command -v systemctl >/dev/null 2>&1 || fail "needs systemd. Use the Docker images instead: see docs/deployment.md"

  if command -v apt-get >/dev/null 2>&1; then
    case "$(uname -m)" in x86_64) ARCH=amd64 ;; aarch64) ARCH=arm64 ;; *) fail "unsupported architecture $(uname -m)" ;; esac
    FILE="nyx-server_${VERSION}-1_$ARCH.deb"
    install_all() { DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@"; }
    refresh() { apt-get update -qq; }
    current() { dpkg-query -W -f='${Version}' "$1" 2>/dev/null || true; }
  elif command -v dnf >/dev/null 2>&1; then
    case "$(uname -m)" in x86_64 | aarch64) ARCH="$(uname -m)" ;; *) fail "unsupported architecture $(uname -m)" ;; esac
    FILE="nyx-server-$VERSION-1.$ARCH.rpm"
    install_all() { dnf install -y -q "$@"; }
    refresh() { :; }
    # rpm says "not installed" on stdout.
    current() { ! rpm -q "$1" >/dev/null 2>&1 || rpm -q --qf '%{VERSION}' "$1"; }
  else
    fail "needs apt-get (Debian, Ubuntu) or dnf (RHEL, Fedora, Alma). Use the Docker images instead: see docs/deployment.md"
  fi

  # Servers of this machine, the database first as the two others may use it. Up to 1.4.2
  # each one was a package of its own.
  HERE="" OLD=""
  for r in db monitor manager; do
    systemctl is-enabled --quiet "nyx-$r" 2>/dev/null || continue
    HERE="${HERE:+$HERE }$r"
    OLD="$(current nyx-server)"
    [ -n "$OLD" ] || OLD="$(current "nyx-$r")"
  done
  IP="$(address)"
  FIREWALL="$(firewall)"
  OPEN=""

  echo
  echo "Nyx $VERSION installer"
  echo "System: $(. "${ROOT}/etc/os-release" 2>/dev/null && echo "${PRETTY_NAME:-Linux}" || echo Linux), $(uname -m), $IP"
  echo
  if [ -n "$ASK" ]; then
    choose
    choose_urls
  fi
  # Servers already here are upgraded with the rest: they share one package.
  all=""
  for r in db monitor manager; do ! has "$HERE $ROLES" "$r" || all="${all:+$all }$r"; done
  ROLES="$all"

  if [ -n "$ASK" ]; then
    if [ -n "$FIREWALL" ]; then
      ports=""
      for r in $ROLES; do
        # Next to the servers, the database is only for them.
        [ "$r" = db ] && [ "$ROLES" != db ] || ports="$ports $(port "$r")"
      done
      echo
      ! yes "Open TCP ports$ports in $FIREWALL, so that other machines can connect?" y || OPEN="$ports"
    fi
    echo
    echo "Ready to install Nyx $VERSION:"
    for r in $ROLES; do
      eval "url=\${URL_$r:-}"
      echo "  - $(label "$r")$([ -z "$url" ] || echo ", at $url")$(! has "$HERE" "$r" || echo " (upgrade from ${OLD:-an older version}, its data stays)")"
    done
    [ -z "$OPEN" ] || echo "  - open TCP ports$OPEN in $FIREWALL"
    echo
    yes "Continue?" y || { echo "Nothing was installed."; exit 0; }
  fi

  step "Downloading and verifying $FILE"
  trap finish EXIT
  TMP="$(mktemp -d)"
  chmod 755 "$TMP" # apt reads local packages as its _apt user
  refresh
  command -v openssl >/dev/null 2>&1 || install_all openssl
  for f in SHA256SUMS SHA256SUMS.sig "$FILE"; do
    curl -fsSL "$REPO/v$VERSION/$f" -o "$TMP/$f" || fail "cannot download $f from GitHub"
  done
  printf -- '-----BEGIN PUBLIC KEY-----\n%s\n-----END PUBLIC KEY-----\n' "$(echo "$RELEASE_KEY" | fold -w 64)" >"$TMP/key.pem"
  openssl dgst -sha256 -verify "$TMP/key.pem" -signature "$TMP/SHA256SUMS.sig" "$TMP/SHA256SUMS" >/dev/null 2>&1 ||
    fail "SHA256SUMS is not signed by the Nyx release key: nothing was installed"
  # No line for the file makes sha256sum fail too.
  (cd "$TMP" && grep " $FILE\$" SHA256SUMS | sha256sum -c --quiet -) || fail "$FILE does not match SHA256SUMS: nothing was installed"
  echo "Signature and checksum are right."

  if [ -n "$HERE" ]; then
    step "Saving the databases"
    for r in manager monitor db; do
      has "$HERE" "$r" || continue
      STOPPED="nyx-$r $STOPPED"
      # Disabled too: removing an .rpm of 1.4 stops its server after the new package has
      # started it, in the middle of its migrations.
      systemctl disable --now "nyx-$r" >/dev/null 2>&1
    done
    snapshot
  fi

  step "Installing the package"
  install_all "$TMP/$FILE"

  step "Starting"
  for r in $ROLES; do
    # An upgraded server keeps its settings, wherever they are: a drop-in file also sets them.
    [ "$r" = db ] || has "$HERE" "$r" || [ -n "$(setting "$r" NYX_PUBLIC_URL)" ] || {
      eval "url=\${URL_$r:-http://$IP:$(port "$r")}"
      echo "NYX_PUBLIC_URL=$url" >>"$(env_of "$r")"
    }
  done
  for p in $OPEN; do open_port "$p" || echo "Could not open port $p in $FIREWALL: open it by hand."; done
  # The removal of an older .rpm stops it.
  systemctl enable --now nyx-update.path >/dev/null 2>&1
  for r in $ROLES; do systemctl enable --now "nyx-$r" >/dev/null 2>&1 || fail "nyx-$r did not start. Details: journalctl -u nyx-$r"; done
  STOPPED=""
  for r in $ROLES; do
    printf 'Waiting for the %s to answer' "$(label "$r")"
    i=0
    # -k: with NYX_TLS_CERT the certificate is not for 127.0.0.1.
    until curl -fsS -m 2 "http://127.0.0.1:$(port "$r")/api/health" >/dev/null 2>&1 ||
      curl -fksS -m 2 "https://127.0.0.1:$(port "$r")/api/health" >/dev/null 2>&1; do
      i=$((i + 1))
      [ "$i" -lt "$WAIT" ] || { echo; fail "nyx-$r is installed but does not answer. Details: journalctl -u nyx-$r"; }
      printf .
      sleep 2
    done
    echo " ok"
  done

  echo
  echo "------------------------------------------------------------------"
  echo " Nyx $VERSION is running. Open it in a browser:"
  echo
  for r in $ROLES; do
    [ "$r" != db ] || continue
    local_url="http://$IP:$(port "$r")"
    [ -z "$(setting "$r" NYX_TLS_CERT)" ] || local_url="https://$IP:$(port "$r")"
    url="$(setting "$r" NYX_PUBLIC_URL)"
    printf '   %-9s %s\n' "$(label "$r")" "$local_url"
    [ "${url:-$local_url}" = "$local_url" ] || printf '   %-9s %s\n' "" "$url (its public address)"
  done
  ! has "$ROLES" db || printf '   %-9s %s\n' Database "http://$IP:$(port db) (for the servers, login in /etc/nyx/db.env)"
  echo "------------------------------------------------------------------"
  echo
  echo "Next:"
  if [ "$ROLES" = db ]; then
    echo "  - On each server's first page, choose the external database and give it the"
    echo "    address above and the login: sudo cat /etc/nyx/db.env"
  else
    echo "  - Create your account now: the first person to open the page becomes its owner."
    ! has "$ROLES" db || echo "  - To share the database, choose the external one, http://127.0.0.1:$(port db), on the
    first page of each server. Its login: sudo cat /etc/nyx/db.env"
    ! has "$ROLES" monitor || echo "  - In the Monitor, choose Add host, and run the line it gives on each machine."
  fi
  if [ -n "$FIREWALL" ] && [ -z "$OPEN" ]; then echo "  - $FIREWALL is on: open the ports above if other machines must connect."; fi
  echo "  - Settings: /etc/nyx/*.env, then systemctl restart nyx-<server>. Logs: journalctl -u nyx-<server>"
  echo "  - Updates: in the interface, Settings, Updates."
}

# Last line: a download cut short runs nothing.
main "$@"
