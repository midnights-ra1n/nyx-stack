"""Nyx: sends the power plugs Home Assistant knows to a Nyx monitor, and reads back a short
summary of the lab for the dashboard.

Each selected power sensor becomes one plug, named after its device so it matches the
plug a Nyx Manager device names. The energy, voltage and current sensors of the same
device go with it: Nyx counts energy from the plug's own kWh counter when there is one,
which is exact, else from the draw between readings.
"""

from __future__ import annotations

import logging
from datetime import timedelta
from pathlib import Path

import aiohttp

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.const import CONF_TOKEN, CONF_URL, CONF_VERIFY_SSL
from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.event import async_call_later, async_track_state_change_event, async_track_time_interval
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from homeassistant.loader import async_get_integration

from .const import CARD_URL, DOMAIN, CONF_ENTITIES, CONF_SCAN_MINUTES, DEBOUNCE_S, DEFAULT_SCAN_MINUTES, HEARTBEAT_S, PUSH_PATH, SUMMARY_PATH
from .units import AMPS, KWH, VOLTS, WATTS, convert

_LOGGER = logging.getLogger(__name__)
PLATFORMS = [Platform.SENSOR]


def _siblings(hass: HomeAssistant, power_ids: list[str]) -> list[tuple[str, dict[str, str]]]:
    """Each power sensor with its name and the energy, voltage and current sensors of its device."""
    ents, devs = er.async_get(hass), dr.async_get(hass)
    entries = {eid: ents.async_get(eid) for eid in power_ids}
    per_device: dict[str, int] = {}
    for e in entries.values():
        if e and e.device_id:
            per_device[e.device_id] = per_device.get(e.device_id, 0) + 1
    plugs = []
    for eid, entry in entries.items():
        state = hass.states.get(eid)
        name = (state.name if state else None) or eid
        found = {"power": eid}
        # A strip with several outlets shares one device: each outlet keeps its own name and
        # energy would be ambiguous, so only a device with one selected outlet takes its name.
        if entry and entry.device_id and per_device[entry.device_id] == 1:
            device = devs.async_get(entry.device_id)
            if device:
                name = device.name_by_user or device.name or name
            for e in er.async_entries_for_device(ents, entry.device_id):
                kind = e.device_class or e.original_device_class
                if e.domain != "sensor" or e.disabled_by or kind not in ("energy", "voltage", "current") or kind in found:
                    continue
                # Only a counter that keeps growing; a daily one would be read as resets.
                if kind == "energy" and (e.capabilities or {}).get("state_class") not in ("total", "total_increasing"):
                    continue
                found[kind] = e.entity_id
        plugs.append((name, found))
    return plugs


def _reading(hass: HomeAssistant, name: str, ids: dict[str, str]) -> dict | None:
    def value(kind: str, factors: dict[str, float]) -> float | None:
        state = hass.states.get(ids[kind]) if kind in ids else None
        return convert(state.state, state.attributes.get("unit_of_measurement"), factors) if state else None

    watts = value("power", WATTS)
    if watts is None:
        return None
    reading = {"name": name, "watts": max(watts, 0.0)}
    for key, kind, factors in (("kwh", "energy", KWH), ("volts", "voltage", VOLTS), ("amps", "current", AMPS)):
        v = value(kind, factors)
        if v is not None and v >= 0:
            reading[key] = v
    return reading


async def push(hass: HomeAssistant, url: str, token: str, verify_ssl: bool, plugs: list[dict]) -> int:
    """Sends the readings and returns the HTTP status."""
    session = async_get_clientsession(hass, verify_ssl=verify_ssl)
    async with session.post(
        url.rstrip("/") + PUSH_PATH,
        json={"plugs": plugs},
        headers={"Authorization": f"Bearer {token}"},
        timeout=aiohttp.ClientTimeout(total=10),
    ) as res:
        return res.status


async def fetch_summary(hass: HomeAssistant, url: str, token: str, verify_ssl: bool) -> dict:
    """The lab in a few figures, as the monitor sums it up."""
    session = async_get_clientsession(hass, verify_ssl=verify_ssl)
    try:
        async with session.get(
            url.rstrip("/") + SUMMARY_PATH,
            headers={"Authorization": f"Bearer {token}"},
            timeout=aiohttp.ClientTimeout(total=10),
        ) as res:
            if res.status == 404:
                raise UpdateFailed("This Nyx monitor is too old for the summary: update it")
            if res.status == 401:
                raise UpdateFailed("Nyx refused the token: create a new one and set the integration up again")
            res.raise_for_status()
            return await res.json()
    except (aiohttp.ClientError, TimeoutError) as err:
        raise UpdateFailed(f"Cannot reach Nyx: {err}") from err


async def _serve_card(hass: HomeAssistant) -> None:
    """Serves the Lovelace card once, and loads it in every dashboard."""
    if hass.data.get(CARD_URL) or not hass.http:
        return
    from homeassistant.components.http import StaticPathConfig

    path = Path(__file__).parent / "nyx-summary-card.js"
    await hass.http.async_register_static_paths([StaticPathConfig(CARD_URL, str(path), True)])
    if "frontend" in hass.config.components:
        from homeassistant.components.frontend import add_extra_js_url

        # The version in the address makes browsers take the new card after an update.
        add_extra_js_url(hass, f"{CARD_URL}?v={(await async_get_integration(hass, DOMAIN)).version}")
    hass.data[CARD_URL] = True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    url, token, verify_ssl = entry.data[CONF_URL], entry.data[CONF_TOKEN], entry.data[CONF_VERIFY_SSL]
    entry.runtime_data = DataUpdateCoordinator(
        hass,
        _LOGGER,
        config_entry=entry,
        name="Nyx summary",
        update_interval=timedelta(minutes=entry.options.get(CONF_SCAN_MINUTES, DEFAULT_SCAN_MINUTES)),
        update_method=lambda: fetch_summary(hass, url, token, verify_ssl),
    )
    # Not the first refresh that raises: a monitor down must not stop the plugs from being sent.
    await entry.runtime_data.async_refresh()
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    await _serve_card(hass)
    power_ids: list[str] = entry.options.get(CONF_ENTITIES, [])
    pending = None
    failing = False

    async def send(_now=None) -> None:
        nonlocal pending, failing
        pending = None
        plugs = [r for name, ids in _siblings(hass, power_ids) if (r := _reading(hass, name, ids))]
        try:
            status = await push(hass, url, token, verify_ssl, plugs)
            if status >= 400:
                raise RuntimeError(f"Nyx answered with status {status}")
        except (aiohttp.ClientError, TimeoutError, RuntimeError) as err:
            # Once per outage, not every 30 seconds.
            if not failing:
                _LOGGER.warning("Cannot send the plugs to Nyx: %s", err)
            failing = True
            return
        if failing:
            _LOGGER.info("Sending the plugs to Nyx again")
        failing = False

    @callback
    def changed(_event: Event) -> None:
        nonlocal pending
        if pending is None:
            pending = async_call_later(hass, DEBOUNCE_S, send)

    @callback
    def cancel_pending() -> None:
        if pending is not None:
            pending()

    entry.async_on_unload(async_track_state_change_event(hass, power_ids, changed))
    entry.async_on_unload(async_track_time_interval(hass, send, timedelta(seconds=HEARTBEAT_S)))
    entry.async_on_unload(cancel_pending)
    entry.async_on_unload(entry.add_update_listener(_reload))
    hass.async_create_task(send())
    return True


async def _reload(hass: HomeAssistant, entry: ConfigEntry) -> None:
    await hass.config_entries.async_reload(entry.entry_id)


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
