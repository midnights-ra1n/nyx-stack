"""Constants of the Nyx integration."""

DOMAIN = "nyx"
CONF_ENTITIES = "entities"
PUSH_PATH = "/api/integrations/power/push"
# Home Assistant tells nothing while a value holds still: this keeps Nyx counting.
HEARTBEAT_S = 30
# Changes close together go in one request.
DEBOUNCE_S = 2
