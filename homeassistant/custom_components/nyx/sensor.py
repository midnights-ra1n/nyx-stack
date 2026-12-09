"""A few sensors that sum the lab up: its state, hosts online, alerts, updates, services.

The status sensor carries the whole summary as attributes, so the Nyx card needs only it.
They are kept out of the recorder: the history holds the states, not every list of names.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity, SensorEntityDescription, SensorStateClass
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import CONF_URL, PERCENTAGE
from homeassistant.core import HomeAssistant
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity, DataUpdateCoordinator

from .const import DOMAIN

# What the monitor sums up, as the status sensor's attributes.
SUMMARY_KEYS = (
    "hosts_online", "hosts_total", "hosts_offline", "offline", "alerts", "alerts_crit", "problems",
    "hosts_to_update", "hosts_updating", "probes_total", "probes_down", "down",
    "containers_running", "containers_total", "availability_7d", "cpu", "mem",
)


@dataclass(frozen=True, kw_only=True)
class NyxSensorDescription(SensorEntityDescription):
    value: Callable[[dict], Any]
    attrs: Callable[[dict], dict] = lambda _d: {}


SENSORS = (
    NyxSensorDescription(
        key="status", translation_key="status", device_class=SensorDeviceClass.ENUM, options=["ok", "warn", "crit"],
        value=lambda d: d.get("status"), attrs=lambda d: {k: d.get(k) for k in SUMMARY_KEYS},
    ),
    NyxSensorDescription(
        key="hosts_online", translation_key="hosts_online", state_class=SensorStateClass.MEASUREMENT,
        value=lambda d: d.get("hosts_online"), attrs=lambda d: {"total": d.get("hosts_total"), "offline": d.get("offline")},
    ),
    NyxSensorDescription(
        key="alerts", translation_key="alerts", state_class=SensorStateClass.MEASUREMENT,
        value=lambda d: d.get("alerts"), attrs=lambda d: {"critical": d.get("alerts_crit"), "problems": d.get("problems")},
    ),
    NyxSensorDescription(
        key="hosts_to_update", translation_key="hosts_to_update", state_class=SensorStateClass.MEASUREMENT,
        value=lambda d: d.get("hosts_to_update"), attrs=lambda d: {"updating": d.get("hosts_updating")},
    ),
    NyxSensorDescription(
        key="probes_down", translation_key="probes_down", state_class=SensorStateClass.MEASUREMENT,
        value=lambda d: d.get("probes_down"), attrs=lambda d: {"total": d.get("probes_total"), "down": d.get("down")},
    ),
    NyxSensorDescription(
        key="containers_running", translation_key="containers_running", state_class=SensorStateClass.MEASUREMENT,
        value=lambda d: d.get("containers_running"), attrs=lambda d: {"total": d.get("containers_total")},
    ),
    NyxSensorDescription(
        key="availability_7d", translation_key="availability_7d", state_class=SensorStateClass.MEASUREMENT,
        native_unit_of_measurement=PERCENTAGE, suggested_display_precision=2, value=lambda d: d.get("availability_7d"),
    ),
)


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry, add: AddEntitiesCallback) -> None:
    add(NyxSensor(entry, d) for d in SENSORS)


class NyxSensor(CoordinatorEntity[DataUpdateCoordinator[dict]], SensorEntity):
    _attr_has_entity_name = True
    _unrecorded_attributes = frozenset({*SUMMARY_KEYS, "url", "total", "offline", "critical", "problems", "updating", "down"})
    entity_description: NyxSensorDescription

    def __init__(self, entry: ConfigEntry, description: NyxSensorDescription) -> None:
        super().__init__(entry.runtime_data)
        self.entity_description = description
        self._attr_unique_id = f"{entry.entry_id}_{description.key}"
        self._url = entry.data[CONF_URL]
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, entry.entry_id)}, name="Nyx", manufacturer="Nyx",
            entry_type=DeviceEntryType.SERVICE, configuration_url=self._url,
        )

    @property
    def native_value(self) -> Any:
        return self.entity_description.value(self.coordinator.data or {})

    @property
    def extra_state_attributes(self) -> dict:
        attrs = self.entity_description.attrs(self.coordinator.data or {})
        # The card links to the monitor.
        return {**attrs, "url": self._url} if self.entity_description.key == "status" else attrs
