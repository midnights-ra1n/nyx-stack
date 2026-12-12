import { ArrowPathIcon, CheckIcon, PlusIcon } from "@heroicons/react/24/outline"
import { useState } from "react"
import { Button, Empty, ErrorNote, Panel, Pulse, Skeleton, Stat, Status, Table, Td, Unavailable } from "../ui/components"
import { type Col, CrudPage, RecordForm } from "../ui/crud"
import { lang, t } from "../ui/i18n"
import { api, fmt, type Level, levelText, sortRows, tooOld, useApi } from "../ui/lib"
import { type PowerHours, tempoSlot, totals } from "../ui/energy"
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

/** What the plugs of the linked monitor cost: today, this week, this month, each kWh at the price of its hour. */
function useEnergyCost() {
  const power = useApi<any[] | null>("/api/monitor/power")
  const hours = useApi<PowerHours | null>("/api/monitor/power_hours")
  const cfg = useApi("/api/settings/costs", { poll: false })
  const tempo = useApi<any>(cfg.data?.tempo ? "/api/monitor/tempo" : null, { poll: false })
  const cur = cfg.data?.currency || "€"
  const colours: Record<string, string> = { ...(tempo.data?.days ?? {}) }
  if (tempo.data?.date && tempo.data?.today) colours[tempo.data.date] ??= tempo.data.today
  /** The price of a kWh drawn at `t`: its Tempo day's colour and hours, else the average. */
  const priceAt = (t: number) => {
    const s = tempoSlot(t), colour = colours[s.day]
    return cfg.data?.tempo && colour ? tempoPrice(cfg.data, colour, s.offPeak) : kwhPrice(cfg.data)
  }
  const nowPrice = priceAt(Date.now() / 1000)
  const cost = totals(hours.data, priceAt), energy = totals(hours.data)
  const watts = (power.data ?? []).reduce((n: number, p: any) => n + p.watts, 0)
  const linked = power.data !== null && hours.data !== null
  return { power, hours, cfg, tempo, cur, colours, priceAt, nowPrice, cost, energy, watts, linked }
}

/** The dashboard card: what the electricity costs today, this week and this month, in big figures. */
export function EnergyCostCard() {
  const { cost, energy, cur, nowPrice, watts, linked, power, hours } = useEnergyCost()
  const old = tooOld(power, hours)
  if (old) return <Unavailable reason={old} />
  if (power.error || hours.error) return <ErrorNote>{power.error || hours.error}</ErrorNote>
  if (power.data === undefined || hours.data === undefined) return <Skeleton />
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

/** The last `n` days, oldest first, as YYYY-MM-DD in local time, ending today. */
export function lastDays(n: number, now = new Date()) {
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (n - 1 - i), 12)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
  })
}

/**
 * What the plugs of the linked monitor cost: today, this week and this month, each kWh at the
 * price of its hour (EDF Tempo's colour and peak or off-peak hours, or one rate), then the last
 * 31 days. The prices are set on their own page, `/costs/prices`.
 */
export function Costs() {
  const history = useApi<EnergyDay[] | null>("/api/monitor/power_days", { poll: false })
  const { power, hours, cfg, tempo, cur, colours, priceAt, nowPrice, cost, energy, watts, linked } = useEnergyCost()
  const old = tooOld(power, hours), oldHistory = tooOld(history)
  const kwh = (v: number) => `${v.toFixed(v < 10 ? 2 : 1)} kWh`
  // Without the hours, every sum would read 0: grey bars until they come, or with the reason.
  const counted = hours.data !== undefined
  const figure = (v: string) => (counted ? v : <Pulse />)
  const since = (v: number, from: string) => (counted ? `${kwh(v)} · ${t(from)}` : <Pulse className="h-3 w-28" />)
  const plugs = sortRows(power.data ?? [], (p: any) => -p.watts)
  const tile = "rounded-panel border border-line bg-surface px-5 py-3"
  return <>
    <PageHeader title={t("Electricity costs")} subtitle={t("{w} W drawn now, {p} per kWh now", { w: Math.round(watts), p: money(nowPrice, cur) })}
      onRefresh={() => { power.reload(); hours.reload(); history.reload() }} />
    <Section>
      <div className="grid grid-cols-4 gap-3 max-md:grid-cols-2">
        <div className={tile}><Stat label="Today" value={figure(money(cost.day, cur))} sub={since(energy.day, "since midnight")} /></div>
        <div className={tile}><Stat label="This week" value={figure(money(cost.week, cur))} sub={since(energy.week, "since Monday")} /></div>
        <div className={tile}><Stat label="This month" value={figure(money(cost.month, cur))} sub={since(energy.month, "since the 1st")} /></div>
        <div className={tile}><Stat label="Now" value={power.data === undefined ? <Pulse /> : `${Math.round(watts)} W`} sub={`${money(nowPrice, cur)} / kWh`} /></div>
      </div>
      {!linked && !old && power.data !== undefined && <p className="rounded-panel border border-line bg-surface px-5 py-2.5 text-fg2">{t("Link the monitor in Settings, Integrations: its Meross plugs measure the electricity counted here.")}</p>}
      {linked && cfg.data && !nowPrice && <p className="rounded-panel border border-warn/40 bg-warn-soft px-5 py-2.5">{t("Enter the prices of your contract to count the electricity.")} <Link to="/costs/prices" className="text-accent">{t("Electricity prices")}</Link></p>}
      {cfg.data?.tempo && tempo.data?.today && (
        <p className="rounded-panel border border-line bg-surface px-5 py-2.5 text-fg2">
          {t("Tempo today: {colour} day, {hp} per kWh in peak hours, {hc} off-peak.", { colour: t(TEMPO_NAMES[tempo.data.today] ?? "unknown"), hp: money(tempoPrice(cfg.data, tempo.data.today), cur), hc: money(tempoPrice(cfg.data, tempo.data.today, true), cur) })}
          {tempo.data.tomorrow && TEMPO_NAMES[tempo.data.tomorrow] && ` ${t("Tomorrow: {colour} day.", { colour: t(TEMPO_NAMES[tempo.data.tomorrow]) })}`}
        </p>
      )}
      <div className="grid items-start gap-5 min-[1900px]:grid-cols-[3fr_2fr]">
      <Panel title={t("Last 31 days")} help="What the Meross plugs measured, priced day by day. With EDF Tempo, each day costs its colour's prices, peak hours from 06:00 to 22:00 and off-peak from 22:00 to 06:00, as EDF counts them; days before the current season take the yearly average.">
        {oldHistory ? <Unavailable reason={oldHistory} /> : history.error ? <ErrorNote>{history.error}</ErrorNote>
          : history.data === undefined || !cfg.data ? <Skeleton />
          : <History days={history.data ?? []} cfg={cfg.data} colours={colours} cur={cur} />}
      </Panel>
      <Panel title={t("Plugs")} flush help="Each plug of the linked monitor, priced hour by hour as it drew.">
        {old ? <Unavailable reason={old} className="p-5" /> : power.error || hours.error ? <p className="px-5 py-3"><ErrorNote>{power.error || hours.error}</ErrorNote></p>
          : !counted || power.data === undefined ? <Skeleton className="p-5" />
          : plugs.length === 0 ? <div className="px-5 pb-5"><Empty>{t("No plug measures anything yet. Add your Meross plugs in the monitor.")}</Empty></div> : (
            <Table head={["Plug", "Now", "Today", "This week", "This month"]}>
              {plugs.map((p: any) => {
                const c = totals(hours.data, priceAt, p.name)
                return (
                  <tr key={p.name}>
                    <Td className="font-medium">{p.name}</Td>
                    <Td>{Math.round(p.watts)} W</Td>
                    <Td>{money(c.day, cur)}</Td><Td>{money(c.week, cur)}</Td><Td>{money(c.month, cur)}</Td>
                  </tr>
                )
              })}
            </Table>
          )}
      </Panel>
      </div>
    </Section>
  </>
}

/**
 * One bar per day over a fixed 31 days, so a few days measured stay thin bars rather than
 * filling the width; Tempo days in their colour. Then each month's total on one line.
 */
function History({ days, cfg, colours, cur }: { days: EnergyDay[]; cfg: any; colours: Record<string, string>; cur: string }) {
  const priced = days.map((d) => ({ ...d, colour: colours[d.day], cost: dayCost(cfg, d, colours[d.day]) }))
  const byDay = new Map(priced.map((d) => [d.day, d]))
  const slots = lastDays(31).map((day) => ({ day, d: byDay.get(day) }))
  const top = Math.max(...slots.map((s) => s.d?.cost ?? 0), 0)
  const months = byMonth(priced).slice(0, 6)
  if (!priced.length) return <Empty>{t("No measurement yet. The history fills from the Meross plugs of the linked monitor.")}</Empty>
  const tempo = cfg?.tempo && slots.some((s) => s.d?.colour)
  return (
    <div className="flex flex-col gap-4">
      <div>
        <div className="flex items-baseline justify-between text-xs text-fg3"><span>{t("Cost per day")}</span><span className="tabular-nums">{money(top, cur)}</span></div>
        <div className="mt-1 flex h-32 items-end gap-[3px] border-b border-line" role="img" aria-label={t("Cost per day over the last 31 days")}>
          {slots.map(({ day, d }, i) => (
            <div key={day} tabIndex={d ? 0 : -1} className="group relative flex h-full min-w-0 flex-1 items-end outline-none"
              title={d ? undefined : `${fmt.date(day)}: ${t("not measured")}`}>
              {d ? <div className={`w-full rounded-t-[3px] ${TEMPO_BAR[d.colour ?? ""] ?? "bg-accent"} opacity-90 group-hover:opacity-100 group-focus-visible:opacity-100`} style={{ height: `${top ? Math.max(3, (d.cost / top) * 100) : 3}%` }} />
                : <div className="h-[3px] w-full rounded-full bg-line" />}
              {d && <DayTip d={d} cfg={cfg} cur={cur} side={i < 8 ? "left-0" : i > 22 ? "right-0" : "left-1/2 -translate-x-1/2"} />}
            </div>
          ))}
        </div>
        <div className="mt-1 flex justify-between text-[11px] text-fg3"><span>{fmt.date(slots[0].day)}</span><span>{t("Today")}</span></div>
        {tempo && (
          <div className="mt-2 flex flex-wrap gap-3 text-xs text-fg2">
            {(["BLUE", "WHITE", "RED"] as const).map((c) => <span key={c} className="flex items-center gap-1.5"><span className={`size-2.5 rounded-sm ${TEMPO_BAR[c]}`} aria-hidden />{t(`Tempo ${TEMPO_NAMES[c]} day`)}</span>)}
          </div>
        )}
      </div>
      <ul className="divide-y divide-line border-t border-line text-[13px]">
        {months.map((m) => (
          <li key={m.month} className="flex items-baseline gap-3 py-2">
            <span className="flex-1 font-medium first-letter:uppercase">{new Date(`${m.month}-01T12:00:00`).toLocaleDateString(lang, { month: "long", year: "numeric" })}</span>
            <span className="tabular-nums text-fg2">{(m.hp + m.hc).toFixed(1)} kWh</span>
            <span className="w-24 text-right font-medium tabular-nums">{money(m.cost, cur)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** What one day of the history cost, line by line: shown when its bar is hovered or focused. */
function DayTip({ d, cfg, cur, side }: { d: EnergyDay & { cost: number; colour?: string }; cfg: any; cur: string; side: string }) {
  const kwh = d.hp + d.hc
  const tempo = cfg?.tempo && d.colour
  const rows: [string, number, number][] = tempo
    ? [["Peak hours", d.hp, tempoPrice(cfg, d.colour)], ["Off-peak hours", d.hc, tempoPrice(cfg, d.colour, true)]]
    : [["Energy", kwh, kwhPrice(cfg)]]
  return (
    <div role="tooltip" className={`pointer-events-none absolute bottom-full z-20 mb-2 hidden w-64 rounded-panel border border-line2 bg-surface p-3 text-xs text-fg2 shadow-lg group-hover:block group-focus-visible:block ${side}`}>
      <p className="mb-2 flex items-center gap-2 font-medium text-fg first-letter:uppercase">
        {new Date(`${d.day}T12:00:00`).toLocaleDateString(lang, { weekday: "long", day: "numeric", month: "long" })}
        {tempo && <span className="ml-auto flex items-center gap-1.5 font-normal text-fg2"><span className={`size-2.5 rounded-sm ${TEMPO_BAR[d.colour!]}`} aria-hidden />{t(`Tempo ${TEMPO_NAMES[d.colour!]} day`)}</span>}
      </p>
      <table className="w-full tabular-nums">
        <tbody>
          {rows.map(([label, k, price]) => (
            <tr key={label}>
              <td className="py-0.5">{t(label)}</td>
              <td className="py-0.5 text-right">{k.toFixed(2)} kWh</td>
              <td className="py-0.5 pl-2 text-right text-fg3">× {money(price, cur)}</td>
              <td className="py-0.5 pl-2 text-right text-fg">{money(k * price, cur)}</td>
            </tr>
          ))}
          <tr className="border-t border-line font-medium text-fg">
            <td className="pt-1.5">{t("Total")}</td>
            <td className="pt-1.5 text-right">{kwh.toFixed(2)} kWh</td>
            <td />
            <td className="pt-1.5 pl-2 text-right">{money(d.cost, cur)}</td>
          </tr>
        </tbody>
      </table>
      <p className="mt-2 text-fg3">{t("{w} W on average, {p} per kWh on average", { w: Math.round((kwh / 24) * 1000), p: money(kwh ? d.cost / kwh : 0, cur) })}</p>
      {cfg?.tempo && !d.colour && <p className="mt-1 text-fg3">{t("Colour unknown: priced at the yearly Tempo average.")}</p>}
    </div>
  )
}

/** The prices of the contract, on their own page: by hand, or the CRE's regulated tariffs. */
export function CostPrices() {
  const cfg = useApi("/api/settings/costs", { poll: false })
  const [fetched, setFetched] = useState(0)
  const [creNote, setCreNote] = useState("")
  /** Reads the CRE's prices at once, then shows them in the form. */
  const fetchPrices = async () => {
    try { await api("/api/costs/cre", { method: "POST" }); setCreNote(""); cfg.reload(); setFetched((n) => n + 1) } catch (e) { setCreNote((e as Error).message) }
  }
  return <>
    <PageHeader title={t("Electricity prices")} subtitle={t("What a kWh costs you, to price what the plugs measure.")} />
    <Section>
      {!cfg.data ? <Skeleton lines={6} /> : <SettingForm wide key={fetched} title={t("Prices")} setting="costs" fields={[
        { key: "currency", label: "Currency", hint: "€ by default." },
        { key: "cre_auto", label: "Keep the prices up to date from the CRE", type: "checkbox", hint: "Twice a day, the manager reads the regulated tariffs (EDF's Tarif Bleu, taxes included) that the CRE, the French energy regulator, publishes as open data, for the option ticked below (Tempo, else Base) and your power. It fills the prices below; untick it to type your own, such as a market offer's." },
        { key: "kva", label: "Subscribed power, in kVA", type: "number", hint: "On your bill or your Linky: 6, 9, 12… The CRE lists Tempo from 9 kVA." },
        { key: "price_kwh", label: "Price of a kWh", type: "number", hint: "Taxes included, such as 0.2516." },
        { key: "tempo", label: "EDF Tempo: use the prices below", type: "checkbox", hint: "The colour of each day comes from RTE. RTE does not publish prices: take them from the CRE above, or copy those of your contract." },
        { key: "blue_hp", label: "Tempo blue day, peak hours, per kWh", type: "number" },
        { key: "blue_hc", label: "Tempo blue day, off-peak hours, per kWh", type: "number" },
        { key: "white_hp", label: "Tempo white day, peak hours, per kWh", type: "number" },
        { key: "white_hc", label: "Tempo white day, off-peak hours, per kWh", type: "number" },
        { key: "red_hp", label: "Tempo red day, peak hours, per kWh", type: "number" },
        { key: "red_hc", label: "Tempo red day, off-peak hours, per kWh", type: "number", hint: "Off-peak hours run from 22:00 to 06:00 and are counted on their own. A day whose colour is not known yet takes the average of a year of 300 blue, 43 white and 22 red days." },
      ]}>
        {cfg.data.cre_auto && (
          <div className="col-span-full flex flex-wrap items-center gap-3 rounded-box bg-raised px-3 py-2 text-[13px] text-fg2">
            <span className="flex-1">{cfg.data.cre_since ? t("Regulated prices of the CRE, in force since {date}.", { date: fmt.date(cfg.data.cre_since) }) : t("Not fetched yet.")}</span>
            <Button onClick={fetchPrices}>{t("Update now")}</Button>
            {creNote && <span role="status" className="w-full text-crit">{creNote}</span>}
          </div>
        )}
      </SettingForm>}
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
