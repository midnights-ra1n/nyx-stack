# Nyx for Home Assistant

Sends the power plugs Home Assistant knows (Meross, Shelly, Tapo, Zigbee…) to a Nyx monitor:
draw, energy counter, voltage and current, as soon as they change. In return, it reads a
summary of the lab every 5 minutes, for a few sensors and the Nyx dashboard card
(`type: custom:nyx-summary-card`).

Install by hand: copy `custom_components/nyx` into Home Assistant's `config/custom_components/`,
restart Home Assistant, then **Settings, Devices and services, Add integration, Nyx**.

Full guide: [docs/home-assistant.md](../docs/home-assistant.md).
