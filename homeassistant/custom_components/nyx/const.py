"""Constants of the Nyx integration."""

DOMAIN = "nyx"
CONF_ENTITIES = "entities"
PUSH_PATH = "/api/integrations/power/push"
# Home Assistant tells nothing while a value holds still: this keeps Nyx counting.
HEARTBEAT_S = 30
# Changes close together go in one request.
DEBOUNCE_S = 2
SUMMARY_PATH = "/api/integrations/ha/summary"
# How often the dashboard summary is read, in minutes.
CONF_SCAN_MINUTES = "scan_minutes"
DEFAULT_SCAN_MINUTES = 5
# The Lovelace card, served by the integration itself: nothing to add to the resources.
CARD_URL = "/nyx_static/nyx-summary-card.js"
