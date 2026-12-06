#!/bin/sh
# Compiles the models and the decode checks for macOS, then runs them.
set -eu
cd "$(dirname "$0")/.."
swiftc -Onone \
  Nyx/Design/Theme.swift \
  Nyx/Net/APIClient.swift \
  Nyx/Net/NyxClient.swift \
  Nyx/Net/Inventory.swift \
  tools/DecodeCheck.swift \
  -o /tmp/nyx-decode-check
/tmp/nyx-decode-check
