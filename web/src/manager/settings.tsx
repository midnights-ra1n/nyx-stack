import { ArchiveBoxIcon, ArrowPathIcon, BellIcon, CircleStackIcon, Cog6ToothIcon, PuzzlePieceIcon, ShieldCheckIcon } from "@heroicons/react/24/outline"
import { AuditLog, PeopleSettings } from "../ui/accounts"
import { useState } from "react"
import { ask, Button, Check, Copy, ErrorNote, Input, Mono, Panel, Select, Status } from "../ui/components"
import { api, fmt, useApi } from "../ui/lib"
import { AboutPanel, AccountSettings, ApiTokenSettings, BackupSettings, CodeSettings, AppearanceSettings, McpSettings, NotificationSettings, PasskeySettings, ProxmoxSettings, SettingForm, SettingsPage, SystemUpdates } from "../ui/settings"
import { NextDnsSettings } from "../ui/nextdns"
import { SharesSettings } from "./records"
import { t } from "../ui/i18n"

// Licences are left out: their keys are secrets.
const INVENTORY = ["hardware", "components", "virtual_assets", "subnets", "ip_addresses", "ip_finds", "vlans", "vrfs", "routes", "ports", "dns_records", "relations", "backups", "runbooks", "deployments", "interventions", "decisions", "map_nodes", "map_links"]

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

/** A read-only copy of this manager elsewhere, or this one as the copy of another. */
function Mirror() {
  const { data, reload } = useApi("/api/mirror", { poll: true, every: 15000 })
  const [token, setToken] = useState("")
  const [form, setForm] = useState({ url: "", token: "", replace: false })
  const [error, setError] = useState("")
  const run = async (f: () => Promise<unknown>) => { setError(""); try { await f(); reload() } catch (e) { setError((e as Error).message) } }
  const c = data?.copy
  const create = () => run(async () => setToken((await api("/api/mirror/token", { method: "POST" })).token))
  const revoke = () => run(async () => { await api("/api/mirror/token", { method: "DELETE" }); setToken("") })
  const start = () => run(async () => { await api("/api/mirror", { method: "PUT", body: form }); setForm({ url: "", token: "", replace: false }) })
  const stop = async () => {
    if (await ask("Stop copying? This manager keeps all it holds and can be changed again. Its reminders, its Nextcloud sync and its link to the monitor start: two managers would do them twice if the other one still works.", { action: "Stop copying" })) run(() => api("/api/mirror", { method: "DELETE" }))
  }
  return (
    <>
      {!c && (
        <Panel title={t("A copy of this manager")}>
          <div className="flex flex-col gap-3">
            <p className="text-fg2">{t("Another manager, on another machine, can keep a read-only copy of this one: inventory, addresses, map, work, files and settings. If this one is lost, everything can still be read there, and that copy can take over by hand.")}</p>
            <p className="text-warn">{t("The token gives all this manager holds, integration passwords included. Only for a machine you trust as much as this one.")}</p>
            <div className="flex flex-wrap gap-3">
              <Button onClick={create}>{t(data?.token ? "Replace copy token" : "Create copy token")}</Button>
              {data?.token && <Button variant="ghost" onClick={revoke}>{t("Turn off")}</Button>}
            </div>
            {token && <><p className="text-fg2">{t("Copy this token now, it will not be shown again. Enter it on the other manager with this address:")}</p><Copy text={window.location.origin} /><Copy text={token} /></>}
          </div>
        </Panel>
      )}
      <Panel title={t("Copy of another manager")}>
        {c ? (
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3"><Mono className="min-w-0 truncate">{c.url}</Mono><Status level={c.error ? "crit" : c.copied ? "ok" : "off"} label={c.error ? "Not copied" : c.copied ? "Up to date" : "Waiting"} /></div>
            <p className="text-[13px] text-fg2">{c.copied ? t("Last copy {ago}. This manager can only be read.", { ago: fmt.ago(c.copied) }) : t("First copy under way.")}</p>
            <ErrorNote>{c.error || error}</ErrorNote>
            <div><Button onClick={stop}>{t("Stop copying")}</Button></div>
          </div>
        ) : (
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); start() }}>
            <p className="text-fg2">{t("Makes this manager a read-only copy of another one, brought up to date every 15 minutes. It calls the other one: nothing needs to reach it.")}</p>
            <Input label="Address of the other manager" required value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://manager.example.com" hint="Plain HTTP only works on a private network." />
            <Input label="Copy token" type="password" required value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })} />
            <Check label="Replace what this manager holds" hint="Its records, files and settings are deleted. Its accounts stay." checked={form.replace} onChange={(e) => setForm({ ...form, replace: e.target.checked })} />
            <ErrorNote>{error}</ErrorNote>
            <div><Button type="submit" variant="primary">{t("Start copying")}</Button></div>
          </form>
        )}
      </Panel>
    </>
  )
}

const DHCP_KINDS = [{ value: "opnsense", label: "OPNsense" }, { value: "pihole", label: "Pi-hole 6" }, { value: "kea", label: "Kea" }]
const DHCP_HINT: Record<string, string> = {
  opnsense: "A key and its secret, made in System, Access, Users. Its Kea, Dnsmasq and ISC servers are all read.",
  pihole: "An app password, made in Settings, Web interface / API.",
  kea: "The address of its API, with the lease_cmds hook loaded. The user and password are those of the API, if it has any.",
}

/** The servers whose DHCP leases are kept in the IPAM. */
function Dhcp() {
  const { data, reload } = useApi("/api/dhcp", { poll: false })
  const [form, setForm] = useState<any[]>()
  const [note, setNote] = useState("")
  const [error, setError] = useState("")
  const list: any[] = form ?? data?.list ?? []
  const set = (i: number, part: object) => setForm(list.map((c, n) => (n === i ? { ...c, ...part } : c)))
  const save = async () => {
    setError(""); setNote("Reading…")
    try { await api("/api/dhcp", { method: "PUT", body: { list } }); setForm(undefined); setNote("Saved.") } catch (e) { setError((e as Error).message); setNote("") }
    reload()
  }
  return (
    <Panel title={t("DHCP leases")} badge={data?.list.length ? <Status level={data.list.some((c: any) => c.state?.error) ? "crit" : "ok"} label={data.list.some((c: any) => c.state?.error) ? "Failing" : "Configured"} /> : undefined}>
      <div className="flex flex-col gap-4">
        <p className="text-fg2">{t("Keeps the leases of your DHCP server in the IPAM, for the subnets recorded there. Read every 5 minutes, never changed. Addresses you typed keep what they say.")}</p>
        {list.map((c, i) => (
          <fieldset key={i} className="flex flex-col gap-3 rounded-box border border-line p-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Input label="Name" required value={c.name ?? ""} onChange={(e) => set(i, { name: e.target.value })} />
              <Select label="Type" value={c.kind} onChange={(e) => set(i, { kind: e.target.value })} options={DHCP_KINDS} />
              <Input label="Address" required value={c.url ?? ""} placeholder="https://192.168.1.1" onChange={(e) => set(i, { url: e.target.value })} />
              {c.kind !== "pihole" && <Input label={c.kind === "opnsense" ? "API key" : "User"} autoComplete="off" value={c.user ?? ""} onChange={(e) => set(i, { user: e.target.value })} />}
              <Input label={c.kind === "opnsense" ? "API secret" : "Password"} type="password" autoComplete="off" value={c.password ?? ""} onChange={(e) => set(i, { password: e.target.value })} />
            </div>
            <p className="text-[13px] text-fg3">{t(DHCP_HINT[c.kind])}</p>
            <Check label="Accept a self-signed certificate" checked={!!c.insecure} onChange={(e) => set(i, { insecure: e.target.checked })} />
            {c.state && <p className={`text-[13px] ${c.state.error ? "text-crit" : "text-fg2"}`}>{c.state.error || t("{n} leases, read {ago}", { n: c.state.leases, ago: fmt.ago(new Date(c.state.at * 1000).toISOString()) })}</p>}
            <div><Button variant="ghost" onClick={() => setForm(list.filter((_, n) => n !== i))}>{t("Remove")}</Button></div>
          </fieldset>
        ))}
        <ErrorNote>{error}</ErrorNote>
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => setForm([...list, { name: "", kind: "opnsense", url: "" }])}>{t("Add a DHCP server")}</Button>
          {form && <Button variant="primary" onClick={save}>{t("Save")}</Button>}
          <span role="status" className="text-[13px] text-fg2">{t(note)}</span>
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
          <p className="text-fg2">{t("Shows the fleet's health, EDF Tempo and the pipelines on the overview. It changes nothing in the monitor, and only gives it the titles and links of your runbooks, for its alerts to show.")}</p>
        </SettingForm>
        <SettingForm title={t("Nextcloud tasks")} setting="nextcloud" needs={["url", "user", "password", "calendar"]} fields={[
          { key: "url", label: "Nextcloud URL" }, { key: "user", label: "User" },
          { key: "password", label: "App password", type: "password" },
          { key: "calendar", label: "Calendar", hint: "The name in the calendar's link, for example personal." }]} />
        <ProxmoxSettings />
        <NextDnsSettings rewrites />
        <Dhcp />
        <Sync />
      </> },
      { id: "notifications", label: "Notifications", icon: BellIcon, description: "Channels say where a message goes, rules say what and when.", body: <NotificationSettings /> },
      { id: "security", label: "Security", icon: ShieldCheckIcon, description: "Your account, and what can reach this server without it.", body: <><AccountSettings /><PasskeySettings /><CodeSettings /><PeopleSettings /><McpSettings /><ApiTokenSettings /><SharesSettings /><AuditLog /></> },
      { id: "backup", label: "Backup", icon: ArchiveBoxIcon, description: "Everything needed to rebuild this server elsewhere.", body: <><BackupSettings /><Mirror /></> },
      { id: "data", label: "Data", icon: CircleStackIcon, description: "Get your data out, and keep it safe.", body: <Data /> },
      { id: "updates", label: "Updates", icon: ArrowPathIcon, description: "The version of this server.", body: <SystemUpdates /> },
    ]} />
  )
}
