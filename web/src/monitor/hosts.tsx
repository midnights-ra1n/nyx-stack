import { AdjustmentsHorizontalIcon, ArrowPathIcon, ArrowUpIcon, BellIcon, BellSlashIcon, EyeSlashIcon, ChevronRightIcon, ClockIcon, CloudIcon, CommandLineIcon, ComputerDesktopIcon, CpuChipIcon, QueueListIcon, CubeIcon, CubeTransparentIcon, ExclamationTriangleIcon, GlobeAltIcon, MagnifyingGlassIcon, PencilIcon, PlusIcon, ServerIcon, TrashIcon, XCircleIcon } from "@heroicons/react/24/outline"
import { Fragment, useEffect, useRef, useState } from "react"
import { Board, CustomizeButton } from "../ui/board"
import { urgencyOf } from "./cve"
import { DistroIcon, distroName, distroOf, osName, ProxmoxIcon } from "../ui/brand-icons"
import { blinkOf, Button, Check, Copy, Empty, ErrorNote, Gauge, type Icon, Input, Meter, Modal, Mono, Panel, Progress, RangeSelect, Select, Stat, StateCell, Status, Table, Tabs, Td, TextArea, TimeSeries, Variable, ask, tell, Skeleton, PageSkeleton } from "../ui/components"
import { api, fmt, type Level, levelBg, levelOf, levelSoft, levelText, useApi, useStored } from "../ui/lib"
import { Link, navigate, PageHeader } from "../ui/shell"
import { DiskCards, FileSystems } from "./disks"
import { DiskIoPanel, GpuPanel, Pools, TrueNasPanel, UpsPanel, ZfsPanel } from "./hardware"
import { mutedText, MuteSelect } from "./mute"
import { FirewallPanel } from "./firewall"
import { ReposPanel } from "./repos"
import { HostLogs } from "./logs"
import { hostLevel, hostTrouble } from "./overview"
import { VpnTable } from "./vpn"
import { HostServices } from "./services"
import { t, tn } from "../ui/i18n"
import { allTags, hasTag, splitTags, Tag, TagInput, TagList, tagOptions } from "../ui/tags"
import { axis, pointsOf } from "./metrics"

const KINDS = [{ value: "vm", label: "VM" }, { value: "lxc", label: "LXC container" }, { value: "physical", label: "Physical server" }, { value: "proxmox", label: "Physical server (Proxmox)" }, { value: "vps", label: "VPS" }]
const WATCH_CTS = "Manage LXC containers from this host"
const WATCH_CTS_HINT = "Every container gets the agent, installed from this host. OCI containers have no init: this host measures them. Unticking removes them from Nyx, with their history."
// The path keeps working where sudo does not search /usr/local/bin, as on RHEL.
const UNINSTALL = 'sudo "$(command -v nyx-agent)" uninstall'
const kindLabel = (k: string) => KINDS.find((x) => x.value === k)?.label ?? k

/** What a host can alert on, as the monitor names its checks. CPU, swap and restarts are off until picked. */
export const CHECKS: [string, string][] = [
  ["offline", "Not responding"], ["cpu", "CPU, averaged over 5 minutes"], ["mem", "Memory"], ["swap", "Swap"],
  ["disk", "Disk space"], ["temp", "Temperature"], ["smart", "Disk health (SMART, ZFS, RAID, Btrfs)"], ["ups", "UPS on battery"], ["services", "Failed services"],
  ["containers", "Containers stopped with an error, restarting or unhealthy"], ["vpn", "VPN tunnels down"],
  ["updates", "Updates available"], ["reboot", "Restart required"],
]
const DEFAULT_CHECKS = ["offline", "mem", "disk", "temp", "smart", "ups", "services", "containers", "vpn", "updates"]

/** Alerts of one host: whether it alerts at all, on what, from which thresholds, and whether the MCP server tells about it. */
function AlertSettings({ h, th, onClose, onSaved }: { h: any; th: any; onClose: () => void; onSaved: () => void }) {
  const a = h.alerting ?? {}
  const [mute, setMute] = useState({ muted: !!h.muted, until: h.muted_until ?? 0 })
  const muted = mute.muted
  const [hidden, setHidden] = useState(!!h.mcp_hidden)
  const [checks, setChecks] = useState<string[]>(a.checks ?? DEFAULT_CHECKS)
  const [num, setNum] = useState<Record<string, string>>(Object.fromEntries(["warn", "crit", "temp_warn", "temp_crit", "offline_min"].map((k) => [k, a[k] ? String(a[k]) : ""])))
  const [ignore, setIgnore] = useState((a.ignore ?? []).join("\n"))
  const [error, setError] = useState("")
  const physical = h.kind === "physical" || h.kind === "proxmox"
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    const n = (k: string) => Number(num[k]) || 0
    const alerting = { checks, warn: n("warn"), crit: n("crit"), temp_warn: n("temp_warn"), temp_crit: n("temp_crit"), offline_min: n("offline_min"), ignore: ignore.split("\n").map((l: string) => l.trim()).filter(Boolean) }
    try { await api(`/api/hosts/${h.id}`, { method: "PATCH", body: { muted, muted_until: mute.until, mcp_hidden: hidden, alerting } }); onSaved(); onClose() } catch (err) { setError((err as Error).message) }
  }
  const field = (k: string, label: string, global: number | undefined, unit: string) => (
    <Input label={label} type="number" min={0} max={200} step="any" value={num[k]} placeholder={global != null ? `${global}` : ""} onChange={(e) => setNum({ ...num, [k]: e.target.value })} hint={t("Empty: {v} {unit}, as set in Settings.", { v: global ?? "—", unit })} />
  )
  return (
    <Modal title={t("Alerts of {name}", { name: h.name })} onClose={onClose} wide>
      <form onSubmit={save} className="flex flex-col gap-5">
        <div className="grid grid-cols-2 gap-x-6 max-sm:grid-cols-1">
          <MuteSelect value={mute} onChange={setMute} hint="Still measured and shown, with no alert and no notification. Pausing would stop measuring." />
          <Check label="Hide from the MCP server" hint="Assistants linked through MCP do not see this host, nor its alerts." checked={hidden} onChange={(e) => setHidden(e.target.checked)} />
        </div>
        <fieldset disabled={muted} className="flex flex-col gap-5 disabled:opacity-50">
          <div>
            <legend className="mb-2 font-medium">{t("Alert on")}</legend>
            <div className="grid grid-cols-2 gap-x-6 max-sm:grid-cols-1">
              {CHECKS.filter(([k]) => k !== "smart" || physical || h.pools?.length).map(([k, label]) => (
                <Check key={k} label={t(label)} checked={checks.includes(k)} onChange={(e) => setChecks(e.target.checked ? [...checks, k] : checks.filter((x) => x !== k))} />
              ))}
            </div>
          </div>
          <div className="grid grid-cols-4 gap-4 max-lg:grid-cols-2 max-sm:grid-cols-1">
            {field("warn", "Warning from (%)", th.warn, "%")}
            {field("crit", "Critical from (%)", th.crit, "%")}
            {field("temp_warn", "Hot from (°C)", th.temp_warn, "°C")}
            {field("temp_crit", "Critical heat from (°C)", th.temp_crit, "°C")}
          </div>
          <div className="grid grid-cols-2 gap-4 max-sm:grid-cols-1">
            <Input label="Down after (minutes)" type="number" min={0} max={10080} value={num.offline_min} placeholder="0" onChange={(e) => setNum({ ...num, offline_min: e.target.value })} hint="0: after two missed reports, about a minute. More for a host that sleeps or reboots often." />
            <TextArea label="Never alert on" rows={4} value={ignore} placeholder={"/boot/efi\nnginx.service\nwatchtower"} onChange={(e) => setIgnore(e.target.value)} hint="One per line, as named in Nyx: a mount point, a disk, a service, a container or a VPN interface." />
          </div>
        </fieldset>
        <ErrorNote>{error}</ErrorNote>
        <div className="flex gap-3 border-t border-line pt-4">
          <Button variant="primary" type="submit">{t("Save")}</Button>
          <Button type="button" onClick={onClose}>{t("Cancel")}</Button>
        </div>
      </form>
    </Modal>
  )
}

/** Older agents report containers as `vm`: their Proxmox parent or VMID tells them apart. */
export function hostType(h: any, hosts: any[]): string {
  const parent = hosts.find((p) => p.id === h.parent)
  const guest = guestOf(h, parent)
  return h.kind === "lxc" || (h.kind === "vm" && (h.vmid > 0 || guest?.kind === "lxc")) ? "ct" : h.kind
}

/** The Proxmox guest a host runs as: by the VMID the monitor tied it to, else by name. */
export const guestOf = (h: any, parent: any) => parent?.guests?.find((g: any) => (h.vmid > 0 && g.vmid === h.vmid) || (h.guest_vmid > 0 && g.vmid === h.guest_vmid) || g.name === h.name)

/** The VMID or CTID a host has on its Proxmox host, 0 when it runs on none. */
export const pveIdOf = (h: any, parent: any): number => h.vmid || h.guest_vmid || guestOf(h, parent)?.vmid || 0

/** Display order: Proxmox guests by VMID/CTID first, then everything else by name. */
export function sortHosts<T extends { name?: string; parent?: string; vmid?: number }>(list: T[], all: any[]): T[] {
  const id = (h: any) => pveIdOf(h, all.find((p) => p.id === h.parent)) || Infinity
  return [...list].sort((a, b) => id(a) - id(b) || (a.name ?? "").localeCompare(b.name ?? "", undefined, { numeric: true }))
}

/** The VMID or CTID as a small badge beside the name, what it is said in its tooltip. */
const PveId = ({ ct, id }: { ct: boolean; id: number }) => id ? (
  <span title={t(ct ? "CTID" : "VMID")} className="shrink-0 rounded-md border border-line bg-raised px-1.5 font-mono text-xs font-normal leading-5 text-fg2 tabular-nums">
    <span className="sr-only">{t(ct ? "CTID" : "VMID")} </span>{id}
  </span>
) : null

/** A container watched by its Proxmox host, with no agent of its own to send commands to. */
export const noAgent = (h: any) => h.kind === "lxc" && !h.agent_version

export const HOST_TYPES: Record<string, { label: string; icon: Icon }> = {
  vm: { label: "VM", icon: ComputerDesktopIcon },
  ct: { label: "LXC container", icon: CubeIcon },
  oci: { label: "OCI container", icon: CubeTransparentIcon },
  physical: { label: "Physical server", icon: ServerIcon },
  proxmox: { label: "Physical server (Proxmox)", icon: ProxmoxIcon },
  vps: { label: "VPS", icon: CloudIcon },
}

export function HostIcon({ type }: { type: string }) {
  const { icon: I = ServerIcon, label = type } = HOST_TYPES[type] ?? {}
  return <span title={t(label)} role="img" aria-label={t(label)} className="inline-flex shrink-0 text-fg2"><I className="size-5" aria-hidden /></span>
}

const UPDATE_POLL_MS = 5000

export interface TreeRow { host?: any; guest?: any; parent?: any; depth: number; hasChildren: boolean; key: string }

/** Flatten hosts into display order, nesting children and agent-less Proxmox guests. */
export function buildTree(hosts: any[], guestsOf: (h: any) => any[], collapsed: Set<string>): TreeRow[] {
  const ids = new Set(hosts.map((h) => h.id))
  const kids = (id: string) => sortHosts(hosts.filter((h) => h.parent === id), hosts)
  const out: TreeRow[] = []
  const walk = (h: any, depth: number) => {
    const children = kids(h.id)
    // Across the whole fleet: a guest with its own agent can sit at the top level.
    const guests = [...guestsOf(h)].sort((a, b) => a.vmid - b.vmid).filter((g) => !children.some((c) => c.vmid === g.vmid || c.guest_vmid === g.vmid) && !hosts.some((c) => c.name === g.name || c.hostname === g.name))
    out.push({ host: h, depth, hasChildren: children.length + guests.length > 0, key: h.id })
    if (collapsed.has(h.id)) return
    children.forEach((c) => walk(c, depth + 1))
    guests.forEach((g) => out.push({ guest: g, parent: h, depth: depth + 1, hasChildren: false, key: `${h.id}-${g.vmid}` }))
  }
  sortHosts(hosts.filter((h) => !h.parent || !ids.has(h.parent)), hosts).forEach((h) => walk(h, 0))
  return out
}

export function consoleUrl(pve: string, h: any, guest?: any) {
  if (!pve) return ""
  // Opened by Nyx, which signs in with the credentials of the settings and sends you on to Proxmox.
  const base = "/api/proxmox/console?"
  if (guest) return `${base}console=${guest.kind === "lxc" ? "lxc" : "kvm"}&vmid=${guest.vmid}&vmname=${encodeURIComponent(guest.name)}&node=${encodeURIComponent(guest.node)}`
  if (h.vmid) return `${base}console=lxc&vmid=${h.vmid}&node=${encodeURIComponent(h.pve_node)}`
  return h.kind === "proxmox" ? `${base}console=shell&node=${encodeURIComponent(h.hostname)}` : ""
}

/** Hosts of the latest updates, without those already dismissed on this device. */
/** How long a finished update stays on screen before it steps aside. */
const RESULTS_MS = 8000

export function updateRun(hosts: any[], seen: number) {
  const run = hosts.filter((h) => h.update && h.update.started > seen)
  const done = run.filter((h) => h.update.done).length
  const pct = run.length ? Math.round(run.reduce((n, h) => n + h.update.pct, 0) / run.length) : 0
  return { run, done, pct, last: Math.max(seen, ...run.map((h) => h.update.started)) }
}

/** The bar must move even with auto-refresh slowed down or off. */
export function useUpdatePolling(running: boolean, reload: () => void) {
  useEffect(() => {
    if (!running) return
    const id = setInterval(reload, UPDATE_POLL_MS)
    return () => clearInterval(id)
  }, [running, reload])
}

function RunRow({ host: h }: { host: any }) {
  const u = h.update
  return (
    <li className="flex flex-col gap-1 py-2">
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] items-center gap-3">
        <Link to={`/hosts/${h.id}`} className="truncate font-medium hover:text-accent">{h.name}</Link>
        {u.done ? <span /> : <Progress thin pct={u.pct} label={t("Update of {name}", { name: h.name })} />}
        {u.done ? <Status cell level={u.error ? "crit" : "ok"} label={u.error ? "Failed" : "Updated"} /> : <span className="text-fg2">{u.pct} %</span>}
      </div>
      {u.error ? <p className="max-h-24 overflow-auto font-mono text-[13px] whitespace-pre-wrap text-crit">{u.error}</p> : !u.done && <p className="truncate text-[13px] text-fg3">{u.step ?? t("Waiting for the agent")}</p>}
    </li>
  )
}

/** Outside the board: it only exists while there is something to follow or to do. */
export function FleetUpdates({ hosts }: { hosts: any[] }) {
  const [seen, setSeen] = useStored("nyx.updates-seen", 0)
  const { run, done, pct, last } = updateRun(hosts, seen)
  const restart = hosts.filter((h) => h.reboot_required)
  const [restartOpen, setRestartOpen] = useStored("nyx.restart-open", true)
  const finished = run.length > 0 && done === run.length
  const failed = run.filter((h) => h.update.error).length
  // A finished run steps aside by itself: failures stay on each host's row, where they can be acted on.
  useEffect(() => {
    if (!finished) return
    const id = setTimeout(() => setSeen(last), RESULTS_MS)
    return () => clearTimeout(id)
  }, [finished, last, setSeen])
  if (!run.length && !restart.length) return null
  return (
    <div className="mb-4 flex flex-col gap-3">
      {run.length > 0 && (
        <details className="group rounded-panel border border-line bg-surface">
          <summary className="flex min-h-12 cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2 text-[14px] hover:bg-raised/40 [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon className="size-4 shrink-0 text-fg3 transition group-open:rotate-90" aria-hidden />
            {finished ? <Status level={failed ? "crit" : "ok"} label={failed ? "Failed" : "Updated"} /> : <ArrowPathIcon className="size-4 shrink-0 animate-spin text-accent" aria-hidden />}
            <span className="font-medium">{t(finished ? "Update finished" : "Update in progress")}</span>
            <span className="text-fg2">{t("{done} of {n} hosts finished", { done, n: run.length })}</span>
            {!finished && <span className="ml-auto flex w-48 items-center gap-2 max-sm:w-full"><Progress thin pct={pct} label={t("Progress of the update")} /><span className="tabular-nums text-fg2">{pct} %</span></span>}
          </summary>
          <ul className="divide-y divide-line border-t border-line px-5">{run.map((h) => <RunRow key={h.id} host={h} />)}</ul>
        </details>
      )}
      {restart.length > 0 && (
        <details open={restartOpen} onToggle={(e) => setRestartOpen(e.currentTarget.open)} className="group rounded-panel border border-line bg-surface">
          <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-5 text-[14px] font-medium hover:bg-raised/40 [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon className="size-4 shrink-0 text-fg3 transition group-open:rotate-90" aria-hidden />
            <span className="mr-auto">{t("{n} to restart", { n: restart.length })}</span>
            {(["crit", "warn"] as const).map((l) => { const n = restart.filter((h) => urgencyOf(h).level === l).length; return n > 0 && <Status key={l} level={l} label={String(n)} /> })}
          </summary>
          <ul className="divide-y divide-line border-t border-line">
            {sortHosts(restart, hosts).map((h) => {
              const u = urgencyOf(h)
              return (
                <li key={h.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2.5">
                  <ArrowPathIcon className={`size-4 shrink-0 ${levelText[u.level]}`} aria-hidden />
                  <Link to={`/hosts/${h.id}`} className="min-w-0 flex-1 truncate font-medium hover:text-accent">{h.name}</Link>
                  {h.restart?.for?.length > 0 && <span className="truncate font-mono text-xs text-fg3 max-sm:hidden" title={h.restart.for.join(", ")}>{h.restart.for.slice(0, 3).join(", ")}{h.restart.for.length > 3 ? ` +${h.restart.for.length - 3}` : ""}</span>}
                  {h.os && <span className="truncate text-xs text-fg3 max-md:hidden">{osName(h.os)}</span>}
                  <span title={t(u.hint)}><Status level={u.level} label={u.label} /></span>
                  {h.restart?.cves?.length > 0 && <span className="w-full pl-7 text-xs text-fg3">{t("Puts to work the fixes of {cves}", { cves: h.restart.cves.slice(0, 4).join(", ") + (h.restart.cves.length > 4 ? "…" : "") })}</span>}
                </li>
              )
            })}
          </ul>
        </details>
      )}
    </div>
  )
}

const INSTALL_TABS = [{ id: "linux", label: "Linux" }, { id: "ansible", label: "Ansible" }, { id: "windows", label: "Windows (beta)" }]

/** The install command of a host, for the address the host can reach the monitor at. */
function InstallCommand({ id }: { id: string }) {
  const { data: status } = useApi("/api/auth/status", { poll: false })
  const [typed, setTyped] = useStored("nyx.agent-url", "")
  const [url, setUrl] = useState(typed)
  const [tab, setTab] = useState("linux")
  useEffect(() => { const t = setTimeout(() => setUrl(typed), 300); return () => clearTimeout(t) }, [typed])
  // Without NYX_PUBLIC_URL the server only knows localhost, which a remote host cannot reach.
  const fallback = status?.public_url?.includes("://localhost") ? location.origin : status?.public_url
  const address = url.trim() || fallback
  const { data, error } = useApi(address ? `/api/hosts/${id}/install?url=${encodeURIComponent(address)}` : null, { poll: false })
  return (
    <div className="flex flex-col gap-4">
      <Input label="Monitor URL" value={typed} placeholder={fallback} className="font-mono" onChange={(e) => setTyped(e.target.value)} hint="The address this host reaches the monitor at. Remembered on this device." />
      <div><Tabs tabs={INSTALL_TABS} value={tab} onChange={setTab} /></div>
      {error ? <ErrorNote>{error}</ErrorNote> : data && <>
        {tab === "linux" && <>
          <p className="text-fg2">{t("Run this as root on the host.")}</p>
          <Copy text={data.curl} />
        </>}
        {tab === "ansible" && <>
          <p className="text-fg2">{t("Or use these variables with the Ansible role.")}</p>
          <Copy text={Object.entries(data.ansible).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n")} />
        </>}
        {tab === "windows" && <>
          <p className="text-fg2">{t("In the Nyx tray agent, choose Edit configuration and paste these lines.")}</p>
          <Copy text={`NYX_URL=${data.ansible?.nyx_agent_url ?? ""}\nNYX_TOKEN=${data.token}\nNYX_KEY=${data.key}\nNYX_KIND=${data.kind}`} />
        </>}
      </>}
    </div>
  )
}

/**
 * Adding a host: a name, its type and what it runs on, then the command. The type defaults to
 * automatic: the agent sees whether it runs in a VM, a container, on bare metal or on Proxmox.
 */
export function AddHostPage() {
  const hosts = useApi<any[]>("/api/hosts", { poll: false })
  const [f, setF] = useState({ name: "", kind: "", parent: "", ct_autoinstall: false })
  const [res, setRes] = useState<any>()
  const [error, setError] = useState("")
  // Watches for the agent's first report, so the page says when the install worked.
  const live = useApi(res ? `/api/hosts/${res.id}` : null, { every: 3000 })
  const online = !!live.data?.installed
  const servers = (hosts.data ?? []).filter((h) => h.kind === "physical" || h.kind === "proxmox")
  // Only a VM or a container runs on something; automatic may turn out to be either.
  const nested = ["", "vm", "lxc"].includes(f.kind)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError("")
    // Automatic is sent as a VM: the agent corrects it to what the machine is, Proxmox included.
    const body = { ...f, kind: f.kind || "vm", parent: nested ? f.parent : "", ct_autoinstall: f.kind === "proxmox" && f.ct_autoinstall }
    try { setRes(await api("/api/hosts", { body })) } catch (err) { setError((err as Error).message) }
  }
  return (
    <>
      <PageHeader title={t("Add host")} crumbs={[{ label: "Hosts", to: "/hosts" }, { label: "Add host" }]} />
      <form onSubmit={submit} className="max-w-3xl rounded-panel border border-line bg-surface">
        <div className="flex flex-col gap-4 px-5 py-5">
          {!res ? <>
            <Input label="Name" required autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
            <Select label="Type" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} options={[{ value: "", label: "Automatic (detected by the agent)" }, ...KINDS]} hint={f.kind ? (f.kind === "physical" || f.kind === "proxmox" ? "SMART monitoring is included; smartmontools is installed if missing." : undefined) : "VM, container, physical server or Proxmox: the agent tells. A VPS has to be picked."} />
            {f.kind === "proxmox" && <Check label={WATCH_CTS} hint={WATCH_CTS_HINT} checked={f.ct_autoinstall} onChange={(e) => setF({ ...f, ct_autoinstall: e.target.checked })} />}
            {nested && servers.length > 0 && <Select label="Runs on" value={f.parent} onChange={(e) => setF({ ...f, parent: e.target.value })} options={[{ value: "", label: "Nothing (top level)" }, ...servers.map((h) => ({ value: h.id, label: `${h.name} (${h.kind === "proxmox" ? "Proxmox" : t("Physical")})` }))]} />}
          </> : <>
            <p className="text-[13px] text-fg2">{t("Run this command on {name}:", { name: f.name })}</p>
            <InstallCommand id={res.id} />
            <p role="status" className={`flex items-center gap-2 text-[13px] ${online ? "text-ok" : "text-fg3"}`}>
              {online ? t("{name} is online.", { name: f.name }) : <><ArrowPathIcon className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />{t("Waiting for the agent's first report…")}</>}
            </p>
          </>}
          <ErrorNote>{error}</ErrorNote>
        </div>
        <footer className="flex flex-wrap items-center gap-3 border-t border-line px-5 py-3">
          {res ? <>
            <Button variant={online ? "primary" : "secondary"} onClick={() => navigate(`/hosts/${res.id}`)}>{t("Open {name}", { name: f.name })}</Button>
            <Button onClick={() => { setRes(undefined); setF({ ...f, name: "" }) }}><PlusIcon className="size-5" aria-hidden />{t("Add another")}</Button>
          </> : <>
            <Button variant="primary" type="submit">{t("Get the install command")}</Button>
            <Button onClick={() => navigate("/hosts")}>{t("Cancel")}</Button>
          </>}
        </footer>
      </form>
    </>
  )
}

const STATES = [{ value: "", label: "All" }, { value: "ok", label: "Healthy" }, { value: "problem", label: "Warning or critical" }, { value: "off", label: "Offline" }]

/** Search, type, state and tag together. A guest without an agent only shows on the unfiltered tree. */
export function filterHosts(hosts: any[], q: string, type: string, state: string, tag = "") {
  const n = q.trim().toLowerCase()
  return hosts.filter((h) =>
    (!n || [h.name, h.hostname, h.ip, h.os, ...splitTags(h.tags)].some((v) => String(v ?? "").toLowerCase().includes(n))) &&
    hasTag(h, tag) &&
    (!type || hostType(h, hosts) === type) &&
    (!state || (state === "problem" ? h.status === "warn" || h.status === "crit" : h.status === state)))
}

/** "Linux (Debian GNU/Linux 13)" reads as "Debian GNU/Linux 13". */
/** Parts of a line, between dots; empty ones are skipped. */
const dots = (parts: React.ReactNode[]) => parts.filter(Boolean).map((p, i) => <Fragment key={i}>{i > 0 && " · "}{p}</Fragment>)
/** An OS name after its logo, inside a line of text. */
const OsText = ({ os, name }: { os?: string; name: string }) => <><DistroIcon os={os} className="mr-1 size-3.5 align-[-2px]" />{name}</>

/**
 * The name shown in Nyx, renamed in place: Enter or leaving the field saves, Escape
 * cancels. The machine's hostname does not change.
 */
export function HostName({ h, onSaved, link = true, badge, className = "" }: { h: any; onSaved: () => void; link?: boolean; badge?: React.ReactNode; className?: string }) {
  const [editing, setEditing] = useState(false)
  const done = useRef(false)
  const save = async (value: string) => {
    if (done.current) return
    done.current = true
    setEditing(false)
    const name = value.trim()
    if (!name || name === h.name) return
    try { await api(`/api/hosts/${h.id}`, { method: "PATCH", body: { name } }); onSaved() } catch (e) { tell((e as Error).message) }
  }
  if (editing) return (
    <input autoFocus defaultValue={h.name} aria-label={t("Name")} onFocus={(e) => e.currentTarget.select()} onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => { if (e.key === "Enter") save(e.currentTarget.value); if (e.key === "Escape") { done.current = true; setEditing(false) } }}
      onBlur={(e) => save(e.currentTarget.value)} className={`h-7 w-full min-w-0 rounded-md border border-accent bg-bg px-2 text-fg ${className}`} />
  )
  return (
    <span className={`group/name flex min-w-0 items-center gap-1 ${className}`}>
      {link ? <Link to={`/hosts/${h.id}`} className="truncate hover:text-accent">{h.name}</Link> : <span className="truncate">{h.name}</span>}
      {badge}
      <button type="button" aria-label={t("Rename")} title={t("Rename")} onClick={() => { done.current = false; setEditing(true) }}
        className="flex size-6 shrink-0 items-center justify-center rounded-md text-fg3 opacity-0 group-hover/name:opacity-100 group-hover/row:opacity-100 hover:bg-raised hover:text-fg focus-visible:opacity-100 pointer-coarse:opacity-100">
        <PencilIcon className="size-3.5" aria-hidden />
      </button>
    </span>
  )
}

/** Reachable or not: alerts have their own chip, so a red dot is never read as "down". */
const linkLevel = (h: any): Level => (h.status === "off" ? "off" : "ok")

/** The type's icon on a tile, its corner dot coloured by the state. */
function Avatar({ type, level, blink }: { type: string; level: Level; blink?: boolean }) {
  const { icon: I = ServerIcon, label = type } = HOST_TYPES[type] ?? {}
  return (
    <span title={t(label)} className="relative flex size-8 shrink-0 items-center justify-center rounded-lg bg-raised text-fg2">
      <I className="size-[18px]" aria-hidden />
      <span className={`absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-surface ${levelBg[level]} ${blinkOf(level, blink)}`} aria-hidden />
    </span>
  )
}

/** A thin bar and its figure, coloured past the thresholds. */
function Bar({ pct, warn, crit, className = "" }: { pct?: number | null; warn?: number; crit?: number; className?: string }) {
  const l = pct == null ? "ok" : levelOf(pct, warn, crit)
  return (
    <span className={`items-center gap-2 ${className}`}>
      {pct == null ? <span className="text-fg3">—</span> : <>
        <span className="flex-1"><Meter pct={pct} warn={warn} crit={crit} /></span>
        <span className={`w-10 text-right text-xs tabular-nums ${l === "ok" ? "text-fg2" : levelText[l]}`}>{pct < 10 ? pct.toFixed(1) : pct.toFixed(0)} %</span>
      </>}
    </span>
  )
}

/** A small tinted mark with an icon and a count. Its title says what it counts. */
function Chip({ level, icon: I, label, to, blink, children }: { level: Level; icon: Icon; label: string; to?: string; blink?: boolean; children?: React.ReactNode }) {
  const look = `inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs font-medium ${levelSoft[level]} ${levelText[level]}`
  const body = <><I className={`size-3.5 ${blinkOf(level, blink)}`} aria-hidden />{children}<span className="sr-only">{label}</span></>
  return to ? <Link to={to} title={label} className={`${look} hover:brightness-125`}>{body}</Link> : <span title={label} className={look}>{body}</span>
}

/** Name, what needs a look right beside it so it catches the eye, then address, CPU, memory, disk and temperature. Columns drop as the list narrows instead of spilling out. */
const COLS = "grid items-center gap-x-3 grid-cols-[minmax(0,1fr)_auto] @2xl:grid-cols-[minmax(0,1fr)_7.5rem_6rem_6rem] @4xl:grid-cols-[minmax(0,1fr)_7.5rem_6rem_6rem_6rem_3rem] @5xl:grid-cols-[minmax(0,1fr)_7.5rem_7rem_6rem_6rem_6rem_3rem]"
const AT = { address: "hidden @5xl:block", cpu: "hidden @2xl:flex", mem: "hidden @2xl:flex", disk: "hidden @4xl:flex", temp: "hidden @4xl:block" }

function Flags({ h }: { h: any }) {
  const level = hostLevel(h.status)
  return (
    <span className="flex flex-wrap items-center justify-end gap-1.5 @2xl:justify-start">
      {!h.installed ? <span className="text-xs text-fg3">{t(h.kind === "lxc" ? "Stopped" : "Waiting for install")}</span>
        : h.status === "off" ? <span className="text-xs font-medium text-off">{t("Offline")}</span>
        : (level === "warn" || level === "crit") && <Chip level={level} blink={hostTrouble(h)} icon={ExclamationTriangleIcon} label={h.issues?.map((i: any) => tn(i.message)).join("\n") || t(level === "crit" ? "Critical" : "Warning")}>{h.issues?.length || ""}</Chip>}
      {h.services_failed > 0 && <Chip level="crit" icon={XCircleIcon} to={`/services?host=${h.id}`} label={t("{n} failed", { n: h.services_failed })}>{h.services_failed}</Chip>}
      {h.updates > 0 && <Chip level={h.security ? "crit" : "info"} icon={ArrowUpIcon} to="/updates" label={h.security ? t("{n} security fixes", { n: h.security }) : t("Pending updates")}>{h.updates}</Chip>}
      {h.reboot_required && <Chip level="warn" icon={ArrowPathIcon} label={t("Restart needed")} />}
      {h.muted && <BellSlashIcon className="size-4 text-fg3" aria-label={t("Excluded from alerts")} />}
      {h.mcp_hidden && <EyeSlashIcon className="size-4 text-fg3" aria-label={t("Hidden from the MCP server")} />}
    </span>
  )
}

/** The line from a parent down to its guests: └ for the last one, ├ above it. */
const Guide = ({ depth, last }: { depth: number; last: boolean }) => {
  const x = 64 + (depth - 1) * 64
  return <>
    <span aria-hidden className={`absolute top-0 w-px bg-line2/60 ${last ? "h-1/2" : "bottom-0"}`} style={{ left: x }} />
    <span aria-hidden className="absolute top-1/2 h-px w-3 bg-line2/60" style={{ left: x }} />
  </>
}

const goTo = (e: React.MouseEvent, to: string) => { if (!(e.target as HTMLElement).closest("a, button, input")) navigate(to) }

function HostRow({ r, last, all, th, open, onToggle, onSaved }: { r: TreeRow; last: boolean; all: any[]; th: any; open: boolean; onToggle: () => void; onSaved: () => void }) {
  const h = r.host
  const type = hostType(h, all)
  const on = h.status !== "off"
  return (
    <li className={`group/row relative ${COLS} min-h-14 cursor-pointer px-5 py-2 hover:bg-raised/50 ${r.depth === 0 && r.hasChildren ? "bg-raised/30" : ""}`} onClick={(e) => goTo(e, `/hosts/${h.id}`)}>
      {r.depth > 0 && <Guide depth={r.depth} last={last} />}
      <div className="flex min-w-0 items-center gap-3" style={{ paddingLeft: r.depth * 64 }}>
        {r.hasChildren && <button type="button" aria-label={t("Toggle children")} aria-expanded={open} className="flex size-5 shrink-0 items-center justify-center text-fg3 hover:text-fg" onClick={onToggle}><ChevronRightIcon className={`size-4 ${open ? "rotate-90" : ""}`} aria-hidden /></button>}
        <Avatar type={type} level={linkLevel(h)} blink={h.status === "off" && hostTrouble(h)} />
        <div className="min-w-0 flex-1">
          <HostName h={h} onSaved={onSaved} badge={<PveId ct={type !== "vm"} id={pveIdOf(h, all.find((p) => p.id === h.parent))} />} className={`font-medium ${r.depth === 0 && r.hasChildren ? "text-[15px]" : ""}`} />
          <p className="truncate text-xs text-fg3">{dots([t(HOST_TYPES[type]?.label ?? h.kind), h.os && <OsText os={h.os} name={osName(h.os)} />, h.hostname && h.hostname !== h.name && h.hostname])}</p>
        </div>
      </div>
      <Flags h={h} />
      <span className={`${AT.address} truncate font-mono text-[13px] text-fg2`}>{h.ip || "—"}</span>
      <Bar className={AT.cpu} pct={on ? h.cpu : null} warn={th.warn} crit={th.crit} />
      <Bar className={AT.mem} pct={on ? h.mem : null} warn={th.warn} crit={th.crit} />
      <Bar className={AT.disk} pct={on ? h.disk : null} warn={th.disk_warn ?? th.warn} crit={th.disk_crit ?? th.crit} />
      <span className={`${AT.temp} text-right text-xs tabular-nums ${h.temp >= (th.temp_crit ?? 90) ? "text-crit" : h.temp >= (th.temp_warn ?? 80) ? "text-warn" : "text-fg2"}`}>{on && h.temp != null ? fmt.temp(h.temp) : "—"}</span>
    </li>
  )
}

/** A Proxmox guest without an agent: what Proxmox knows of it, and its console. */
function GuestRow({ r, last, pve }: { r: TreeRow; last: boolean; pve?: string }) {
  const g = r.guest
  const running = g.status === "running" && g.mem_total > 0
  const pct = (used: number, total: number) => (running && total ? (used / total) * 100 : null)
  return (
    <li className={`group/row relative ${COLS} min-h-14 px-5 py-2`}>
      <Guide depth={r.depth} last={last} />
      <div className="flex min-w-0 items-center gap-3" style={{ paddingLeft: r.depth * 64 }}>
        <Avatar type={g.kind === "lxc" ? "ct" : "vm"} level={g.status === "running" ? "info" : "off"} />
        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 items-center gap-1.5 text-fg2"><span className="truncate">{g.name}</span><PveId ct={g.kind === "lxc"} id={g.vmid} /></p>
          <p className="truncate text-xs text-fg3">{dots([t(g.kind === "lxc" ? "LXC container" : "VM"), distroName(g.os) && <OsText os={g.os} name={distroName(g.os)} />, t("no agent"), g.status !== "running" && t("Stopped")])}</p>
        </div>
      </div>
      <span className="flex justify-end @2xl:justify-start">{pve && <a className="text-xs font-medium text-accent hover:text-accent-hover" target="_blank" rel="noreferrer" href={consoleUrl(pve, r.parent, g)}>{t("Console")}</a>}</span>
      <span className={`${AT.address} truncate font-mono text-[13px] text-fg3`}>{g.ip || "—"}</span>
      <Bar className={AT.cpu} pct={running ? g.cpu_pct : null} />
      <Bar className={AT.mem} pct={pct(g.mem_used, g.mem_total)} />
      <Bar className={AT.disk} pct={pct(g.disk_used, g.disk_total)} />
      <span className={`${AT.temp} text-right text-fg3`}>—</span>
    </li>
  )
}

/** One block per host that runs others, the host on top; hosts that run nothing share the last block. */
export function fleetGroups(rows: TreeRow[]) {
  const groups: { lead?: TreeRow; rows: TreeRow[] }[] = []
  const alone: TreeRow[] = []
  for (const r of rows) {
    if (r.depth === 0 && !r.hasChildren) alone.push(r)
    else if (r.depth === 0) groups.push({ lead: r, rows: [r] })
    else groups[groups.length - 1]?.rows.push(r)
  }
  if (alone.length) groups.push({ rows: alone })
  return groups
}

function FleetList({ rows, all, th, collapsed, onToggle, onSaved, pve }: { rows: TreeRow[]; all: any[]; th: any; collapsed: Set<string>; onToggle: (id: string) => void; onSaved: () => void; pve?: string }) {
  const head = (label: string, at = "", right = false) => <span className={`${at} ${right ? "text-right" : ""}`}>{t(label)}</span>
  return (
    <div className="@container flex flex-col gap-3">
      <div className={`${COLS} sticky top-14 z-[5] -mb-1 bg-bg/90 px-[17px] py-1.5 text-xs text-fg3 backdrop-blur max-sm:top-[calc(56px+env(safe-area-inset-top))]`} aria-hidden>
        {head("Host")}<span className="text-right @2xl:text-left">{t("State")}</span>{head("Address", AT.address)}{head("CPU", AT.cpu)}{head("Memory", AT.mem)}{head("Disk", AT.disk)}{head("Temp.", AT.temp, true)}
      </div>
      {fleetGroups(rows).map((g) => (
        <section key={g.lead?.key ?? "alone"} aria-label={g.lead ? g.lead.host.name : t("Standalone hosts")} className="overflow-hidden rounded-panel border border-line bg-surface">
          {!g.lead && <h3 className="border-b border-line px-5 py-2 text-xs font-medium text-fg3">{t("Standalone hosts")} · {g.rows.length}</h3>}
          <ul className="divide-y divide-line">
            {g.rows.map((r, i) => {
              const last = !g.rows[i + 1] || g.rows[i + 1].depth < r.depth
              return r.host
                ? <HostRow key={r.key} r={r} last={last} all={all} th={th} open={!collapsed.has(r.host.id)} onToggle={() => onToggle(r.host.id)} onSaved={onSaved} />
                : <GuestRow key={r.key} r={r} last={last} pve={pve} />
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}

/** One host as a card: state, the three gauges that matter, then traffic, heat and uptime. */
function HostCard({ h, all, th, onTag }: { h: any; all: any[]; th: any; onTag: (tag: string) => void }) {
  const off = h.status === "off"
  const gauge = (label: string, pct: number | null | undefined, warn = th.warn, crit = th.crit) => (
    <div className="grid grid-cols-[4.5rem_1fr_3rem] items-center gap-2 text-[13px]">
      <span className="text-fg2">{t(label)}</span>
      {off || pct == null ? <span className="text-fg3">—</span> : <Meter pct={pct} warn={warn} crit={crit} />}
      <span className="text-right tabular-nums text-fg2">{off ? "" : fmt.pct(pct)}</span>
    </div>
  )
  return (
    <li className="flex cursor-pointer flex-col gap-3 rounded-box border border-line bg-surface p-3 hover:border-accent" onClick={(e) => { if (!(e.target as HTMLElement).closest("a, button")) navigate(`/hosts/${h.id}`) }}>
      <div className="flex items-center gap-2">
        <span className={`size-2.5 shrink-0 rounded-full ${levelBg[hostLevel(h.status)]} ${blinkOf(hostLevel(h.status), hostTrouble(h))}`} aria-hidden />
        <HostIcon type={hostType(h, all)} />
        <Link to={`/hosts/${h.id}`} className="min-w-0 flex-1 truncate font-medium hover:text-accent">{h.name}</Link>
        <DistroIcon os={h.os} className="size-4 text-fg3" />
        {h.services_failed > 0 && <Status cell level="crit" label={t("{n} failed", { n: h.services_failed })} />}
        {h.updates > 0 && <span title={t("Pending updates")} className={`text-xs ${h.security ? "text-crit" : "text-fg2"}`}>↑{h.updates}</span>}
      </div>
      <div className="flex flex-col gap-1.5">
        {gauge("CPU", h.cpu)}
        {gauge("Memory", h.mem)}
        {gauge("Disk", h.disk, th.disk_warn ?? th.warn, th.disk_crit ?? th.crit)}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-fg2">
        {!off && <span title={t("Network")}>↓ {fmt.bps(h.rx)} · ↑ {fmt.bps(h.tx)}</span>}
        {h.temp != null && <span className={h.temp >= (th.temp_crit ?? 90) ? "text-crit" : h.temp >= (th.temp_warn ?? 80) ? "text-warn" : ""}>{fmt.temp(h.temp)}</span>}
        <span>{off ? t("Offline") : t("Up {time}", { time: fmt.uptime(h.uptime_s) })}</span>
      </div>
      {splitTags(h.tags).length > 0 && <TagList tags={h.tags} onPick={onTag} />}
    </li>
  )
}

const RANK: Level[] = ["crit", "warn", "off", "ok"]
/** One chip per tag with its hosts and their worst state: which group needs a look, at a glance. */
function TagHealth({ hosts, tags, value, onPick }: { hosts: any[]; tags: string[]; value: string; onPick: (tag: string) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2 pt-3">
      <span className="mr-1 text-[13px] text-fg2">{t("By tag")}</span>
      {tags.map((tag) => {
        const of = hosts.filter((h) => hasTag(h, tag))
        const worst = RANK.find((l) => of.some((h) => hostLevel(h.status) === l)) ?? "ok"
        return (
          <button key={tag} type="button" aria-pressed={value === tag} onClick={() => onPick(value === tag ? "" : tag)}
            className={`inline-flex h-8 items-center gap-2 rounded-full border px-2.5 text-[13px] max-sm:h-10 ${value === tag ? "border-accent bg-accent-soft" : "border-line2 hover:border-accent"}`}>
            <Tag tag={tag} /><span className="text-fg2">{of.length}</span><Status cell level={worst} label="" />
          </button>
        )
      })}
    </div>
  )
}

export function Hosts() {
  const hosts = useApi<any[]>("/api/hosts")
  const proxmox = useApi("/api/settings/proxmox", { poll: false })
  const th = useApi("/api/settings/thresholds", { poll: false }).data ?? {}
  const [collapsed, setCollapsed] = useState(new Set<string>())
  const [updateError, setUpdateError] = useState("")
  const [bulkDns, setBulkDns] = useState(false)
  const [q, setQ] = useState("")
  const [type, setType] = useState("")
  const [state, setState] = useState("")
  // `?tag=` comes from a tag clicked elsewhere, such as the overview.
  const [tag, setTag] = useState(() => new URLSearchParams(location.search).get("tag") ?? "")
  const [view, setView] = useStored("nyx.hosts.view", "list")
  const list = hosts.data ?? []
  const filtered = !!(q.trim() || type || state || tag)
  const updating = list.some((h) => h.update && !h.update.done)
  useUpdatePolling(updating, hosts.reload)
  const rows = buildTree(filterHosts(list, q, type, state, tag), (h) => (filtered ? [] : h.guests ?? []), collapsed)
  const toggle = (id: string) => { const s = new Set(collapsed); s.has(id) ? s.delete(id) : s.add(id); setCollapsed(s) }
  const online = list.filter((h) => h.status !== "off").length
  const problems = list.filter((h) => h.status === "warn" || h.status === "crit").length
  const updatable = list.filter((h) => h.status !== "off" && h.agent_version).length
  const updates = list.reduce((n, h) => n + (h.updates || 0), 0)
  const security = list.reduce((n, h) => n + (h.security || 0), 0)
  const restart = list.filter((h) => h.reboot_required).length
  const guests = list.reduce((n, h) => n + buildTree([h], (x) => x.guests ?? [], new Set()).filter((r) => r.guest).length, 0)
  const types = [...new Set(list.map((h) => hostType(h, list)))]
  const tags = allTags(list)
  const updateAll = async () => {
    if (!await ask(t("Upgrade the packages of {updatable} online hosts and bring their agents up to date? Services can restart while packages are replaced. Hosts are not rebooted.", { updatable }), { action: "Update all" })) return
    setUpdateError("")
    try { await api("/api/hosts/update-all", { method: "POST" }); hosts.reload() } catch (e) { setUpdateError((e as Error).message) }
  }
  const kpi = (label: string, value: React.ReactNode, level?: Level, sub?: string) => <div className="px-5 py-3"><Stat label={label} value={value} level={level} sub={sub} /></div>
  const panels = [
    { id: "summary", title: "Summary", render: (edit: any) => (
      <section aria-label={t("Summary")} className={`rounded-panel border bg-surface ${edit ? "border-dashed border-line2" : "border-line"}`}>
        {edit && <div className="flex justify-end border-b border-line px-2">{edit}</div>}
        <div className="grid grid-cols-4 divide-x divide-line max-md:grid-cols-2 max-md:[&>*:nth-child(3)]:border-l-0">
          {kpi("Online", `${online} / ${list.length}`, online === list.length ? "ok" : "warn")}
          {kpi("Need attention", problems, problems ? "warn" : "ok")}
          {kpi("Pending updates", updates, security ? "warn" : updates ? "info" : "ok", restart ? t("{n} to restart", { n: restart }) : undefined)}
          {kpi("Agent-less guests", guests)}
        </div>
        {tags.length > 0 && <div className="border-t border-line px-5 pb-3"><TagHealth hosts={list} tags={tags} value={tag} onPick={setTag} /></div>}
      </section>
    ) },
    { id: "fleet", title: "Fleet", render: (edit: any) => (
      <section aria-label={t("Fleet")} className={`flex flex-col gap-3 ${edit ? "rounded-panel border border-dashed border-line2 p-2" : ""}`}>
        {edit && <div className="flex justify-end">{edit}</div>}
        {list.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-72 max-sm:w-full">
              <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-2 size-5 text-fg3" aria-hidden />
              <input type="search" aria-label={t("Search")} placeholder={t("Name, address or OS")} value={q} onChange={(e) => setQ(e.target.value)} className="h-9 max-sm:h-11 w-full rounded-control border border-line2 bg-surface pl-10 pr-3 placeholder:text-fg3 hover:border-fg3" />
            </div>
            <Variable label="Type" value={type} onChange={setType} options={[{ value: "", label: "All" }, ...types.map((t) => ({ value: t, label: HOST_TYPES[t]?.label ?? t }))]} />
            <Variable label="State" value={state} onChange={setState} options={STATES} />
            {tags.length > 0 && <Variable label="Tag" value={tag} onChange={setTag} options={tagOptions(tags)} />}
            {filtered && <span className="text-[13px] text-fg3">{t("{n} of {total}", { n: rows.filter((r) => r.host).length, total: list.length })}</span>}
            <div className="ml-auto max-sm:ml-0"><Tabs tabs={[{ id: "list", label: "List" }, { id: "cards", label: "Cards" }]} value={view === "cards" ? "cards" : "list"} onChange={setView} /></div>
          </div>
        )}
        {!hosts.data ? <Skeleton lines={8} /> : list.length === 0 ? <Empty>{t("No hosts yet. Add one to get an install command.")}</Empty> : rows.length === 0 ? <Empty>{t("No host matches.")}</Empty> : view === "cards" ? (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(17rem,1fr))] gap-3">
            {rows.filter((r) => r.host).map((r) => <HostCard key={r.key} h={r.host} all={list} th={th} onTag={setTag} />)}
          </ul>
        ) : <FleetList rows={rows} all={list} th={th} collapsed={collapsed} onToggle={toggle} onSaved={hosts.reload} pve={proxmox.data?.url} />}
      </section>
    ) },
  ]
  return (
    <>
      <PageHeader title="Hosts" subtitle={t("{n} hosts", { n: list.length })} onRefresh={hosts.reload} actions={<><CustomizeButton /><Button disabled={!updatable} onClick={() => setBulkDns(true)}><GlobeAltIcon className="size-5" aria-hidden />{t("Change DNS")}</Button><Button disabled={updating || !updatable} onClick={updateAll}><ArrowPathIcon className="size-5" aria-hidden />{t("Update all")}</Button><Button variant="primary" onClick={() => navigate("/hosts/new")}><PlusIcon className="size-5" aria-hidden />{t("Add host")}</Button></>} />
      <ErrorNote>{updateError}</ErrorNote>
      <FleetUpdates hosts={list} />
      {bulkDns && <BulkDns hosts={list.filter((h) => h.status !== "off" && h.agent_version)} onClose={() => { setBulkDns(false); hosts.reload() }} />}
      <Board id="hosts" panels={panels} desktop={{ cols: [["summary", "fleet"]], hidden: [] }} phone={{ cols: [["summary", "fleet"]], hidden: [] }} />
    </>
  )
}

export type DnsRun = { host: string; name: string; id?: string; ok?: boolean; output: string }

/** Where each host of a bulk DNS change stands, from the results the agents sent back. */
export function dnsRunState(runs: DnsRun[], results: any[]): DnsRun[] {
  return runs.map((r) => {
    const res = r.id && r.ok === undefined ? results.find((x) => x.id === r.id) : undefined
    return res ? { ...r, ok: res.ok, output: res.output } : r
  })
}

/** Sends the same DNS servers to many agents at once and shows, live, which ones took them. */
function BulkDns({ hosts, onClose }: { hosts: any[]; onClose: () => void }) {
  const [picked, setPicked] = useState(() => new Set(hosts.map((h) => h.id)))
  const [dns, setDns] = useState("")
  const [later, setLater] = useState(true)
  const [runs, setRuns] = useState<DnsRun[]>([])
  const pending = runs.some((r) => r.id && r.ok === undefined)
  useEffect(() => {
    if (!pending) return
    const id = setInterval(async () => {
      try { const results = await api<any[]>("/api/results"); setRuns((rs) => dnsRunState(rs, results)) } catch { /* next tick */ }
    }, 2000)
    return () => clearInterval(id)
  }, [pending])
  const toggle = (id: string) => { const s = new Set(picked); s.has(id) ? s.delete(id) : s.add(id); setPicked(s) }
  const apply = async (e: React.FormEvent) => {
    e.preventDefault()
    const servers = dns.split(/[\s,]+/).filter(Boolean)
    const chosen = hosts.filter((h) => picked.has(h.id))
    if (later) {
      try { await api("/api/settings/agent_dns", { method: "PUT", body: { servers: servers.join(", ") } }) } catch (err) { setRuns([{ host: "", name: t("Hosts added later"), ok: false, output: (err as Error).message }]); return }
    }
    setRuns(chosen.map((h) => ({ host: h.id, name: h.name, output: t("Sending…") })))
    const sent = await Promise.all(chosen.map(async (h): Promise<DnsRun> => {
      try {
        const { id } = await api<{ id: string }>(`/api/hosts/${h.id}/command`, { method: "POST", body: { action: "set_dns", dns: servers } })
        return { host: h.id, name: h.name, id, output: t("Waiting for the agent…") }
      } catch (err) { return { host: h.id, name: h.name, ok: false, output: (err as Error).message } }
    }))
    setRuns(sent)
  }
  const done = runs.filter((r) => r.ok !== undefined).length
  return (
    <Modal title={t("Change DNS servers")} onClose={onClose} wide>
      <form className="flex flex-col gap-4" onSubmit={apply}>
        <Input label="DNS servers" value={dns} onChange={(e) => setDns(e.target.value)} placeholder={t("The system's resolver")} hint="Used by the agents to reach the monitor, for example 1.1.1.1, 1.0.0.1. Each agent keeps them only if the monitor answers through them. Empty goes back to the system's." />
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-[13px] text-fg2">{t("Hosts")} · {t("{n} of {total}", { n: picked.size, total: hosts.length })}</legend>
          <div className="flex gap-3 text-[13px]">
            <button type="button" className="text-accent" onClick={() => setPicked(new Set(hosts.map((h) => h.id)))}>{t("All")}</button>
            <button type="button" className="text-accent" onClick={() => setPicked(new Set())}>{t("None")}</button>
          </div>
          <div className="grid max-h-56 grid-cols-2 overflow-y-auto max-sm:grid-cols-1">
            {hosts.map((h) => <Check key={h.id} label={<>{h.name}</>} hint={h.dns?.length ? h.dns.join(", ") : "System resolver"} checked={picked.has(h.id)} onChange={() => toggle(h.id)} />)}
          </div>
        </fieldset>
        <Check label="Hosts added later too" hint="Saved as the DNS for new agents, in the settings." checked={later} onChange={(e) => setLater(e.target.checked)} />
        <div><Button variant="primary" type="submit" disabled={!picked.size || pending}>{t("Apply to {n} hosts", { n: picked.size })}</Button></div>
      </form>
      {runs.length > 0 && (
        <div className="mt-4" role="status" aria-live="polite">
          <p className="mb-2 text-[13px] text-fg2">{t("{done} of {n} answered", { done, n: runs.length })}</p>
          <ul className="flex flex-col divide-y divide-line">
            {runs.map((r) => (
              <li key={r.host} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-2">
                <span className="flex min-w-0 flex-col"><span className="truncate">{r.name}</span><span className={`font-mono text-xs ${r.ok === false ? "text-crit" : "text-fg3"}`}>{r.output}</span></span>
                <Status cell level={r.ok === undefined ? "info" : r.ok ? "ok" : "crit"} label={r.ok === undefined ? "Pending" : r.ok ? "Changed" : "Failed"} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </Modal>
  )
}

/** State badge; when not green, a click lists what made it so. */
function IssuesBadge({ level, issues }: { level: Level; issues?: { level: Level; message: string }[] }) {
  const [open, setOpen] = useState(false)
  if ((level !== "warn" && level !== "crit") || !issues?.length) return <Status large level={level} />
  return (
    <div className="relative" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false) }} onKeyDown={(e) => { if (e.key === "Escape") setOpen(false) }}>
      <button type="button" aria-expanded={open} aria-haspopup="true" className="flex rounded-control hover:brightness-125" onClick={() => setOpen(!open)}><Status large level={level} label={`${t(level === "crit" ? "Critical" : "Warning")} · ${issues.length}`} /></button>
      {open && (
        <ul className="absolute right-0 top-full mt-1 z-20 flex w-72 flex-col gap-1 rounded-panel border border-line2 bg-surface p-2">
          {issues.map((i) => <li key={i.message} className={`flex items-start gap-2 rounded-control px-2 py-1.5 text-[13px] ${levelSoft[i.level]}`}><Status cell level={i.level} label="" /><span className="text-fg">{tn(i.message)}</span></li>)}
        </ul>
      )}
    </div>
  )
}

/** One history chart as a panel of its own, so the board can place each beside the others. */
function ChartPanel({ title, about, edit, children }: { title: string; about: string; edit: any; children: React.ReactNode }) {
  return (
    <Panel title={t(title)} edit={edit}>
      <p className="-mt-2 mb-2 text-xs text-fg3">{t(about)}</p>
      {children}
    </Panel>
  )
}

// A layout saved when the charts were one "history" panel would stack all five where it was:
// forgotten, the board deals the panels over both columns by their height again.
for (const key of ["nyx.layout.host", "nyx.layout.host.phone"]) {
  try { if (localStorage.getItem(key)?.includes('"history"')) localStorage.removeItem(key) } catch { /* storage off: nothing saved */ }
}

/** The line under a host's name: what it is at a glance, each fact with its icon. */
function HostFacts({ h }: { h: any }) {
  const fact = (I: Icon, text: React.ReactNode, title: string) => text ? <span className="inline-flex items-center gap-1.5" title={t(title)}><I className="size-4 shrink-0 text-fg3" aria-hidden />{text}</span> : null
  return (
    <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
      {fact(ClockIcon, h.status === "off" ? t("Offline") : t("Up {time}", { time: fmt.uptime(h.uptime_s) }), "Uptime")}
      {fact(GlobeAltIcon, h.ip && <Mono>{h.ip}</Mono>, "Address")}
      {fact(ServerIcon, h.hostname !== h.name && h.hostname, "Hostname")}
      {fact(distroOf(h.os) ? (p) => <DistroIcon os={h.os} {...p} /> : ComputerDesktopIcon, osName(h.os) || t("waiting for first report"), "System")}
      {fact(CpuChipIcon, [h.kernel, h.arch].filter(Boolean).join(" · "), "Kernel")}
      {fact(CommandLineIcon, h.agent_version && `${t("Agent")} ${h.agent_version}`, "Agent")}
      {h.services_total > 0 && <Link to={`/services?host=${h.id}`} className={`inline-flex items-center gap-1.5 hover:text-accent ${h.services_failed ? "text-crit" : ""}`}><QueueListIcon className="size-4 shrink-0" aria-hidden />{h.services_failed ? t("{n} services, {f} failed", { n: h.services_total, f: h.services_failed }) : t("{n} services", { n: h.services_total })}</Link>}
    </span>
  )
}

/** The host page's tabs with their panels in default columns. A tab with none of its panels on a host is left out. */
/** A Proxmox container made from an OCI image: which image it follows, and making it again from a newer one. */
function OciImage({ h, edit, reload, send }: { h: any; edit?: any; reload: () => void; send: (body: any, msg: string) => Promise<string | undefined> }) {
  const [image, setImage] = useState(h.oci_image ?? "")
  const [error, setError] = useState("")
  const [queued, setQueued] = useState("")
  const results = useApi<any[]>(queued ? "/api/results" : null, { poll: true, every: 5000 })
  const done = results.data?.find((r) => r.id === queued)
  const save = async () => {
    setError("")
    try { await api(`/api/hosts/${h.id}`, { method: "PATCH", body: { oci_image: image.trim() } }); reload() } catch (e) { setError((e as Error).message) }
  }
  const update = async () => {
    if (!(await ask(t("Make this container again from the latest {image}? It stops for the time of the pull. Its settings and mount points stay; what it wrote elsewhere stays on its old disk, kept as an unused volume.", { image: h.oci_image }), { action: "Update image" }))) return
    setQueued((await send({ action: "update_oci" }, "Image update requested.")) ?? "")
  }
  const [level, label]: [Level, string] = !h.oci_image ? ["off", "No image set"] : !h.oci_known ? ["off", "Not checked yet"] : h.oci_outdated ? ["info", "Newer image available"] : ["ok", "Up to date"]
  return (
    <Panel title={t("Image")} edit={edit} help="Proxmox keeps no trace of the image a container came from: name it here. Nyx then compares it with the registry every day, once it has made the container from it a first time.">
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3"><Mono>{h.oci_image || "—"}</Mono><Status level={level} label={label} /></div>
        <form className="flex items-end gap-3" onSubmit={(e) => { e.preventDefault(); save() }}>
          <div className="flex-1"><Input label="Image" value={image} onChange={(e) => setImage(e.target.value)} placeholder="docker.io/library/nginx:latest" /></div>
          <Button type="submit" disabled={image.trim() === (h.oci_image ?? "")}>{t("Save")}</Button>
        </form>
        {error && <ErrorNote>{error}</ErrorNote>}
        <div><Button variant="primary" disabled={!h.oci_image || (!!queued && !done)} onClick={update}><ArrowPathIcon className="size-5" aria-hidden />{t(queued && !done ? "Updating…" : "Update image")}</Button></div>
        {done && <p className={`font-mono text-[13px] whitespace-pre-wrap ${done.ok ? "text-fg2" : "text-crit"}`}>{done.output}</p>}
      </div>
    </Panel>
  )
}

const HOST_TABS = [
  { id: "overview", label: "Overview", cols: [["details", "truenas", "usage", "cpu", "disk", "temperature"], ["disks", "pools", "smart", "ups", "gpus", "memory", "bandwidth"]] },
  { id: "storage", label: "Storage", cols: [["zfs"], ["io"]] },
  { id: "services", label: "Services", cols: [["services", "containers"]] },
  { id: "logs", label: "Logs", cols: [["logs"]] },
  { id: "network", label: "Network", cols: [["nics", "vpn", "firewall"]] },
  { id: "maintenance", label: "Maintenance", cols: [["image", "updates", "repos"], ["agent"]] },
]

export function HostDetail({ id }: { id: string }) {
  const [tab, setTab] = useState(() => location.hash.slice(1))
  const [range, setRange] = useState("1h")
  const { data: h, reload, error } = useApi(`/api/hosts/${id}`)
  const series = useApi<any[]>(`/api/series?range=${range}&host=${id}`)
  const proxmox = useApi("/api/settings/proxmox", { poll: false })
  const all = useApi<any[]>("/api/hosts", { poll: false }).data ?? []
  const [install, setInstall] = useState(false)
  const [note, setNote] = useState("")
  const [removing, setRemoving] = useState(false)
  const [alerting, setAlerting] = useState(false)
  const [muting, setMuting] = useState(false)
  const thresholds = { warn: 75, crit: 90, temp_warn: 80, temp_crit: 90, ...useApi("/api/settings/thresholds", { poll: false }).data }
  const updating = !!h?.update && !h.update.done
  useUpdatePolling(updating, reload)
  if (error) return <p role="alert" className="text-crit">{error}</p>
  if (!h) return <PageSkeleton />

  const send = async (body: any, msg: string) => {
    try {
      const { id: queued } = await api<{ id: string }>(`/api/hosts/${id}/command`, { body })
      setNote(t("{msg} Queued, it reaches the agent with its next report.", { msg: t(msg) }))
      reload()
      return queued
    } catch (e) { setNote((e as Error).message) }
  }
  const remove = async () => {
    await api(`/api/hosts/${id}`, { method: "DELETE" })
    navigate("/hosts")
  }
  const mute = async (m: { muted: boolean; until: number }) => {
    setMuting(false)
    try { await api(`/api/hosts/${id}`, { method: "PATCH", body: { muted: m.muted, muted_until: m.until } }); reload() } catch (e) { setNote((e as Error).message) }
  }
  const parent = all.find((p) => p.id === h.parent)
  // A VM with its own agent opens its noVNC console through the guest it runs as.
  const consoleLink = consoleUrl(proxmox.data?.url ?? "", h, h.kind === "vm" && !h.vmid ? guestOf(h, parent) : undefined)
  const points = series.data ?? []
  const moveTo = async (to: string) => {
    try { await api(`/api/hosts/${id}`, { method: "PATCH", body: { parent: to } }); reload() } catch (e) { setNote((e as Error).message) }
  }
  // Only a VM or a VPS sits under a server it picked; a container stays with its Proxmox host.
  const movable = !h.vmid && !["lxc", "physical", "proxmox"].includes(h.kind)
  const saveTags = async (tags: string[]) => {
    try { await api(`/api/hosts/${id}`, { method: "PATCH", body: { tags } }); reload() } catch (e) { setNote((e as Error).message) }
  }
  const net = axis("rx", [...pointsOf(points, "rx"), ...pointsOf(points, "tx")].map((p) => p.v))
  const temps = pointsOf(points, "temp")
  const physical = h.kind === "physical" || h.kind === "proxmox"
  const watched = noAgent(h)
  const panels = [
    { id: "usage", title: "Usage", render: (edit: any) => (
      <Panel title={t("Usage")} edit={edit}>
        <div className="flex justify-around gap-4"><Gauge label="CPU" value={h.cpu ?? 0} /><Gauge label="Memory" value={h.mem ?? 0} /></div>
      </Panel>
    ) },
    { id: "cpu", title: "CPU", render: (edit: any) => <ChartPanel title="CPU" about="Average use of all cores." edit={edit}><TimeSeries compact series={[{ name: t("CPU"), color: "var(--color-s1)", values: pointsOf(points, "cpu") }]} /></ChartPanel> },
    { id: "memory", title: "Memory", render: (edit: any) => <ChartPanel title="Memory" about="Share of memory in use, cache left out." edit={edit}><TimeSeries compact series={[{ name: t("Memory"), color: "var(--color-s2)", values: pointsOf(points, "mem") }]} /></ChartPanel> },
    { id: "disk", title: "Disk", render: (edit: any) => <ChartPanel title="Disk" about="The fullest file system at each moment." edit={edit}><TimeSeries compact series={[{ name: t("Fullest disk"), color: "var(--color-s3)", values: pointsOf(points, "disk") }]} /></ChartPanel> },
    { id: "bandwidth", title: "Bandwidth", render: (edit: any) => <ChartPanel title="Bandwidth" about="Traffic of the physical interfaces." edit={edit}><TimeSeries compact fill={false} max={net.max} format={net.format} series={[{ name: t("Received"), color: "var(--color-s1)", values: pointsOf(points, "rx") }, { name: t("Sent"), color: "var(--color-s4)", values: pointsOf(points, "tx") }]} /></ChartPanel> },
    { id: "temperature", title: "Temperature", render: (edit: any) => <ChartPanel title="Temperature" about="The hottest sensor." edit={edit}>{temps.length ? <TimeSeries compact {...axis("temp", temps.map((p) => p.v))} series={[{ name: t("Temperature"), color: "var(--color-s3)", values: temps }]} /> : <Empty>{t("No sensor reported.")}</Empty>}</ChartPanel> },
    { id: "services", title: "Services", absent: watched, render: (edit: any) => <HostServices host={h} edit={edit} /> },
    { id: "details", title: "Details", render: (edit: any) => {
      // Who the host is first, then its figures as small tiles.
      const facts: [string, React.ReactNode, boolean?][] = [
        ["Hostname", <Mono>{h.hostname || "—"}</Mono>],
        ["Address", <Mono>{h.ip || "—"}</Mono>],
        ["Type", t(HOST_TYPES[hostType(h, all)]?.label ?? kindLabel(h.kind))],
        ...(parent ? [["Runs on", <Link to={`/hosts/${parent.id}`} className="text-accent">{parent.name}</Link>] as [string, React.ReactNode]] : []),
        ["Up for", h.status === "off" ? "—" : fmt.uptime(h.uptime_s)],
        ["Last report", h.last_seen ? fmt.ago(h.last_seen) : t("Never")],
        ["System", h.os || h.kernel ? <OsText os={h.os} name={[osName(h.os), h.kernel, h.arch].filter(Boolean).join(" · ")} /> : "—", true],
      ]
      const tiles: [string, React.ReactNode, Level?][] = [
        ["Swap", fmt.pct(h.swap), levelOf(h.swap)],
        ...(h.cpus ? [["Load", `${h.load[0].toFixed(2)} · ${h.load[1].toFixed(2)} · ${h.load[2].toFixed(2)}`, h.load[0] > h.cpus * 2 ? "crit" : h.load[0] > h.cpus ? "warn" : undefined] as [string, React.ReactNode, Level?]] : []),
        ["Temperature", fmt.temp(h.temp)],
        ["Containers", h.containers_total ? `${h.containers_running}/${h.containers_total}` : "—"],
        ...(h.full_days != null ? [["Disk full in", t("{n} days", { n: Math.ceil(h.full_days) }), h.full_days <= 7 ? "warn" : undefined] as [string, React.ReactNode, Level?]] : []),
        ["Received", fmt.bps(h.rx)],
        ["Sent", fmt.bps(h.tx)],
        ["Agent", h.agent_version || "—", h.agent_outdated ? "warn" : undefined],
      ]
      return (
        <Panel title={t("Details")} edit={edit}>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-[13px]">
            {facts.map(([label, value, wide]) => <div key={label} className={`min-w-0 ${wide ? "col-span-full" : ""}`}><dt className="text-xs text-fg3">{t(label)}</dt><dd className="truncate" title={typeof value === "string" ? value : undefined}>{value}</dd></div>)}
          </dl>
          <dl className="mt-4 grid grid-cols-3 gap-px overflow-hidden rounded-box border border-line bg-line max-sm:grid-cols-2">
            {tiles.map(([label, value, level]) => <div key={label} className="bg-surface px-3 py-2" title={label === "Agent" && h.agent_outdated ? t("A newer agent exists") : undefined}><dt className="text-xs text-fg3">{t(label)}</dt><dd className={`font-medium tabular-nums ${level && level !== "ok" ? levelText[level] : ""}`}>{value}</dd></div>)}
          </dl>
          <div className="mt-4"><TagInput label="Tags" value={splitTags(h.tags)} onChange={saveTags} known={allTags(all)} hint="Group hosts to filter them, chart them together and update them together." /></div>
        </Panel>
      )
    } },
    { id: "logs", title: "Logs", absent: watched, render: (edit: any) => <HostLogs id={id} name={h.name} lines={h.logs} reload={reload} edit={edit} /> },
    { id: "disks", title: "File systems", render: (edit: any) => (
      <Panel title={t("File systems")} flush edit={edit}>
        {h.disks?.length ? <FileSystems rows={h.disks.map((d: any) => ({ ...d, pct: (d.used / d.total) * 100 }))} /> : <div className="px-5 pb-5"><Empty>{t("No data yet.")}</Empty></div>}
      </Panel>
    ) },
    { id: "smart", title: "Physical disks", absent: !physical, render: (edit: any) => (
      <Panel title={t("Physical disks")} edit={edit} help="Attention from 20 % life left or any bad sector, critical from 10 % or a failed self-assessment.">
        {h.smart?.length ? <DiskCards disks={h.smart} /> : <Empty>{t("No SMART data yet.")}</Empty>}
      </Panel>
    ) },
    { id: "pools", title: "Pools", absent: !h.pools?.length, render: (edit: any) => <Panel title={t("Pools")} flush edit={edit}><Pools rows={h.pools} /></Panel> },
    { id: "ups", title: "UPS", absent: !h.ups?.length, render: (edit: any) => <UpsPanel ups={h.ups} edit={edit} /> },
    { id: "truenas", title: "TrueNAS", absent: !h.truenas, render: (edit: any) => <TrueNasPanel nas={h.truenas} edit={edit} /> },
    { id: "zfs", title: "ZFS", absent: !h.zfs, render: (edit: any) => <ZfsPanel zfs={h.zfs} edit={edit} /> },
    { id: "io", title: "Disk activity", absent: !h.disk_io?.length, render: (edit: any) => <DiskIoPanel rows={h.disk_io} edit={edit} /> },
    { id: "nics", title: "Interfaces", absent: !h.nics?.length, render: (edit: any) => (
      <Panel title={t("Interfaces")} flush edit={edit}>
        <Table head={["Interface", "Received", "Sent"]}>
          {h.nics.map((n: any) => <tr key={n.name}><Td mono>{n.name}</Td><Td>{fmt.bps(n.rx_bps)}</Td><Td>{fmt.bps(n.tx_bps)}</Td></tr>)}
        </Table>
      </Panel>
    ) },
    { id: "gpus", title: "Graphics cards", absent: !h.gpus?.length, render: (edit: any) => <GpuPanel gpus={h.gpus} edit={edit} /> },
    { id: "containers", title: "Containers", absent: !h.containers?.length, render: (edit: any) => (
      <Panel title={t("Containers")} flush edit={edit}>
        <Table head={["Name", "Status", "State"]}>
          {h.containers?.map((c: any) => <tr key={c.name}><Td mono>{c.name}</Td><Td className="text-fg2">{tn(c.status)}{c.outdated && <span className="block text-xs text-info">{t("Newer image available")}</span>}</Td><StateCell level={c.state === "running" ? "ok" : "off"} label={c.state} /></tr>)}
        </Table>
      </Panel>
    ) },
    { id: "vpn", title: "VPN links", absent: !h.vpn?.length, render: (edit: any) => (
      <Panel title={t("VPN links")} flush edit={edit}><VpnTable rows={h.vpn ?? []} /></Panel>
    ) },
    { id: "firewall", title: "Firewall", absent: watched || !h.firewall, render: (edit: any) => (
      <Panel title={t("Firewall")} flush edit={edit}><FirewallPanel id={id} fw={h.firewall} name={h.name} onSent={reload} /></Panel>
    ) },
    { id: "image", title: "Image", absent: !h.oci, render: (edit: any) => <OciImage h={h} edit={edit} reload={reload} send={send} /> },
    { id: "updates", title: "Updates", absent: watched, render: (edit: any) => (
      <Panel title={t("Updates")} edit={edit}>
        {updating && (
          <div className="mb-4 flex flex-col gap-2">
            <Progress pct={h.update.pct} label={t("Update of {name}", { name: h.name })} />
            <p role="status" className="truncate text-[13px] text-fg2">{h.update.pct} % · {h.update.step ?? t("Waiting for the agent")}</p>
          </div>
        )}
        {h.reboot_required && <p className="mb-4"><Status level="warn" label="Restart needed" /></p>}
        {h.update_list?.length ? (
          <ul className="mb-4 max-h-60 overflow-auto">
            {h.update_list.map((u: any) => <li key={u.name} className="flex justify-between py-1"><Mono>{u.name}</Mono><span className={u.security ? "text-warn" : "text-fg3"}>{u.security ? t("Security") : u.version}</span></li>)}
          </ul>
        ) : <p className="mb-4 text-fg3">{t("No pending updates known.")}</p>}
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => send({ action: "check_updates" }, "Check requested.")}>{t("Check now")}</Button>
          <Button variant="primary" disabled={updating} onClick={async () => { if (await ask(t("Upgrade all packages on {name}?", { name: h.name }), { action: "Update" })) send({ action: "update_system" }, "System update requested.") }}>{t("Update system")}</Button>
          <Button disabled={updating} onClick={async () => { if (await ask(t("Remove packages nothing needs any more on {name}, old kernels included, and empty the package cache?", { name: h.name }), { action: "Clean up" })) send({ action: "clean_system" }, "Clean-up requested.") }}>{t("Clean up")}</Button>
          <Button disabled={updating} onClick={() => send({ action: "update_agent" }, "Agent update requested.")}>{t("Update agent")}</Button>
        </div>
      </Panel>
    ) },
    { id: "repos", title: "Package sources", absent: watched || !h.repos?.length, render: (edit: any) => (
      <Panel title={t("Package sources")} edit={edit}><ReposPanel files={h.repos} results={h.results ?? []} send={send} /></Panel>
    ) },
    { id: "agent", title: "Agent", absent: watched, render: (edit: any) => (
      <Panel title={t("Agent")} edit={edit}>
        <div className="flex flex-col gap-4">
          <Select label="Deployment type" value={h.kind} onChange={(e) => send({ action: "set_kind", kind: e.target.value, ct_autoinstall: h.ct_autoinstall }, "Type change requested.")} options={KINDS} hint="Applied live, without reinstalling. The agent corrects VM, LXC and physical if the machine says otherwise." />
          {h.kind === "proxmox" && <Check label={WATCH_CTS} hint={WATCH_CTS_HINT} checked={h.ct_autoinstall} onChange={(e) => send({ action: "set_kind", kind: h.kind, ct_autoinstall: e.target.checked }, "Change requested.")} />}
          {movable && <Select label="Runs on" value={h.parent ?? ""} onChange={(e) => moveTo(e.target.value)} options={[{ value: "", label: "Nothing (top level)" }, ...all.filter((p) => p.id !== id && (p.kind === "physical" || p.kind === "proxmox")).map((p) => ({ value: p.id, label: `${p.name} (${p.kind === "proxmox" ? "Proxmox" : t("Physical")})` }))]} hint="Where it sits in the host tree." />}
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); const v = String(new FormData(e.currentTarget).get("dns")); send({ action: "set_dns", dns: v.split(/[\s,]+/).filter(Boolean) }, "DNS change requested.") }}>
            <Input label="DNS servers" name="dns" key={h.dns?.join()} defaultValue={h.dns?.join(", ") ?? ""} placeholder={t("The system's resolver")} hint="Only used to reach the monitor, for example 1.1.1.1, 1.0.0.1 to bypass a local NextDNS. Kept only if the monitor answers through them. Empty to go back to the system's." />
            <div><Button type="submit">{t("Apply DNS")}</Button></div>
          </form>
          {note && <p className="text-[13px] text-fg2" role="status">{note}</p>}
          {h.results?.slice(-3).reverse().map((r: any) => <p key={r.id} className={`font-mono text-[13px] whitespace-pre-wrap ${r.ok ? "text-fg2" : "text-crit"}`}>{r.output}</p>)}
          <div className="flex flex-wrap gap-3">
            <Button onClick={() => setInstall(!install)}>{t(install ? "Hide install command" : "Show install command")}</Button>
            <Button variant="danger" onClick={() => setRemoving(true)}><TrashIcon className="size-5" aria-hidden />{t("Delete host")}</Button>
          </div>
          {install && <InstallCommand id={id} />}
        </div>
      </Panel>
    ) },
  ]
  const tabs = HOST_TABS.filter((x) => panels.some((p) => !p.absent && x.cols.flat().includes(p.id)))
  const shown = tabs.find((x) => x.id === tab) ?? tabs[0]
  const pick = (next: string) => { setTab(next); window.history.replaceState(window.history.state, "", `#${next}`) }
  return (
    <>
      <PageHeader
        title={<HostName h={h} onSaved={reload} link={false} badge={<PveId ct={hostType(h, all) !== "vm"} id={pveIdOf(h, parent)} />} />}
        crumbs={[{ label: "Hosts", to: "/hosts" }, { label: <>{h.name}</> }]}
        subtitle={<HostFacts h={h} />}
        onRefresh={reload}
        actions={<>
          <IssuesBadge level={hostLevel(h.status)} issues={h.issues} />
          <Button aria-pressed={!!h.muted} onClick={() => (h.muted ? mute({ muted: false, until: 0 }) : setMuting(true))}>{h.muted ? <><BellIcon className="size-5" aria-hidden />{t("Alert again")}</> : <><BellSlashIcon className="size-5" aria-hidden />{t("Exclude from alerts")}</>}</Button>
          <Button onClick={() => setAlerting(true)}><AdjustmentsHorizontalIcon className="size-5" aria-hidden />{t("Alert settings")}</Button>
          {consoleLink && <a href={consoleLink} target="_blank" rel="noreferrer"><Button><CommandLineIcon className="size-5" aria-hidden />{t("Console")}</Button></a>}
          <CustomizeButton />
          <RangeSelect value={range} onChange={setRange} />
        </>}
      />
      {h.muted && <p role="note" className="mb-4 flex items-center gap-2 rounded-panel bg-raised px-5 py-2.5 text-fg2"><BellSlashIcon className="size-5 shrink-0" aria-hidden />{mutedText(h.muted_until)}</p>}
      {muting && (
        <Modal title={t("Keep {name} out of alerts", { name: h.name })} onClose={() => setMuting(false)}>
          <p className="text-fg2">{t("It stays measured, and its open alerts close without a notice.")}</p>
          <MuteSelect value={{ muted: false, until: 0 }} onChange={mute} hint="Takes effect as soon as you pick, and ends on its own." />
        </Modal>
      )}
      {h.mcp_hidden && <p role="note" className="mb-4 flex items-center gap-2 rounded-panel bg-raised px-5 py-2.5 text-fg2"><EyeSlashIcon className="size-5 shrink-0" aria-hidden />{t("Hidden from the MCP server: assistants do not see this host.")}</p>}
      {alerting && <AlertSettings h={h} th={thresholds} onClose={() => setAlerting(false)} onSaved={reload} />}
      {watched && <p role="note" className="mb-4 rounded-panel bg-raised px-5 py-2.5 text-fg2">{t("Measured by its Proxmox host, with no agent inside. Logs, updates and Docker state need an agent.")}</p>}
      {h.oci && !watched && <p role="note" className="mb-4 rounded-panel bg-warn-soft px-5 py-2.5 text-warn">{t("This container runs an OCI image: logs, updates and Docker state stay empty when the image lacks journald, a package manager or Docker.")}</p>}
      {tabs.length > 1 && <div className="mb-4"><Tabs line tabs={tabs} value={shown.id} onChange={pick} /></div>}
      {/* Overview keeps the "host" layout key so that boards arranged before the tabs stay as they were. */}
      <Board key={shown.id} id={shown.id === "overview" ? "host" : `host.${shown.id}`} panels={panels.filter((p) => shown.cols.flat().includes(p.id))}
        desktop={{ cols: shown.cols, hidden: [] }} phone={{ cols: [shown.cols.flat()], hidden: [] }} />
      {removing && (
        <Modal title={t("Delete {name}", { name: h.name })} onClose={() => setRemoving(false)}>
          <div className="flex flex-col gap-4">
            <p className="text-fg2">{t("Deleting the host only stops Nyx from accepting its agent. To remove the agent, its service and its configuration, run this on the host:")}</p>
            {h.kind === "proxmox" && <p className="text-fg2">{t("Its LXC containers leave Nyx with it, and this command also removes any agent left inside the running ones. VMs stay as hosts of their own.")}</p>}
            <Copy text={UNINSTALL} />
            <div className="flex justify-end gap-3">
              <Button onClick={() => setRemoving(false)}>{t("Cancel")}</Button>
              <Button variant="danger" onClick={remove}>{t("Delete host")}</Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}
