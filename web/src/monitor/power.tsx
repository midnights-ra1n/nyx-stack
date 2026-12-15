import { PowerPage, MONITOR_POWER } from "../ui/power"
import { t } from "../ui/i18n"
import { useApi } from "../ui/lib"
import { Link } from "../ui/shell"
import { UpsPanel } from "./hardware"

/** The plugs, from Meross or Home Assistant, priced; the UPS under them. */
export function Power() {
  const ups = useApi<any[]>("/api/ups")
  return <PowerPage src={MONITOR_POWER} title="Power use" extra={!!ups.data?.length && <UpsPanel ups={ups.data} hosts />}
    empty={<>{t("No plug yet. Sign in to Meross in Settings, Integrations, or send readings from Home Assistant.")} <Link to="/settings" className="text-accent">{t("Settings")}</Link></>} />
}
