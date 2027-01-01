# Nyx agent

Sends this machine to your Nyx monitor: CPU, memory, network, disk space, temperature, the
apps with what they use, the updates on offer, and the warnings and errors of Home Assistant.

1. In the monitor, choose **Add host**, give it a name, then open the **Home Assistant OS**
   tab.
2. Copy the address, the token and the key into the **Configuration** tab here, and save.
3. Start the app. The monitor says when the host is online.

On a physical machine, choose the type `physical`. For the health of its disks (SMART), also
turn **Protection mode** off on the **Info** tab: the app needs it to talk to the disks.

Full guide: https://github.com/midnights-ra1n/nyx-stack/blob/stable/docs/home-assistant.md
