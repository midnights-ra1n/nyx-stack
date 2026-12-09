"""Setup from the UI: the monitor's address, its Home Assistant token and the plugs."""

from __future__ import annotations

from typing import Any
from urllib.parse import urlparse

import aiohttp
import voluptuous as vol

from homeassistant.config_entries import ConfigEntry, ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.const import CONF_TOKEN, CONF_URL, CONF_VERIFY_SSL
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import selector

from . import push
from .const import CONF_ENTITIES, CONF_SCAN_MINUTES, DEFAULT_SCAN_MINUTES, DOMAIN

ENTITIES = selector.EntitySelector(selector.EntitySelectorConfig(domain="sensor", device_class="power", multiple=True))
MINUTES = selector.NumberSelector(selector.NumberSelectorConfig(min=1, max=60, step=1, unit_of_measurement="min", mode=selector.NumberSelectorMode.BOX))


def _all_power(hass: HomeAssistant) -> list[str]:
    """Every power sensor, offered by default."""
    return [s.entity_id for s in hass.states.async_all("sensor") if s.attributes.get("device_class") == "power"]


async def _check(hass: HomeAssistant, url: str, token: str, verify_ssl: bool) -> str | None:
    """An empty push checks the address and the token."""
    try:
        status = await push(hass, url, token, verify_ssl, [])
    except (aiohttp.ClientError, TimeoutError, ValueError):
        return "cannot_connect"
    if status == 401:
        return "invalid_auth"
    return None if status < 400 else "cannot_connect"


class NyxConfigFlow(ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            url = user_input[CONF_URL].strip().rstrip("/")
            token = user_input[CONF_TOKEN].strip()
            if not url.startswith(("http://", "https://")):
                errors[CONF_URL] = "invalid_url"
            elif error := await _check(self.hass, url, token, user_input[CONF_VERIFY_SSL]):
                errors["base"] = error
            else:
                await self.async_set_unique_id(url)
                self._abort_if_unique_id_configured()
                return self.async_create_entry(
                    title=urlparse(url).netloc or url,
                    data={CONF_URL: url, CONF_TOKEN: token, CONF_VERIFY_SSL: user_input[CONF_VERIFY_SSL]},
                    options={CONF_ENTITIES: user_input[CONF_ENTITIES]},
                )
        schema = vol.Schema({
            vol.Required(CONF_URL): str,
            vol.Required(CONF_TOKEN): str,
            vol.Required(CONF_VERIFY_SSL, default=True): bool,
            vol.Required(CONF_ENTITIES): ENTITIES,
        })
        suggested = user_input or {CONF_ENTITIES: _all_power(self.hass)}
        return self.async_show_form(step_id="user", data_schema=self.add_suggested_values_to_schema(schema, suggested), errors=errors)

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:
        return NyxOptionsFlow()


class NyxOptionsFlow(OptionsFlow):
    """Change which plugs are sent, and how often the summary is read."""

    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            return self.async_create_entry(data=user_input)
        schema = vol.Schema({vol.Required(CONF_ENTITIES): ENTITIES, vol.Required(CONF_SCAN_MINUTES, default=DEFAULT_SCAN_MINUTES): MINUTES})
        return self.async_show_form(step_id="init", data_schema=self.add_suggested_values_to_schema(schema, self.config_entry.options))
