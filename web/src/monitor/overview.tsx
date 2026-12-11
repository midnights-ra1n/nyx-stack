import { BoltIcon, CircleStackIcon, CommandLineIcon, CubeIcon, DocumentTextIcon, RectangleGroupIcon, ShieldCheckIcon, SignalIcon } from "@heroicons/react/24/outline"
import { useState } from "react"
import { Button, Empty, ErrorNote, Gauge, Panel, RangeSelect, Stat, StateCell, Status, Table, Td, TimeSeries, Variable, Mono, Skeleton } from "../ui/components"
import { fmt, type Level, levelOf, levelSoft, levelText, useApi, useStored } from "../ui/lib"
import { Link, navigate } from "../ui/shell"
import { Dashboard } from "../ui/dashboard"
import { LabState, labLevel } from "../ui/lab-state"
import { BASIC_KINDS, type CardKind } from "../ui/widgets"
import { DATASETS } from "./datasets"
import { PRESETS } from "./presets"
import { METRIC_KIND } from "./metric-chart"
import { DiskAttention, DiskHealth } from "./disks"
import { HostIcon, hostType } from "./hosts"
import { averages, GroupsModal, inScope, scopeOptions } from "./groups"
import { combine, type Metric, pointsOf, slotFor } from "./metrics"
import { RecentLogRows, RecentLogs } from "./logs"
import { PowerHistory } from "./power"
import { StoragePanel } from "./storage-tree"
import { PipelineList } from "../ui/pipelines"
import { TempoTiles } from "../ui/tempo"
import { type PowerHours, totals } from "../ui/energy"
import { NextDns, NextDnsPanel } from "../ui/nextdns"
import { t, tn } from "../ui/i18n"

// A card is a panel already: each of these shows its content alone, never a panel of its own.
const KINDS: Record<string, CardKind> = {
  metrics: METRIC_KIND,
  ...BASIC_KINDS,
  nextdns: { label: "NextDNS", icon: ShieldCheckIcon, hint: "Queries and blocked queries, with a period to pick. The API key is set in Settings.", body: () => <NextDns /> },
  probes: {
    label: "Probes", icon: SignalIcon, hint: "State and latency of each probe, or of those you pick.", body: (c) => <ProbeList only={c.probes} />,
    form: (c, set) => <ProbePicker value={c.probes ?? []} set={(probes) => set({ probes })} />,
  },
  pipelines: { label: "Pipelines", icon: CommandLineIcon, hint: "State of the latest CI/CD run of each repository.", body: () => <PipelineRows /> },
  containers: { label: "Stopped containers", icon: CubeIcon, hint: "Docker containers that are not running, and their host.", body: () => <StoppedList /> },
  power: { label: "Power use", icon: BoltIcon, hint: "Total draw of the plugs and its history over the period, from Meross or Home Assistant.", body: (_, ctx) => <PowerCard range={ctx?.range ?? "24h"} /> },
  tempo: { label: "EDF Tempo", icon: BoltIcon, hint: "Today's colour, tomorrow's, and the days left this season.", body: () => <TempoCard /> },
  disks: { label: "Disk health", icon: CircleStackIcon, hint: "SMART health, temperature and remaining life of the disks.", body: () => <DiskAttention /> },
  logs: { label: "Recent logs", icon: DocumentTextIcon, hint: "The latest warnings and errors the agents sent.", flush: true, body: () => <RecentLogRows /> },
}
const sevLevel = (s: string): Level => (s === "crit" ? "crit" : s === "warn" ? "warn" : s === "info" ? "info" : "ok")
export const hostLevel = (s: string): Level => (s === "off" ? "off" : (s as Level))

function HostList({ hosts, th }: { hosts: any[]; th: any }) {
  return (
    <>
      <div className="max-sm:hidden">
        <Table head={["Host", "Address", "CPU", "Mem.", "State"]}>
          {hosts.map((h) => (
            <tr key={h.id} className="cursor-pointer hover:bg-raised" onClick={() => navigate(`/hosts/${h.id}`)}>
              <Td className="font-medium"><span className="flex items-center gap-2"><HostIcon type={hostType(h, hosts)} /><Link to={`/hosts/${h.id}`}>{h.name}</Link></span></Td>
              <Td mono>{h.ip || "—"}</Td>
              <Td className={h.cpu >= th.warn ? "text-warn" : "text-fg2"}>{fmt.pct(h.cpu)}</Td>
              <Td className={h.mem >= th.warn ? "text-warn" : "text-fg2"}>{fmt.pct(h.mem)}</Td>
              <StateCell level={hostLevel(h.status)} />
            </tr>
          ))}
        </Table>
      </div>
      <ul className="divide-y divide-line sm:hidden">
        {hosts.map((h) => (
          <li key={h.id}>
            <Link to={`/hosts/${h.id}`} className="grid h-[68px] grid-cols-[1fr_auto] items-stretch">
              <span className="flex flex-col justify-center px-4"><span className="flex items-center gap-2 font-medium"><HostIcon type={hostType(h, hosts)} />{h.name}</span><Mono className="text-fg2">{h.ip || "—"}</Mono></span>
              <span className={`flex flex-col items-end justify-center px-4 ${levelSoft[hostLevel(h.status)]}`}>
                <Status cell level={hostLevel(h.status)} />
                <span className="text-xs text-fg2">CPU {fmt.pct(h.cpu)} · Mem. {fmt.pct(h.mem)}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  )
}

/** One line per type of host and per group with its averages: which part of the homelab works hard, or runs hot. */
function ByGroup({ hosts, scope, onPick, th, edit, loading }: { hosts: any[]; scope: string; onPick: (scope: string) => void; th: any; edit: any; loading?: boolean }) {
  const rows = scopeOptions(hosts, false).filter((o) => o.value).map((o) => ({ ...o, a: averages(hosts.filter((h) => inScope(h, o.value, hosts))) }))
  const cell = (v: number | null, warn: number, crit: number, unit = " %") => <Td className={v == null ? "text-fg3" : v >= warn ? levelText[levelOf(v, warn, crit)] : "text-fg2"}>{v == null ? "—" : `${v.toFixed(0)}${unit}`}</Td>
  return (
    <Panel title={t("By group")} edit={edit} flush loading={loading} help="Averages of the online hosts of each type and group. The temperature only counts hosts with a sensor, so physical ones.">
      {rows.length ? (
        <Table head={["Group", "Hosts", "CPU", "Mem.", "Temp."]}>
          {rows.map((r) => (
            <tr key={r.value} aria-selected={scope === r.value} className={`cursor-pointer hover:bg-raised ${scope === r.value ? "bg-accent-soft" : ""}`} onClick={() => onPick(scope === r.value ? "" : r.value)}>
              <Td className="font-medium"><span className="flex items-center gap-2">{r.group === "Types" && <HostIcon type={r.value.slice(5)} />}{r.raw ? r.label : t(r.label)}</span></Td>
              <Td className="text-fg2">{r.a.n}</Td>
              {cell(r.a.cpu, th.warn, th.crit)}
              {cell(r.a.mem, th.warn, th.crit)}
              {cell(r.a.temp, th.temp_warn ?? 80, th.temp_crit ?? 90, " °C")}
            </tr>
          ))}
        </Table>
      ) : <div className="px-4 pb-4"><Empty>{t("No host yet.")}</Empty></div>}
    </Panel>
  )
}

/** The probes and their latency, for the overview panel and for a card. */
function ProbeList({ only }: { only?: string[] }) {
  const all = useApi<any[]>("/api/probes").data
  const data = only?.length ? all?.filter((p) => only.includes(p.id)) : all
  if (!data) return <Skeleton />
  return data.length ? (
    <ul className="divide-y divide-line">{data.map((p) => <li key={p.id} className="flex items-center justify-between gap-3 py-2"><span className="min-w-0 truncate">{p.name}</span><Status cell level={p.up == null ? "off" : p.up ? "ok" : "crit"} label={p.up ? `${p.latency_ms.toFixed(0)} ms` : p.up == null ? "Pending" : "Down"} /></li>)}</ul>
  ) : <Empty>{t("No probes yet.")}</Empty>
}

/** The probes a card shows, picked one by one; none picked shows them all. */
function ProbePicker({ value, set }: { value: string[]; set: (v: string[]) => void }) {
  const { data } = useApi<any[]>("/api/probes", { poll: false })
  return (
    <fieldset className="col-span-full">
      <legend className="mb-1.5 text-[13px] font-medium text-fg2">{t("Probes")}</legend>
      <div className="flex max-h-48 flex-wrap gap-2 overflow-y-auto">
        {(data ?? []).map((p) => {
          const on = value.includes(p.id)
          return <button key={p.id} type="button" aria-pressed={on} onClick={() => set(on ? value.filter((x) => x !== p.id) : [...value, p.id])}
            className={`inline-flex h-8 items-center rounded-full border px-3 text-[13px] ${on ? "border-accent bg-accent-soft text-accent" : "border-line2 text-fg2 hover:border-accent hover:text-fg"}`}>{p.name}</button>
        })}
      </div>
      <p className="mt-1.5 text-xs text-fg3">{t("None picked: every probe.")}</p>
    </fieldset>
  )
}

/** Block of the overview. It fetches its own data, so that it costs nothing while hidden. */
function Probes({ edit }: { edit: any }) {
  return (
    <Panel title={t("Probes")} edit={edit} actions={[{ label: "Network", onClick: () => navigate("/network") }]}>
      <ProbeList />
    </Panel>
  )
}

/** The last run of each pipeline, for the overview panel and for a card. */
function PipelineRows() {
  const { data } = useApi<any[]>("/api/pipelines")
  return <PipelineList rows={data ?? []} />
}

function PipelinesPanel({ edit }: { edit: any }) {
  return (
    <Panel title={t("Pipelines")} edit={edit} actions={[{ label: "Pipelines", onClick: () => navigate("/pipelines") }]}>
      <PipelineRows />
    </Panel>
  )
}

function PowerCard({ range }: { range: string }) {
  const { data } = useApi<any>("/api/integrations/power", { every: 5000 })
  const hours = useApi<PowerHours>("/api/integrations/power/hours")
  const all = totals(hours.data)
  const kwh = (v: number) => `${v.toFixed(v < 10 ? 2 : 1)} kWh`
  return (
    <div className="flex flex-col gap-3">
      <p className="font-medium tabular-nums"><span className="text-5xl leading-none">{(data?.total ?? 0).toFixed(0)}</span><span className="ml-1.5 text-xl text-fg2">W</span></p>
      <div className="grid grid-cols-3 gap-3">
        <Stat label="Today" value={kwh(all.day)} />
        <Stat label="This week" value={kwh(all.week)} />
        <Stat label="This month" value={kwh(all.month)} />
      </div>
      <PowerHistory range={range} compact />
      <p className="text-xs text-fg3">{t("{n} plugs", { n: data?.plugs?.length ?? 0 })}</p>
    </div>
  )
}

/** The colours of the day and the season left, for the overview panel and for a card. */
function TempoBody({ tempo, error }: { tempo: any; error?: string }) {
  if (error) return <ErrorNote>{error}</ErrorNote>
  if (!tempo) return <Skeleton lines={2} />
  if (!tempo.configured) return <Empty>{t("Add your RTE API keys in Settings.")}</Empty>
  return <TempoTiles tempo={tempo} className="auto-rows-[112px]" />
}

function TempoCard() {
  const { data, error } = useApi("/api/integrations/tempo", { poll: false })
  return <TempoBody tempo={data} error={error} />
}

/** Docker containers that are not running, for the overview panel and for a card. */
function StoppedList() {
  const { data } = useApi<any[]>("/api/containers")
  if (!data) return <Skeleton />
  const stopped = data.filter((c) => c.state !== "running")
  return stopped.length ? (
    <ul className="divide-y divide-line">{stopped.map((c) => <li key={c.host_id + c.name} className="flex justify-between gap-3 py-2"><Mono>{c.name}</Mono><span className="text-fg3">{c.host}</span></li>)}</ul>
  ) : <Empty>{t("Everything is running.")}</Empty>
}

function StoppedContainers({ edit }: { edit: any }) {
  return (
    <Panel title={t("Stopped containers")} edit={edit} actions={[{ label: "All containers", onClick: () => navigate("/containers") }]}>
      <StoppedList />
    </Panel>
  )
}

export function Overview() {
  const [range, setRange] = useState("24h")
  const [stored, setScope] = useStored("nyx.overview.scope", "")
  const [grouping, setGrouping] = useState(false)
  const over = useApi("/api/overview")
  const hosts = useApi<any[]>("/api/hosts")
  const all = hosts.data ?? []
  const scopes = scopeOptions(all)
  // A group or host deleted since reads as every host.
  const scope = scopes.some((o) => o.value === stored) ? stored : ""
  const visible = all.filter((h) => inScope(h, scope, all))
  // shortcut: a scope of more than 24 hosts charts the first 24 (the server's cap); fetch in pages if a homelab gets there.
  const ids = visible.slice(0, 24).map((h) => h.id)
  const series = useApi<any>(!scope ? `/api/series?range=${range}` : ids.length ? `/api/series?range=${range}&hosts=${ids.join(",")}` : null)
  const alerts = useApi("/api/c/alerts?filter=open%3Dtrue&sort=-created&perPage=5")
  const tempo = useApi("/api/integrations/tempo", { poll: false })
  const o = over.data
  const th = o?.thresholds ?? { warn: 75, crit: 90 }
  const reload = () => { over.reload(); hosts.reload(); series.reload(); alerts.reload() }
  // The whole fleet comes as one line from the server; a scope is the average of its hosts.
  const line = (m: Metric) => {
    if (!scope) return pointsOf(series.data, m)
    const lines = ids.map((id) => pointsOf(series.data?.[id], m)).filter((l) => l.length)
    return combine(lines, "avg", slotFor(lines))
  }
  const avg = averages(visible)
  const offline = o ? o.hosts_total - o.hosts_online : 0
  const stopped = o ? o.containers_total - o.containers_running : 0
  const pending = (hosts.data ?? []).filter((h) => h.updates > 0)

  const panels = [
    { id: "summary", title: "Summary", render: (edit: any) => (
      <Panel title={t("Summary")} edit={edit}>
        <div className="grid grid-cols-2 gap-x-5 gap-y-5 [&>*:nth-child(even)]:border-l [&>*:nth-child(even)]:border-line [&>*:nth-child(even)]:pl-5">
          <Stat label="Hosts online" value={o ? `${o.hosts_online} / ${o.hosts_total}` : "—"} level={offline ? "warn" : "ok"} sub={t("{n} offline", { n: offline })} />
          <Stat label="Active alerts" value={o?.alerts ?? "—"} level={o?.alerts_crit ? "crit" : o?.alerts ? "warn" : "ok"} sub={t("{n} critical", { n: o?.alerts_crit ?? 0 })} />
          <Stat label="Containers" value={o ? `${o.containers_running} / ${o.containers_total}` : "—"} level={stopped ? "warn" : "ok"} sub={t("{n} stopped", { n: stopped })} />
          <Stat label="Availability 7 d" value={o?.availability_7d == null ? "—" : `${fmt.num(o.availability_7d)} %`} level={o?.availability_7d == null ? undefined : o.availability_7d >= 99 ? "ok" : "warn"} sub="across probes" />
        </div>
      </Panel>
    ) },
    { id: "usage", title: "Average usage", render: (edit: any) => (
      <Panel title={t("Average usage")} edit={edit} footer={avg.n ? t("Across {n} online hosts", { n: avg.n }) + (avg.sensors ? ` · ${t("temperature from the {n} with a sensor", { n: avg.sensors })}` : "") : undefined}>
        <div className="flex flex-wrap justify-around gap-4">
          <Gauge label="CPU" value={avg.cpu ?? 0} warn={th.warn} crit={th.crit} />
          <Gauge label="Memory" value={avg.mem ?? 0} warn={th.warn} crit={th.crit} />
          {avg.temp != null && <Gauge label="Temperature" value={avg.temp} unit=" °C" warn={th.temp_warn ?? 80} crit={th.temp_crit ?? 90} />}
        </div>
      </Panel>
    ) },
    { id: "load", title: "Load", render: (edit: any) => (
      <Panel title={t("Load over {range}", { range })} edit={edit}>
        <TimeSeries series={[
          { name: "CPU", color: "var(--color-s1)", values: line("cpu") },
          { name: t("Memory"), color: "var(--color-s2)", values: line("mem") },
        ]} />
      </Panel>
    ) },
    { id: "alerts", title: "Recent alerts", render: (edit: any) => (
      <Panel title={t("Recent alerts")} edit={edit} loading={!alerts.data} actions={[{ label: "All alerts", onClick: () => navigate("/alerts") }]}>
        {alerts.data?.items.length ? (
          <ul className="divide-y divide-line border-t border-line">
            {alerts.data.items.map((a: any) => (
              <li key={a.id} className="flex items-start gap-3 py-3">
                <Status cell level={sevLevel(a.severity)} label="" />
                <div><div>{tn(a.message)}</div><div className="text-xs text-fg3">{t(a.severity === "crit" ? "Critical" : "Warning")} · {fmt.ago(a.created)}</div></div>
              </li>
            ))}
          </ul>
        ) : <Empty>{t("No open alerts.")}</Empty>}
      </Panel>
    ) },
    { id: "hosts", title: "Hosts", render: (edit: any) => (
      <Panel title={t("Hosts")} edit={edit} flush actions={[{ label: "All hosts", onClick: () => navigate("/hosts") }]}><HostList hosts={visible} th={th} /></Panel>
    ) },
    { id: "groups", title: "By group", render: (edit: any) => <ByGroup loading={!hosts.data && !hosts.error} hosts={all} scope={scope} onPick={setScope} th={th} edit={edit} /> },
    { id: "storage", title: "Storage", render: (edit: any) => <StoragePanel edit={edit} hosts={visible} allHosts={hosts.data ?? []} storage={o?.storage ?? []} th={th} /> },
    { id: "power", title: "Power use", render: (edit: any) => (
      <Panel title={t("Power use")} edit={edit} actions={[{ label: "Open power use", onClick: () => navigate("/power") }]}>
        <PowerCard range={range} />
      </Panel>
    ) },
    { id: "tempo", title: "EDF Tempo", render: (edit: any) => <TempoPanel edit={edit} tempo={tempo.data} error={tempo.error} /> },
    { id: "nextdns", title: "NextDNS", render: (edit: any) => <NextDnsPanel edit={edit} /> },
    { id: "disks", title: "Disk health", render: (edit: any) => <DiskHealth edit={edit} /> },
    { id: "logs", title: "Recent logs", render: (edit: any) => <RecentLogs edit={edit} /> },
    { id: "probes", title: "Probes", render: (edit: any) => <Probes edit={edit} /> },
    { id: "pipelines", title: "Pipelines", render: (edit: any) => <PipelinesPanel edit={edit} /> },
    { id: "containers", title: "Stopped containers", render: (edit: any) => <StoppedContainers edit={edit} /> },
    { id: "updates", title: "Pending updates", render: (edit: any) => (
      <Panel title={t("Pending updates")} edit={edit} loading={!hosts.data && !hosts.error}>
        {pending.length ? <ul className="divide-y divide-line">{pending.map((h) => <li key={h.id} className="flex justify-between gap-3 py-2"><Link to={`/hosts/${h.id}`}>{h.name}</Link><span className="text-fg2">{h.updates}</span></li>)}</ul> : <Empty>{t("Every host is up to date.")}</Empty>}
      </Panel>
    ) },
  ]

  return (
    <Dashboard id="overview" setting="/api/settings/monitor_dashboard" datasets={DATASETS} kinds={KINDS} range={range} presets={PRESETS}
      header={{
        title: "Overview",
        crumbs: [{ label: "Dashboards" }, { label: "Homelab" }],
        subtitle: t("Updated at {v0}", { v0: fmt.time(over.updated) }),
        banner: o && <LabState level={labLevel(o)} to="/alerts" />,
        onRefresh: reload,
        actions: <RangeSelect value={range} onChange={setRange} />,
        variables: <>
          <Variable label="Show" value={scope} onChange={setScope} options={scopes} />
          <Button onClick={() => setGrouping(true)}><RectangleGroupIcon className="size-5" aria-hidden />{t("Groups")}</Button>
          {grouping && <GroupsModal hosts={all} onClose={() => setGrouping(false)} onSaved={hosts.reload} />}
        </>,
      }}
      builtins={panels}
      desktop={{ cols: [["summary", "load", "alerts"], ["usage", "groups", "hosts", "storage"]], hidden: ["power", "tempo", "nextdns", "disks", "logs", "probes", "pipelines", "containers", "updates"] }}
      phone={{ cols: [["summary", "usage", "alerts", "hosts"]], hidden: ["load", "groups", "storage", "power", "tempo", "nextdns", "disks", "logs", "probes", "pipelines", "containers", "updates"] }}
    />
  )
}

function TempoPanel({ tempo, error, edit }: { tempo: any; error?: string; edit: any }) {
  return (
    <Panel title={t("EDF Tempo")} edit={edit}>
      <TempoBody tempo={tempo} error={error} />
    </Panel>
  )
}

