import { ArrowPathIcon, CheckIcon, PlusIcon } from "@heroicons/react/24/outline"
import { useState } from "react"
import { Button, Empty, ErrorNote, Panel, Skeleton, Stat, Status, Table, Td, Unavailable, Variable } from "../ui/components"
import { type Col, CrudPage, RecordForm } from "../ui/crud"
import { t } from "../ui/i18n"
import { api, fmt, type Level, levelText, useApi, useStored } from "../ui/lib"
import { money } from "../ui/energy"
import { MANAGER_POWER, PowerPage, useEnergy } from "../ui/power"
import { Link, PageHeader, Section } from "../ui/shell"
import { machineCosts } from "./machine-costs"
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


/** A subscription's cost per month: yearly ones spread over twelve, one-off purchases left out. */
export const monthly = (s: { cost?: number; period?: string }) => (s.period === "yearly" ? (s.cost ?? 0) / 12 : s.period === "monthly" ? s.cost ?? 0 : 0)

const KINDS = ["License", "Subscription", "Domain", "VPS", "Certificate", "Support", "Other"]
const PERIODS = [{ value: "monthly", label: "Monthly" }, { value: "yearly", label: "Yearly" }, { value: "once", label: "Once" }]

function subscriptionCols(names: string[], cur: string): Col[] {
  return [
    { key: "name", label: "Name", required: true, section: "Subscription", hint: "Such as Proxmox Community, home.example.org, or Hetzner CX22." },
    { key: "kind", label: "Kind", type: "select", options: KINDS },
    { key: "vendor", label: "Vendor", suggest: ["Proxmox", "OVHcloud", "Hetzner", "Scaleway", "Gandi", "Cloudflare", "Namecheap", "Microsoft", "Synology", "Backblaze", "Tailscale", "Let's Encrypt"] },
    { key: "asset", label: "Machine", suggest: names, hint: "The device or guest it covers, if any." },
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
      {[["Per month", money(month, cur)], ["Per year", money(month * 12, cur)]].map(([l, v]) => <div key={l} className="rounded-panel border border-line bg-surface px-5 py-3"><Stat label={l} value={v} /></div>)}
      <div className="rounded-panel border border-line bg-surface px-5 py-3"><Stat label="Ending within 30 days" value={soon} level={soon ? "warn" : "ok"} /></div>
      <div className="rounded-panel border border-line bg-surface px-5 py-3"><Stat label="Ended" value={over} level={over ? "crit" : "ok"} /></div>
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
    { key: "heartbeat", label: "Heartbeat in Nyx Monitor", suggest: true, formOnly: true, hint: "Name of a heartbeat probe in the linked monitor: each call of the job then fills the date of the last backup." },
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
      <div className="rounded-panel border border-line bg-surface px-5 py-3"><Stat label="Backups" value={rows.length} /></div>
      <div className="rounded-panel border border-line bg-surface px-5 py-3"><Stat label="Never tested" value={states.filter((s) => s === "crit").length} level={states.includes("crit") ? "crit" : "ok"} /></div>
      <div className="rounded-panel border border-line bg-surface px-5 py-3"><Stat label="Test due" value={states.filter((s) => s === "warn").length} level={states.includes("warn") ? "warn" : "ok"} /></div>
      <div className="rounded-panel border border-line bg-surface px-5 py-3" title={unprotected.join(", ")}><Stat label="Records without a backup" value={unprotected.length} level={unprotected.length ? "warn" : "ok"} sub={unprotected.slice(0, 3).join(", ") + (unprotected.length > 3 ? "…" : "")} /></div>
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
      {rows.length === 0 ? <div className="px-5 pb-5"><Empty>{t("No backup recorded. Say where it goes and how often, then note each restore test.")}</Empty></div> : (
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

/** What the plugs of the linked monitor cost: the same page as the monitor's power use. */
export function Costs() {
  return <PowerPage src={MANAGER_POWER} title="Electricity costs" empty={t("No plug measures anything yet. Add your Meross plugs in the monitor.")} />
}

const YEARS = [1, 2, 3, 4, 5, 7, 10]
const ORIGIN: Record<string, string> = { plug: "Plug without a machine", subscription: "Subscription without a machine" }

/** What each machine costs in a month: its electricity, what is paid for it, and its price spread over the years. */
export function MachineCosts() {
  const e = useEnergy(MANAGER_POWER)
  const list = (coll: string) => useApi(`/api/c/${coll}?perPage=500`, { poll: false }).data?.items as any[] | undefined
  const hardware = list("hardware"), guests = list("virtual_assets"), subs = list("subscriptions")
  const [years, setYears] = useStored("nyx.costs.years", 5)
  const ready = hardware && guests && subs && e.cfg.data && (e.hours.data !== undefined || e.hours.error)
  const machines = [...(hardware ?? []).filter((h) => h.status !== "Decommissioned").map((h) => ({ ...h, to: `/hardware/${h.id}` })), ...(guests ?? []).map((g) => ({ id: g.id, name: g.name, to: `/virtual/${g.id}` }))]
  const rows = ready ? machineCosts(machines, subs, e.hours.data, e.priceAt, years) : []
  const sum = (k: "month" | "power" | "subs" | "purchase") => rows.reduce((n, r) => n + r[k], 0)
  const cell = (v: number) => <Td className="text-right tabular-nums">{v > 0 ? money(v, e.cur) : <span className="text-fg3">—</span>}</Td>
  return (
    <>
      <PageHeader title={t("Cost per machine")} subtitle="Electricity, licences and subscriptions, and purchases spread over the years" variables={<Variable label="Purchases spread over" value={String(years)} onChange={(v) => setYears(Number(v))} options={YEARS.map((y) => ({ value: String(y), label: t(y === 1 ? "{n} year" : "{n} years", { n: y }), raw: true }))} />} />
      <Section>
        {e.old && <Unavailable reason={e.old} />}
        <ErrorNote>{e.hours.error}</ErrorNote>
        {ready && !e.linked && <p className="rounded-panel border border-line bg-surface px-5 py-2.5 text-fg2">{t("Link the monitor in Settings, Integrations: its Meross plugs measure the electricity counted here.")}</p>}
        {ready && e.linked && !e.priced && <p className="rounded-panel border border-line bg-surface px-5 py-2.5 text-fg2">{t("Enter the prices of your contract to count the electricity.")} <Link to="/costs/prices" className="text-accent">{t("Electricity prices")}</Link></p>}
        <div className="grid grid-cols-4 gap-3 max-md:grid-cols-2">
          {([["Per month", sum("month")], ["Per year", sum("month") * 12], ["Electricity per month", sum("power")], ["Subscriptions per month", sum("subs")]] as const).map(([label, v]) => <div key={label} className="rounded-panel border border-line bg-surface px-5 py-3"><Stat label={label} value={ready ? money(v, e.cur) : "—"} /></div>)}
        </div>
        <Panel title={t("Cost per machine")} flush help="Electricity is what the plug drew over the last 30 days, or since it is measured, brought to an average month. Give each device its plug, its price and its purchase date in its Management tab; a subscription counts for the machine it names.">
          {!ready ? <div className="px-5 pb-5"><Skeleton lines={6} /></div> : !rows.length ? <div className="px-5 pb-5"><Empty>{t("Nothing to count yet. Give a device its plug, its price or a subscription.")}</Empty></div> : (
            <Table head={["Machine", "Electricity", "Subscriptions", "Purchase", "Per month", "Per year"]}>
              {rows.map((r) => (
                <tr key={r.key}>
                  <Td className="font-medium">{r.to ? <Link to={r.to} className="hover:text-accent">{r.name}</Link> : <>{r.name}<span className="block text-xs font-normal text-fg3">{t(ORIGIN[r.kind])}</span></>}</Td>
                  <Td className="text-right tabular-nums">{r.power > 0 ? money(r.power, e.cur) : <span className="text-fg3">—</span>}{r.kwh > 0 && <span className="block text-xs text-fg3">{r.kwh.toFixed(r.kwh < 10 ? 1 : 0)} kWh</span>}</Td>
                  {cell(r.subs)}{cell(r.purchase)}{cell(r.month)}{cell(r.month * 12)}
                </tr>
              ))}
            </Table>
          )}
        </Panel>
      </Section>
    </>
  )
}

/** The dashboard card: what the electricity costs today, this week and this month, in big figures. */
export function EnergyCostCard() {
  const { cost, energy, cur, nowPrice, watts, linked, live, hours, old } = useEnergy(MANAGER_POWER)
  if (old) return <Unavailable reason={old} />
  if (live.error || hours.error) return <ErrorNote>{live.error || hours.error}</ErrorNote>
  if (live.data === undefined || hours.data === undefined) return <Skeleton />
  if (!linked) return <Empty>{t("Link the monitor in Settings, Integrations: its Meross plugs measure the electricity counted here.")}</Empty>
  if (!nowPrice) return <Empty>{t("Enter the prices of your contract to count the electricity.")} <Link to="/costs/prices" className="text-accent">{t("Electricity prices")}</Link></Empty>
  const kwh = (v: number) => `${v.toFixed(v < 10 ? 2 : 1)} kWh`
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-3 gap-3">
        {([["Today", "day"], ["This week", "week"], ["This month", "month"]] as const).map(([label, p]) => (
          <div key={p}>
            <div className="text-xs text-fg3">{t(label)}</div>
            <div className="mt-1 text-3xl font-medium tabular-nums">{money(cost[p], cur)}</div>
            <div className="text-xs text-fg3">{kwh(energy[p])}</div>
          </div>
        ))}
      </div>
      <p className="text-xs text-fg2">{t("{w} W drawn now, {p} per kWh now", { w: Math.round(watts), p: money(nowPrice, cur) })}</p>
    </div>
  )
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
        {found.length === 0 ? <div className="px-5 pb-5"><Empty>{t("Nothing found. Link a monitor or set Proxmox in Settings, Integrations.")}</Empty></div> : (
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
