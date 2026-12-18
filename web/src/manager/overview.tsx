import { BanknotesIcon, BoltIcon, ShieldCheckIcon, CodeBracketSquareIcon, HeartIcon } from "@heroicons/react/24/outline"
import { BarGauge, Empty, ErrorNote, Meter, Panel, Stat, Status, Table, Td, Skeleton, Unavailable } from "../ui/components"
import { ChartView, chartCard, Dashboard } from "../ui/dashboard"
import { fmt, type Level, tooOld, useApi } from "../ui/lib"
import { Link, navigate } from "../ui/shell"
import { BASIC_KINDS, type CardKind } from "../ui/widgets"
import { DATASETS } from "./datasets"
import { PRESETS } from "./presets"
import { PipelineList } from "../ui/pipelines"
import { TempoTiles } from "../ui/tempo"
import { NextDns } from "../ui/nextdns"
import { ProgressSummary } from "./progress"
import { EnergyCostCard } from "./assets"
import { t, tn } from "../ui/i18n"
import { LabState, labLevel } from "../ui/lab-state"

export const deployLevel = (s: string): Level => (s === "ok" ? "ok" : s === "failed" ? "crit" : s === "running" ? "info" : "off")

function FromMonitor({ what, children }: { what: string; children: (data: any) => React.ReactNode }) {
  const q = useApi(`/api/monitor/${what}`), { data, error } = q
  const old = tooOld(q)
  if (old) return <Unavailable reason={old} />
  if (error) return <ErrorNote>{error}</ErrorNote>
  if (data === undefined) return <Skeleton />
  if (data === null) return <Empty>{t("Link a monitor in")} <Link to="/settings" className="text-accent">{t("Settings")}</Link> {t("to fill this panel.")}</Empty>
  return <>{children(data)}</>
}

function Monitoring() {
  return (
    <FromMonitor what="overview">{(o) => (
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-3 gap-4">
          <Stat label="Hosts online" value={`${o.hosts_online} / ${o.hosts_total}`} level={o.hosts_online === o.hosts_total ? "ok" : "warn"} />
          <Stat label="Open alerts" value={o.alerts} level={o.alerts_crit ? "crit" : o.alerts ? "warn" : "ok"} />
          <Stat label="Containers" value={`${o.containers_running} / ${o.containers_total}`} />
        </div>
        <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-2 text-[13px]">
          <span className="text-fg2">{t("CPU")}</span><Meter pct={o.cpu} /><span>{fmt.pct(o.cpu)}</span>
          <span className="text-fg2">{t("Memory")}</span><Meter pct={o.mem} /><span>{fmt.pct(o.mem)}</span>
        </div>
      </div>
    )}</FromMonitor>
  )
}

/** Cards of the manager, on top of charts and the cards both apps offer. */
const KINDS: Record<string, CardKind> = {
  ...BASIC_KINDS,
  tempo: { label: "EDF Tempo", icon: BoltIcon, hint: "Today, tomorrow and the days left. Read from the linked monitor, where the RTE keys are set.",
    body: () => <FromMonitor what="tempo">{(tempo) => (tempo.configured === false ? <Empty>{t("Add your RTE API keys in the monitor's settings.")}</Empty> : <TempoTiles tempo={tempo} className="auto-rows-[96px]" />)}</FromMonitor> },
  nextdns: { label: "NextDNS", icon: ShieldCheckIcon, hint: "Queries and blocked queries, with a period to pick. The API key is set in Settings.", body: () => <NextDns /> },
  pipelines: { label: "Pipelines", icon: CodeBracketSquareIcon, hint: "State of the latest CI/CD run of each repository. Read from the linked monitor, where the pipelines are set.",
    body: () => <FromMonitor what="pipelines">{(rows) => <PipelineList rows={rows} />}</FromMonitor> },
  energy: { label: "Energy costs", icon: BanknotesIcon, hint: "What the electricity costs today, this week and this month, from the plugs of the linked monitor and the prices set under Electricity prices.", body: () => <EnergyCostCard /> },
  monitoring: { label: "Monitoring", icon: HeartIcon, hint: "Hosts online, open alerts and average load, from the linked monitor.", body: () => <Monitoring /> },
}

/** Charts of the inventory on the overview; each is an ordinary chart, as anyone could add. */
const CHARTS = [
  { id: "places", what: "hardware", card: chartCard("Devices by place", "bar", { dataset: "hardware", group: "location", sort: "desc", limit: 8 }) },
  { id: "virtual", what: "virtual", card: chartCard("Virtual assets by type", "doughnut", { dataset: "virtual", group: "type" }, { labels: "share" }) },
  { id: "states", what: "addresses", card: chartCard("Addresses by state", "doughnut", { dataset: "addresses", group: "state" }, { palette: "status", labels: "share" }) },
]

const DESKTOP = { cols: [["summary", "categories", "subnets", "deployments", "virtual", "energy", "tempo"], ["progress", "monitoring", "conflicts", "tasks", "places", "states", "warranty", "pipelines"]], hidden: [] }
const PHONE = { cols: [["summary", "progress", "conflicts", "tasks", "subnets"]], hidden: ["deployments", "warranty", "categories", "monitoring", "energy", "tempo", "pipelines", "places", "virtual", "states"] }

export function Overview() {
  const { data, error, reload, updated } = useApi("/api/overview")
  // Null without a linked monitor, an error when it cannot be reached: no banner either way.
  const lab = useApi("/api/monitor/overview").data
  // Cards fed by the linked monitor only take room when it has something for them.
  const plugs = useApi<any[]>("/api/monitor/power", { poll: false }).data
  const tempo = useApi("/api/monitor/tempo", { poll: false }).data
  const pipelines = useApi<any[]>("/api/monitor/pipelines", { poll: false }).data
  const linked = (id: string, absent: boolean) => ({ id, title: KINDS[id].label, absent, render: (edit: any) => <Panel title={KINDS[id].label} edit={edit}>{KINDS[id].body({ id, type: id, title: "" })}</Panel> })
  const stat = (label: string, value: any, to: string, level?: Level) => <Link to={to} className="-m-2 rounded-box p-2 hover:bg-raised"><Stat label={label} value={value ?? "—"} level={level} /></Link>
  const panels = [
    { id: "summary", title: "Summary", render: (edit: any) => (
      <Panel title={t("Summary")} edit={edit}>
        {!data && error && <div className="mb-4"><ErrorNote>{error}</ErrorNote></div>}
        <div className="grid grid-cols-4 gap-4 max-sm:grid-cols-2">
          {stat("Hardware", data?.hardware, "/hardware")}
          {stat("Virtual assets", data?.virtual, "/virtual")}
          {stat("IP addresses", data?.addresses, "/ipam")}
          {stat("Subnets", data?.subnets.length, "/ipam")}
          {stat("Open interventions", data?.open_interventions, "/interventions")}
          {stat("Open tasks", data?.open_tasks, "/work")}
          {stat("Deploying", data?.running_deploys, "/work", data?.running_deploys ? "info" : undefined)}
          {stat("Conflicts", data?.conflicts.length, "/ipam", data && (data.conflicts.length ? "warn" : "ok"))}
        </div>
      </Panel>
    ) },
    { id: "progress", title: "Progress", render: (edit: any) => (
      <Panel title="Progress" edit={edit} actions={[{ label: "Open the work", onClick: () => navigate("/work") }]}><ProgressSummary /></Panel>
    ) },
    { id: "categories", title: "Hardware by category", render: (edit: any) => (
      <Panel title={t("Hardware by category")} edit={edit} loading={!data} error={!data && error} actions={[{ label: "Open hardware", onClick: () => navigate("/hardware") }]}>
        {data?.categories.length ? (
          <ul className="flex flex-col gap-2">
            {data.categories.map((c: any) => (
              <li key={c.name} className="grid grid-cols-[120px_1fr_auto] items-center gap-3">
                <span className="truncate">{c.name}</span>
                <div className="h-2 overflow-hidden rounded-full bg-raised"><div className="h-full rounded-full bg-accent" style={{ width: `${(c.total * 100) / Math.max(...data.categories.map((x: any) => x.total))}%` }} /></div>
                <span className="text-[13px] whitespace-nowrap text-fg2">{c.total}{c.in_service < c.total && <span className="text-fg3"> · {t("{n} out", { n: c.total - c.in_service })}</span>}</span>
              </li>
            ))}
          </ul>
        ) : <Empty>{t("No hardware yet.")}</Empty>}
      </Panel>
    ) },
    { id: "conflicts", title: "Addressing conflicts", render: (edit: any) => (
      <Panel title={t("Addressing conflicts")} edit={edit} loading={!data} error={!data && error} actions={[{ label: "Open IPAM", onClick: () => navigate("/ipam") }]}>
        {data?.conflicts.length ? <ul className="flex flex-col gap-2">{data.conflicts.map((c: any) => <li key={c.message} className="flex items-baseline gap-3"><Status level={c.severity} /><span>{tn(c.message)}</span></li>)}</ul> : <Empty>{t("No conflicts.")}</Empty>}
      </Panel>
    ) },
    { id: "subnets", title: "Subnet usage", render: (edit: any) => (
      <Panel title={t("Subnet usage")} edit={edit} loading={!data} error={!data && error}>
        {data?.subnets.length ? <BarGauge rows={[...data.subnets].sort((a: any, b: any) => b.pct - a.pct).slice(0, 10).map((s: any) => ({ label: `${s.name} ${s.cidr}`, pct: s.pct }))} /> : <Empty>{t("No subnets yet.")}</Empty>}
      </Panel>
    ) },
    { id: "tasks", title: "Due within 7 days", render: (edit: any) => (
      <Panel title={t("Due within 7 days")} edit={edit} loading={!data} error={!data && error}>
        {data?.tasks.length ? <ul className="flex flex-col gap-2">{data.tasks.map((task: any) => <li key={task.id} className="flex justify-between gap-3"><span>{task.title}</span><span className="whitespace-nowrap text-fg2">{fmt.date(task.due)}</span></li>)}</ul> : <Empty>{t("Nothing due.")}</Empty>}
      </Panel>
    ) },
    { id: "deployments", title: "Recent deployments", render: (edit: any) => (
      <Panel title={t("Recent deployments")} edit={edit} loading={!data} error={!data && error} flush>
        {data?.deployments.length ? (
          <Table head={["Name", "Version", "State"]}>
            {data.deployments.map((d: any) => <tr key={d.id}><Td className="font-medium">{d.name}</Td><Td mono>{d.version || "—"}</Td><Td><Status level={deployLevel(d.status)} label={d.status || "planned"} /></Td></tr>)}
          </Table>
        ) : <div className="px-5 pb-5"><Empty>{t("No deployments yet.")}</Empty></div>}
      </Panel>
    ) },
    { id: "warranty", title: "Warranty ending", render: (edit: any) => (
      <Panel title={t("Warranty ending")} edit={edit} loading={!data} error={!data && error}>
        {data?.warranty.length ? <ul className="flex flex-col gap-2">{data.warranty.map((h: any) => <li key={h.id} className="flex justify-between gap-3"><span>{h.name}</span><span className="text-fg2">{fmt.date(h.warranty_until)}</span></li>)}</ul> : <Empty>{t("No warranty ending soon.")}</Empty>}
      </Panel>
    ) },
    linked("monitoring", !lab),
    linked("energy", !plugs?.length),
    linked("tempo", !tempo?.configured),
    linked("pipelines", !pipelines?.length),
    ...CHARTS.map(({ id, what, card }) => ({ id, title: card.title, absent: !data?.[what], render: (edit: any) => (
      <Panel title={card.title} edit={edit}><ChartView chart={card.chart} datasets={DATASETS} range="24h" /></Panel>
    ) })),
  ]
  return (
    <Dashboard id="manager" setting="/api/settings/dashboard" datasets={DATASETS} kinds={KINDS} presets={PRESETS}
      header={{ title: "Overview", crumbs: [{ label: "Dashboards" }, { label: "Homelab" }], subtitle: t("Updated at {v0}", { v0: fmt.time(updated) }), banner: lab && <LabState level={labLevel(lab)} />, onRefresh: reload }}
      builtins={panels} desktop={DESKTOP} phone={PHONE} />
  )
}
