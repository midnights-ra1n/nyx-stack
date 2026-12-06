#!/bin/sh
# A local homelab to try the apps against: PocketBase, the monitor (:8081) and the manager
# (:8082) on one shared database, about twenty simulated hosts reporting like agents, and
# the manager's sample records, on this computer only (127.0.0.1). Everything lives in
# dev/.lab/ (ignored by git).
#   sh dev/lab.sh start | stop | status | reset
# Sign in with the dev account of docs/development.md (NYX_SIM_EMAIL / NYX_SIM_PASSWORD).
set -eu
cd "$(dirname "$0")/.."
LAB=dev/.lab
EMAIL=${NYX_SIM_EMAIL:-admin@nyx.local}
PASSWORD=${NYX_SIM_PASSWORD:-dev-password-123}
mkdir -p "$LAB"

pocketbase_bin() {
  [ -x "$LAB/pocketbase" ] && { echo "$LAB/pocketbase"; return; }
  command -v pocketbase && return
  echo "No PocketBase: put one at $LAB/pocketbase, or in the PATH." >&2
  exit 1
}

up() { curl -fsS -o /dev/null "$1" 2>/dev/null; }
wait_for() { for _ in $(seq 1 60); do up "$1" && return 0; sleep 1; done; echo "$1 did not start: see $LAB/*.log" >&2; exit 1; }
spawn() { name=$1; shift; nohup "$@" > "$LAB/$name.log" 2>&1 & echo $! > "$LAB/$name.pid"; }

start() {
  [ -f web/dist/monitor/index.html ] && [ -f web/dist/manager/index.html ] || (cd web && pnpm vite build --mode monitor && pnpm vite build --mode manager)
  cargo build -q -p nyx-monitor -p nyx-manager
  export NYX_PB_URL=http://127.0.0.1:8090 NYX_PB_EMAIL=admin@nyx.local NYX_PB_PASSWORD=dev-password-123
  up http://127.0.0.1:8090/api/health || NYX_PB_EMAIL=$NYX_PB_EMAIL NYX_PB_PASSWORD=$NYX_PB_PASSWORD \
    spawn pocketbase "$(pocketbase_bin)" serve --http 127.0.0.1:8090 --dir "$LAB/pb_data" --migrationsDir pb/pb_migrations
  wait_for http://127.0.0.1:8090/api/health
  up http://127.0.0.1:8081/api/health || NYX_BIND=127.0.0.1:8081 NYX_DATA_DIR=$LAB/monitor spawn monitor target/debug/nyx-monitor
  up http://127.0.0.1:8082/api/health || NYX_BIND=127.0.0.1:8082 NYX_DATA_DIR=$LAB/manager spawn manager target/debug/nyx-manager
  wait_for http://127.0.0.1:8081/api/health
  wait_for http://127.0.0.1:8082/api/health
  # The simulated agents keep reporting; the manager's records are added once.
  [ -f "$LAB/agents.pid" ] && kill -0 "$(cat "$LAB/agents.pid")" 2>/dev/null || NYX_SIM_EMAIL=$EMAIL NYX_SIM_PASSWORD=$PASSWORD spawn agents node dev/fake-agents.mjs
  sleep 8
  NYX_SIM_EMAIL=$EMAIL NYX_SIM_PASSWORD=$PASSWORD node dev/seed-manager.mjs > "$LAB/seed.log" 2>&1 || echo "Manager seed failed: see $LAB/seed.log" >&2
  status
}

stop() {
  for name in agents monitor manager pocketbase; do
    [ -f "$LAB/$name.pid" ] && kill "$(cat "$LAB/$name.pid")" 2>/dev/null || true
    rm -f "$LAB/$name.pid"
  done
  echo "Stopped."
}

status() {
  for p in "PocketBase 8090" "Monitor 8081" "Manager 8082"; do
    set -- $p
    if up "http://127.0.0.1:$2/api/health"; then echo "$1: http://127.0.0.1:$2"; else echo "$1: down"; fi
  done
}

case "${1:-start}" in
  start) start ;;
  stop) stop ;;
  status) status ;;
  reset) stop; rm -rf "$LAB/pb_data" "$LAB/monitor" "$LAB/manager"; echo "Data removed." ;;
  *) echo "usage: sh dev/lab.sh start|stop|status|reset" >&2; exit 2 ;;
esac
