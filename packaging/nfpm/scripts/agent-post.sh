#!/bin/sh
set -eu
systemctl daemon-reload
# The user it runs as, and its two services. Without settings they wait for `nyx-agent configure`.
nyx-agent setup
