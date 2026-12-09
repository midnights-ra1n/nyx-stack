import { ArrowPathIcon, ArrowUpCircleIcon, CheckBadgeIcon, CheckCircleIcon, ChevronRightIcon, ClipboardDocumentListIcon, CpuChipIcon, CubeIcon, MagnifyingGlassIcon, PowerIcon, ShieldExclamationIcon, Squares2X2Icon, WrenchScrewdriverIcon } from "@heroicons/react/24/outline"
import { useState } from "react"
import { Button, Empty, ErrorNote, type Icon, IconButton, Mono, Panel, Pill, Progress, SearchInput, Status, Table, Tabs, Td, Unavailable, Variable, ask } from "../ui/components"
import { DistroIcon, osName } from "../ui/brand-icons"
import { t } from "../ui/i18n"
import { api, type Level, levelSoft, levelText, useApi } from "../ui/lib"
import { Link, PageHeader } from "../ui/shell"
import { allTags, hasTag, TagList, tagOptions } from "../ui/tags"
import { FleetUpdates, HostIcon, hostType, noAgent, useUpdatePolling } from "./hosts"
import { byCve, CveCard, CveChip, CveList, CveScores, readsCves, SEVERITY, severityLabel, urgencyOf, useCveSeverity } from "./cve"

/** Hosts an update can reach: online, with an agent of their own. */
export const reachable = (h: any) => h.status !== "off" && !!h.agent_version

/** What needs doing first: security fixes, then a restart, then plain updates, then an old agent.
 *  Only security fixes and restarts are problems: other updates are information. */
export function updateRank(h: any) {
  return h.security ? 0 : h.reboot_required ? 1 : h.updates ? 2 : h.agent_outdated ? 3 : 4
}

const todo = (h: any) => h.updates > 0 || !!h.reboot_required || !!h.agent_outdated

/** The filters above the list, with the hosts each keeps. */
export const FILTERS: { id: string; label: string; icon: Icon; level?: Level; keep: (h: any) => boolean }[] = [
  { id: "todo", label: "To do", icon: ClipboardDocumentListIcon, keep: todo },
  { id: "security", label: "Security fixes", icon: ShieldExclamationIcon, level: "crit", keep: (h) => h.security > 0 },
  { id: "packages", label: "Packages", icon: CubeIcon, level: "info", keep: (h) => h.updates > 0 },
  { id: "restart", label: "To restart", icon: PowerIcon, level: "warn", keep: (h) => !!h.reboot_required },
  { id: "agent", label: "Old agents", icon: CpuChipIcon, level: "info", keep: (h) => !!h.agent_outdated },
  { id: "current", label: "Up to date", icon: CheckCircleIcon, level: "ok", keep: (h) => !todo(h) },
  { id: "all", label: "All", icon: Squares2X2Icon, keep: () => true },
]

interface Pkg { name: string; version: string; security: boolean; cves?: string[]; severity?: string }
interface HostPkgs { id: string; name: string; packages: Pkg[] }

/** Pending packages across the fleet, one row each: security fixes first, then the most widespread. */
export function byPackage(rows: HostPkgs[]) {
  const all = new Map<string, { name: string; versions: string[]; hosts: { id: string; name: string }[]; security: boolean; cves: string[]; severity: string }>()
  for (const h of rows) {
    for (const p of h.packages ?? []) {
      const e = all.get(p.name) ?? { name: p.name, versions: [], hosts: [], security: false, cves: [], severity: "" }
      if (p.version && !e.versions.includes(p.version)) e.versions.push(p.version)
      e.hosts.push({ id: h.id, name: h.name })
      e.security ||= p.security
      for (const c of p.cves ?? []) if (!e.cves.includes(c)) e.cves.push(c)
      if ((SEVERITY[p.severity ?? ""]?.rank ?? 0) > (SEVERITY[e.severity]?.rank ?? 0)) e.severity = p.severity ?? ""
      all.set(p.name, e)
    }
  }
  return [...all.values()].sort((a, b) => Number(b.security) - Number(a.security) || b.hosts.length - a.hosts.length || a.name.localeCompare(b.name))
}

/** The one sentence that says where the fleet stands. */
export function headline(hosts: any[]): { level: Level; text: string } {
  const sum = (f: (h: any) => number) => hosts.reduce((n, h) => n + (f(h) || 0), 0)
  const count = (f: (h: any) => boolean) => hosts.filter(f).length
  const [security, packages, restart, agents] = [sum((h) => h.security), sum((h) => h.updates), count((h) => !!h.reboot_required), count((h) => !!h.agent_outdated)]
  const urgent = count((h) => h.restart?.urgency === "urgent")
  if (security) return { level: "crit", text: t(security === 1 ? "1 security fix on {h} hosts" : "{n} security fixes on {h} hosts", { n: security, h: count((h) => h.security > 0) }) }
  if (urgent) return { level: "crit", text: t(urgent === 1 ? "1 urgent restart" : "{n} urgent restarts", { n: urgent }) }
  if (restart) return { level: "warn", text: t(restart === 1 ? "1 host to restart" : "{n} hosts to restart", { n: restart }) }
  if (packages) return { level: "info", text: t(packages === 1 ? "1 package waiting on {h} hosts" : "{n} packages waiting on {h} hosts", { n: packages, h: count((h) => h.updates > 0) }) }
  if (agents) return { level: "info", text: t(agents === 1 ? "1 agent out of date" : "{n} agents out of date", { n: agents }) }
  return { level: "ok", text: t("Everything is up to date") }
}

const HEAD_ICON: Record<string, typeof CheckBadgeIcon> = { crit: ShieldExclamationIcon, warn: WrenchScrewdriverIcon, info: ArrowUpCircleIcon, ok: CheckBadgeIcon }

/** Severity, as the distribution gives it. */
const Severity = ({ s }: { s?: string }) => (s && SEVERITY[s] ? <Status level={SEVERITY[s].level} label={SEVERITY[s].label} /> : null)

/** A CVE's own severity and score when known, else the distribution's, said as such. */
function CveSeverity({ id, distro }: { id: string; distro: string }) {
  const s = useCveSeverity(id, distro)
  if (!s.label) return <span className="text-fg3">—</span>
  return <span className="flex items-center gap-2"><Status level={s.level} label={severityLabel(s)} /><span className="text-xs text-fg3">{t(s.nvd ? "NVD" : "distribution")}</span></span>
}

function PackageList({ packages, query, onCve }: { packages: Pkg[]; query: string; onCve: (id: string) => void }) {
  const q = query.trim().toLowerCase()
  const list = [...packages].sort((a, b) => Number(b.security) - Number(a.security) || (SEVERITY[b.severity ?? ""]?.rank ?? 0) - (SEVERITY[a.severity ?? ""]?.rank ?? 0) || a.name.localeCompare(b.name))
  if (!list.length) return <p className="text-[13px] text-fg3">{t("No pending updates known.")}</p>
  return (
    <ul className="grid max-h-80 grid-cols-[repeat(auto-fill,minmax(17rem,1fr))] gap-x-6 overflow-auto">
      {list.map((p) => (
        <li key={p.name} className={`flex flex-col gap-1 border-b border-line/60 py-1.5 ${q && (p.name.toLowerCase().includes(q) || p.cves?.some((c) => c.toLowerCase().includes(q))) ? "bg-accent-soft" : ""}`}>
          <span className="flex items-center justify-between gap-3">
            <Mono className="truncate">{p.name}</Mono>
            <span className="flex shrink-0 items-center gap-2">
              <Mono className="text-xs text-fg3">{p.version}</Mono>
              {p.severity ? <Severity s={p.severity} /> : p.security && <Status level="crit" label="Security" />}
            </span>
          </span>
          <CveList ids={p.cves} onOpen={onCve} distro={p.severity} />
        </li>
      ))}
    </ul>
  )
}

/** One host: what waits on it, and buttons to act on it alone. */
function HostRow({ h, all, packages, query, picked, onPick, onTag, onCheck, onUpdate, onCve }: {
  h: any; all: any[]; packages?: Pkg[]; query: string; picked: boolean; onPick: () => void; onTag: (tag: string) => void; onCheck: () => void; onUpdate: () => void; onCve: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const running = h.update && !h.update.done
  const can = reachable(h)
  return (
    <li className="border-b border-line last:border-b-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
        <input type="checkbox" aria-label={t("Select {name}", { name: h.name })} disabled={!can} checked={picked} onChange={onPick} />
        <button type="button" aria-label={t("Show the packages of {name}", { name: h.name })} aria-expanded={open} disabled={!h.updates} className="text-fg3 hover:text-fg disabled:opacity-30" onClick={() => setOpen(!open)}>
          <ChevronRightIcon className={`size-4 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
        </button>
        <HostIcon type={hostType(h, all)} />
        <div className="flex min-w-48 flex-1 flex-col">
          <Link to={`/hosts/${h.id}`} className="truncate font-medium hover:text-accent">{h.name}</Link>
          <span className="flex items-center gap-2 truncate text-xs text-fg3">
            {h.os && <span className="truncate"><DistroIcon os={h.os} className="mr-1 size-3.5 align-[-2px]" />{osName(h.os)}</span>}
            <Mono className="text-xs">{t("agent {v}", { v: h.agent_version || "—" })}</Mono>
            <TagList tags={h.tags} onPick={onTag} empty="" />
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {h.status === "off" && <Status level="off" label="Offline" />}
          {h.security > 0 && <Status level="crit" label={t(h.security === 1 ? "1 security fix" : "{n} security fixes", { n: h.security })} />}
          {h.updates > 0 && <span className="rounded-md bg-raised px-2 py-0.5 text-xs font-medium text-fg2">{t(h.updates === 1 ? "1 package" : "{n} packages", { n: h.updates })}</span>}
          {h.reboot_required && <span title={t(urgencyOf(h).hint)}><Status level={urgencyOf(h).level} label={urgencyOf(h).label} /></span>}
          {h.agent_outdated && <Status level="warn" label="Old agent" />}
          {h.status !== "off" && !todo(h) && <Status level="ok" label="Up to date" />}
        </div>
        <div className="flex w-56 items-center justify-end gap-1 max-sm:w-full">
          {running ? (
            <div className="flex w-full flex-col gap-1">
              <div className="flex justify-between text-xs"><span className="truncate text-fg3">{h.update.step ?? t("Waiting for the agent")}</span><span className="text-accent">{h.update.pct} %</span></div>
              <Progress thin pct={h.update.pct} label={t("Update of {name}", { name: h.name })} />
            </div>
          ) : <>
            <IconButton label="Check for updates" icon={MagnifyingGlassIcon} disabled={!can} onClick={onCheck} />
            <Button disabled={!can || !(h.updates || h.agent_outdated)} onClick={onUpdate}><ArrowPathIcon className="size-4" aria-hidden />{t("Update")}</Button>
          </>}
        </div>
      </div>
      {h.update?.error && <p className="mx-4 mb-3 max-h-24 overflow-auto rounded-box bg-crit-soft p-2 font-mono text-[13px] whitespace-pre-wrap text-crit">{h.update.error}</p>}
      {open && <div className="border-t border-line/60 bg-bg/40 px-4 py-3 sm:pl-16">{packages ? <PackageList packages={packages} query={query} onCve={onCve} /> : <p className="text-fg3">{t("Loading…")}</p>}</div>}
    </li>
  )
}

/** Every pending update of the fleet: where it stands in one sentence, then host by host or package by package. */
export function Updates() {
  const hosts = useApi<any[]>("/api/hosts")
  const lists = useApi<HostPkgs[]>("/api/updates")
  const scores = useApi<Record<string, { severity: string; score: number | null }>>("/api/cves")
  const maintenance = useApi("/api/settings/maintenance", { poll: false })
  const [tag, setTag] = useState("")
  const [filter, setFilter] = useState("todo")
  const [view, setView] = useState("hosts")
  const [query, setQuery] = useState("")
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [note, setNote] = useState("")
  const [cve, setCve] = useState<string | null>(null)
  const all = (hosts.data ?? []).filter((h) => !noAgent(h))
  const updating = all.some((h) => h.update && !h.update.done)
  useUpdatePolling(updating, hosts.reload)

  const tagged = all.filter((h) => hasTag(h, tag))
  const pkgsOf = Object.fromEntries((lists.data ?? []).map((l) => [l.id, l.packages ?? []]))
  const q = query.trim().toLowerCase()
  const keep = FILTERS.find((f) => f.id === filter)!.keep
  const rows = tagged.filter(keep)
    .filter((h) => !q || h.name.toLowerCase().includes(q) || (h.os ?? "").toLowerCase().includes(q) || pkgsOf[h.id]?.some((p) => p.name.toLowerCase().includes(q)))
    .sort((a, b) => updateRank(a) - updateRank(b) || b.updates - a.updates || a.name.localeCompare(b.name))
  const mine = (lists.data ?? []).filter((l) => tagged.some((h) => h.id === l.id))
  const packages = byPackage(mine).filter((p) => !q || p.name.toLowerCase().includes(q) || p.cves.some((c) => c.toLowerCase().includes(q)))
  // Worst first, by the CVE's own severity when the NVD gave one.
  const rank = (c: { id: string; severity: string }) => SEVERITY[scores.data?.[c.id]?.severity.toLowerCase() ?? c.severity]?.rank ?? 0
  const cves = byCve(mine).sort((a, b) => rank(b) - rank(a) || (scores.data?.[b.id]?.score ?? 0) - (scores.data?.[a.id]?.score ?? 0))
  // Hosts with updates whose agent is too old to say which CVEs they fix.
  const blind = tagged.filter((h) => h.updates > 0 && h.agent_version && !readsCves(h))
  const shownCves = cves.filter((c) => !q || c.id.toLowerCase().includes(q) || c.packages.some((p) => p.toLowerCase().includes(q)) || c.hosts.some((h) => h.name.toLowerCase().includes(q)))
  const chosen = all.filter((h) => picked.has(h.id) && reachable(h))
  const waiting = tagged.filter((h) => reachable(h) && (h.updates > 0 || h.agent_outdated))
  const head = headline(tagged)
  const HeadIcon = HEAD_ICON[head.level]
  const m = maintenance.data

  const check = async (targets: any[]) => {
    const res = await Promise.allSettled(targets.map((h) => api(`/api/hosts/${h.id}/command`, { body: { action: "check_updates" } })))
    const failed = res.filter((r) => r.status === "rejected").length
    setNote(failed ? t("{n} checks could not be sent.", { n: failed }) : t("Check requested on {n} hosts. Lists refresh with their next report.", { n: targets.length }))
  }
  const update = async (targets: any[]) => {
    const question = targets.length === 1
      ? t("Upgrade the packages of {name} and bring its agent up to date? Services can restart while packages are replaced. The host is not rebooted.", { name: targets[0].name })
      : t("Upgrade the packages of {n} hosts and bring their agents up to date? Services can restart while packages are replaced. Hosts are not rebooted.", { n: targets.length })
    if (!await ask(question, { action: "Update" })) return
    try { await api("/api/hosts/update-all", { method: "POST", body: { ids: targets.map((h) => h.id) } }); setPicked(new Set()); setNote(""); hosts.reload() } catch (e) { setNote((e as Error).message) }
  }
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })

  return (
    <CveScores.Provider value={scores.data ?? {}}>
      <PageHeader title={t("Updates")} subtitle="Where the fleet stands, then each host or each package. Security fixes come first." onRefresh={() => { hosts.reload(); lists.reload() }}
        variables={<Variable label="Tag" value={tag} onChange={setTag} options={tagOptions(allTags(all))} />} />
      <ErrorNote>{hosts.error || lists.error}</ErrorNote>

      <section aria-label={t("Summary")} className="mb-4 rounded-panel border border-line bg-surface">
        <div className="flex flex-wrap items-center gap-4 p-5">
          <span className={`flex size-14 shrink-0 items-center justify-center rounded-full ${levelSoft[head.level]} ${levelText[head.level]}`}><HeadIcon className="size-7" aria-hidden /></span>
          <div className="min-w-60 flex-1">
            <h2 className="text-xl font-medium">{hosts.data ? head.text : t("Loading…")}</h2>
            <p className="text-[13px] text-fg2">
              {m && t("Checked every day at {hour}:00.", { hour: String(m.check_hour ?? 4).padStart(2, "0") })}{" "}
              {m && t(m.agent_auto_update === false ? "Agents are updated by hand." : "Agents update themselves.")}{" "}
              <Link to="/settings#monitoring" className="text-accent hover:underline">{t("Change")}</Link>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button disabled={!tagged.some(reachable)} onClick={() => check(tagged.filter(reachable))}><MagnifyingGlassIcon className="size-5" aria-hidden />{t("Check all")}</Button>
            <Button variant="primary" disabled={updating || !waiting.length} onClick={() => update(waiting)}><ArrowPathIcon className="size-5" aria-hidden />{t(waiting.length === 1 ? "Update 1 host" : "Update {n} hosts", { n: waiting.length })}</Button>
          </div>
        </div>
        <div role="group" aria-label={t("Show")} className="flex flex-wrap gap-2 border-t border-line px-5 py-3">
          {FILTERS.map((f) => {
            const n = tagged.filter(f.keep).length
            const on = filter === f.id
            return (
              <Pill key={f.id} on={on} icon={f.icon} label={t(f.label)} count={n} level={f.level} onClick={() => setFilter(f.id)} />
            )
          })}
        </div>
      </section>

      {note && <p role="status" className="mb-4 rounded-panel bg-raised px-4 py-2.5 text-fg2">{note}</p>}
      <FleetUpdates hosts={all} />

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <Tabs tabs={[{ id: "hosts", label: t("By host") }, { id: "packages", label: t("By package") }, { id: "cves", label: cves.length ? t("By CVE ({n})", { n: cves.length }) : t("By CVE") }]} value={view} onChange={setView} />
        <SearchInput placeholder={t(view === "hosts" ? "Host, system or package" : view === "cves" ? "CVE, package or host" : "Package or CVE")} value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>

      {view === "hosts" ? (
        <Panel title={t(rows.length === 1 ? "1 host" : "{n} hosts", { n: rows.length })} flush loading={!hosts.data && !hosts.error}>
          {rows.length === 0 ? (
            <div className="px-4 pb-4">{all.length ? <Empty>{t(filter === "todo" && !q ? "Nothing to do: every host is up to date." : "No host matches.")}</Empty> : <Empty>{t("No hosts yet. Add one to get an install command.")}</Empty>}</div>
          ) : (
            <>
              <div className="flex items-center gap-3 border-b border-line px-4 py-2 text-[13px] text-fg2">
                <input type="checkbox" aria-label={t("Select all")} checked={rows.some(reachable) && rows.filter(reachable).every((h) => picked.has(h.id))}
                  onChange={(e) => setPicked(e.target.checked ? new Set(rows.filter(reachable).map((h) => h.id)) : new Set())} />
                {t("Select all")}
              </div>
              <ul>
                {rows.map((h) => (
                  <HostRow key={h.id} h={h} all={all} packages={lists.data && (pkgsOf[h.id] ?? [])} query={query} picked={picked.has(h.id)} onPick={() => toggle(h.id)} onTag={setTag}
                    onCheck={() => check([h])} onUpdate={() => update([h])} onCve={setCve} />
                ))}
              </ul>
            </>
          )}
        </Panel>
      ) : view === "cves" ? (
        <Panel title={t(shownCves.length === 1 ? "1 CVE" : "{n} CVEs", { n: shownCves.length })} flush loading={!lists.data && !lists.error}>
          {blind.length > 0 && <Unavailable className="p-4" reason={t("Not read on {hosts}: agents up to 1.4.0 do not say which CVEs an update fixes. Update the agent to see them.", { hosts: blind.map((h) => h.name).join(", ") })} />}
          {shownCves.length === 0 ? !blind.length && <div className="px-4 pb-4"><Empty>{t(q ? "No CVE matches." : "No CVE named by the pending updates. Agents from this version read them from dnf, or from the Debian and Ubuntu changelogs, at their daily check.")}</Empty></div> : (
            <Table head={["CVE", "Severity", "Fixed by", "Hosts"]}>
              {shownCves.map((c) => (
                <tr key={c.id}>
                  <Td><CveChip id={c.id} onOpen={setCve} /></Td>
                  <Td><CveSeverity id={c.id} distro={c.severity} /></Td>
                  <Td><Mono className="text-fg2">{c.packages.join(", ")}</Mono></Td>
                  <Td><span className="flex flex-wrap gap-x-2 gap-y-0.5">{c.hosts.map((h) => <Link key={h.id} to={`/hosts/${h.id}`} className="text-fg2 hover:text-accent">{h.name}</Link>)}</span></Td>
                </tr>
              ))}
            </Table>
          )}
        </Panel>
      ) : (
        <Panel title={t(packages.length === 1 ? "1 package" : "{n} packages", { n: packages.length })} flush loading={!lists.data && !lists.error}>
          {packages.length === 0 ? <div className="px-4 pb-4"><Empty>{t(q ? "No package matches." : "No pending package.")}</Empty></div> : (
            <Table head={["Package", "New version", "Hosts", "Security", "CVEs"]}>
              {packages.map((p) => (
                <tr key={p.name}>
                  <Td><Mono>{p.name}</Mono></Td>
                  <Td><Mono className="text-fg2">{p.versions.join(", ") || "—"}</Mono></Td>
                  <Td>
                    <span className="flex flex-wrap gap-x-2 gap-y-0.5">
                      {p.hosts.map((h) => <Link key={h.id} to={`/hosts/${h.id}`} className="text-fg2 hover:text-accent">{h.name}</Link>)}
                    </span>
                  </Td>
                  <Td>{p.severity ? <Severity s={p.severity} /> : p.security ? <Status level="crit" label="Security" /> : <span className="text-fg3">—</span>}</Td>
                  <Td><CveList ids={p.cves} onOpen={setCve} max={3} distro={p.severity} /></Td>
                </tr>
              ))}
            </Table>
          )}
        </Panel>
      )}

      {cve && <CveCard id={cve} uses={cves.find((c) => c.id === cve)} onClose={() => setCve(null)} />}
      {chosen.length > 0 && (
        <div role="region" aria-label={t("Selection")} className="sticky bottom-4 z-20 mx-auto mt-4 flex w-fit max-w-full flex-wrap items-center gap-3 rounded-panel border border-line2 bg-surface px-4 py-2 shadow-lg">
          <span className="font-medium">{t("{n} selected", { n: chosen.length })}</span>
          <Button onClick={() => check(chosen)}><MagnifyingGlassIcon className="size-5" aria-hidden />{t("Check")}</Button>
          <Button variant="primary" disabled={updating} onClick={() => update(chosen)}><ArrowPathIcon className="size-5" aria-hidden />{t("Update")}</Button>
          <Button variant="ghost" onClick={() => setPicked(new Set())}>{t("Clear")}</Button>
        </div>
      )}
    </CveScores.Provider>
  )
}
