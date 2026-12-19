import { type ReactNode, useEffect, useState } from "react"
import { Button, Empty, ErrorNote, Input, Panel, Pulse, RangeSelect, Skeleton, Table, Td, Unavailable } from "./components"
import { TimeSeries } from "./time-chart"
import { byMonth, dayCost, type EnergyDay, kwhPrice, lastDays, money, type PowerHours, steadyCost, tempoDayPrice, tempoPrice, tempoSlot, today, totals } from "./energy"
import { lang, t } from "./i18n"
import { api, fmt, sortRows, tooOld, useApi } from "./lib"
import { SettingForm } from "./settings"
import { Link, PageHeader, Section } from "./shell"
import { TempoTiles } from "./tempo"

/**
 * Where a page reads the plugs: the monitor asks them itself, the manager through the
 * linked monitor. Both pages then show the same figures, priced the same way.
 */
export interface PowerSource {
  live: string
  hours: string
  days: string
  tempo: string
  series: (range: string) => string
  /** The page where the prices of a kWh are typed. */
  prices: string
  /** Polls the live draw at its own pace, in ms; the page's refresh otherwise. */
  liveEvery?: number
}

export const MONITOR_POWER: PowerSource = {
  live: "/api/integrations/power", hours: "/api/integrations/power/hours", days: "/api/integrations/power/days", tempo: "/api/integrations/tempo",
  series: (range) => `/api/integrations/power/series?range=${range}`, prices: "/power/prices", liveEvery: 5000,
}
export const MANAGER_POWER: PowerSource = {
  live: "/api/monitor/power", hours: "/api/monitor/power_hours", days: "/api/monitor/power_days", tempo: "/api/monitor/tempo",
  series: (range) => `/api/monitor/power_series/${range}`, prices: "/costs/prices",
}

const kwh = (v: number) => `${v < 10 ? v.toFixed(2) : v.toFixed(1)} kWh`
const watts = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(2)} kW` : `${v.toFixed(0)} W`)
const TEMPO_NAMES: Record<string, string> = { BLUE: "blue", WHITE: "white", RED: "red" }
const TEMPO_BAR: Record<string, string> = { BLUE: "bg-info", WHITE: "bg-fg2", RED: "bg-crit" }
/** The day history is a year of samples to read: often enough for a new day to show, not more. */
const DAYS_MS = 300_000
const TEMPO_MS = 600_000

/** The plugs, their energy and its price: what every power page and card reads. */
export function useEnergy(src: PowerSource) {
  const live = useApi<any>(src.live, src.liveEvery ? { every: src.liveEvery } : {})
  const hours = useApi<PowerHours | null>(src.hours)
  const cfg = useApi("/api/settings/costs", { poll: false })
  const tempo = useApi<any>(src.tempo, { every: TEMPO_MS })
  const cur = cfg.data?.currency || "€"
  const colours: Record<string, string> = { ...(tempo.data?.days ?? {}) }
  if (tempo.data?.date && tempo.data?.today) colours[tempo.data.date] ??= tempo.data.today
  /** The price of a kWh drawn at `t`: its Tempo day's colour and hours, else the average. */
  const priceAt = (at: number) => {
    const s = tempoSlot(at), colour = colours[s.day]
    return cfg.data?.tempo && colour ? tempoPrice(cfg.data, colour, s.offPeak) : kwhPrice(cfg.data)
  }
  const nowPrice = priceAt(Date.now() / 1000)
  // The monitor sends `{plugs, total, problems}`, the manager the plugs alone, or null without a link.
  const plugs: any[] = Array.isArray(live.data) ? live.data : live.data?.plugs ?? []
  return {
    live, hours, cfg, tempo, cur, colours, priceAt, nowPrice, plugs,
    problems: (live.data?.problems ?? []) as { name: string; message: string }[],
    cost: totals(hours.data, priceAt), energy: totals(hours.data),
    watts: plugs.reduce((n, p) => n + p.watts, 0),
    linked: live.data !== null && hours.data !== null,
    priced: nowPrice > 0,
    old: tooOld(live, hours),
  }
}

/** Lines a chart can hold and still be read: the total and the plugs that draw the most. */
const MAX_LINES = 8
interface Draw { t: number; v: number }

/** What the plugs drew over the period, in watts: all of them together, then each one. `compact` keeps the total alone. */
export function PowerHistory({ path, compact }: { path: string; compact?: boolean }) {
  const { data, error } = useApi<{ total: Draw[]; plugs: Record<string, Draw[]> } | null>(path)
  if (error) return <ErrorNote>{error}</ErrorNote>
  if (data === undefined) return <Skeleton />
  if (!data) return <Empty>{t("No measurement yet.")}</Empty>
  const mean = (p: Draw[]) => p.reduce((a, x) => a + x.v, 0) / p.length
  const plugs = Object.entries(data.plugs).filter(([, p]) => p.length).sort(([, a], [, b]) => mean(b) - mean(a))
  const several = !compact && plugs.length > 1
  const lines: [string, Draw[]][] = several ? [[t("Total"), data.total], ...plugs.slice(0, MAX_LINES - 1)] : [[plugs.length === 1 ? plugs[0][0] : t("Total"), data.total]]
  return <TimeSeries compact={compact} fill={!several} format={watts}
    series={lines.map(([name, values], i) => ({ name, values, color: `var(--color-s${i + 1})` }))} />
}

/** A figure meant to be read from across the room, with what it cost under it. */
function Big({ label, value, unit, cost, sub }: { label: string; value: ReactNode; unit: string; cost?: ReactNode; sub?: ReactNode }) {
  return (
    <section aria-label={t(label)} className="rounded-panel border border-line bg-surface px-5 py-4">
      <h2 className="text-[13px] font-medium text-fg2">{t(label)}</h2>
      <p className="mt-2 font-medium tabular-nums"><span className="text-4xl leading-none max-sm:text-3xl">{value}</span><span className="ml-1.5 text-lg text-fg2">{unit}</span></p>
      {cost && <p className="mt-1.5 text-lg font-medium tabular-nums text-accent">{cost}</p>}
      {sub && <p className="mt-0.5 text-xs text-fg3">{sub}</p>}
    </section>
  )
}

const SPAN_LABELS = { hour: "Per hour", day: "Per day", week: "Per week", month: "Per month", year: "Per year" }

const COLOURS = [["BLUE", 300], ["WHITE", 43], ["RED", 22]] as const

/** The same draw on each colour of Tempo, in peak and off-peak hours, with today and tomorrow marked. */
function TempoCosts({ e, watts, prices }: { e: Energy; watts: number; prices: string }) {
  const cfg = e.cfg.data, kw = watts / 1000, tempo = e.tempo.data
  const cell = (colour: string, offPeak: boolean) => {
    const p = tempoPrice(cfg, colour, offPeak)
    return <Td className="tabular-nums">{t("{c} per hour", { c: money(kw * p, e.cur, 4) })}<span className="block text-xs text-fg3">{t("{p} per kWh", { p: money(p, e.cur, 4) })}</span></Td>
  }
  return (
    <div className="flex flex-col gap-2">
      <Table head={["Tempo day", "Peak hours", "Off-peak hours", "Per day", "Per year"]}>
        {COLOURS.map(([c, days]) => {
          const day = kw * 24 * tempoDayPrice(cfg, c)
          const when = [tempo?.today === c && t("Today"), tempo?.tomorrow === c && t("Tomorrow")].filter(Boolean).join(", ")
          return (
            <tr key={c} className={tempo?.today === c ? "bg-raised/40" : ""}>
              <Td className="font-medium"><span className="inline-flex items-center gap-2"><span className={`size-2.5 rounded-sm ${TEMPO_BAR[c]}`} aria-hidden />{t(`Tempo ${TEMPO_NAMES[c]} day`)}</span>{when && <span className="block text-xs font-normal text-accent">{when}</span>}</Td>
              {cell(c, false)}{cell(c, true)}
              <Td className="font-medium tabular-nums">{money(day, e.cur)}</Td>
              <Td className="tabular-nums">{money(day * days, e.cur)}<span className="block text-xs text-fg3">{t("{n} days", { n: days })}</span></Td>
            </tr>
          )
        })}
      </Table>
      <p className="text-xs text-fg3">
        {t(tempo?.configured ? "Peak hours run from 06:00 to 22:00. The colour of the day comes from RTE." : "Peak hours run from 06:00 to 22:00. Add your RTE API keys in Settings to know the colour of the day.")}{" "}
        {cfg.cre_auto ? (cfg.cre_since ? t("Regulated prices of the CRE, in force since {date}.", { date: fmt.date(cfg.cre_since) }) : t("Prices kept up to date from the CRE.")) : t("Prices typed by hand.")}{" "}
        <Link to={prices} className="text-accent">{t("Electricity prices")}</Link>
      </p>
    </div>
  )
}

/** What a draw costs, typed in watts or the plugs' own until then: so far, then over each period. */
function CostCalculator({ e, prices }: { e: Energy; prices: string }) {
  const [typed, setTyped] = useState<string>()
  const value = typed ?? (e.plugs.length ? String(Math.round(e.watts)) : "100")
  const watts = Math.max(0, Number(value) || 0), price = e.nowPrice
  const [run, setRun] = useState({ since: Date.now(), at: Date.now(), cost: 0 })
  useEffect(() => setRun({ since: Date.now(), at: Date.now(), cost: 0 }), [typed])
  useEffect(() => {
    const id = setInterval(() => setRun((r) => { const at = Date.now(); return { ...r, at, cost: r.cost + ((watts / 1000) * price * (at - r.at)) / 3_600_000 } }), 1000)
    return () => clearInterval(id)
  }, [watts, price])
  const tile = (label: string, amount: string, sub: string, live = false) => (
    <div key={label} className="rounded-box border border-line px-4 py-3">
      <dt className="text-[13px] text-fg2">{t(label)}</dt>
      <dd className={`mt-1 text-lg font-medium tabular-nums ${live ? "text-accent" : ""}`}>{amount}<span className="block text-xs font-normal text-fg3">{sub}</span></dd>
    </div>
  )
  return (
    <Panel title={t("Cost calculator")} help="What a device costs if it draws this power without a pause. The live cost counts from the moment you type. With EDF Tempo, the hour takes the price now, the day the colour of today, and the longer periods the average of a year; a month is a twelfth of a year.">
      {!e.cfg.data ? <Skeleton /> : !e.priced ? <Empty>{t("Enter the prices of your contract to count the electricity.")} <Link to={prices} className="text-accent">{t("Electricity prices")}</Link></Empty> : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-44"><Input label="Power, in watts" type="number" min={0} step="any" inputMode="decimal" value={value} onChange={(ev) => setTyped(ev.target.value)} /></div>
            {typed !== undefined && e.plugs.length > 0 && <Button onClick={() => setTyped(undefined)}>{t("Use what the plugs draw")}</Button>}
          </div>
          <dl className="grid grid-cols-6 gap-3 max-xl:grid-cols-3 max-sm:grid-cols-2">
            {tile("Live cost", money(run.cost, e.cur, 5), t("in {s} s", { s: Math.round((run.at - run.since) / 1000) }), true)}
            {steadyCost(watts, e.cfg.data, price, e.colours[tempoSlot(Date.now() / 1000).day]).map((s) => tile(SPAN_LABELS[s.span], money(s.cost, e.cur, s.span === "hour" ? 4 : 2), kwh(s.kwh)))}
          </dl>
          {e.cfg.data.tempo && <TempoCosts e={e} watts={watts} prices={prices} />}
        </div>
      )}
    </Panel>
  )
}

interface Slot { key: string; v: number; bar: string; tip?: ReactNode; empty?: boolean }

/** Bars with a card on hover or focus; empty slots stay a thin line, so the time axis holds. */
function Bars({ label, slots }: { label: string; slots: Slot[] }) {
  const top = Math.max(...slots.map((s) => (s.empty ? 0 : s.v)), 0)
  const side = (i: number) => (i < slots.length / 4 ? "left-0" : i >= (slots.length * 3) / 4 ? "right-0" : "left-1/2 -translate-x-1/2")
  return (
    <div className="flex h-36 items-end gap-[3px] border-b border-line" role="img" aria-label={label}>
      {slots.map((s, i) => (
        <div key={s.key} tabIndex={s.tip ? 0 : -1} className="group relative flex h-full min-w-0 flex-1 items-end outline-none">
          {s.empty ? <div className="h-[3px] w-full rounded-full bg-line group-hover:bg-line2" />
            : <div className={`w-full rounded-t-[3px] ${s.bar} opacity-85 group-hover:opacity-100 group-focus-visible:opacity-100`} style={{ height: `${top ? Math.max(3, (s.v / top) * 100) : 3}%` }} />}
          {s.tip && (
            <div role="tooltip" className={`pointer-events-none absolute bottom-full z-20 mb-2 hidden w-64 rounded-panel border border-line2 bg-surface p-3 text-xs text-fg2 shadow-menu group-hover:block group-focus-visible:block ${side(i)}`}>{s.tip}</div>
          )}
        </div>
      ))}
    </div>
  )
}

/** The lines of a tooltip: what, kWh, price of a kWh, cost; then the total. */
function TipTable({ rows, total, cur, priced }: { rows: [string, number, number][]; total?: [number, number]; cur: string; priced: boolean }) {
  return (
    <table className="w-full tabular-nums">
      <tbody>
        {rows.map(([label, k, price]) => (
          <tr key={label}>
            <td className="py-0.5">{t(label)}</td>
            <td className="py-0.5 text-right">{k.toFixed(2)} kWh</td>
            {priced && <><td className="py-0.5 pl-2 text-right text-fg3">× {money(price, cur)}</td><td className="py-0.5 pl-2 text-right text-fg">{money(k * price, cur)}</td></>}
          </tr>
        ))}
        {total && (
          <tr className="border-t border-line font-medium text-fg">
            <td className="pt-1.5">{t("Total")}</td>
            <td className="pt-1.5 text-right">{total[0].toFixed(2)} kWh</td>
            {priced && <><td /><td className="pt-1.5 pl-2 text-right">{money(total[1], cur)}</td></>}
          </tr>
        )}
      </tbody>
    </table>
  )
}

const TipTitle = ({ children, colour }: { children: ReactNode; colour?: string }) => (
  <p className="mb-2 flex items-center gap-2 font-medium text-fg first-letter:uppercase">
    {children}
    {colour && TEMPO_BAR[colour] && <span className="ml-auto flex items-center gap-1.5 font-normal text-fg2"><span className={`size-2.5 rounded-sm ${TEMPO_BAR[colour]}`} aria-hidden />{t(`Tempo ${TEMPO_NAMES[colour]} day`)}</span>}
  </p>
)

type Energy = ReturnType<typeof useEnergy>

/** Each hour of today: its kWh and what it cost at the price of that hour. */
function TodayBars({ e }: { e: Energy }) {
  const now = new Date((e.hours.data?.now ?? Date.now() / 1000) * 1000)
  const hour = now.getHours()
  const slots = today(e.hours.data).map((k, h): Slot => {
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h).getTime() / 1000
    const price = e.priceAt(at), slot = tempoSlot(at)
    const span = `${String(h).padStart(2, "0")}:00 – ${String((h + 1) % 24).padStart(2, "0")}:00`
    if (h > hour) return { key: String(h), v: 0, bar: "", empty: true }
    return {
      key: String(h), v: k, bar: h === hour ? "bg-accent" : "bg-accent/60",
      tip: <>
        <TipTitle colour={e.cfg.data?.tempo ? e.colours[slot.day] : undefined}>{span}</TipTitle>
        <TipTable rows={[[e.cfg.data?.tempo ? (slot.offPeak ? "Off-peak hours" : "Peak hours") : "Energy", k, price]]} cur={e.cur} priced={e.priced} />
        <p className="mt-2 text-fg3">{h === hour ? t("Hour still running.") : t("{w} W on average", { w: Math.round(k * 1000) })}</p>
      </>,
    }
  })
  return <>
    <Bars label={t("kWh per hour today")} slots={slots} />
    <div className="mt-1 flex justify-between text-[11px] text-fg3"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>23:00</span></div>
  </>
}

/** One bar per day over a fixed 31 days, in its Tempo colour; then each month's total. */
function DayBars({ e, days }: { e: Energy; days: EnergyDay[] }) {
  const cfg = e.cfg.data
  const priced = days.map((d) => ({ ...d, colour: e.colours[d.day], cost: dayCost(cfg, d, e.colours[d.day]) }))
  const byDay = new Map(priced.map((d) => [d.day, d]))
  const slots = lastDays(31).map((day): Slot => {
    const d = byDay.get(day)
    if (!d) return { key: day, v: 0, bar: "", empty: true, tip: <p>{t("{date}: not measured", { date: fmt.date(day) })}</p> }
    const total = d.hp + d.hc
    const tempo = cfg?.tempo && d.colour
    const rows: [string, number, number][] = tempo
      ? [["Peak hours", d.hp, tempoPrice(cfg, d.colour)], ["Off-peak hours", d.hc, tempoPrice(cfg, d.colour, true)]]
      : [["Energy", total, kwhPrice(cfg)]]
    return {
      key: day, v: e.priced ? d.cost : total, bar: TEMPO_BAR[d.colour ?? ""] ?? "bg-accent",
      tip: <>
        <TipTitle colour={d.colour}>{new Date(`${day}T12:00:00`).toLocaleDateString(lang, { weekday: "long", day: "numeric", month: "long" })}</TipTitle>
        <TipTable rows={rows} total={[total, d.cost]} cur={e.cur} priced={e.priced} />
        <p className="mt-2 text-fg3">{e.priced ? t("{w} W on average, {p} per kWh on average", { w: Math.round((total / 24) * 1000), p: money(total ? d.cost / total : 0, e.cur) }) : t("{w} W on average", { w: Math.round((total / 24) * 1000) })}</p>
        {cfg?.tempo && !d.colour && <p className="mt-1 text-fg3">{t("Colour unknown: priced at the yearly Tempo average.")}</p>}
      </>,
    }
  })
  const months = byMonth(priced).slice(0, 6)
  const top = Math.max(...slots.map((s) => (s.empty ? 0 : s.v)), 0)
  if (!priced.length) return <Empty>{t("No day measured yet.")}</Empty>
  return (
    <div className="flex flex-col gap-4">
      <div>
        <div className="flex items-baseline justify-between text-xs text-fg3"><span>{t(e.priced ? "Cost per day" : "kWh per day")}</span><span className="tabular-nums">{e.priced ? money(top, e.cur) : kwh(top)}</span></div>
        <div className="mt-1"><Bars label={t("Cost per day over the last 31 days")} slots={slots} /></div>
        <div className="mt-1 flex justify-between text-[11px] text-fg3"><span>{fmt.date(lastDays(31)[0])}</span><span>{t("Today")}</span></div>
        {cfg?.tempo && (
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
            {e.priced && <span className="w-24 text-right font-medium tabular-nums">{money(m.cost, e.cur)}</span>}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** kWh and, under it, what it cost. */
const Both = ({ k, c, e }: { k: number; c: number; e: Energy }) => <>{kwh(k)}{e.priced && <span className="block text-xs text-fg3">{money(c, e.cur)}</span>}</>

/**
 * The power page of both servers: what the plugs draw now and drew today, this week and this
 * month, each kWh priced at its hour (EDF Tempo's colour and peak or off-peak hours, or one
 * rate); the draw over time; today hour by hour; the last 31 days; and each plug with the total.
 */
export function PowerPage({ src, title, extra, empty }: { src: PowerSource; title: string; extra?: ReactNode; empty: ReactNode }) {
  const [range, setRange] = useState("24h")
  const e = useEnergy(src)
  const days = useApi<EnergyDay[] | null>(src.days, { every: DAYS_MS })
  const { live, hours, cfg, tempo, cur, plugs, cost, energy, priced } = e
  const counted = hours.data !== undefined
  const figure = (v: string) => (counted ? v : <Pulse />)
  const month = (days.data ?? []).slice(-31)
  const sorted = sortRows(plugs, (p: any) => -p.watts)
  const subtitle = [t(plugs.length === 1 ? "1 plug" : "{n} plugs", { n: plugs.length }), priced && t("{p} per kWh now", { p: money(e.nowPrice, cur) })].filter(Boolean).join(" · ")
  return <>
    <PageHeader title={t(title)} subtitle={subtitle} actions={<RangeSelect value={range} onChange={setRange} />}
      onRefresh={() => { live.reload(); hours.reload(); days.reload(); tempo.reload(); cfg.reload() }} />
    <Section>
      {e.old ? <Unavailable reason={e.old} /> : <>
        <ErrorNote>{live.error || hours.error}</ErrorNote>
        {e.problems.map((p) => <ErrorNote key={p.name}>{`${p.name}: ${p.message}`}</ErrorNote>)}
        {!e.linked && live.data !== undefined && <p className="rounded-panel border border-line bg-surface px-5 py-2.5 text-fg2">{t("Link the monitor in Settings, Integrations: its Meross plugs measure the electricity counted here.")}</p>}
        {e.linked && cfg.data && !priced && <p className="rounded-panel border border-warn/40 bg-warn-soft px-5 py-2.5">{t("Enter the prices of your contract to count the electricity.")} <Link to={src.prices} className="text-accent">{t("Electricity prices")}</Link></p>}
        <div className="grid grid-cols-4 gap-5 max-lg:grid-cols-2 max-sm:grid-cols-1 max-sm:gap-4">
          <Big label="Now" value={live.data === undefined ? <Pulse /> : String(Math.round(e.watts))} unit="W" cost={priced && t("{c} per hour", { c: money((e.watts / 1000) * e.nowPrice, cur) })} sub={t("live")} />
          <Big label="Today" value={figure(energy.day.toFixed(2))} unit="kWh" cost={priced && counted && money(cost.day, cur)} sub={t("since midnight")} />
          <Big label="This week" value={figure(energy.week.toFixed(energy.week < 100 ? 2 : 1))} unit="kWh" cost={priced && counted && money(cost.week, cur)} sub={t("since Monday")} />
          <Big label="This month" value={figure(energy.month.toFixed(energy.month < 100 ? 2 : 1))} unit="kWh" cost={priced && counted && money(cost.month, cur)} sub={t("since the 1st")} />
        </div>
        {tempo.data?.configured && <TempoTiles tempo={tempo.data} className="auto-rows-[112px]" />}
        <CostCalculator e={e} prices={src.prices} />
        <Panel title={t("Power over time")}><PowerHistory path={src.series(range)} /></Panel>
        <div className="grid items-start gap-5 lg:grid-cols-2">
          <Panel title={t("Today, hour by hour")} help="Each hour's kWh, priced at that hour: with EDF Tempo, at the day's colour, peak hours from 06:00 to 22:00 and off-peak from 22:00 to 06:00.">
            {counted ? <TodayBars e={e} /> : <Skeleton />}
          </Panel>
          <Panel title={t("Last 31 days")} help="What the plugs measured, priced day by day. A day runs from 06:00 to 06:00, as Tempo counts it; days before the current Tempo season take the yearly average.">
            {tooOld(days) ? <Unavailable reason={tooOld(days)} /> : days.error ? <ErrorNote>{days.error}</ErrorNote> : days.data === undefined || !cfg.data ? <Skeleton /> : <DayBars e={e} days={days.data ?? []} />}
          </Panel>
        </div>
        <div className="grid items-start gap-5 min-[1900px]:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-5">
            <Panel title={t("Plugs")} flush loading={live.data === undefined && !live.error}>
              {plugs.length === 0 ? <div className="px-5 pb-5"><Empty>{empty}</Empty></div> : (
                <Table head={["Plug", "Now", "Voltage", "Current", "Today", "This week", "This month"]}>
                  {sorted.map((p: any) => {
                    const k = totals(hours.data, () => 1, p.name), c = totals(hours.data, e.priceAt, p.name)
                    return (
                      <tr key={p.name}>
                        <Td className="font-medium">{p.name}{p.source && <span className="block text-xs font-normal text-fg3">{p.source === "meross" ? "Meross" : "Home Assistant"}</span>}</Td>
                        <Td className="font-medium tabular-nums">{Math.round(p.watts)} W</Td>
                        <Td className="text-fg2">{p.volts != null ? `${p.volts.toFixed(0)} V` : "—"}</Td>
                        <Td className="text-fg2">{p.amps != null ? `${p.amps.toFixed(2)} A` : "—"}</Td>
                        <Td><Both k={k.day} c={c.day} e={e} /></Td><Td><Both k={k.week} c={c.week} e={e} /></Td><Td><Both k={k.month} c={c.month} e={e} /></Td>
                      </tr>
                    )
                  })}
                  {plugs.length > 1 && (
                    <tr className="bg-raised/40 font-medium">
                      <Td>{t("Total")}</Td>
                      <Td className="tabular-nums">{Math.round(e.watts)} W</Td><Td /><Td />
                      <Td><Both k={energy.day} c={cost.day} e={e} /></Td><Td><Both k={energy.week} c={cost.week} e={e} /></Td><Td><Both k={energy.month} c={cost.month} e={e} /></Td>
                    </tr>
                  )}
                </Table>
              )}
            </Panel>
            {extra}
          </div>
          {month.length > 0 && (
            <Panel title={t("Daily history")} flush>
              <Table head={["Day", "Tempo", "Peak hours", "Off-peak hours", "Total", ...(priced ? ["Cost"] : [])]}>
                {[...month].reverse().map((d) => {
                  const colour = e.colours[d.day]
                  return (
                    <tr key={d.day}>
                      <Td className="first-letter:uppercase">{new Date(`${d.day}T12:00:00`).toLocaleDateString(lang, { weekday: "short", day: "numeric", month: "short" })}</Td>
                      <Td>{TEMPO_BAR[colour] ? <span className="inline-flex items-center gap-2"><span className={`size-2.5 rounded-full ${TEMPO_BAR[colour]}`} aria-hidden />{t(`Tempo ${TEMPO_NAMES[colour]} day`)}</span> : "—"}</Td>
                      <Td className="text-fg2">{kwh(d.hp)}</Td><Td className="text-fg2">{kwh(d.hc)}</Td><Td className="font-medium">{kwh(d.hp + d.hc)}</Td>
                      {priced && <Td className="font-medium">{money(dayCost(cfg.data, d, colour), cur)}</Td>}
                    </tr>
                  )
                })}
              </Table>
            </Panel>
          )}
        </div>
      </>}
    </Section>
  </>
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
        { key: "cre_auto", label: "Keep the prices up to date from the CRE", type: "checkbox", hint: "Twice a day, Nyx reads the regulated tariffs (EDF's Tarif Bleu, taxes included) that the CRE, the French energy regulator, publishes as open data, for the option ticked below (Tempo, else Base) and your power. It fills the prices below; untick it to type your own, such as a market offer's." },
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
