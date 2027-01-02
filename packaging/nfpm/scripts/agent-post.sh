#!/bin/sh
set -eu
# In an image being built nothing runs: the helper does the rest when it first starts.
[ -d /run/systemd/system ] || { systemctl enable nyx-agent-helper nyx-agent; exit 0; }
systemctl daemon-reload
# The user it runs as, and its two services. Without settings they wait for `nyx-agent configure`.
nyx-agent setup
