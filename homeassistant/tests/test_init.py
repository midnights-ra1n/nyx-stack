"""Run from homeassistant/: pip install pytest-homeassistant-custom-component, then python -m pytest."""

from homeassistant import config_entries
from homeassistant.const import CONF_TOKEN, CONF_URL, CONF_VERIFY_SSL
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import device_registry as dr, entity_registry as er
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.nyx.const import CONF_ENTITIES, CONF_SCAN_MINUTES, DOMAIN

URL = "http://nyx.lan:8080"
PUSH = f"{URL}/api/integrations/power/push"
SUMMARY = f"{URL}/api/integrations/ha/summary"
DATA = {CONF_URL: URL, CONF_TOKEN: "t0k", CONF_VERIFY_SSL: True}
LAB = {
    "status": "warn", "hosts_online": 7, "hosts_total": 8, "hosts_offline": 1, "offline": ["pve2"],
    "alerts": 2, "alerts_crit": 0, "problems": [{"severity": "warn", "message": "pve2 is offline"}],
    "hosts_to_update": 3, "hosts_updating": 0, "probes_total": 12, "probes_down": 0, "down": [],
    "containers_running": 24, "containers_total": 25, "availability_7d": 99.98, "cpu": 12.5, "mem": 40.1,
}


def _pushes(aioclient_mock) -> list:
    return [c for c in aioclient_mock.mock_calls if c[0] == "POST"]


async def test_flow_checks_the_token_then_creates_the_entry(hass: HomeAssistant, aioclient_mock) -> None:
    hass.states.async_set("sensor.rack_power", "42", {"device_class": "power", "unit_of_measurement": "W"})
    aioclient_mock.post(PUSH, status=401)
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": config_entries.SOURCE_USER})
    form = {CONF_URL: URL + "/", CONF_TOKEN: " t0k ", CONF_VERIFY_SSL: True, CONF_ENTITIES: ["sensor.rack_power"]}
    result = await hass.config_entries.flow.async_configure(result["flow_id"], form)
    assert result["errors"] == {"base": "invalid_auth"}

    aioclient_mock.clear_requests()
    aioclient_mock.post(PUSH, json={"accepted": 0})
    aioclient_mock.get(SUMMARY, json=LAB)
    result = await hass.config_entries.flow.async_configure(result["flow_id"], form)
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"] == {CONF_URL: URL, CONF_TOKEN: "t0k", CONF_VERIFY_SSL: True}
    assert result["options"] == {CONF_ENTITIES: ["sensor.rack_power"]}


async def test_a_plug_goes_with_its_device_name_and_counter(hass: HomeAssistant, aioclient_mock) -> None:
    entry = MockConfigEntry(domain=DOMAIN, data={CONF_URL: URL, CONF_TOKEN: "t0k", CONF_VERIFY_SSL: True}, options={CONF_ENTITIES: ["sensor.rack_power"]})
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(config_entry_id=entry.entry_id, identifiers={("meross_lan", "plug1")}, name="Rack")
    ents = er.async_get(hass)
    ents.async_get_or_create("sensor", "meross_lan", "p", suggested_object_id="rack_power", device_id=device.id, original_device_class="power")
    ents.async_get_or_create("sensor", "meross_lan", "e", suggested_object_id="rack_energy", device_id=device.id, original_device_class="energy", capabilities={"state_class": "total_increasing"})
    ents.async_get_or_create("sensor", "meross_lan", "d", suggested_object_id="rack_energy_today", device_id=device.id, original_device_class="energy", capabilities={"state_class": "measurement"})
    ents.async_get_or_create("sensor", "meross_lan", "v", suggested_object_id="rack_voltage", device_id=device.id, original_device_class="voltage")
    hass.states.async_set("sensor.rack_power", "0.25", {"unit_of_measurement": "kW"})
    hass.states.async_set("sensor.rack_energy", "1500", {"unit_of_measurement": "Wh"})
    hass.states.async_set("sensor.rack_energy_today", "3", {"unit_of_measurement": "kWh"})
    hass.states.async_set("sensor.rack_voltage", "unavailable", {"unit_of_measurement": "V"})
    aioclient_mock.post(PUSH, json={"accepted": 1})
    aioclient_mock.get(SUMMARY, json=LAB)

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    method, url, body, headers = _pushes(aioclient_mock)[-1]
    assert str(url) == PUSH and headers["Authorization"] == "Bearer t0k"
    assert body == {"plugs": [{"name": "Rack", "watts": 250.0, "kwh": 1.5}]}
    assert await hass.config_entries.async_unload(entry.entry_id)


async def test_the_summary_makes_a_few_sensors(hass: HomeAssistant, aioclient_mock) -> None:
    entry = MockConfigEntry(domain=DOMAIN, data=DATA, options={CONF_ENTITIES: []})
    entry.add_to_hass(hass)
    aioclient_mock.post(PUSH, json={"accepted": 0})
    aioclient_mock.get(SUMMARY, json=LAB)

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    ids = {e.translation_key: e.entity_id for e in er.async_entries_for_config_entry(er.async_get(hass), entry.entry_id)}
    status = hass.states.get(ids["status"])
    assert status.state == "warn"
    # The card reads everything from this one entity.
    assert status.attributes["offline"] == ["pve2"] and status.attributes["url"] == URL
    assert hass.states.get(ids["hosts_online"]).state == "7"
    assert hass.states.get(ids["hosts_online"]).attributes["total"] == 8
    assert hass.states.get(ids["alerts"]).attributes["problems"][0]["message"] == "pve2 is offline"
    assert hass.states.get(ids["availability_7d"]).state == "99.98"
    get = next(c for c in aioclient_mock.mock_calls if c[0] == "GET")
    assert get[3]["Authorization"] == "Bearer t0k"
    assert await hass.config_entries.async_unload(entry.entry_id)


async def test_a_monitor_down_or_too_old_still_sends_the_plugs(hass: HomeAssistant, aioclient_mock) -> None:
    entry = MockConfigEntry(domain=DOMAIN, data=DATA, options={CONF_ENTITIES: []})
    entry.add_to_hass(hass)
    aioclient_mock.post(PUSH, json={"accepted": 0})
    aioclient_mock.get(SUMMARY, status=404)

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    assert _pushes(aioclient_mock), "the plugs go on"
    status = next(e for e in er.async_entries_for_config_entry(er.async_get(hass), entry.entry_id) if e.translation_key == "status")
    assert hass.states.get(status.entity_id).state == "unavailable"
    assert await hass.config_entries.async_unload(entry.entry_id)


async def test_options_set_how_often_the_summary_is_read(hass: HomeAssistant, aioclient_mock) -> None:
    entry = MockConfigEntry(domain=DOMAIN, data=DATA, options={CONF_ENTITIES: []})
    entry.add_to_hass(hass)
    aioclient_mock.post(PUSH, json={"accepted": 0})
    aioclient_mock.get(SUMMARY, json=LAB)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.runtime_data.update_interval.total_seconds() == 300, "five minutes by default"

    result = await hass.config_entries.options.async_init(entry.entry_id)
    result = await hass.config_entries.options.async_configure(result["flow_id"], {CONF_ENTITIES: [], CONF_SCAN_MINUTES: 2})
    await hass.async_block_till_done()
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert entry.runtime_data.update_interval.total_seconds() == 120
    assert await hass.config_entries.async_unload(entry.entry_id)
