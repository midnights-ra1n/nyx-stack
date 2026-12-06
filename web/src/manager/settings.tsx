import { ArchiveBoxIcon, ArrowPathIcon, BellIcon, CircleStackIcon, Cog6ToothIcon, PuzzlePieceIcon, ShieldCheckIcon } from "@heroicons/react/24/outline"
import { useState } from "react"
import { Button, Mono, Panel } from "../ui/components"
import { api } from "../ui/lib"
import { AboutPanel, AccountSettings, ApiTokenSettings, BackupSettings, AppearanceSettings, McpSettings, NotificationSettings, PasskeySettings, ProxmoxSettings, SettingForm, SettingsPage, SystemUpdates } from "../ui/settings"
import { NextDnsSettings } from "../ui/nextdns"
import { SharesSettings } from "./records"
import { t } from "../ui/i18n"

// Licences are left out: their keys are secrets.
const INVENTORY = ["hardware", "components", "virtual_assets", "subnets", "ip_addresses", "vlans", "vrfs", "routes", "ports", "dns_records", "relations", "backups", "runbooks", "deployments", "interventions", "decisions", "map_nodes", "map_links"]

/** These collections hold no secrets, so the file is safe to pass around. */
async function exportInventory() {
  const out: Record<string, unknown[]> = {}
  for (const c of INVENTORY) {
    out[c] = []
    for (let page = 1; ; page++) {
      const { items, totalItems } = await api(`/api/c/${c}?perPage=500&page=${page}`)
      out[c].push(...items)
      if (!items.length || out[c].length >= totalItems) break
    }
  }
  const a = document.createElement("a")
  a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 2)], { type: "application/json" }))
  a.download = `nyx-inventory-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(a.href)
}

function Sync() {
  const [note, setNote] = useState("")
  const run = async (f: () => Promise<string>) => {
    setNote("Working…")
    try { setNote(await f()) } catch (e) { setNote((e as Error).message) }
  }
  return (
    <Panel title={t("Synchronisation")}>
      <div className="flex flex-col gap-3">
        <p className="text-fg2">{t("Nextcloud syncs every 30 seconds without you doing anything.")}</p>
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => run(async () => { const o = await api("/api/monitor/overview"); return o ? `Connected: ${o.hosts_total} hosts.` : "No monitor linked." })}>{t("Test the monitor link")}</Button>
          <Button onClick={() => run(async () => { await api("/api/sync", { method: "POST" }); return "Synchronised." })}>{t("Sync now")}</Button>
          <span className="text-[13px] text-fg2">{note}</span>
        </div>
      </div>
    </Panel>
  )
}

function Data() {
  const [note, setNote] = useState("")
  const save = async () => { setNote(""); try { await exportInventory() } catch (e) { setNote((e as Error).message) } }
  return (
    <>
      <Panel title={t("Export the inventory")}>
        <div className="flex flex-col gap-3">
          <p className="text-fg2">{t("Hardware, virtual assets, IPAM, deployments, interventions and the network map as one JSON file. Nothing secret is included. This is for reading or for another tool: restoring goes through a backup.")}</p>
          <div className="flex items-center gap-3"><Button onClick={save}>{t("Download JSON")}</Button><span className="text-[13px] text-fg2">{note}</span></div>
        </div>
      </Panel>
      <Panel title={t("Backups")}>
        <p className="text-fg2">{t("Everything durable is in the data directory:")} <Mono>{"/var/lib/nyx/manager"}</Mono> {t("with packages, the")} <Mono>{"manager-data"}</Mono> {t("volume with Docker. Stop the server before copying it, or use a tool that can copy a live SQLite database.")}</p>
      </Panel>
    </>
  )
}

/** The reverse proxies whose hosts the DNS records follow, both ways. */
function ProxySettings() {
  const common = [
    { key: "address", label: "Address its names point to", hint: "The proxy's IP, written as the value of the DNS records it brings, such as 10.0.0.3." },
    { key: "source", label: "DNS server for its names", hint: "Written as Kept in on the records it brings. NextDNS sends them to the rewrites when they are synced." },
    { key: "insecure", label: "Accept a self-signed certificate", type: "checkbox" },
  ]
  return (
    <>
      <SettingForm title="Nginx Proxy Manager" setting="proxy_npm" needs={["url", "user", "password"]} fields={[
        { key: "url", label: "Address", hint: "Its admin interface, for example http://10.0.0.3:81." },
        { key: "user", label: "Email" }, { key: "password", label: "Password", type: "password", hint: "Prefer a user of its own with the proxy hosts permission only." }, ...common]} />
      <SettingForm title="Caddy" setting="proxy_caddy" needs={["url"]} fields={[
        { key: "url", label: "Admin API address", hint: "For example http://10.0.0.3:2019. Caddy answers it from localhost only by default: set admin 0.0.0.0:2019 with origins naming this server, and keep the port off the internet, as it has no password." },
        { key: "server", label: "Server", hint: "The HTTP server new routes go to, such as srv0. Empty: the one listening on :443." }, ...common]}>
        <p className="text-fg2">{t("Changes go to Caddy's running configuration. With a Caddyfile, start Caddy with --resume or copy them into the file, or the next reload undoes them.")}</p>
      </SettingForm>
      <SettingForm title="Zoraxy" setting="proxy_zoraxy" needs={["url", "user", "password"]} fields={[
        { key: "url", label: "Address", hint: "Its web interface, for example http://10.0.0.3:8000." },
        { key: "user", label: "User" }, { key: "password", label: "Password", type: "password" }, ...common]} />
    </>
  )
}

export function Settings() {
  return (
    <SettingsPage sections={[
      { id: "general", label: "General", icon: Cog6ToothIcon, description: "This server, its look on this device, and when it reminds you.", body: <>
        <AboutPanel />
        <AppearanceSettings />
        <SettingForm title={t("Reminders")} setting="reminders" fields={[
          { key: "task_days", label: "Remind tasks and planned deployments, days before", type: "number", hint: "1 by default. The reminder is one notification of type task." },
          { key: "warranty_days", label: "Show ending warranties, days before", type: "number", hint: "60 by default. They appear on the overview." },
          { key: "license_days", label: "Remind licences and subscriptions, days before they end", type: "number", hint: "30 by default." },
          { key: "restore_months", label: "Remind a restore test once the last one is older than, in months", type: "number", hint: "6 by default. At most one reminder a month per backup." }]} />
      </> },
      { id: "integrations", label: "Integrations", icon: PuzzlePieceIcon, description: "Optional links to the services around the manager.", body: <>
        <SettingForm title={t("Nyx Monitor")} setting="link" needs={["url", "token"]} fields={[
          { key: "url", label: "Monitor URL", hint: "For example https://monitor.lan:8081." },
          { key: "token", label: "Link token", type: "password", hint: "Create it in the monitor, under Settings, Integrations." },
          { key: "relay_key", label: "Monitor's relay key", type: "password", hint: "Only when the URL above is the monitor's Cloudflare relay: the part after #relay= of the link in the monitor's Settings, This server. Calls are then sealed, so Cloudflare cannot read them." }]}>
          <p className="text-fg2">{t("Shows the fleet's health, EDF Tempo and the pipelines on the overview. It only reads: the monitor's hosts stay in the monitor.")}</p>
        </SettingForm>
        <SettingForm title={t("Nextcloud tasks")} setting="nextcloud" needs={["url", "user", "password", "calendar"]} fields={[
          { key: "url", label: "Nextcloud URL" }, { key: "user", label: "User" },
          { key: "password", label: "App password", type: "password" },
          { key: "calendar", label: "Calendar", hint: "The name in the calendar's link, for example personal." }]} />
        <ProxmoxSettings />
        <NextDnsSettings rewrites />
        <ProxySettings />
        <Sync />
      </> },
      { id: "notifications", label: "Notifications", icon: BellIcon, description: "Channels say where a message goes, rules say what and when.", body: <NotificationSettings /> },
      { id: "security", label: "Security", icon: ShieldCheckIcon, description: "Your account, and what can reach this server without it.", body: <><AccountSettings /><PasskeySettings /><McpSettings /><ApiTokenSettings /><SharesSettings /></> },
      { id: "backup", label: "Backup", icon: ArchiveBoxIcon, description: "Everything needed to rebuild this server elsewhere.", body: <BackupSettings /> },
      { id: "data", label: "Data", icon: CircleStackIcon, description: "Get your data out, and keep it safe.", body: <Data /> },
      { id: "updates", label: "Updates", icon: ArrowPathIcon, description: "The version of this server.", body: <SystemUpdates /> },
    ]} />
  )
}
