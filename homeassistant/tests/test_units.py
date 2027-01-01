"""Run with: python3 homeassistant/tests/test_units.py"""

import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).parents[1] / "custom_components" / "nyx"))
from units import AMPS, KWH, WATTS, convert  # noqa: E402

assert convert("1.5", "kW", WATTS) == 1500.0
assert convert("250", "Wh", KWH) == 0.25
assert convert("81", "mA", AMPS) == 0.081
assert convert("unavailable", "W", WATTS) is None
assert convert("12", None, WATTS) is None
assert convert("12", "BTU/h", WATTS) is None
assert convert("nan", "W", WATTS) is None
assert convert(None, "W", WATTS) is None

# Home Assistant pulls the image tagged with the app's version, which each release bumps.
root = pathlib.Path(__file__).parents[2]
released = re.search(r'^version = "(.*)"', (root / "Cargo.toml").read_text(), re.M)[1]
assert f'version: "{released}"' in (root / "homeassistant/nyx_agent/config.yaml").read_text()
print("ok")
