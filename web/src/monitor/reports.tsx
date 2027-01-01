import { ArrowDownIcon, ArrowUpIcon, ClockIcon } from "@heroicons/react/24/outline"
import { type ReactNode, useState } from "react"
import { Empty, ErrorNote, PageSkeleton, Panel, Status, Table, Tabs, Td, Variable } from "../ui/components"
import { lang, t, tn } from "../ui/i18n"
import { fmt, type Level, useApi } from "../ui/lib"
import { Link, PageHeader, Section } from "../ui/shell"
import { change, type Figures, lasted, rowsOf, type Trouble, type Way } from "./reports-model"

interface Report { kind: string; start: string; end: string; complete: boolean; now: Figures; before: Figures | null; before_start: string; before_end: string }

const KINDS = [{ id: "week", label: "Weeks" }, { id: "month", label: "Months" }]
const dayName = (iso: string, back = 0) => { const d = new Date(`${iso}T12:00:00`); d.setDate(d.getDate() - back); return d.toLocaleDateString(lang, { day: "numeric", month: "short", year: "numeric" }) }
/** `December 2026`, or the first and last day of a week. */
const periodName = (kind: string, start: string, end?: string) => {
  if (kind === "month") return new Date(`${start}T12:00:00`).toLocaleDateString(lang, { month: "long", year: "numeric" })
  return end ? t("From {from} to {to}", { from: dayName(start), to: dayName(end, 1) }) : t("Week of {date}", { date: dayName(start) })
}
const availability = (v?: number | null) => (v == null ? "—" : `${v >= 99.995 ? 100 : fmt.num(v, 2)} %`)
const upLevel = (v?: number | null): Level | undefined => (v == null || v >= 99.9 ? undefined : v >= 95 ? "warn" : "crit")

/** How a figure moved since the period before, coloured when one way is better. */
function Move({ now, was, way, say, least = 0 }: { now?: number | null; was?: number | null; way: Way; say: (v: number) => string; /** Changes under this are noise. */ least?: number }) {
  const c = change(now, was, way, least)
  if (!c) return <span className="text-fg3">—</span>
  if (!c.by) return <span className="text-fg3">{t("unchanged")}</span>
  const I = c.by > 0 ? ArrowUpIcon : ArrowDownIcon
  return <span className={`inline-flex items-center gap-1 whitespace-nowrap ${c.better == null ? "text-fg2" : c.better ? "text-ok" : "text-crit"}`}><I className="size-3" aria-label={t(c.by > 0 ? "up" : "down")} />{say(Math.abs(c.by))}</span>
}

function Figure({ label, value, move, was }: { label: string; value: ReactNode; move: ReactNode; was?: string }) {
  return (
    <div className="rounded-panel border border-line bg-surface px-5 py-3">
      <div className="text-xs text-fg3">{t(label)}</div>
      <div className="mt-1 text-2xl font-medium">{value}</div>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs">{move}{was && <span className="text-fg3">{t("Before: {value}", { value: was })}</span>}</div>
    </div>
  )
}

function Troubles({ rows, again }: { rows: Trouble[]; again?: boolean }) {
  return (
    <Table head={again ? ["Incident", "Host", "Times", "In all"] : ["Incident", "Host", "Started", "Lasted"]}>
      {rows.map((x) => (
        <tr key={`${x.key}${x.start ?? ""}`}>
          <Td><span className="flex items-center gap-2"><span className={`size-2 shrink-0 rounded-full ${x.severity === "crit" ? "bg-crit" : "bg-warn"}`} aria-hidden /><span className="sr-only">{t(x.severity === "crit" ? "Critical" : "Warning")}</span>{tn(x.message)}</span></Td>
          <Td className="text-fg2">{x.host || "—"}</Td>
          <Td className="text-fg2">{again ? x.times : x.start ? new Date(x.start * 1000).toLocaleString(lang, { dateStyle: "short", timeStyle: "short" }) : "—"}</Td>
          <Td className="whitespace-nowrap">{lasted(x.seconds)}{x.open && <span className="ml-2"><Status level={x.severity === "crit" ? "crit" : "warn"} label="Not over" /></span>}</Td>
        </tr>
      ))}
    </Table>
  )
}

function Body({ r }: { r: Report }) {
  const { now } = r, was = r.before
  const traffic = (f?: { rx: number | null; tx: number | null } | null) => (f?.rx == null ? null : f.rx + (f.tx ?? 0))
  const pct = (v: number) => `${fmt.num(v, v < 1 ? 2 : 1)} pt`
  const hosts = rowsOf(now.hosts, was?.hosts), probes = rowsOf(now.probes, was?.probes)
  const figures: ReactNode[] = [
    <Figure key="probes" label="Services available" value={availability(now.probes_availability)} move={<Move now={now.probes_availability} was={was?.probes_availability} way="up" say={pct} least={0.005} />} was={was ? availability(was.probes_availability) : undefined} />,
    <Figure key="hosts" label="Hosts available" value={availability(now.hosts_availability)} move={<Move now={now.hosts_availability} was={was?.hosts_availability} way="up" say={pct} least={0.005} />} was={was ? availability(was.hosts_availability) : undefined} />,
    <Figure key="incidents" label="Incidents" value={<>{now.incidents.count}{now.incidents.crit > 0 && <span className="ml-2 text-[13px] font-normal text-crit">{t("{n} critical", { n: now.incidents.crit })}</span>}</>} move={<Move now={now.incidents.count} was={was?.incidents.count} way="down" say={String} />} was={was ? String(was.incidents.count) : undefined} />,
    <Figure key="time" label="Time in trouble" value={lasted(now.incidents.seconds)} move={<Move now={now.incidents.seconds} was={was?.incidents.seconds} way="down" say={lasted} least={60} />} was={was ? lasted(was.incidents.seconds) : undefined} />,
    now.kwh != null && <Figure key="kwh" label="Energy" value={`${fmt.num(now.kwh, 1)} kWh`} move={<Move now={now.kwh} was={was?.kwh} way="down" say={(v) => `${fmt.num(v, 1)} kWh`} least={0.05} />} was={was?.kwh != null ? `${fmt.num(was.kwh, 1)} kWh` : undefined} />,
    <Figure key="traffic" label="Traffic" value={fmt.bytes(traffic(now))} move={<Move now={traffic(now)} was={traffic(was)} way="none" say={fmt.bytes} />} was={traffic(was) != null ? fmt.bytes(traffic(was)) : undefined} />,
  ]
  return (
    <>
      {!was && <p className="text-[13px] text-fg3">{t("Nothing was measured in the period before: there is nothing to compare with yet.")}</p>}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] gap-3">{figures}</div>
      <div className="grid items-start gap-5 min-[1500px]:grid-cols-2">
        <Panel title={t("Longest incidents")} flush>
          {now.incidents.longest.length ? <Troubles rows={now.incidents.longest} /> : <div className="px-5 pb-5"><Empty>{t("No incident in this period.")}</Empty></div>}
        </Panel>
        <Panel title={t("What keeps coming back")} flush>
          {now.incidents.recurring.length ? <Troubles rows={now.incidents.recurring} again /> : <div className="px-5 pb-5"><Empty>{t("No incident happened twice.")}</Empty></div>}
        </Panel>
      </div>
      <Panel title={t("Hosts")} flush>
        {hosts.length === 0 ? <div className="px-5 pb-5"><Empty>{t("No host reported.")}</Empty></div> : (
          <Table head={["Host", "Available", "CPU", "", "Memory", "", "Fullest disk", "Change in the period", "Traffic"]}>
            {hosts.map(({ id, now: h, was: b }) => (
              <tr key={id}>
                <Td className="font-medium"><Link to={`/hosts/${id}`} className="hover:text-accent">{h.name}</Link></Td>
                <Td className={upLevel(h.availability) === "crit" ? "text-crit" : upLevel(h.availability) ? "text-warn" : ""}>{availability(h.availability)}</Td>
                <Td>{fmt.pct(h.cpu)}</Td><Td className="text-xs"><Move now={h.cpu} was={b?.cpu} way="none" say={pct} least={1} /></Td>
                <Td>{fmt.pct(h.mem)}</Td><Td className="text-xs"><Move now={h.mem} was={b?.mem} way="none" say={pct} least={1} /></Td>
                <Td>{fmt.pct(h.disk)}</Td><Td className="text-xs"><Move now={h.disk_change} was={h.disk_change == null ? null : 0} way="down" say={pct} least={0.5} /></Td>
                <Td className="text-fg2">{fmt.bytes(traffic(h))}</Td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>
      {probes.length > 0 && (
        <Panel title={t("Probes")} flush>
          <Table head={["Probe", "Available", "", "Response", ""]}>
            {probes.map(({ id, now: p, was: b }) => (
              <tr key={id}>
                <Td className="font-medium">{p.name}</Td>
                <Td className={upLevel(p.availability) === "crit" ? "text-crit" : upLevel(p.availability) ? "text-warn" : ""}>{availability(p.availability)}</Td>
                <Td className="text-xs"><Move now={p.availability} was={b?.availability} way="up" say={pct} least={0.005} /></Td>
                <Td>{p.latency_ms == null ? "—" : `${fmt.num(p.latency_ms, p.latency_ms < 10 ? 1 : 0)} ms`}</Td>
                <Td className="text-xs"><Move now={p.latency_ms} was={b?.latency_ms} way="down" say={(v) => `${fmt.num(v, v < 10 ? 1 : 0)} ms`} least={1} /></Td>
              </tr>
            ))}
          </Table>
        </Panel>
      )}
    </>
  )
}

/** What happened in a week or a month, next to the one before. */
export function Reports() {
  const [kind, setKind] = useState("week")
  const [start, setStart] = useState("")
  const list = useApi<{ kind: string; start: string }[]>("/api/reports", { poll: false })
  const written = (list.data ?? []).filter((r) => r.kind === kind)
  // The last finished period tells the most; the one under way until there is one.
  const shown = start || written[0]?.start || "current"
  const { data, error, reload } = useApi<Report | null>(list.data || list.error ? `/api/reports/${kind}/${shown}` : null, { poll: false })
  const ready = data !== undefined && (!data || data.kind === kind)
  return (
    <>
      <PageHeader title={t("Reports")} onRefresh={reload} subtitle={ready && data ? `${periodName(kind, data.start, data.end)} · ${t("Compared with: {before}", { before: kind === "month" && data.complete ? periodName(kind, data.before_start) : periodName("week", data.before_start, data.before_end) })}` : undefined} />
      <Section>
        <div className="flex flex-wrap items-center gap-3">
          <Tabs tabs={KINDS} value={kind} onChange={(k) => { setKind(k); setStart("") }} />
          <Variable label="Period" value={shown} onChange={setStart} options={[{ value: "current", label: kind === "month" ? "This month so far" : "This week so far" }, ...written.map((r) => ({ value: r.start, label: periodName(kind, r.start), raw: true }))]} />
          {ready && data && !data.complete && <span className="flex items-center gap-1.5 text-[13px] text-fg3"><ClockIcon className="size-4" aria-hidden />{t("Under way: compared with as many days of the period before.")}</span>}
        </div>
        <ErrorNote>{error || list.error}</ErrorNote>
        {!ready ? !error && <PageSkeleton /> : data ? <Body r={data} /> : <Panel title={t("Nothing yet")}><Empty>{t("Nothing was measured in this period yet.")}</Empty></Panel>}
      </Section>
    </>
  )
}
