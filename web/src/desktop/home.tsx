// The desktop app's home: the web dashboard, with the cards and charts of both servers.
import { ExclamationTriangleIcon, SignalSlashIcon } from "@heroicons/react/24/outline"
import { useState, useSyncExternalStore } from "react"
import { createRoot } from "react-dom/client"
import type { Dataset } from "../ui/chart/data"
import { Button, Dialogs, RangeSelect } from "../ui/components"
import { chartCard as c, Dashboard, type TabPreset } from "../ui/dashboard"
import { t } from "../ui/i18n"
import { servers, setTransport } from "../ui/lib"
import { CustomizeArea, setNavigate } from "../ui/shell"
import { BASIC_KINDS, type Card } from "../ui/widgets"
import { DATASETS as MANAGER_DATA } from "../manager/datasets"
import { PRESETS as MANAGER_PRESETS } from "../manager/presets"
import { DATASETS as MONITOR_DATA } from "../monitor/datasets"
import { PRESETS as MONITOR_PRESETS } from "../monitor/presets"
import { base, currentProblems, HOME, invoke, subscribe, transport, type Which } from "./transport"

const go = (to: string) => invoke("nav", { to }).catch(() => {})

// A web page in a card would need the app to allow framing other sites: left out.
const { embed: _, ...KINDS } = BASIC_KINDS

/** A server's rows, with links that open its pages in the window. */
const from = (which: Which, list: Dataset[]): Dataset[] =>
  list.map((d) => ({ ...d, link: d.link && ((r) => { const to = d.link!(r); return to && `${which}:${to}` }) }))

/** Ready-made tabs, without the cards that read a server outside the datasets. */
const usable = (list: TabPreset[]) =>
  list.map((p) => ({ ...p, cards: p.cards.filter((x) => x.type === "chart" || x.type in KINDS) })).filter((p) => p.cards.length)

/** The page before it is customized: what the home page showed, as ordinary cards. */
function firstCards(monitor: boolean, manager: boolean): Card[] {
  const cards: Omit<Card, "id" | "tab">[] = [
    ...(monitor ? [
      c("Open alerts", "number", { dataset: "alerts", range: "30d", where: [{ field: "open", op: "is", value: "true" }] }, { warn: 1 }),
      c("Hosts by state", "doughnut", { dataset: "hosts", group: "state" }, { palette: "status" }),
      c("Probes by state", "doughnut", { dataset: "probes", group: "state" }, { palette: "status" }),
      c("Fullest file systems", "list", { dataset: "storage", columns: ["mount", "host", "pct"], order: "pct", desc: true, limit: 8 }),
    ] : []),
    ...(manager ? [
      c("Late tasks", "number", { dataset: "tasks", where: [{ field: "due", op: "past" }, { field: "done", op: "is", value: "false" }] }, { warn: 1 }),
      c("Due within 14 days", "list", { dataset: "tasks", where: [{ field: "due", op: "next", value: "14" }, { field: "done", op: "is", value: "false" }], columns: ["title", "status", "due"], order: "due", limit: 10 }),
      c("Hardware by category", "bar", { dataset: "hardware", group: "category", sort: "desc" }),
    ] : []),
    { type: "clock", title: "Clock" },
  ]
  return cards.map((x, i) => ({ ...x, id: `first${i}`, title: t(x.title) }) as Card)
}

const NAMES: Record<Which, string> = { monitor: "Monitor", manager: "Manager" }

/** Why a server shows nothing, and what to do about it. */
function Problems({ which }: { which: Which[] }) {
  const all = useSyncExternalStore(subscribe, currentProblems)
  const notes = which.flatMap((w) => {
    const p = all[w]
    if (!p) return []
    const name = t(NAMES[w])
    const settings = ["no_account", "refused", "missing"].includes(p.error)
    const text = p.error === "no_account" ? t("{name}: add its account in the settings to see it here.", { name })
      : p.error === "offline" ? t("{name} does not answer at {address}.", { name, address: p.address ?? "" })
      : t("{name}: {e}", { name, e: p.message || p.error })
    // The keychain is read again only when asked: it may show the system's prompt.
    const act = settings ? () => go("settings") : p.error === "keychain" ? () => go(`retry:${w}`).then(() => location.reload()) : () => location.reload()
    const Icon = p.error === "offline" ? SignalSlashIcon : ExclamationTriangleIcon
    return [
      <div key={w} role="status" title={p.error === "offline" ? p.message : undefined} className="flex items-center gap-3 rounded-panel border border-line bg-surface px-4 py-2.5">
        <Icon className="size-5 shrink-0 text-warn" aria-hidden />
        <span className="flex-1 text-fg2">{text}</span>
        <Button onClick={act}>{t(settings ? "Open the settings" : "Try again")}</Button>
      </div>,
    ]
  })
  return notes.length ? <div className="mb-5 flex flex-col gap-2">{notes}</div> : null
}

function Home({ monitor, manager }: { monitor: boolean; manager: boolean }) {
  const [range, setRange] = useState("24h")
  const [round, setRound] = useState(0)
  const datasets = [...(monitor ? from("monitor", MONITOR_DATA) : []), ...(manager ? from("manager", MANAGER_DATA) : [])]
  const presets = usable([...(monitor ? MONITOR_PRESETS : []), ...(manager ? MANAGER_PRESETS : [])])
  const first = firstCards(monitor, manager).map((x) => `w:${x.id}`)
  const half = Math.ceil(first.length / 2)
  return (
    <main className="mx-auto max-w-[1600px] p-6 max-sm:p-4">
      {!monitor && !manager && (
        <div className="mb-5 flex items-center gap-3 rounded-panel border border-line bg-surface px-4 py-2.5">
          <span className="flex-1 text-fg2">{t("Set up a monitor or a manager in the settings to fill this page.")}</span>
          <Button variant="primary" onClick={() => go("settings")}>{t("Open the settings")}</Button>
        </div>
      )}
      <Problems which={[...(monitor ? ["monitor" as const] : []), ...(manager ? ["manager" as const] : [])]} />
      <Dashboard key={round} id="desktop-home" setting={HOME} datasets={datasets} kinds={KINDS} range={range} presets={presets}
        header={{ title: "Home", onRefresh: () => setRound((n) => n + 1), actions: <RangeSelect value={range} onChange={setRange} /> }}
        builtins={[]}
        desktop={{ cols: [first.slice(0, half), first.slice(half)], hidden: [] }}
        phone={{ cols: [first], hidden: [] }}
      />
    </main>
  )
}

export function start(on: { monitor: boolean; manager: boolean }) {
  servers.monitor = base("monitor")
  servers.manager = base("manager")
  setTransport(transport(() => ({ widgets: firstCards(on.monitor, on.manager) })))
  setNavigate(go)
  createRoot(document.getElementById("root")!).render(<CustomizeArea><Home {...on} /><Dialogs /></CustomizeArea>)
}
