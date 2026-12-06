// The desktop app's home page (desktop/ui/home, built by `make desktop-ui`). The language
// comes from the app's settings, so it is set before the strings load.
import "../ui/tokens.css"
import { invoke } from "./transport"

type Config = { ui?: string; monitor?: string; manager?: string }

invoke<Config>("get_config").catch((): Config => ({})).then(async (cfg) => {
  try { if (cfg.ui) localStorage.setItem("nyx.lang", cfg.ui) } catch { /* the device's language, then */ }
  const { start } = await import("./home")
  start({ monitor: !!cfg.monitor, manager: !!cfg.manager })
})
