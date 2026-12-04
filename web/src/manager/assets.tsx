import { ArrowPathIcon, CheckIcon, PlusIcon } from "@heroicons/react/24/outline"
import { useState } from "react"
import { Button, Empty, ErrorNote, Panel, Stat, Status, Table, Td } from "../ui/components"
import { type Col, CrudPage, RecordForm } from "../ui/crud"
import { t } from "../ui/i18n"
import { api, fmt, type Level, levelText, sortRows, useApi } from "../ui/lib"
import { SettingForm } from "../ui/settings"
import { Link, PageHeader, Section } from "../ui/shell"
import { useNames } from "./records"

const same = (a?: string, b?: string) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase()
const DAY = 86400000
const daysTo = (d?: string) => (d ? Math.ceil((Date.parse(d.slice(0, 10)) - new Date().setHours(0, 0, 0, 0)) / DAY) : NaN)

/** Days left before a date, coloured: past, within a month, or later. */
function Ends({ date, soon = 30 }: { date?: string; soon?: number }) {
  const d = daysTo(date)
  if (Number.isNaN(d)) return <span className="text-fg3">—</span>
  const level: Level = d < 0 ? "crit" : d <= soon ? "warn" : "ok"
  return <span className={levelText[level]}>{d < 0 ? t("Ended {date}", { date: fmt.date(date) }) : d === 0 ? t("Today") : t("{date}, in {n} days", { date: fmt.date(date), n: d })}</span>
}

const money = (n: number, cur: string) => `${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur}`

/** A subscription's cost per month: yearly ones spread over twelve, one-off purchases left out. */
export const monthly = (s: { cost?: number; period?: string }) => (s.period === "yearly" ? (s.cost ?? 0) / 12 : s.period === "monthly" ? s.cost ?? 0 : 0)

const KINDS = ["License", "Subscription", "Domain", "VPS", "Certificate", "Support", "Other"]
const PERIODS = [{ value: "monthly", label: "Monthly" }, { value: "yearly", label: "Yearly" }, { value: "once", label: "Once" }]

function subscriptionCols(names: string[], cur: string): Col[] {
  return [
    { key: "name", label: "Name", required: true, section: "Subscription", hint: "Such as Proxmox Community, home.example.org, or Hetzner CX22." },
    { key: "kind", label: "Kind", type: "select", options: KINDS },
    { key: "vendor", label: "Vendor", suggest: ["Proxmox", "OVHcloud", "Hetzner", "Scaleway", "Gandi", "Cloudflare", "Namecheap", "Microsoft", "Synology", "Backblaze", "Tailscale", "Let's Encrypt"] },
    { key: "asset", label: "For", suggest: names, hint: "The device or guest it covers, if any." },
    { key: "license_key", label: "Licence key", mono: true, formOnly: true, hint: "Kept on this server; never sent through MCP or a shared link." },
    { key: "seats", label: "Seats", type: "number", formOnly: true },
    { key: "cost", label: "Cost", type: "number", section: "Cost and dates", render: (s) => (s.cost ? `${money(s.cost, cur)} / ${t(PERIODS.find((p) => p.value === s.period)?.label ?? "")}`.replace(/ \/ $/, "") : "—") },
    { key: "period", label: "Paid", type: "select", choices: PERIODS, formOnly: true },
    { key: "starts_at", label: "Started", type: "date", formOnly: true },
    { key: "expires_at", label: "Ends", type: "date", render: (s) => <Ends date={s.expires_at} />, hint: "A reminder goes out ahead of it, 30 days by default." },
    { key: "auto_renew", label: "Renews by itself", type: "bool" },
    { key: "tags", label: "Tags", type: "tags", formOnly: true },
    { key: "notes", label: "Notes", type: "area", formOnly: true },
  ]
}

/** What the homelab pays for: licences, subscriptions, domains, VPS, certificates. */
export function Subscriptions() {
  const names = useNames()
  const { data } = useApi("/api/c/subscriptions?perPage=500", { poll: false })
  const cfg = useApi("/api/settings/costs", { poll: false }).data
  const cur = cfg?.currency || "€"
  const rows: any[] = data?.items ?? []
  const month = rows.reduce((n, s) => n + monthly(s), 0)
  const soon = rows.filter((s) => { const d = daysTo(s.expires_at); return d >= 0 && d <= 30 }).length
  const over = rows.filter((s) => daysTo(s.expires_at) < 0).length
  const extra = rows.length > 0 && (
    <div className="grid grid-cols-4 gap-3 max-md:grid-cols-2">
      {[["Per month", money(month, cur)], ["Per year", money(month * 12, cur)]].map(([l, v]) => <div key={l} className="rounded-panel border border-line bg-surface px-4 py-3"><Stat label={l} value={v} /></div>)}
      <div className="rounded-panel border border-line bg-surface px-4 py-3"><Stat label="Ending within 30 days" value={soon} level={soon ? "warn" : "ok"} /></div>
      <div className="rounded-panel border border-line bg-surface px-4 py-3"><Stat label="Ended" value={over} level={over ? "crit" : "ok"} /></div>
    </div>
  )
  return <CrudPage title={t("Licences and subscriptions")} singular="subscription" collection="subscriptions" cols={subscriptionCols(names, cur)} sort="expires_at" facet="kind" defaults={{ kind: "Subscription", period: "yearly" }} extra={extra} importable />
}

export const TOOLS = ["Proxmox Backup Server", "vzdump", "Borg", "restic", "Kopia", "rsync", "Duplicati", "Veeam", "Synology Hyper Backup", "rclone", "ZFS send", "Other"]
const SCHEDULES = ["Hourly", "Daily", "Weekly", "Monthly", "By hand"]

/** Whether a backup's restore was tested lately enough. */
export function restoreState(b: { last_test_at?: string }, months = 6): { level: Level; label: string } {
  if (!b.last_test_at) return { level: "crit", label: "Never tested" }
  const due = new Date(b.last_test_at.slice(0, 10))
  due.setMonth(due.getMonth() + months)
  return due.getTime() < Date.now() ? { level: "warn", label: "Test due" } : { level: "ok", label: "Tested" }
}

function backupCols(names: string[], months: number): Col[] {
  return [
    { key: "asset", label: "What", required: true, suggest: names, hint: "The device or guest backed up." },
    { key: "target", label: "Where to", suggest: true, hint: "Such as pbs-01, a NAS share, or Backblaze B2." },
    { key: "tool", label: "Tool", type: "select", options: TOOLS },
    { key: "schedule", label: "How often", type: "select", options: SCHEDULES },
    { key: "retention", label: "Kept", suggest: ["7 daily, 4 weekly, 6 monthly", "14 days", "30 days", "1 year"], formOnly: true },
    { key: "last_backup_at", label: "Last backup", type: "date" },
    { key: "last_test_at", label: "Last restore test", type: "date", hint: `A reminder goes out once a test is older than ${months} months.` },
    { key: "restore", label: "Restore", listOnly: true, render: (b) => { const s = restoreState(b, months); return <Status cell level={s.level} label={s.label} /> } },
    { key: "notes", label: "Notes", type: "area", formOnly: true, hint: "How to restore it, and what the last test showed." },
  ]
}

const useRestoreMonths = () => Number(useApi("/api/settings/reminders", { poll: false }).data?.restore_months) || 6

/** Where each device and guest is backed up, and whether its restore was tested. */
export function Backups() {
  const names = useNames()
  const months = useRestoreMonths()
  const { data } = useApi("/api/c/backups?perPage=500", { poll: false })
  const rows: any[] = data?.items ?? []
  const states = rows.map((b) => restoreState(b, months).level)
  const unprotected = names.filter((n) => !rows.some((b) => same(b.asset, n)))
  const extra = data && (
    <div className="grid grid-cols-4 gap-3 max-md:grid-cols-2">
      <div className="rounded-panel border border-line bg-surface px-4 py-3"><Stat label="Backups" value={rows.length} /></div>
      <div className="rounded-panel border border-line bg-surface px-4 py-3"><Stat label="Never tested" value={states.filter((s) => s === "crit").length} level={states.includes("crit") ? "crit" : "ok"} /></div>
      <div className="rounded-panel border border-line bg-surface px-4 py-3"><Stat label="Test due" value={states.filter((s) => s === "warn").length} level={states.includes("warn") ? "warn" : "ok"} /></div>
      <div className="rounded-panel border border-line bg-surface px-4 py-3" title={unprotected.join(", ")}><Stat label="Records without a backup" value={unprotected.length} level={unprotected.length ? "warn" : "ok"} sub={unprotected.slice(0, 3).join(", ") + (unprotected.length > 3 ? "…" : "")} /></div>
    </div>
  )
  return <CrudPage title={t("Backups")} singular="backup" collection="backups" cols={backupCols(names, months)} sort="asset" defaults={{ schedule: "Daily" }} extra={extra} importable />
}

/** On a device's page: its backups, and a way to record one. */
export function DeviceBackups({ name }: { name: string }) {
  const names = useNames()
  const months = useRestoreMonths()
  const { data, reload, error } = useApi("/api/c/backups?perPage=500", { poll: false })
  const [edit, setEdit] = useState<any | null | undefined>()
  const rows = (data?.items ?? []).filter((b: any) => same(b.asset, name))
  const cols = backupCols(names, months)
  return <>
    {edit !== undefined && <RecordForm key={edit?.id ?? "new"} cols={cols} row={edit} collection="backups" title={edit ? t("Edit {name}", { name: edit.asset }) : t("Add backup")} defaults={{ asset: name, schedule: "Daily" }} rows={data?.items ?? []} onDone={() => { setEdit(undefined); reload() }} />}
    <Panel title={t(rows.length === 1 ? "{n} backup" : "{n} backups", { n: rows.length })} flush actions={[{ label: "Add backup", onClick: () => setEdit(null) }]}>
      <ErrorNote>{error}</ErrorNote>
      {rows.length === 0 ? <div className="px-4 pb-4"><Empty>{t("No backup recorded. Say where it goes and how often, then note each restore test.")}</Empty></div> : (
        <Table head={["Where to", "Tool", "How often", "Last backup", "Restore"]}>
          {rows.map((b: any) => { const s = restoreState(b, months); return (
            <tr key={b.id} className="cursor-pointer hover:bg-raised" onClick={() => setEdit(b)}>
              <Td className="font-medium">{b.target || "—"}</Td><Td>{b.tool || "—"}</Td><Td>{t(b.schedule || "—")}</Td><Td>{fmt.date(b.last_backup_at) || "—"}</Td>
              <Td><Status cell level={s.level} label={s.label} /></Td>
            </tr>
          ) })}
        </Table>
      )}
    </Panel>
  </>
}

const TEMPO_NAMES: Record<string, string> = { BLUE: "blue", WHITE: "white", RED: "red" }
const TEMPO_BAR: Record<string, string> = { BLUE: "bg-info", WHITE: "bg-fg2", RED: "bg-crit" }

/** Tempo's price of a kWh on a day of that colour (BLUE, WHITE or RED, as RTE gives it), in peak or off-peak hours (22:00 to 06:00). A colour's single price, from before the split, stands for both. */
export function tempoPrice(cfg: any, colour?: string | null, offPeak = false) {
  const name = TEMPO_NAMES[colour ?? ""]
  return name ? Number(cfg?.[`${name}_${offPeak ? "hc" : "hp"}`]) || Number(cfg?.[name]) || 0 : 0
}
/** A kWh drawn steadily over a day of that colour: 16 peak hours, 8 off-peak. */
export const tempoDayPrice = (cfg: any, colour: string) => (tempoPrice(cfg, colour) * 16 + tempoPrice(cfg, colour, true) * 8) / 24
/** The price of a kWh: one rate, or Tempo's averaged over a year of 300 blue, 43 white and 22 red days. */
export function kwhPrice(cfg: any) {
  if (cfg?.tempo) return (tempoDayPrice(cfg, "BLUE") * 300 + tempoDayPrice(cfg, "WHITE") * 43 + tempoDayPrice(cfg, "RED") * 22) / 365
  return Number(cfg?.price_kwh) || 0
}
/** Watts drawn all month long, in kWh. */
export const kwhPerMonth = (watts: number) => (watts * 24 * 30.44) / 1000

export interface EnergyDay { day: string; hp: number; hc: number }
/** What a Tempo day cost: its peak and off-peak kWh at its colour's prices, or at the average price when its colour is unknown. */
export function dayCost(cfg: any, d: EnergyDay, colour?: string) {
  // shortcut: RTE gives the current season only, so older days take the yearly average; fetch past seasons if that matters.
  return cfg?.tempo && colour ? d.hp * tempoPrice(cfg, colour) + d.hc * tempoPrice(cfg, colour, true) : (d.hp + d.hc) * kwhPrice(cfg)
}
/** Days summed per month, newest first. */
export function byMonth(days: (EnergyDay & { cost: number })[]) {
  const months = new Map<string, { month: string; hp: number; hc: number; cost: number }>()
  for (const d of days) {
    const m = months.get(d.day.slice(0, 7)) ?? { month: d.day.slice(0, 7), hp: 0, hc: 0, cost: 0 }
    m.hp += d.hp; m.hc += d.hc; m.cost += d.cost
    months.set(m.month, m)
  }
  return [...months.values()].sort((a, b) => b.month.localeCompare(a.month))
}

/** What the homelab costs each month: power, measured or estimated, and subscriptions. */
export function Costs() {
  const hw = useApi("/api/c/hardware?sort=name&perPage=500", { poll: false })
  const subs = useApi("/api/c/subscriptions?perPage=500", { poll: false })
  const power = useApi<any[] | null>("/api/monitor/power", { poll: false })
  const cfg = useApi("/api/settings/costs", { poll: false })
  // The year is averaged; the day itself costs what its colour says.
  const tempo = useApi<any>(cfg.data?.tempo ? "/api/monitor/tempo" : null, { poll: false })
  const history = useApi<EnergyDay[] | null>("/api/monitor/power_days", { poll: false })
  const day = (colour: string) => ({ colour: t(TEMPO_NAMES[colour]), hp: money(tempoPrice(cfg.data, colour), cur), hc: money(tempoPrice(cfg.data, colour, true), cur), cost: money((watts * 24 / 1000) * tempoDayPrice(cfg.data, colour), cur) })
  const colours: Record<string, string> = tempo.data?.days ?? {}
  const days = (history.data ?? []).map((d) => ({ ...d, colour: colours[d.day], cost: dayCost(cfg.data, d, colours[d.day]) }))
  const recent = days.slice(-31)
  const top = Math.max(...recent.map((d) => d.cost), 0.01)
  const cur = cfg.data?.currency || "€"
  const price = kwhPrice(cfg.data)
  const live = power.data ?? []
  const devices = (hw.data?.items ?? []).filter((h: any) => !["Retired", "Broken"].includes(h.status)).map((h: any) => {
    const plug = h.plug && live.find((p: any) => same(p.name, h.plug))
    const watts: number = plug ? plug.watts : Number(h.power_w) || 0
    return { h, watts, measured: !!plug, kwh: kwhPerMonth(watts), cost: kwhPerMonth(watts) * price }
  })
  const unplugged = live.filter((p: any) => !devices.some((d: any) => same(d.h.plug, p.name)))
  const extraKwh = unplugged.reduce((n: number, p: any) => n + kwhPerMonth(p.watts), 0)
  const subRows = sortRows((subs.data?.items ?? []).filter((s: any) => monthly(s) > 0), (s: any) => -monthly(s))
  const energy = devices.reduce((n: number, d: any) => n + d.cost, 0) + extraKwh * price
  const recurring = subRows.reduce((n: number, s: any) => n + monthly(s), 0)
  const watts = devices.reduce((n: number, d: any) => n + d.watts, 0) + unplugged.reduce((n: number, p: any) => n + p.watts, 0)
  const tile = "rounded-panel border border-line bg-surface px-4 py-3"
  return <>
    <PageHeader title={t("Costs")} subtitle={t("{w} W drawn, {p} per kWh", { w: Math.round(watts), p: money(price, cur) })} onRefresh={() => { hw.reload(); subs.reload(); power.reload(); history.reload() }} />
    <Section>
      <div className="grid grid-cols-4 gap-3 max-md:grid-cols-2">
        <div className={tile}><Stat label="Per month" value={money(energy + recurring, cur)} /></div>
        <div className={tile}><Stat label="Per year" value={money((energy + recurring) * 12, cur)} /></div>
        <div className={tile}><Stat label="Electricity per month" value={money(energy, cur)} sub={`${Math.round(kwhPerMonth(watts))} kWh`} /></div>
        <div className={tile}><Stat label="Subscriptions per month" value={money(recurring, cur)} /></div>
      </div>
      {tempoPrice(cfg.data, tempo.data?.today) > 0 && (
        <p className="rounded-panel border border-line bg-surface px-4 py-2.5 text-fg2">
          {t("Tempo today: {colour} day, {hp} per kWh in peak hours, {hc} off-peak, {cost} for the day at this draw.", day(tempo.data.today))}
          {tempoPrice(cfg.data, tempo.data.tomorrow) > 0 && ` ${t("Tomorrow: {colour} day, {cost}.", day(tempo.data.tomorrow))}`}
        </p>
      )}
      {!price && <p className="rounded-panel border border-warn/40 bg-warn-soft px-4 py-2.5">{t("Enter the price of a kWh below to count the electricity.")}</p>}
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Panel title={t("Electricity")} flush help="Measured by the Meross plug a device names, through the linked monitor, else estimated from its average draw. Set both on the device's page, under Management, Power.">
          <ErrorNote>{hw.error}</ErrorNote>
          <Table head={["Device", "Draw", "kWh per month", "Per month"]}>
            {sortRows(devices, (d: any) => -d.watts).map((d: any) => (
              <tr key={d.h.id}>
                <Td className="font-medium"><Link to={`/hardware/${d.h.id}#Management`} className="hover:text-accent">{d.h.name}</Link></Td>
                <Td className={d.watts ? "" : "text-fg3"}>{d.watts ? `${Math.round(d.watts)} W` : t("Unknown")} <span className="text-xs text-fg3">{d.watts ? t(d.measured ? "measured" : "estimated") : ""}</span></Td>
                <Td className="text-fg2">{d.watts ? d.kwh.toFixed(1) : "—"}</Td>
                <Td>{d.watts ? money(d.cost, cur) : "—"}</Td>
              </tr>
            ))}
            {unplugged.map((p: any) => <tr key={`plug${p.name}`}><Td className="text-fg2">{t("Plug {name}, no device", { name: p.name })}</Td><Td>{Math.round(p.watts)} W <span className="text-xs text-fg3">{t("measured")}</span></Td><Td className="text-fg2">{kwhPerMonth(p.watts).toFixed(1)}</Td><Td>{money(kwhPerMonth(p.watts) * price, cur)}</Td></tr>)}
          </Table>
        </Panel>
        <Panel title={t("Electricity history")} flush help="What the Meross plugs measured, priced day by day. With EDF Tempo, each day costs its colour's prices, peak hours from 06:00 to 22:00 and off-peak from 22:00 to 06:00, as EDF counts them; days before the current season take the yearly average.">
          <ErrorNote>{history.error}</ErrorNote>
          {days.length === 0 ? <div className="px-4 pb-4"><Empty>{t("No measurement yet. The history fills from the Meross plugs of the linked monitor.")}</Empty></div> : <>
            <div className="flex h-24 items-end gap-0.5 px-4 pb-3">
              {recent.map((d) => (
                <div key={d.day} title={t("{day}: {kwh} kWh, {cost}", { day: fmt.date(d.day), kwh: (d.hp + d.hc).toFixed(1), cost: money(d.cost, cur) })}
                  className={`min-w-0 flex-1 rounded-t-sm ${TEMPO_BAR[d.colour] ?? "bg-accent"}`} style={{ height: `${Math.max(2, (d.cost / top) * 100)}%` }} />
              ))}
            </div>
            <Table head={["Month", "kWh", "Off-peak kWh", "Cost"]}>
              {byMonth(days).map((m) => (
                <tr key={m.month}>
                  <Td className="font-medium">{new Date(`${m.month}-01T12:00:00`).toLocaleDateString(undefined, { month: "long", year: "numeric" })}</Td>
                  <Td>{(m.hp + m.hc).toFixed(1)}</Td><Td className="text-fg2">{m.hc.toFixed(1)}</Td><Td>{money(m.cost, cur)}</Td>
                </tr>
              ))}
            </Table>
          </>}
        </Panel>
        <Panel title={t("Subscriptions")} flush>
          {subRows.length === 0 ? <div className="px-4 pb-4"><Empty>{t("No recurring cost. Add licences, domains or VPS under Licences and subscriptions.")}</Empty></div> : (
            <Table head={["Name", "Kind", "Per month"]}>
              {subRows.map((s: any) => <tr key={s.id}><Td className="font-medium">{s.name}</Td><Td className="text-fg2">{t(s.kind || "—")}</Td><Td>{money(monthly(s), cur)}</Td></tr>)}
            </Table>
          )}
        </Panel>
      </div>
      <SettingForm title={t("Prices")} setting="costs" fields={[
        { key: "currency", label: "Currency", hint: "€ by default." },
        { key: "price_kwh", label: "Price of a kWh", type: "number", hint: "Taxes included, such as 0.2516." },
        { key: "tempo", label: "EDF Tempo: use the prices below", type: "checkbox" },
        { key: "blue_hp", label: "Tempo blue day, peak hours, per kWh", type: "number" },
        { key: "blue_hc", label: "Tempo blue day, off-peak hours, per kWh", type: "number" },
        { key: "white_hp", label: "Tempo white day, peak hours, per kWh", type: "number" },
        { key: "white_hc", label: "Tempo white day, off-peak hours, per kWh", type: "number" },
        { key: "red_hp", label: "Tempo red day, peak hours, per kWh", type: "number" },
        { key: "red_hc", label: "Tempo red day, off-peak hours, per kWh", type: "number", hint: "Off-peak hours run from 22:00 to 06:00 and are counted on their own. The monthly estimate averages a year of 300 blue, 43 white and 22 red days." },
      ]} />
    </Section>
  </>
}

const gb = (bytes?: number | null) => (bytes ? Math.round(bytes / 1073741824) : 0)
const tb = (bytes: number) => (bytes >= 1e12 ? `${+(bytes / 1e12).toFixed(1)} TB` : `${Math.round(bytes / 1e9)} GB`)

/** "2 × 4 TB HDD, 1 × 500 GB NVMe", from the disks SMART reports. */
export function disksSummary(disks: { capacity?: number | null; kind?: string }[]) {
  const groups = new Map<string, number>()
  for (const d of disks.filter((d) => d.capacity)) { const k = `${tb(d.capacity!)} ${d.kind || ""}`.trim(); groups.set(k, (groups.get(k) ?? 0) + 1) }
  return [...groups].map(([k, n]) => `${n} × ${k}`).join(", ")
}

/** What a source knows of one machine, as the inventory record it would make. */
export interface Found { source: string; key: string; name: string; hostname?: string; coll: "hardware" | "virtual_assets"; body: Record<string, any>; detail: string; disks?: any[] }

/** A host an agent reports, as a device (bare metal) or a guest (VM, VPS, container). */
export function fromAgent(h: any): Found {
  const physical = h.kind === "physical" || h.kind === "proxmox"
  const base = { source: "Monitor", key: `m:${h.name}`, name: h.name, hostname: h.hostname, detail: [h.os, h.arch, h.ip].filter(Boolean).join(" · "), disks: h.disks }
  if (physical) return { ...base, coll: "hardware", body: { name: h.name, category: "Server", firmware: h.os, ram: h.mem_total ? `${gb(h.mem_total)} GB` : "", storage: disksSummary(h.disks ?? []), mgmt_ip: h.ip, status: "In service" } }
  return { ...base, coll: "virtual_assets", body: { name: h.name, type: h.kind === "lxc" ? "container" : "vm", hostname: h.hostname, ip: h.ip, ram_mb: h.mem_total ? Math.round(h.mem_total / 1048576) : 0, disk_gb: gb(h.disk_total), parent: h.parent ?? "", vmid: h.vmid || 0, pve_node: h.pve_node, status: "running" } }
}

/** A node or guest of the Proxmox cluster, as a device or a guest. */
export function fromProxmox(r: any): Found {
  const base = { source: "Proxmox", key: `p:${r.kind}:${r.vmid ?? r.name}`, name: r.name, detail: [r.kind === "node" ? "Node" : `${r.kind === "vm" ? "VM" : "CT"} ${r.vmid}`, r.node, r.template ? t("template") : r.status].filter(Boolean).join(" · ") }
  if (r.kind === "node") return { ...base, coll: "hardware", body: { name: r.name, category: "Server", firmware: "Proxmox VE", cpu: r.vcpu ? `${r.vcpu} threads` : "", ram: r.ram_mb ? `${Math.round(r.ram_mb / 1024)} GB` : "", status: "In service" } }
  return { ...base, coll: "virtual_assets", body: { name: r.name, type: r.kind, vmid: r.vmid, pve_node: r.node, parent: r.node, vcpu: r.vcpu, ram_mb: r.ram_mb, disk_gb: r.disk_gb, status: r.template ? "template" : r.status, tags: (r.tags ?? "").replaceAll(";", ",") } }
}

/** The fields a found machine would fill on its record: only those still empty, so nothing typed is lost. */
export function fillPatch(record: any, body: Record<string, any>) {
  return Object.fromEntries(Object.entries(body).filter(([k, v]) => k !== "name" && v !== "" && v != null && v !== 0 && (record[k] === "" || record[k] == null || record[k] === 0)))
}

/** Machines the agents and Proxmox know, to add to the inventory or complete their records. */
export function Discovery() {
  const hw = useApi("/api/c/hardware?perPage=500", { poll: false })
  const va = useApi("/api/c/virtual_assets?perPage=500", { poll: false })
  const parts = useApi("/api/c/components?perPage=500&fields=serial", { poll: false })
  const agents = useApi<any[] | null>("/api/monitor/hosts", { poll: false })
  const pve = useApi<any[]>("/api/proxmox/resources", { poll: false })
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState("")
  const records = (coll: string): any[] => (coll === "hardware" ? hw.data?.items : va.data?.items) ?? []
  const match = (f: Found) => records(f.coll).find((r) => same(r.name, f.name) || (f.hostname && (same(r.hostname, f.hostname) || same(r.name, f.hostname.split(".")[0]))))
  const found: Found[] = [...(agents.data ?? []).map(fromAgent), ...(pve.data ?? []).map(fromProxmox)]
  const reload = () => { hw.reload(); va.reload(); parts.reload() }
  const run = async (key: string, f: () => Promise<unknown>) => { setBusy(key); try { await f(); setNote("") } catch (e) { setNote((e as Error).message) } setBusy(""); reload() }
  const apply = (f: Found) => { const r = match(f); return r ? api(`/api/c/${f.coll}/${r.id}`, { method: "PATCH", body: fillPatch(r, f.body) }) : api(`/api/c/${f.coll}`, { body: f.body }) }
  const known = new Set((parts.data?.items ?? []).map((p: any) => p.serial).filter(Boolean))
  const newDisks = (f: Found) => (f.coll === "hardware" && match(f) ? (f.disks ?? []).filter((d) => d.serial && !known.has(d.serial)) : [])
  const addDisks = (f: Found) => Promise.all(newDisks(f).map((d) => api("/api/c/components", { body: { name: `${d.device.replace("/dev/", "")} of ${f.name}`, type: d.kind === "HDD" ? "Hard disk" : "SSD", model: d.model, serial: d.serial, capacity: d.capacity ? tb(d.capacity) : "", device: match(f).id, status: "In service" } })))
  const pending = found.filter((f) => { const r = match(f); return !r || Object.keys(fillPatch(r, f.body)).length > 0 })
  const sources = [
    { name: "Monitor", state: agents.error ? agents.error : agents.data === null ? t("No monitor linked: set it in Settings, Integrations.") : "" },
    { name: "Proxmox", state: pve.error ? t("Proxmox: {error}", { error: pve.error }) : "" },
  ]
  return <>
    <PageHeader title={t("Discovery")} subtitle={note || t("{n} to add or complete", { n: pending.length })} onRefresh={() => { reload(); agents.reload(); pve.reload() }}
      actions={pending.length > 0 && <Button variant="primary" disabled={!!busy} onClick={() => run("all", async () => { for (const f of pending) await apply(f) })}><PlusIcon className="size-5" aria-hidden />{t("Add and complete all")}</Button>} />
    <Section>
      <p className="text-fg2">{t("What the agents of the linked monitor and the Proxmox cluster know. Adding creates the record; completing fills only its empty fields, so nothing typed is lost. Nothing is copied unless you ask.")}</p>
      {sources.filter((s) => s.state).map((s) => <p key={s.name} className="text-[13px] text-fg3">{s.state}</p>)}
      <Panel title={t("Found")} flush loading={!hw.data || !va.data}>
        {found.length === 0 ? <div className="px-4 pb-4"><Empty>{t("Nothing found. Link a monitor or set Proxmox in Settings, Integrations.")}</Empty></div> : (
          <Table head={["Name", "From", "Becomes", "State", ""]}>
            {found.map((f) => {
              const r = match(f), patch = r ? fillPatch(r, f.body) : f.body, disks = newDisks(f)
              return (
                <tr key={f.key}>
                  <Td className="font-medium">{r ? <Link to={`/${f.coll === "hardware" ? "hardware" : "virtual"}/${r.id}`} className="hover:text-accent">{f.name}</Link> : f.name}<span className="block text-xs font-normal text-fg3">{f.detail}</span></Td>
                  <Td className="text-fg2">{f.source}</Td>
                  <Td className="text-fg2">{t(f.coll === "hardware" ? "Hardware" : "Virtual")}</Td>
                  <Td>{!r ? <Status cell level="info" label="New" /> : Object.keys(patch).length ? <span className="text-[13px] text-warn">{t("Can fill: {fields}", { fields: Object.keys(patch).join(", ") })}</span> : <span className="inline-flex items-center gap-1 text-[13px] text-ok"><CheckIcon className="size-4" aria-hidden />{t("Up to date")}</span>}</Td>
                  <Td className="whitespace-nowrap text-right">
                    {disks.length > 0 && <Button variant="ghost" disabled={!!busy} onClick={() => run(f.key + "d", () => addDisks(f))}>{t("Add {n} disks", { n: disks.length })}</Button>}
                    {(!r || Object.keys(patch).length > 0) && <Button disabled={!!busy} onClick={() => run(f.key, () => apply(f))}>{busy === f.key ? <ArrowPathIcon className="size-4 animate-spin" aria-hidden /> : null}{t(r ? "Complete" : "Add")}</Button>}
                  </Td>
                </tr>
              )
            })}
          </Table>
        )}
      </Panel>
    </Section>
  </>
}
