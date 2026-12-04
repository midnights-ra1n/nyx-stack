# Home Assistant

The **Nyx** integration for Home Assistant sends the power plugs Home Assistant knows to a
Nyx monitor: their draw, their energy counter, their voltage and their current. Any brand
works, as long as Home Assistant has a power sensor for it: Meross (through
[meross_lan](https://github.com/krahabb/meross_lan)), Shelly, TP-Link Tapo and Kasa, Zigbee or
Z-Wave plugs, a whole-house meter.

Nyx then shows each plug live on the monitor, keeps its history, and the
[manager's costs](manager.md#costs) price what it used, with
[EDF Tempo](integrations.md#edf-tempo) and off-peak hours when they apply.

- [What it sends, and how often](#what-it-sends-and-how-often)
- [Requirements](#requirements)
- [Install](#install)
- [Set up](#set-up)
- [Names: matching the manager's devices](#names-matching-the-managers-devices)
- [Change the plugs sent](#change-the-plugs-sent)
- [Update](#update)
- [Remove](#remove)
- [How Nyx counts energy](#how-nyx-counts-energy)
- [Security](#security)
- [Troubleshooting](#troubleshooting)
- [Reference: the push API](#reference-the-push-api)
- [Development](#development)

## What it sends, and how often

For each **power sensor** you tick (device class `power`), the integration also looks at the
other sensors of the same Home Assistant device:

| Sensor of the device | Sent as | Used for |
| --- | --- | --- |
| Power, in W, kW or mW | `watts` | The live draw, and the energy between two readings |
| Energy, in Wh, kWh or MWh, that only grows (`total_increasing` or `total`) | `kwh` | The energy used, exactly |
| Voltage, in V or mV | `volts` | Shown live, and in [Grafana](grafana.md) as `nyx_power_volts` |
| Current, in A or mA | `amps` | Shown live, and in Grafana as `nyx_power_amps` |

An energy sensor that starts again from zero each day (`measurement` state class, such as
"energy today") is left out: Nyx would read every midnight as a reset. A value that is
`unavailable`, `unknown`, not a number or in a unit the integration does not know is not
sent; a plug without a usable power value is skipped for that round.

The integration sends:

- **two seconds after a power sensor changes**, with every change that came in meanwhile in
  the same request;
- **every 30 seconds** in any case, because Home Assistant says nothing while a value holds
  still, and Nyx must keep counting.

One request carries every plug. Nothing is kept on disk on the Home Assistant side, and no
entity is created there.

## Requirements

- Home Assistant **2024.12 or later**, any installation type: Home Assistant OS, Container,
  Supervised or Core.
- A Nyx monitor that Home Assistant can reach over HTTP or HTTPS. Nyx never connects to Home
  Assistant, so Home Assistant can be on another network, as long as it can reach the
  monitor.
- A Nyx monitor from the same release as the integration, or a later one: older monitors do
  not accept the readings.

## Install

The integration is not in HACS: it is installed by hand, by copying one folder.

1. Download `nyx-home-assistant.zip` from the
   [latest release](https://github.com/midnights-ra1n/nyx-stack/releases/latest). Take the
   release that matches your monitor.
2. Unzip it into the `custom_components` folder of Home Assistant's configuration folder
   (`/config` on Home Assistant OS). You must end up with:

   ```text
   config/
   └── custom_components/
       └── nyx/
           ├── __init__.py
           ├── config_flow.py
           ├── manifest.json
           └── ...
   ```

   Any of these works:

   - **Terminal & SSH** or **Advanced SSH** add-on, or SSH to the machine:

     ```sh
     cd /config && mkdir -p custom_components && cd custom_components
     wget https://github.com/midnights-ra1n/nyx-stack/releases/latest/download/nyx-home-assistant.zip
     unzip -o nyx-home-assistant.zip && rm nyx-home-assistant.zip
     ```

   - **Samba share** add-on: open `\\homeassistant\config` from your computer, create
     `custom_components` if it is missing, and drop the `nyx` folder in it.
   - **Studio Code Server** or **File editor** add-on: upload the zip into
     `custom_components` and unzip it there (Studio Code Server has a terminal).
   - **Home Assistant Container**: unzip into the folder mounted as `/config`.

3. **Restart Home Assistant**: Settings, System, the power button at the top right, Restart
   Home Assistant. A reload of the YAML is not enough for a new integration.

## Set up

1. In the **Nyx monitor**, open **Settings, Integrations, Home Assistant**.
   - Copy the **address** shown there. It is the address of the page you are on: if Home
     Assistant reaches the monitor at another one (an internal name, another port), use that
     instead.
   - Click **Create Home Assistant token** and copy the token. It is shown once. Creating
     another one replaces it, and the old one stops working at once.
2. In **Home Assistant**, open **Settings, Devices and services, Add integration**, and search
   for **Nyx**. If it is not listed, the folder is in the wrong place or Home Assistant was not
   restarted; clearing the browser cache can help too.
3. Fill in the form:

   | Field | What to put |
   | --- | --- |
   | Monitor address | The address from step 1, such as `https://nyx.home.lan` |
   | Home Assistant token | The token from step 1 |
   | Check the HTTPS certificate | Leave ticked. Untick only for a self-signed certificate on your own network |
   | Plugs to send | The power sensors to send. Every power sensor is ticked to begin with |

4. **Submit**. The integration sends an empty request first: a wrong address or token is
   reported in the form, and nothing is saved.

Within a few seconds the plugs show on the monitor: the **Power** panel of the overview (turn
it on with **Customize** if it is hidden), and the **Power plugs** dataset in charts, wall
displays and status pages.

## Names: matching the manager's devices

Each plug is sent under the **name of its Home Assistant device**, as you renamed it
(Settings, Devices and services, Devices) or as the integration that made it named it. A
device that has several of the ticked power sensors, such as a power strip with one sensor per
outlet, sends each outlet under the **name of its sensor** instead, and without the energy
counter, which could belong to any outlet.

To price a plug in the [manager's costs](manager.md#costs), open the device in the manager,
**Management, Power**, and type that name in **Plug**. Case does not matter.

If Nyx also reads a [Meross plug directly](integrations.md#meross-plugs) under the same name,
both sources feed one plug and their readings mix. Keep each plug in one place: either read
by Nyx, or sent by Home Assistant.

## Change the plugs sent

Home Assistant, **Settings, Devices and services, Nyx, Configure**: tick or untick power
sensors and submit. The integration restarts with the new list. A plug that is no longer sent
leaves the live view of the monitor after three minutes; its history stays.

To change the address or the token, remove the integration and add it again.

## Update

Download the zip of the new release, unzip it over the old `nyx` folder (the `-o` of `unzip`
overwrites), and restart Home Assistant. The version installed shows on the integration's
card, and in `custom_components/nyx/manifest.json`.

## Remove

Remove the integration in **Settings, Devices and services, Nyx**, three dots, Delete. Then
delete `config/custom_components/nyx` and restart Home Assistant. In Nyx, creating a new token
makes the old one useless, should a copy of it remain somewhere.

## How Nyx counts energy

Nyx keeps, for every plug, the energy it used since the last time it wrote to the history,
which it does every five minutes:

- With an **energy counter**, the energy is the counter's increase between two readings.
  That is what the plug itself measured, so it stays exact even if Home Assistant or the
  network was down for a while: the next reading covers the gap. If the counter goes back
  (the plug was reset or replaced), that one step is counted from the draw instead.
- Without one, the energy is the **draw over time**: the average of two readings times the
  time between them. A gap longer than fifteen minutes is not bridged, since nobody knows
  what happened in it.

The history stores the mean draw over each five minutes, so that a sample times five minutes
is the energy used. After a week, samples are merged by the hour, as for every other
metric. The [manager's costs](manager.md#costs) split each day into peak and off-peak hours
from these samples.

## Security

- **Home Assistant pushes; Nyx never reaches into Home Assistant.** No Home Assistant token or
  password is given to Nyx.
- The Nyx token only allows sending plug readings: it cannot read anything from Nyx, nor
  change any setting. Nyx keeps a hash of it, not the token.
- Readings are checked on arrival: at most 500 plugs per request, names of at most 120
  characters, no negative, infinite or absurd values (more than 100 kW, 1 000 V, 500 A).
- Use HTTPS when Home Assistant and Nyx are not on the same trusted network: the token
  travels in each request.

## Troubleshooting

**Nyx is not in the list of integrations.** The folder must be
`config/custom_components/nyx/` with `manifest.json` directly inside, not
`custom_components/nyx/nyx/` nor `custom_components/nyx-home-assistant/`. Restart Home
Assistant after copying, then reload the page without the cache.

**"Cannot reach Nyx at this address."** From Home Assistant, the address must open the
monitor: try it in a browser on the same network, and with `curl` from the Terminal add-on.
Mind `http` and `https`, and the port. A self-signed certificate needs the certificate check
unticked.

**"Nyx refused the token."** The token was replaced by a newer one, or pasted with a missing
character. Create a new one in Nyx and set the integration up again.

**Plugs do not show in Nyx.** Open Home Assistant's logs (Settings, System, Logs) and search
for `nyx`: the integration writes one warning when sending starts failing, and one line when
it works again. In Nyx, the **Power plugs** dataset lists what came in, with its source.

**A plug has no energy counter in Nyx.** Its device has no energy sensor that only grows, or
it has several ticked power sensors. Nyx then counts from the draw, which is close but not
exact. Some integrations offer a total energy sensor that is disabled by default: enable it
in the device's page.

**The energy is too high or too low.** Check the unit of the energy sensor in Home
Assistant: a sensor that says kWh but holds Wh is sent as it says.

## Reference: the push API

The integration uses one call, which anything else can use too:

```http
POST /api/integrations/power/push
Authorization: Bearer <token>
Content-Type: application/json

{"plugs": [{"name": "Rack", "watts": 182.4, "kwh": 1534.27, "volts": 231.2, "amps": 0.83}]}
```

`name` and `watts` are required, the rest is optional. `kwh` must be a counter that only grows.
Nyx dates the readings itself, on arrival. The answer is `{"accepted": 1}`; `401` for a wrong
token, `400` with a reason for invalid values. An empty list only checks the token. The token
is created with `POST /api/integrations/power/token` (signed in), as the settings page does.
See the [HTTP API](api.md).

## Development

The integration lives in
[`homeassistant/custom_components/nyx/`](../homeassistant/custom_components/nyx/). Units are
converted in `units.py`, which imports nothing from Home Assistant, and `make test` checks it.
The full tests run against a real Home Assistant:

```sh
cd homeassistant
python3 -m venv .venv && .venv/bin/pip install pytest-homeassistant-custom-component
.venv/bin/python -m pytest
```

They set the integration up through its form, and check what it sends for a plug with its
energy counter, a daily counter it must ignore and an unavailable voltage.
