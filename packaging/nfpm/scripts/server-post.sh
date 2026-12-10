#!/bin/sh
set -eu
id nyx >/dev/null 2>&1 || useradd --system --home-dir /var/lib/nyx --shell /usr/sbin/nologin nyx
install -d -o nyx -g nyx -m 750 /var/lib/nyx /var/lib/nyx/monitor /var/lib/nyx/manager /var/lib/nyx/db
install -d -o nyx -g nyx -m 700 /var/lib/nyx/update
install -d -m 755 /etc/nyx
# Keep the login of nyx-db across upgrades: its superuser was created with it.
if [ ! -f /etc/nyx/db.env ]; then
  umask 077
  { echo "NYX_PB_EMAIL=nyx@localhost.invalid"; echo "NYX_PB_PASSWORD=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"; } > /etc/nyx/db.env
  chown root:nyx /etc/nyx/db.env
  chmod 640 /etc/nyx/db.env
fi
# Beta releases before 1.0 shared one local database: each server takes a full copy.
if [ -d /var/lib/nyx/pb ]; then
  systemctl stop nyx-pocketbase 2>/dev/null || true
  for r in monitor manager; do
    [ -e "/var/lib/nyx/$r/pb_data" ] || cp -a /var/lib/nyx/pb "/var/lib/nyx/$r/pb_data"
  done
fi
systemctl daemon-reload
systemctl enable --now nyx-update.path
# A first install starts no server: install-server.sh enables the chosen ones. The database
# goes first, for the two others. One start, also after update.sh stopped it: a second one
# would cut its migrations short.
for s in nyx-db nyx-monitor nyx-manager; do
  ! systemctl is-enabled --quiet "$s" 2>/dev/null || systemctl restart "$s"
done
