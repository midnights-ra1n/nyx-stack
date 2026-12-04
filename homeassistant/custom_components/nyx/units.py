"""Readings in the units Nyx expects. No Home Assistant import, so it is tested alone."""

from __future__ import annotations

# Factor to the target unit, by the unit a sensor reports. An unknown unit is refused
# rather than guessed.
WATTS = {"W": 1.0, "kW": 1000.0, "mW": 0.001}
KWH = {"kWh": 1.0, "Wh": 0.001, "MWh": 1000.0}
VOLTS = {"V": 1.0, "mV": 0.001}
AMPS = {"A": 1.0, "mA": 0.001}


def convert(state: str | None, unit: str | None, factors: dict[str, float]) -> float | None:
    """The state as a number in the target unit, or None when unknown or unavailable."""
    if state is None or unit not in factors:
        return None
    try:
        value = float(state) * factors[unit]
    except ValueError:
        return None
    return value if value == value and abs(value) != float("inf") else None
