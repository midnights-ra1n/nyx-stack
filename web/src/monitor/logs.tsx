import { EyeSlashIcon, SignalIcon, TrashIcon, XMarkIcon } from "@heroicons/react/24/outline"
import { useEffect, useState } from "react"
import { Board, CustomizeButton } from "../ui/board"
import type { Field, Measure } from "../ui/chart/data"
import { ChartBody } from "../ui/chart/draw"
import { Button, Check, Empty, ErrorNote, IconButton, Input, Modal, Panel, SearchInput, Select, Stat, Status, Variable } from "../ui/components"
import { api, type Level, levelBg, levelSoft, levelText, useApi } from "../ui/lib"
import { Link, navigate, PageHeader } from "../ui/shell"
import { t, lang } from "../ui/i18n"

export interface LogRow { t?: number; level: Level; service: string; message: string; host?: string; hostId?: string; count: number; /** Hidden by a rule. */ ignored?: boolean }
interface Line { line: string; host?: string; host_id?: string; ignored?: boolean }
/** Lines left out of the logs: those of a service, on one host or all, every one or those holding a text. */
export interface LogRule { service: string; host: string; text: string }

const LEVELS: Record<string, string> = { crit: "Error", warn: "Warning", info: "Info" }
const LIVE_LINES = 1000
const LIVE_POLL_MS = 2000

/** Reads `<epoch> <<priority>> <service>: <message>`, or the plain journal line of an older agent. */
export function parseLog(line: string, host?: string): LogRow {
  const [, t, priority, service, message] = line.match(/^(\d+) <(\d)> (.*?): (.*)$/) ?? []
  if (t) return { t: +t, level: +priority <= 3 ? "crit" : +priority === 4 ? "warn" : "info", service, message, host, count: 1 }
  const [, iso, old, text] = line.match(/^(\S+) \S+ ([^\s:[]+)(?:\[\d+\])?: (.*)$/) ?? []
  const time = iso ? Date.parse(iso.replace(/([+-]\d\d)(\d\d)$/, "$1:$2")) : NaN
  if (!isNaN(time)) return { t: time / 1000, level: "warn", service: old, message: text, host, count: 1 }
  return { level: "warn", service: "", message: line, host, count: 1 }
}

/** Newest first, with repeats of a message folded into its latest occurrence. */
export function logRows(lines: Line[]): LogRow[] {
  const rows = new Map<string, LogRow>()
  for (const r of lines.map((l) => ({ ...parseLog(l.line, l.host), ...(l.host_id && { hostId: l.host_id }), ...(l.ignored && { ignored: true }) })).sort((a, b) => (b.t ?? 0) - (a.t ?? 0))) {
    const key = `${r.host}|${r.service}|${r.message}`
    const seen = rows.get(key)
    if (seen) seen.count++
    else rows.set(key, r)
  }
  return [...rows.values()]
}

/** Follows the logs of a host. Only runs while the tab is visible, so that the agent stops when nobody looks. */
export function useLiveLogs(id: string | null) {
  const [state, setState] = useState({ lines: [] as string[], connected: false })
  useEffect(() => {
    setState({ lines: [], connected: false })
    if (!id) return
    let after = 0, stopped = false, timer: ReturnType<typeof setTimeout>
    const tick = async () => {
      if (!document.hidden) {
        try {
          const r = await api(`/api/hosts/${id}/logs/live?after=${after}`)
          if (stopped) return
          after = r.seq
          setState((s) => ({ connected: r.connected, lines: [...s.lines, ...r.lines].slice(-LIVE_LINES) }))
        } catch { setState((s) => ({ ...s, connected: false })) }
      }
      if (!stopped) timer = setTimeout(tick, LIVE_POLL_MS)
    }
    tick()
    return () => { stopped = true; clearTimeout(timer) }
  }, [id])
  return state
}

const clock = (t: number) => new Date(t * 1000).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit", second: "2-digit" })
const dayOf = (r: LogRow) => (r.t ? new Date(r.t * 1000).toDateString() : "")
function dayName(r: LogRow) {
  if (!r.t) return t("No date")
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(r.t * 1000).setHours(0, 0, 0, 0)) / 86400e3)
  return days === 0 ? t("Today") : days === 1 ? t("Yesterday") : new Date(r.t * 1000).toLocaleDateString(lang, { weekday: "long", day: "numeric", month: "long" })
}

interface Picks { onHost?: (r: LogRow) => void; onService?: (r: LogRow) => void; onIgnore?: (r: LogRow) => void }

/** One line: its level as a coloured edge, where it comes from, then its message, cut at three lines until clicked. */
function LogLine({ r, hosts, onHost, onService, onIgnore }: { r: LogRow; hosts?: boolean } & Picks) {
  const [open, setOpen] = useState(false)
  const chip = "max-w-full truncate rounded-md hover:text-accent"
  const name = (text: string, cls: string, pick?: (r: LogRow) => void) => (pick ? <button type="button" title={t("Show only {name}", { name: text })} className={`${chip} ${cls}`} onClick={() => pick(r)}>{text}</button> : <span className={`truncate ${cls}`}>{text}</span>)
  return (
    <li className={`group/log relative grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 py-2.5 pl-6 pr-3 hover:bg-raised/40 ${r.ignored ? "opacity-55" : ""}`}>
      <span className={`absolute inset-y-1.5 left-2 w-1 rounded-full ${levelBg[r.level]}`} aria-hidden />
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
        <span className="font-mono text-xs text-fg3 tabular-nums">{r.t ? clock(r.t) : "—"}</span>
        <span className={`text-xs font-medium ${levelText[r.level]}`}>{t(LEVELS[r.level])}</span>
        {hosts && r.host && name(r.host, "font-medium", onHost)}
        {r.service && name(r.service, "text-fg2", onService)}
        {r.count > 1 && <span className="rounded-full bg-raised px-2 text-xs leading-5 text-fg2" title={t("Same message {n} times", { n: r.count })}>× {r.count}</span>}
        {r.ignored && <span className="text-xs text-fg3">{t("Ignored")}</span>}
      </div>
      <div className="row-span-2 flex items-start">
        {onIgnore && !r.ignored && (r.service || r.message) && <IconButton label={t("Ignore lines like this one")} icon={EyeSlashIcon} className="-my-1 opacity-0 group-hover/log:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100" onClick={() => onIgnore(r)} />}
      </div>
      <button type="button" aria-expanded={open} className={`text-left font-mono text-[13px] leading-5 [overflow-wrap:anywhere] select-text ${open ? "whitespace-pre-wrap" : "line-clamp-3"}`} onClick={() => { if (!getSelection()?.toString()) setOpen(!open) }}>{r.message}</button>
    </li>
  )
}

/** Lines under the day they were written. */
export function LogList({ rows, hosts, ...picks }: { rows: LogRow[]; hosts?: boolean } & Picks) {
  return (
    <ol data-flush>
      {rows.map((r, i) => (
        <LogItem key={`${r.host}${r.service}${r.message}`} day={i === 0 || dayOf(r) !== dayOf(rows[i - 1]) ? dayName(r) : undefined}><LogLine r={r} hosts={hosts} {...picks} /></LogItem>
      ))}
    </ol>
  )
}

const LogItem = ({ day, children }: { day?: string; children: React.ReactNode }) => (
  <li className="border-b border-line/60 last:border-0">
    {day && <p className="border-b border-line/60 bg-raised/40 px-5 py-1.5 text-xs font-medium text-fg2 first-letter:uppercase">{day}</p>}
    <ul>{children}</ul>
  </li>
)

/** Lines per value of `key`, biggest first. */
function tally(rows: LogRow[], key: (r: LogRow) => string) {
  const counts = new Map<string, number>()
  for (const r of rows) counts.set(key(r), (counts.get(key(r)) ?? 0) + r.count)
  return [...counts].sort((a, b) => b[1] - a[1])
}

/** Names with their number of lines as bars; a click keeps only that one. */
function Tally({ list, value, onPick, onIgnore }: { list: [string, number][]; value: string; onPick: (v: string) => void; onIgnore?: (v: string) => void }) {
  if (!list.length) return <Empty>{t("Nothing yet.")}</Empty>
  return (
    <ul className="-mx-2 flex flex-col gap-1">
      {list.slice(0, 7).map(([name, n]) => (
        <li key={name} className="group/row flex items-center gap-1">
          <button type="button" aria-pressed={value === name} onClick={() => onPick(value === name ? "" : name)} className={`min-w-0 flex-1 rounded-control px-2 py-1.5 text-left hover:bg-raised ${value === name ? "bg-raised" : ""}`}>
            <span className="flex justify-between gap-3 text-[13px]"><span className={`truncate ${value === name ? "text-accent" : ""}`}>{name}</span><span className="tabular-nums text-fg2">{n}</span></span>
            <span className="mt-1 block h-1 rounded-full bg-raised"><span className="block h-full rounded-full bg-info" style={{ width: `${(n * 100) / list[0][1]}%` }} /></span>
          </button>
          {onIgnore && <IconButton label={t("Ignore {name}", { name })} icon={EyeSlashIcon} className="opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100" onClick={() => onIgnore(name)} />}
        </li>
      ))}
    </ul>
  )
}

// ---- Ignoring lines ----

const RULES = "/api/settings/log_ignore"
/** Reads the rules again first, as another browser may have changed them. */
async function changeRules(change: (rules: LogRule[]) => LogRule[]) {
  const now = await api<{ rules?: LogRule[] }>(RULES)
  await api(RULES, { method: "PUT", body: { rules: change(now.rules ?? []) } })
}

/** What to ignore, from a line or a service picked in the list. */
function IgnoreModal({ from, hostId, hostName, onClose, onDone }: { from: { service: string; message?: string }; hostId?: string; hostName?: string; onClose: () => void; onDone: () => void }) {
  const [what, setWhat] = useState(from.service ? "service" : "text")
  const [text, setText] = useState(from.message ?? "")
  const [where, setWhere] = useState("")
  const [error, setError] = useState("")
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    const rule = { service: from.service, host: where, text: what === "text" ? text.trim() : "" }
    try { await changeRules((rules) => [...rules.filter((r) => r.service !== rule.service || r.host !== rule.host || r.text !== rule.text), rule]); onDone(); onClose() } catch (e) { setError((e as Error).message) }
  }
  return (
    <Modal title="Ignore log lines" onClose={onClose}>
      <form className="flex flex-col gap-4" onSubmit={save}>
        {from.service && <Select label="Lines" value={what} onChange={(e) => setWhat(e.target.value)} options={[{ value: "service", label: t("Everything from {service}", { service: from.service }) }, { value: "text", label: t("Only those of {service} that contain…", { service: from.service }) }]} />}
        {what === "text" && <Input label="Text" required value={text} onChange={(e) => setText(e.target.value)} hint="Any part of the message, whatever the case. Remove what changes, such as a number or an address." />}
        {hostId && <Select label="Host" value={where} onChange={(e) => setWhere(e.target.value)} options={[{ value: "", label: t("Every host") }, { value: hostId, label: hostName ?? hostId }]} />}
        <p className="text-[13px] text-fg3">{t("They disappear from the logs, here and on the overview. Alerts do not change. You can undo this at any time from the ignored lines of the Logs page.")}</p>
        <ErrorNote>{error}</ErrorNote>
        <div className="flex justify-end gap-3"><Button onClick={onClose}>{t("Cancel")}</Button><Button type="submit" variant="primary" disabled={what === "text" && !text.trim()}>{t("Ignore")}</Button></div>
      </form>
    </Modal>
  )
}

/** The rules in force, each with a way back. */
function RulesModal({ hosts, onClose, onDone }: { hosts: any[]; onClose: () => void; onDone: () => void }) {
  const { data, reload } = useApi<{ rules?: LogRule[] }>(RULES, { poll: false })
  const [error, setError] = useState("")
  const rules = data?.rules ?? []
  const remove = async (rule: LogRule) => {
    try { await changeRules((all) => all.filter((r) => r.service !== rule.service || r.host !== rule.host || r.text !== rule.text)); reload(); onDone() } catch (e) { setError((e as Error).message) }
  }
  return (
    <Modal title="Ignored lines" onClose={onClose}>
      {data && !rules.length && <Empty>{t("Nothing is ignored. Use the crossed-out eye of a line or a service.")}</Empty>}
      <ul className="divide-y divide-line">
        {rules.map((r) => (
          <li key={`${r.service}|${r.host}|${r.text}`} className="flex items-center gap-3 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="font-medium">{r.service || t("Any service")}</p>
              <p className="text-[13px] text-fg2 [overflow-wrap:anywhere]">{r.text ? <>{t("Lines containing")} <span className="font-mono">{r.text}</span></> : t("Every line")} · {r.host ? hosts.find((h) => h.id === r.host)?.name ?? t("A removed host") : t("Every host")}</p>
            </div>
            <IconButton label="Show again" icon={TrashIcon} onClick={() => remove(r)} />
          </li>
        ))}
      </ul>
      <ErrorNote>{error}</ErrorNote>
    </Modal>
  )
}

function LiveButton({ live, onClick, disabled, className }: { live: boolean; onClick: () => void; disabled?: boolean; className?: string }) {
  return <Button variant={live ? "primary" : undefined} aria-pressed={live} disabled={disabled} onClick={onClick} className={className}><SignalIcon className="size-5" aria-hidden />{live ? "Stop live" : "Go live"}</Button>
}

const liveNote = (connected: boolean) => (connected
  ? "Live: everything from info up, nothing is stored. Stops when you leave."
  : "Waiting for the agent. It starts at its next report, within 15 seconds. An older agent has to be updated first.")

/** The logs block of a host page. */
export function HostLogs({ id, name, lines, reload, edit }: { id: string; name: string; lines: string[]; reload: () => void; edit: any }) {
  const [live, setLive] = useState(false)
  const [ignoring, setIgnoring] = useState<LogRow>()
  const tail = useLiveLogs(live ? id : null)
  const rows = logRows((live ? tail.lines : lines ?? []).map((line) => ({ line })))
  return (
    <Panel title={t("Logs")} flush edit={edit} badge={<LiveButton live={live} onClick={() => setLive(!live)} className="h-8 px-3" />} help="Warnings and errors from journald, kept in memory." footer={live ? liveNote(tail.connected) : undefined}>
      {rows.length ? <div data-flush className="max-h-[32rem] overflow-y-auto"><LogList rows={rows} onIgnore={setIgnoring} /></div> : <div className="px-5 pb-5"><Empty>{live ? "No new lines yet." : "No warnings."}</Empty></div>}
      {ignoring && <IgnoreModal from={ignoring} hostId={id} hostName={name} onClose={() => setIgnoring(undefined)} onDone={reload} />}
    </Panel>
  )
}

/** The latest errors across the fleet, without its own frame: for the overview panel and a dashboard card. */
export function RecentLogRows() {
  const { data } = useApi<Line[]>("/api/logs?host=&q=")
  const rows = logRows(data ?? []).slice(0, 6)
  return rows.length ? <LogList rows={rows} hosts /> : <div className="px-5 pb-5"><Empty>{t("No warnings.")}</Empty></div>
}

/** Latest errors across the fleet, for the overview. */
export function RecentLogs({ edit }: { edit: any }) {
  return (
    <Panel title={t("Recent logs")} flush edit={edit} actions={[{ label: "All logs", onClick: () => navigate("/logs") }]}>
      <RecentLogRows />
    </Panel>
  )
}

const CHART_FIELDS: Field[] = [{ key: "t", label: "Time", kind: "date" }, { key: "level", label: "Level", kind: "text" }]
const LEVEL_BARS: Measure[] = [["info", "Info"], ["warn", "Warnings"], ["crit", "Errors"]].map(([l, label], i) => ({ id: "ABC"[i], fn: "count", label: t(label), color: `var(--color-${l})`, where: [{ field: "level", op: "is", value: l }] }))

export function Logs() {
  const hosts = useApi<any[]>("/api/hosts", { poll: false })
  const [host, setHost] = useState("")
  const [q, setQ] = useState("")
  const [needle, setNeedle] = useState("")
  const [level, setLevel] = useState("")
  const [service, setService] = useState("")
  const [liveOn, setLive] = useState(false)
  const [showIgnored, setShowIgnored] = useState(false)
  const [ignoring, setIgnoring] = useState<{ service: string; message?: string; hostId?: string }>()
  const [rules, setRules] = useState(false)
  useEffect(() => { const id = setTimeout(() => setNeedle(q), 300); return () => clearTimeout(id) }, [q])
  const live = liveOn && !!host
  const tail = useLiveLogs(live ? host : null)
  const saved = useApi<Line[]>(`/api/logs?ignored=true&host=${host}&q=${encodeURIComponent(needle)}`, { poll: !live })
  const nameOf = (id?: string) => hosts.data?.find((h) => h.id === id)?.name
  const name = nameOf(host)
  const n = needle.toLowerCase()
  const received: Line[] = live ? tail.lines.filter((l) => l.toLowerCase().includes(n)).map((line) => ({ line, host: name, host_id: host })) : saved.data ?? []
  const ignored = live ? 0 : received.filter((l) => l.ignored).length
  const lines = received.filter((l) => showIgnored || !l.ignored)
  const inView = logRows(lines)
  const rows = inView.filter((r) => (!level || r.level === level) && (!service || r.service === service))
  const sum = (l: string) => inView.filter((r) => r.level === l).reduce((s, r) => s + r.count, 0)
  const services = tally(inView, (r) => r.service).filter(([s]) => s)
  const noisy = tally(inView, (r) => r.host ?? "")
  const points = lines.map((l) => parseLog(l.line, l.host)).filter((r) => r.t && (!level || r.level === level) && (!service || r.service === service)).map((r) => ({ t: r.t, level: r.level }))
  const filtered = [service && { label: service, clear: () => setService("") }, level && { label: t(LEVELS[level]), clear: () => setLevel("") }, host && { label: name ?? host, clear: () => setHost("") }, needle && { label: `“${needle}”`, clear: () => setQ("") }].filter((x): x is { label: string; clear: () => void } => !!x)
  const pickLevel = (l: string) => setLevel(level === l ? "" : l)
  const stat = (label: string, l: string) => (
    <button type="button" aria-pressed={level === l} onClick={() => pickLevel(l)} className={`rounded-box border px-4 py-3 text-left ${level === l ? `border-transparent ${levelSoft[l as Level]}` : "border-line hover:bg-raised"}`}>
      <Stat label={label} value={sum(l)} level={sum(l) ? (l as Level) : "ok"} />
    </button>
  )

  const panels = [
    { id: "summary", title: "Summary", render: (edit: any) => (
      <Panel title={t("Summary")} edit={edit}>
        <div className="grid grid-cols-2 gap-4">
          {stat("Errors", "crit")}{stat("Warnings", "warn")}
          <div className="px-4"><Stat label="Services" value={services.length} /></div>
          <div className="px-4"><Stat label="Hosts" value={noisy.length} /></div>
        </div>
      </Panel>
    ) },
    { id: "time", title: "Over time", render: (edit: any) => (
      <Panel title={t("Over time")} edit={edit}>
        {points.length ? <ChartBody rows={points} fields={CHART_FIELDS} card={{ query: { dataset: "logs", where: [], group: "t", measures: LEVEL_BARS.filter((m) => points.some((p) => p.level === m.where![0].value)) }, look: { type: "column", stack: "stacked", legend: "auto", height: "s" } }} /> : <Empty>{t("Nothing yet.")}</Empty>}
      </Panel>
    ) },
    { id: "services", title: "Noisiest services", render: (edit: any) => (
      <Panel title={t("Noisiest services")} edit={edit}><Tally list={services} value={service} onPick={setService} onIgnore={(s) => setIgnoring({ service: s, hostId: host || undefined })} /></Panel>
    ) },
    { id: "hosts", title: "Noisiest hosts", render: (edit: any) => (
      <Panel title={t("Noisiest hosts")} edit={edit}><Tally list={noisy} value={name ?? ""} onPick={(h) => setHost(hosts.data?.find((x) => x.name === h)?.id ?? "")} /></Panel>
    ) },
    { id: "journal", title: "Journal", render: (edit: any) => (
      <Panel title={t("Journal")} flush edit={edit} badge={<span className="text-[13px] text-fg3">{t("{n} lines", { n: rows.length })}</span>} help="Identical messages are folded, with the number of repeats. Click a message to read it whole, a host or a service to keep only its lines." footer={live ? liveNote(tail.connected) : undefined}>
        {(filtered.length > 0 || ignored > 0) && (
          <div data-flush className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3">
            {filtered.map((f) => <button key={f.label} type="button" title={t("Remove this filter")} onClick={f.clear} className="inline-flex h-8 max-sm:h-11 max-w-full items-center gap-2 rounded-full bg-raised pr-2 pl-3 text-[13px] hover:text-accent"><span className="truncate">{f.label}</span><XMarkIcon className="size-4 shrink-0" aria-hidden /></button>)}
            {ignored > 0 && <span className="ml-auto"><Check label={t("Show the {n} ignored lines", { n: ignored })} checked={showIgnored} onChange={(e) => setShowIgnored(e.target.checked)} /></span>}
          </div>
        )}
        {rows.length ? <LogList rows={rows} hosts={!host} onHost={(r) => r.hostId && setHost(r.hostId)} onService={(r) => setService(r.service)} onIgnore={setIgnoring} /> : <div className="px-5 pb-5"><Empty>{live ? "No new lines yet." : "No matching lines."}</Empty></div>}
      </Panel>
    ) },
  ]

  return (
    <>
      <PageHeader title={t("Logs")} subtitle={host ? <>{live ? "Everything" : "Warnings and errors"} from <Link to={`/hosts/${host}`}>{name}</Link></> : "Warnings and errors, the last 500 lines per host. Pick a host to follow it live."} onRefresh={saved.reload}
        actions={<><CustomizeButton /><Button onClick={() => setRules(true)}><EyeSlashIcon className="size-5" aria-hidden />{t("Ignored lines")}</Button><LiveButton live={live} disabled={!host} onClick={() => setLive(!liveOn)} /></>}
        variables={<>
          <SearchInput label="Filter" placeholder="Message or service" value={q} onChange={(e) => setQ(e.target.value)} />
          <Variable label="Host" value={host} onChange={setHost} options={[{ value: "", label: "All" }, ...(hosts.data ?? []).map((h) => ({ value: h.id, label: h.name }))]} />
          <Variable label="Level" value={level} onChange={setLevel} options={[{ value: "", label: "All" }, { value: "crit", label: "Errors" }, { value: "warn", label: "Warnings" }, ...(live ? [{ value: "info", label: "Info" }] : [])]} />
        </>} />
      <ErrorNote>{saved.error}</ErrorNote>
      {/* Two bands: the short panels side by side, the journal across the page. */}
      <Board id="logs.top" panels={panels.filter((p) => p.id !== "journal")}
        desktop={{ cols: [["summary"], ["time"], ["services"]], hidden: ["hosts"] }}
        phone={{ cols: [["summary"]], hidden: ["time", "services", "hosts"] }} />
      <div className="mt-5 max-sm:mt-4">
        <Board id="logs" panels={panels.filter((p) => p.id === "journal")} desktop={{ cols: [["journal"]], hidden: [] }} phone={{ cols: [["journal"]], hidden: [] }} />
      </div>
      {ignoring && <IgnoreModal from={ignoring} hostId={ignoring.hostId} hostName={nameOf(ignoring.hostId)} onClose={() => setIgnoring(undefined)} onDone={saved.reload} />}
      {rules && <RulesModal hosts={hosts.data ?? []} onClose={() => setRules(false)} onDone={saved.reload} />}
    </>
  )
}
