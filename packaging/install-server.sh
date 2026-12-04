#!/bin/sh
# Installs the Nyx servers from the release this copy is attached to, with nyx-base
# (notifier and updater) and the system packages they need. Run as root:
#
#   curl -fsSL https://github.com/midnights-ra1n/nyx-stack/releases/latest/download/install-server.sh | sudo sh -s -- monitor
#
# Roles: monitor, manager, db (the optional external database). Several at once:
# `-- monitor manager`. Run a newer copy again to upgrade by hand.
set -eu

VERSION="@VERSION@" # written by the release workflow
REPO="https://github.com/midnights-ra1n/nyx-stack/releases/download"

fail() { echo "install-server.sh: $1" >&2; exit 1; }

echo "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-beta\.[0-9]+)?$' ||
  fail "this copy has no version: download it from a release"
[ $# -gt 0 ] || { echo "usage: install-server.sh monitor|manager|db ..." >&2; exit 2; }

PKGS="" SERVER=""
for role in "$@"; do
  case "$role" in
    monitor | manager) SERVER=1 ;;
    db) ;;
    *) echo "unknown role: $role (monitor, manager or db)" >&2; exit 2 ;;
  esac
  case " $PKGS " in *" nyx-$role "*) ;; *) PKGS="$PKGS nyx-$role" ;; esac
done
# The external database runs alone: no updater or notifier on its host.
[ -z "$SERVER" ] || PKGS="nyx-base$PKGS"
[ "$(id -u)" -eq 0 ] || fail "run as root"

if command -v apt-get >/dev/null 2>&1; then
  case "$(uname -m)" in x86_64) ARCH=amd64 ;; aarch64) ARCH=arm64 ;; *) fail "unsupported architecture $(uname -m)" ;; esac
  file() { echo "$1_${VERSION}-1_$ARCH.deb"; }
  install_all() { apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@"; }
elif command -v dnf >/dev/null 2>&1; then
  case "$(uname -m)" in x86_64 | aarch64) ARCH="$(uname -m)" ;; *) fail "unsupported architecture $(uname -m)" ;; esac
  file() { echo "$1-$VERSION-1.$ARCH.rpm"; }
  install_all() { dnf install -y -q "$@"; }
else
  fail "needs apt-get (Debian, Ubuntu) or dnf (RHEL, Fedora, Alma)"
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
chmod 755 "$TMP" # apt reads local packages as its _apt user
curl -fsSL "$REPO/v$VERSION/SHA256SUMS" -o "$TMP/SHA256SUMS"
FILES=""
for p in $PKGS; do
  f="$(file "$p")"
  echo "Downloading and verifying $f"
  curl -fsSL "$REPO/v$VERSION/$f" -o "$TMP/$f"
  # No line for the file makes sha256sum fail too.
  (cd "$TMP" && grep " $f\$" SHA256SUMS | sha256sum -c --quiet -) || fail "$f does not match SHA256SUMS"
  FILES="$FILES $TMP/$f"
done

echo "Installing$PKGS $VERSION"
# shellcheck disable=SC2086 # one word per file
install_all $FILES

echo
echo "Nyx $VERSION is installed. Next:"
for p in $PKGS; do
  case "$p" in
    nyx-monitor) echo "  Monitor: set NYX_PUBLIC_URL in /etc/nyx/monitor.env, restart nyx-monitor, open port 8081" ;;
    nyx-manager) echo "  Manager: set NYX_PUBLIC_URL in /etc/nyx/manager.env, restart nyx-manager, open port 8082" ;;
    nyx-db) echo "  External database: on port 8090, its login is in /etc/nyx/db.env. See docs/database.md" ;;
  esac
done
