// The simulator's page, in `pnpm dev:monitor` only: main.tsx loads it behind
// `import.meta.env.DEV`, so production builds hold none of it. It drives dev/fake-agents.mjs
// through its control API, which Vite proxies under /sim. Written in English only: it never
// ships, so it stays out of the French dictionary (see i18n.test.ts).
import { TrashIcon } from "@heroicons/react/24/outline"
import { useEffect, useRef, useState } from "react"
import { Button, Check, ErrorNote, IconButton, Input, Modal, Panel, Select, Table, Td } from "../ui/components"
import { api, useApi } from "../ui/lib"
import { LabState, labLevel } from "../ui/lab-state"
import { PageHeader } from "../ui/shell"

interface SimHost {
  name: string; kind: string; parent?: string; id?: string; cpu?: number | null; mem_pct?: number | null; swap_pct?: number | null; disk?: number | null
  temp?: number | null; mem: number; updates?: number; security?: number; reboot?: boolean; offline?: boolean; vpn?: boolean; exact?: boolean
  smart: string; failed?: string; docker: string[]; stopped?: string; os?: string; ip?: string
}
interface SimProbe { name: string; up: boolean; latency_ms: number; status: number }

const KINDS = ["vm", "lxc", "physical", "proxmox", "vps"]
const physical = (k: string) => k === "physical" || k === "proxmox"

// There is no Apply button: what is typed is sent once typing pauses.
const PAUSE_MS = 400

/** Calls the latest `fn` once calls stop for a moment, one timer per key. */
function useLater() {
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  useEffect(() => () => timers.current.forEach(clearTimeout), [])
  return (key: string, fn: () => void) => {
    clearTimeout(timers.current.get(key))
    timers.current.set(key, setTimeout(() => { timers.current.delete(key); fn() }, PAUSE_MS))
  }
}

/** A value set in place, sent as it is typed. */
function Cell({ value, onSet, label, width = "w-20", type = "number" }: { value: unknown; onSet: (v: string) => void; label: string; width?: string; type?: string }) {
  const shown = value == null ? "" : String(type === "number" ? Math.round(Number(value) * 10) / 10 : value)
  // Kept while typing and until the simulator says the same, so a refresh never overwrites it.
  const [draft, setDraft] = useState<string | null>(null)
  const later = useLater()
  useEffect(() => { if (draft === shown) setDraft(null) }, [shown])
  const change = (v: string) => { setDraft(v); later("v", () => v !== shown && onSet(v)) }
  return (
    <input aria-label={label} type={type} value={draft ?? shown} onChange={(e) => change(e.target.value)} onBlur={() => draft === shown && setDraft(null)}
      className={`h-8 ${width} rounded-control border border-line2 bg-raised px-2 text-right font-mono text-[13px] hover:border-fg3`} />
  )
}

const SCENARIOS: Record<string, string> = { healthy: "All healthy", warn: "Warnings", crit: "Critical" }

export default function DevSimulator() {
  const state = useApi<{ hosts: SimHost[]; probes: SimProbe[]; monitor: string }>("/sim/state", { every: 3000 })
  const [error, setError] = useState("")
  // What the monitor makes of it, polled fast so a preset shows its effect here.
  const lab = useApi<{ alerts: number; alerts_crit: number }>("/api/overview", { every: 2000 }).data
  const [sent, setSent] = useState<{ kind: string; at: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState({ name: "", kind: "vm", parent: "" })
  const [probeName, setProbeName] = useState("")
  const hosts = state.data?.hosts ?? []
  const probes = state.data?.probes ?? []

  const run = async (path: string, method: string, body?: unknown) => {
    setError("")
    try { await api(path, { method, body }); state.reload() } catch (e: any) { setError(e.message) }
  }
  const patch = (name: string, body: Partial<SimHost>) => run(`/sim/hosts/${encodeURIComponent(name)}`, "PATCH", body)
  const patchProbe = (name: string, body: Partial<SimProbe>) => run(`/sim/probes/${encodeURIComponent(name)}`, "PATCH", body)
  const num = (v: string) => (v === "" ? null : Number(v))

  // Whole-lab scenarios, to see the banners, badges and alerts move at once. They play on what
  // alerts by default (disk, memory, services, SMART, offline, probes): CPU does not.
  const scenario = async (kind: "healthy" | "warn" | "crit") => {
    setError("")
    setBusy(true)
    const calm = { offline: false, cpu: 4, mem_pct: 30, disk: 30, failed: "", stopped: "", updates: 0, security: 0, reboot: false }
    const disked = hosts.findIndex((h) => physical(h.kind) && h.smart !== "none")
    try {
      await Promise.all(hosts.map((h, i) => {
        const set: Partial<SimHost> = { ...calm, temp: h.temp == null ? null : 45, smart: h.smart === "none" ? "none" : "ok" }
        if (kind === "warn" && i === 0) Object.assign(set, { cpu: 82, disk: 82 })
        if (kind === "warn" && i === 1) Object.assign(set, { mem_pct: 80, updates: 6, security: 1 })
        if (kind === "warn" && i === 2) Object.assign(set, { failed: "backup.service" })
        if (kind === "crit" && i === 0) Object.assign(set, { cpu: 97, disk: 96 })
        if (kind === "crit" && i === disked) set.smart = "failing"
        if (kind === "crit" && i === 1) set.offline = true
        return api(`/sim/hosts/${encodeURIComponent(h.name)}`, { method: "PATCH", body: set })
      }))
      await Promise.all(probes.map((p, i) => api(`/sim/probes/${encodeURIComponent(p.name)}`, { method: "PATCH", body: { up: !(kind === "crit" && i === 0), latency_ms: kind === "warn" && i === 0 ? 1800 : 40, status: 200 } })))
      setSent({ kind, at: Date.now() })
    } catch (e: any) { setError(e.message) }
    setBusy(false)
    state.reload()
  }

  const host = hosts.find((h) => h.name === editing)
  const servers = hosts.filter((h) => physical(h.kind))

  return (
    <>
      <PageHeader title="Simulator" subtitle="Development only: hosts and probes simulated by dev/fake-agents.mjs. A change is sent as soon as it is made: a host reports it at once, a probe at its next check, within 10 seconds."
        actions={<>
          <Button disabled={busy} onClick={() => scenario("healthy")}>All healthy</Button>
          <Button disabled={busy} onClick={() => scenario("warn")}>Warnings</Button>
          <Button disabled={busy} onClick={() => scenario("crit")}>Critical</Button>
        </>}
        banner={lab && <div className="flex flex-col gap-1.5">
          <LabState level={labLevel(lab)} to="/alerts" />
          <p role="status" className="text-[13px] text-fg2">{busy ? "Sending…" : sent ? `${SCENARIOS[sent.kind]} sent at ${new Date(sent.at).toLocaleTimeString()}. Hosts report at once, the monitor shows it within a few seconds; probes follow at their next check.` : "The monitor's state of the lab, read every 2 seconds."} {lab.alerts ? `${lab.alerts} open alerts, ${lab.alerts_crit} critical.` : ""}</p>
        </div>} />
      {state.error && <ErrorNote>{`The simulator does not answer (${state.error}). Start it with sh dev/lab.sh start, or node dev/fake-agents.mjs.`}</ErrorNote>}
      <ErrorNote>{error}</ErrorNote>
      <div className="flex flex-col gap-5">
        <Panel title="Add a host">
          <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); run("/sim/hosts", "POST", draft).then(() => setDraft({ ...draft, name: "" })) }}>
            <div className="w-56"><Input label="Name" required value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></div>
            <div className="w-44"><Select label="Type" value={draft.kind} options={KINDS} onChange={(e) => setDraft({ ...draft, kind: e.target.value })} /></div>
            <div className="w-48"><Select label="Runs on" value={draft.parent} options={[{ value: "", label: "Top level" }, ...servers.map((s) => ({ value: s.name, label: s.name }))]} onChange={(e) => setDraft({ ...draft, parent: e.target.value })} /></div>
            <Button type="submit" variant="primary">Add host</Button>
          </form>
        </Panel>

        <Panel title={`Hosts (${hosts.length})`} flush>
          <Table head={["Host", "Type", "CPU %", "Memory %", "Disk %", "Temp °C", "Updates", "Offline", ""]}>
            {hosts.map((h) => (
              <tr key={h.name}>
                <Td>{h.name}{h.parent && <span className="ml-2 text-xs text-fg3">on {h.parent}</span>}</Td>
                <Td className="text-fg2">{h.kind}</Td>
                <Td><Cell label={`${h.name} CPU`} value={h.cpu} onSet={(v) => patch(h.name, { cpu: num(v) })} /></Td>
                <Td><Cell label={`${h.name} memory`} value={h.mem_pct} onSet={(v) => patch(h.name, { mem_pct: num(v) })} /></Td>
                <Td><Cell label={`${h.name} disk`} value={h.disk} onSet={(v) => patch(h.name, { disk: num(v) })} /></Td>
                <Td><Cell label={`${h.name} temperature`} value={h.temp} onSet={(v) => patch(h.name, { temp: num(v) })} /></Td>
                <Td><Cell label={`${h.name} updates`} value={h.updates ?? 0} width="w-16" onSet={(v) => patch(h.name, { updates: num(v) ?? 0 })} /></Td>
                <Td><input type="checkbox" className="switch" aria-label={`${h.name} offline`} checked={!!h.offline} onChange={(e) => patch(h.name, { offline: e.target.checked })} /></Td>
                <Td className="whitespace-nowrap text-right">
                  <Button variant="ghost" onClick={() => setEditing(h.name)}>More</Button>
                  <IconButton label={`Delete ${h.name}`} icon={TrashIcon} onClick={() => run(`/sim/hosts/${encodeURIComponent(h.name)}`, "DELETE")} />
                </Td>
              </tr>
            ))}
          </Table>
        </Panel>

        <Panel title={`Simulated probes (${probes.length})`} help="HTTP probes aimed at the simulator, checked every 10 seconds: up answers with the status and after the delay set here, down with a 503.">
          <form className="mb-4 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); run("/sim/probes", "POST", { name: probeName }).then(() => setProbeName("")) }}>
            <div className="w-56"><Input label="Name" required value={probeName} onChange={(e) => setProbeName(e.target.value)} /></div>
            <Button type="submit" variant="primary">Add probe</Button>
          </form>
          {probes.length > 0 && (
            <Table head={["Probe", "Up", "Latency ms", "HTTP status", ""]}>
              {probes.map((p) => (
                <tr key={p.name}>
                  <Td>{p.name}</Td>
                  <Td><input type="checkbox" className="switch" aria-label={`${p.name} up`} checked={p.up} onChange={(e) => patchProbe(p.name, { up: e.target.checked })} /></Td>
                  <Td><Cell label={`${p.name} latency`} value={p.latency_ms} onSet={(v) => patchProbe(p.name, { latency_ms: Number(v) })} /></Td>
                  <Td><Cell label={`${p.name} status`} value={p.status} onSet={(v) => patchProbe(p.name, { status: Number(v) })} /></Td>
                  <Td className="text-right"><IconButton label={`Delete ${p.name}`} icon={TrashIcon} onClick={() => run(`/sim/probes/${encodeURIComponent(p.name)}`, "DELETE")} /></Td>
                </tr>
              ))}
            </Table>
          )}
        </Panel>
      </div>

      {host && <HostModal key={host.name} host={host} onSet={(b) => patch(host.name, b)} onClose={() => setEditing(null)} />}
    </>
  )
}

/** Every value of one host. Each change is sent at once. */
function HostModal({ host: h, onSet, onClose }: { host: SimHost; onSet: (b: Partial<SimHost>) => void; onClose: () => void }) {
  const later = useLater()
  const numField = (label: string, key: keyof SimHost) => (
    <Input label={label} type="number" defaultValue={h[key] == null ? "" : String(h[key])} onChange={(e) => { const v = e.target.value; later(key, () => onSet({ [key]: v === "" ? null : Number(v) })) }} />
  )
  const text = (label: string, key: keyof SimHost, hint?: string) => (
    <Input label={label} hint={hint} defaultValue={String(h[key] ?? "")} onChange={(e) => { const v = e.target.value; later(key, () => onSet({ [key]: v })) }} />
  )
  return (
    <Modal title={h.name} onClose={onClose} wide>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {numField("CPU %", "cpu")}
        {numField("Memory used %", "mem_pct")}
        {numField("Swap used %", "swap_pct")}
        {numField("Disk used %", "disk")}
        {numField("Temperature °C (empty: no sensor)", "temp")}
        {numField("Memory, GB", "mem")}
        {numField("Updates waiting", "updates")}
        {numField("Of which security", "security")}
      </div>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Select label="SMART" value={h.smart} options={["none", "ok", "worn", "failing"]} onChange={(e) => onSet({ smart: e.target.value })} />
        {text("Failed service", "failed", "Empty: none")}
        {text("OS", "os")}
        {text("Address", "ip")}
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Input label="Docker containers" hint="Names, separated by commas" defaultValue={h.docker.join(", ")} onChange={(e) => { const v = e.target.value; later("docker", () => onSet({ docker: v.split(",").map((c) => c.trim()).filter(Boolean) })) }} />
        <Select label="Stopped container" value={h.stopped ?? ""} options={[{ value: "", label: "None" }, ...h.docker.map((c) => ({ value: c, label: c }))]} onChange={(e) => onSet({ stopped: e.target.value })} />
      </div>
      <div className="flex flex-wrap gap-x-6">
        <Check label="Offline" checked={!!h.offline} onChange={(e) => onSet({ offline: e.target.checked })} />
        <Check label="Reboot required" checked={!!h.reboot} onChange={(e) => onSet({ reboot: e.target.checked })} />
        <Check label="VPN tunnel" checked={!!h.vpn} onChange={(e) => onSet({ vpn: e.target.checked })} />
        <Check label="Exact values" hint="Off: CPU, memory and temperature wander around their value" checked={!!h.exact} onChange={(e) => onSet({ exact: e.target.checked })} />
      </div>
    </Modal>
  )
}
