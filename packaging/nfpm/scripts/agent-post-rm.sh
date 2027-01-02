#!/bin/sh
# Only dpkg's purge: its settings, the key passwords were sealed for and what was allowed without
# one, which the next install must not find. /etc/nyx may hold a server's settings too.
[ "${1:-}" = purge ] || exit 0
rm -f /etc/nyx/agent.conf /etc/nyx/agent-sudo.key /etc/nyx/agent-allow /etc/nyx/firewall.rules
rm -rf /etc/systemd/system/nyx-agent.service.d/50-nyx-sandbox.conf /run/nyx-agent-gate.json /run/nyx-agent-moved
rmdir /etc/systemd/system/nyx-agent.service.d /etc/nyx 2>/dev/null || true
userdel nyx-agent 2>/dev/null || true
