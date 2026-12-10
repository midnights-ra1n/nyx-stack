#!/bin/sh
# dpkg passes "remove", rpm passes 0: an upgrade must leave the services running.
case "${1:-}" in
  remove | 0) systemctl disable --now nyx-update.path nyx-monitor nyx-manager nyx-db 2>/dev/null || true ;;
esac
