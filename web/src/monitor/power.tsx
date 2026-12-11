import { type ReactNode, useState } from "react"
import { Empty, ErrorNote, Panel, RangeSelect, Skeleton, Table, Td, TimeSeries } from "../ui/components"
import { type PowerHours, today, totals } from "../ui/energy"
import { lang, t } from "../ui/i18n"
import { useApi } from "../ui/lib"
import { niceMax } from "../ui/nextdns"
import { UpsPanel } from "./hardware"
import { Link, PageHeader, Section } from "../ui/shell"
import { TempoTiles } from "../ui/tempo"

const kwh = (v: number) => `${v < 10 ? v.toFixed(2) : v.toFixed(1)} kWh`
const num = (v: number) => (v < 10 ? v.toFixed(2) : v < 100 ? v.toFixed(1) : v.toFixed(0))
/** Live readings: the monitor asks the plugs every 5 seconds. */
const LIVE_MS = 5000
/** The colour of a bar or a dot, and the name, of each Tempo colour. */
const TEMPO: Record<string, [string, string]> = { BLUE: ["bg-info", "Blue"], WHITE: ["bg-fg2", "White"], RED: ["bg-crit", "Red"] }

const watts = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(2)} kW` : `${v.toFixed(0)} W`)
interface Draw { t: number; v: number }
/** Lines a chart can hold and still be read: the total and the plugs that draw the most. */
const MAX_LINES = 8

/** What the plugs drew over the period, in watts: all of them together, then each one. `compact` keeps the total alone. */
export function PowerHistory({ range, compact }: { range: string; compact?: boolean }) {
  const { data, error } = useApi<{ total: Draw[]; plugs: Record<string, Draw[]> }>(`/api/integrations/power/series?range=${range}`)
  if (error) return <ErrorNote>{error}</ErrorNote>
  if (!data) return <Skeleton />
  const mean = (p: Draw[]) => p.reduce((a, x) => a + x.v, 0) / p.length
  const plugs = Object.entries(data.plugs).filter(([, p]) => p.length).sort(([, a], [, b]) => mean(b) - mean(a))
  const several = !compact && plugs.length > 1
  const lines: [string, Draw[]][] = several ? [[t("Total"), data.total], ...plugs.slice(0, MAX_LINES - 1)] : [[plugs.length === 1 ? plugs[0][0] : t("Total"), data.total]]
  return <TimeSeries compact={compact} fill={!several} format={watts} max={niceMax(Math.max(10, ...data.total.map((p) => p.v)))}
    series={lines.map(([name, values], i) => ({ name, values, color: `var(--color-s${i + 1})` }))} />
}

/** A figure meant to be read from across the room. */
function Big({ label, value, unit, sub }: { label: string; value: string; unit: string; sub?: ReactNode }) {
  return (
    <section aria-label={t(label)} className="rounded-panel border border-line bg-surface px-5 py-4">
      <h2 className="text-[13px] font-medium text-fg2">{t(label)}</h2>
      <p className="mt-2 font-medium tabular-nums"><span className="text-5xl leading-none max-sm:text-4xl">{value}</span><span className="ml-1.5 text-xl text-fg2">{unit}</span></p>
      {sub && <p className="mt-1 text-xs text-fg3">{sub}</p>}
    </section>
  )
}

/**
 * What the Meross plugs (and those Home Assistant sends) draw now, and what they drew today
 * since midnight, this week since Monday and this month since the 1st; the Tempo days; and
 * the energy of each day over the last month.
 */
export function Power() {
  const [range, setRange] = useState("24h")
  const live = useApi<any>("/api/integrations/power", { every: LIVE_MS })
  const hist = useApi<PowerHours>("/api/integrations/power/hours")
  const days = useApi<{ day: string; hp: number; hc: number }[]>("/api/integrations/power/days", { poll: false })
  const tempo = useApi<any>("/api/integrations/tempo", { poll: false })
  const ups = useApi<any[]>("/api/ups")
  const plugs: any[] = live.data?.plugs ?? []
  const problems: any[] = live.data?.problems ?? []
  const all = totals(hist.data)
  const hours = today(hist.data)
  const top = Math.max(...hours, 0.001)
  const hour = new Date().getHours()
  const colours: Record<string, string> = { ...(tempo.data?.days ?? {}) }
  if (tempo.data?.date && tempo.data?.today) colours[tempo.data.date] ??= tempo.data.today
  const month = (days.data ?? []).slice(-31)
  const dayTop = Math.max(...month.map((d) => d.hp + d.hc), 0.001)
  // The last day is still running: it is left out of the average.
  const average = month.length > 1 ? month.slice(0, -1).reduce((a, d) => a + d.hp + d.hc, 0) / (month.length - 1) : 0
  const label = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(lang, { weekday: "short", day: "numeric", month: "short" })
  const colour = (d: string) => TEMPO[colours[d]]
  return <>
    <PageHeader title={t("Power use")} subtitle={t("{n} plugs", { n: plugs.length })} actions={<RangeSelect value={range} onChange={setRange} />} onRefresh={() => { live.reload(); hist.reload(); days.reload(); ups.reload() }} />
    <Section>
      <ErrorNote>{live.error || hist.error}</ErrorNote>
      {problems.map((p) => <ErrorNote key={p.name}>{`${p.name}: ${p.message}`}</ErrorNote>)}
      <div className="grid grid-cols-4 gap-5 max-lg:grid-cols-2 max-sm:grid-cols-1 max-sm:gap-4">
        <Big label="Now" value={String(Math.round(live.data?.total ?? 0))} unit="W" sub={t("live, every 5 seconds")} />
        <Big label="Today" value={num(all.day)} unit="kWh" sub={t("since midnight")} />
        <Big label="This week" value={num(all.week)} unit="kWh" sub={t("since Monday")} />
        <Big label="This month" value={num(all.month)} unit="kWh" sub={t("since the 1st")} />
      </div>
      {tempo.data?.configured && <TempoTiles tempo={tempo.data} className="auto-rows-[112px]" />}
      <Panel title={t("Power over time")}><PowerHistory range={range} /></Panel>
      <div className="grid grid-cols-2 gap-5 max-lg:grid-cols-1">
        <Panel title={t("Today, hour by hour")}>
          <div className="flex h-40 items-end gap-1" role="img" aria-label={t("kWh per hour today")}>
            {hours.map((v, h) => (
              <div key={h} className="flex h-full min-w-0 flex-1 flex-col justify-end" title={`${String(h).padStart(2, "0")}:00 · ${kwh(v)}`}>
                <div className={`rounded-t-sm ${h === hour ? "bg-accent" : h > hour ? "bg-transparent" : "bg-accent/50"}`} style={{ height: `${Math.max(v > 0 ? 2 : 0, (v / top) * 100)}%` }} />
              </div>
            ))}
          </div>
          <div className="mt-1 flex justify-between text-[11px] text-fg3"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>23:00</span></div>
        </Panel>
        <Panel title={t("Day by day")} loading={!days.data && !days.error}>
          {month.length === 0 ? <Empty>{t("No day measured yet.")}</Empty> : <>
            <div className="flex h-40 items-end gap-1" role="img" aria-label={t("kWh per day over the last month")}>
              {month.map((d) => (
                <div key={d.day} className="flex h-full min-w-0 flex-1 flex-col justify-end" title={`${label(d.day)} · ${kwh(d.hp + d.hc)}${colour(d.day) ? ` · ${t(colour(d.day)[1])}` : ""}`}>
                  <div className={`rounded-t-sm ${colour(d.day)?.[0] ?? "bg-accent/60"}`} style={{ height: `${Math.max(2, ((d.hp + d.hc) / dayTop) * 100)}%` }} />
                </div>
              ))}
            </div>
            <div className="mt-1 flex justify-between text-[11px] text-fg3"><span>{label(month[0].day)}</span><span>{label(month[month.length - 1].day)}</span></div>
            <p className="mt-2 text-xs text-fg3">{t("A day runs from 06:00 to 06:00, as Tempo counts it, in its Tempo colour. Average: {v} a day.", { v: kwh(average) })}</p>
          </>}
        </Panel>
      </div>
      {/* Side by side on a wide screen, where full-width tables would be mostly empty. */}
      <div className="grid items-start gap-5 min-[1900px]:grid-cols-2">
      {month.length > 0 && (
        <Panel title={t("Daily history")} flush>
          <Table head={["Day", "Tempo", "Peak hours", "Off-peak hours", "Total"]}>
            {[...month].reverse().map((d) => (
              <tr key={d.day}>
                <Td>{label(d.day)}</Td>
                <Td>{colour(d.day) ? <span className="inline-flex items-center gap-2"><span className={`size-2.5 rounded-full ${colour(d.day)[0]}`} aria-hidden />{t(colour(d.day)[1])}</span> : "—"}</Td>
                <Td className="text-fg2">{kwh(d.hp)}</Td><Td className="text-fg2">{kwh(d.hc)}</Td><Td className="font-medium">{kwh(d.hp + d.hc)}</Td>
              </tr>
            ))}
          </Table>
        </Panel>
      )}
      <div className="flex min-w-0 flex-col gap-5">
      <Panel title={t("Plugs")} flush loading={!live.data && !live.error}>
        {plugs.length === 0 ? <div className="px-5 pb-5"><Empty>{t("No plug yet. Sign in to Meross in Settings, Integrations, or send readings from Home Assistant.")} <Link to="/settings" className="text-accent">{t("Settings")}</Link></Empty></div> : (
          <Table head={["Plug", "Now", "Voltage", "Current", "Today", "This week", "This month"]}>
            {plugs.map((p) => {
              const s = totals(hist.data, () => 1, p.name)
              return (
                <tr key={p.name}>
                  <Td className="font-medium">{p.name}<span className="block text-xs font-normal text-fg3">{p.source === "meross" ? "Meross" : "Home Assistant"}</span></Td>
                  <Td className="text-lg font-medium tabular-nums">{Math.round(p.watts)} W</Td>
                  <Td className="text-fg2">{p.volts != null ? `${p.volts.toFixed(0)} V` : "—"}</Td>
                  <Td className="text-fg2">{p.amps != null ? `${p.amps.toFixed(2)} A` : "—"}</Td>
                  <Td>{kwh(s.day)}</Td><Td>{kwh(s.week)}</Td><Td>{kwh(s.month)}</Td>
                </tr>
              )
            })}
          </Table>
        )}
      </Panel>
      {!!ups.data?.length && <UpsPanel ups={ups.data} hosts />}
      </div>
      </div>
      <p className="text-xs text-fg3">{t("Costs are counted in the manager, under Costs, with the prices of your contract and the colours of EDF Tempo.")}</p>
    </Section>
  </>
}
