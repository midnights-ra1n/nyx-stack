// CVEs of pending updates: a chip per CVE that opens what it is, how it is exploited and
// what waits for it here; and how urgent a pending restart is.
import { ArrowTopRightOnSquareIcon, ExclamationTriangleIcon } from "@heroicons/react/24/outline"
import { createContext, useContext, useState } from "react"
import { ErrorNote, Modal, Mono, Skeleton, Status } from "../ui/components"
import { t } from "../ui/i18n"
import { fmt, type Level, levelBg, newerThan, useApi } from "../ui/lib"
import { Link } from "../ui/shell"

/** A package's severity, as the agent reads it from dnf or the changelog, as a level. */
export const SEVERITY: Record<string, { level: Level; label: string; rank: number }> = {
  critical: { level: "crit", label: "Critical", rank: 4 },
  high: { level: "crit", label: "High", rank: 3 },
  medium: { level: "warn", label: "Medium", rank: 2 },
  low: { level: "info", label: "Low", rank: 1 },
}

/** How soon a pending restart should happen, from the monitor's `restart.urgency`. */
export const URGENCY: Record<string, { level: Level; label: string; hint: string; rank: number }> = {
  urgent: { level: "crit", label: "Urgent restart", hint: "It puts to work the fix of a critical or high-severity flaw: restart now.", rank: 3 },
  soon: { level: "warn", label: "Restart soon", hint: "A new kernel or core library only applies once restarted: restart as soon as you can.", rank: 2 },
  recommended: { level: "info", label: "Restart recommended", hint: "Restart when it suits you: nothing urgent waits for it.", rank: 1 },
  "": { level: "warn", label: "Restart needed", hint: "This agent does not say what waits for the restart. Agents up to 1.4.0 cannot: update the agent.", rank: 0 },
}

/** CVEs and what waits for a restart came after 1.4.0: older agents send neither. */
export const readsCves = (h: { agent_version?: string }) => newerThan(h.agent_version ?? "", "1.4.0")
export const urgencyOf = (h: any) => URGENCY[h.restart?.urgency ?? ""] ?? URGENCY[""]

export interface CveUse { id: string; severity: string; packages: string[]; hosts: { id: string; name: string }[] }

/** Each CVE of the pending updates once: the packages that fix it and the hosts that wait for them, worst first. */
export function byCve(rows: { id: string; name: string; packages: { name: string; cves?: string[]; severity?: string }[] }[]): CveUse[] {
  const all = new Map<string, CveUse>()
  for (const h of rows) {
    for (const p of h.packages ?? []) {
      for (const id of p.cves ?? []) {
        const e = all.get(id) ?? { id, severity: "", packages: [], hosts: [] }
        if (!e.packages.includes(p.name)) e.packages.push(p.name)
        if (!e.hosts.some((x) => x.id === h.id)) e.hosts.push({ id: h.id, name: h.name })
        if ((SEVERITY[p.severity ?? ""]?.rank ?? 0) > (SEVERITY[e.severity]?.rank ?? 0)) e.severity = p.severity ?? ""
        all.set(id, e)
      }
    }
  }
  return [...all.values()].sort((a, b) => (SEVERITY[b.severity]?.rank ?? 0) - (SEVERITY[a.severity]?.rank ?? 0) || b.hosts.length - a.hosts.length || b.id.localeCompare(a.id))
}

/** What the monitor read of each CVE at the NVD (`/api/cves`): opened ones, or all with the lookup on. */
export const CveScores = createContext<Record<string, { severity: string; score: number | null }>>({})

/** A CVE's severity: its own CVSS one when known, else that of the update that fixes it, from the distribution. */
export function useCveSeverity(id: string, distro?: string) {
  const own = useContext(CveScores)[id]
  const key = own ? own.severity.toLowerCase() : distro ?? ""
  return { key, ...(SEVERITY[key] ?? { level: "off" as Level, label: "", rank: 0 }), score: own?.score ?? null, nvd: !!own }
}

/** The label of a severity: "High · 8.1" from the NVD, "High" from the distribution. */
export const severityLabel = (s: { label: string; score: number | null }) => `${t(s.label)}${s.score != null ? ` · ${s.score.toFixed(1)}` : ""}`

/** A CVE id to click, with its severity: opens its card. */
export function CveChip({ id, onOpen, distro }: { id: string; onOpen: (id: string) => void; distro?: string }) {
  const s = useCveSeverity(id, distro)
  const said = s.label ? `${severityLabel(s)} (${t(s.nvd ? "NVD" : "distribution")})` : ""
  return (
    <button type="button" onClick={() => onOpen(id)} title={[t("What is {id}?", { id }), said].filter(Boolean).join(" · ")}
      className="inline-flex items-center gap-1.5 rounded-md border border-line2 px-1.5 py-0.5 font-mono text-[11px] text-fg2 hover:border-accent hover:text-accent">
      {s.label && <span className={`size-2 shrink-0 rounded-full ${levelBg[s.level]}`} aria-hidden />}
      {id}
      {s.label && <span className="font-sans text-fg3">{s.score != null ? s.score.toFixed(1) : t(s.label)}</span>}
      {said && <span className="sr-only">{said}</span>}
    </button>
  )
}

/** The CVEs of one package: the first few, then how many more. */
export function CveList({ ids, onOpen, max = 4, distro }: { ids?: string[]; onOpen: (id: string) => void; max?: number; distro?: string }) {
  const [all, setAll] = useState(false)
  if (!ids?.length) return null
  const shown = all ? ids : ids.slice(0, max)
  return (
    <span className="flex flex-wrap items-center gap-1">
      {shown.map((id) => <CveChip key={id} id={id} onOpen={onOpen} distro={distro} />)}
      {!all && ids.length > max && <button type="button" className="text-xs text-accent hover:underline" onClick={() => setAll(true)}>{t("+{n} more", { n: ids.length - max })}</button>}
    </span>
  )
}

// CVSS words, said plainly. Both CVSS 3 and 4 use these.
const VECTOR: Record<string, string> = {
  NETWORK: "from anywhere on the network, the Internet included",
  ADJACENT_NETWORK: "from the same local network",
  ADJACENT: "from the same local network",
  LOCAL: "with an account or a program already on the machine",
  PHYSICAL: "with the machine in hand",
}
const PRIVILEGES: Record<string, string> = { NONE: "without any account", LOW: "with an ordinary account", HIGH: "with an administrator account" }
const INTERACTION: Record<string, string> = { NONE: "and without anyone doing anything", REQUIRED: "once a user opens a file or a link", PASSIVE: "once a user does something ordinary", ACTIVE: "once a user is tricked into a specific action" }
const COMPLEXITY: Record<string, string> = { LOW: "It is easy to do.", HIGH: "It takes particular conditions, such as winning a race or knowing the setup." }

/** "An attacker can exploit it from anywhere on the network, without any account…" */
export function howExploited(a: { vector?: string; complexity?: string; privileges?: string; interaction?: string }) {
  if (!a?.vector) return ""
  const parts = [t(VECTOR[a.vector] ?? a.vector.toLowerCase()), a.privileges && t(PRIVILEGES[a.privileges] ?? ""), a.interaction && t(INTERACTION[a.interaction] ?? "")].filter(Boolean)
  return `${t("An attacker can exploit it {how}.", { how: parts.join(", ") })}${a.complexity && COMPLEXITY[a.complexity] ? ` ${t(COMPLEXITY[a.complexity])}` : ""}`
}

/** "It can read data, change data and stop the service." from the impacts rated high or low. */
export function whatItGives(i: { confidentiality?: string; integrity?: string; availability?: string }) {
  const gains = [
    i?.confidentiality && i.confidentiality !== "NONE" && t("read data it should not"),
    i?.integrity && i.integrity !== "NONE" && t("change data or run its own code"),
    i?.availability && i.availability !== "NONE" && t("stop the service or the machine"),
  ].filter(Boolean)
  return gains.length ? t("It can {gains}.", { gains: gains.join(", ") }) : ""
}

const SCORE_LEVEL = (sev?: string): Level => (sev === "CRITICAL" || sev === "HIGH" ? "crit" : sev === "MEDIUM" ? "warn" : sev === "LOW" ? "info" : "off")

/** What a CVE is: read from the NVD through the monitor, with what waits for it here. */
export function CveCard({ id, uses, onClose }: { id: string; uses?: CveUse; onClose: () => void }) {
  const { data: c, error } = useApi<any>(`/api/cve/${encodeURIComponent(id)}`, { poll: false })
  const how = c && howExploited(c.attack)
  const gives = c && whatItGives(c.impact)
  const link = "inline-flex items-center gap-1 text-accent hover:underline"
  return (
    <Modal title={id} onClose={onClose} wide>
      {error && <ErrorNote>{t("The NVD and the CVE Program could not be reached: {e}", { e: error })}</ErrorNote>}
      {!c && !error && <Skeleton />}
      {c && <>
        <div className="flex flex-wrap items-center gap-2">
          <Status level={SCORE_LEVEL(c.severity)} label={c.score != null ? `${t(c.severity ? c.severity[0] + c.severity.slice(1).toLowerCase() : "Unscored")} · ${c.score}` : "Not scored yet"} />
          {c.exploited && <span className="inline-flex items-center gap-1 rounded-md bg-crit-soft px-2 py-0.5 text-xs font-medium text-crit"><ExclamationTriangleIcon className="size-3.5" aria-hidden />{t("Exploited in the wild")}</span>}
          {c.published && <span className="text-xs text-fg3">{t("Published {date}", { date: fmt.date(c.published) })}</span>}
        </div>
        {c.products?.length > 0 && <p className="text-[13px] text-fg2"><span className="text-fg3">{t("Component")}: </span>{c.products.join(", ")}</p>}
        <p className="leading-relaxed">{c.description || t("No description yet.")}</p>
        {(how || gives) && (
          <section aria-label={t("How it is exploited")} className="rounded-box bg-raised p-3">
            <h3 className="mb-1 text-[13px] font-medium">{t("How it is exploited")}</h3>
            <p className="text-[13px] text-fg2">{[how, gives].filter(Boolean).join(" ")}</p>
            {c.vector && <Mono className="mt-1 block text-[11px] text-fg3">{c.vector}</Mono>}
          </section>
        )}
        {c.exploited && (
          <p className="rounded-box border border-crit/30 bg-crit-soft p-3 text-[13px]">
            {t("CISA lists it among the flaws known to be exploited, since {date}.", { date: fmt.date(c.exploited.added) })} {c.exploited.action}
          </p>
        )}
        {uses && (
          <section aria-label={t("Here")}>
            <h3 className="mb-1 text-[13px] font-medium">{t("Here")}</h3>
            <p className="text-[13px] text-fg2">
              {t("Fixed by {packages}, waiting on:", { packages: uses.packages.join(", ") })}{" "}
              {uses.hosts.map((h, i) => <span key={h.id}>{i > 0 && ", "}<Link to={`/hosts/${h.id}`} className="text-fg hover:text-accent">{h.name}</Link></span>)}
            </p>
          </section>
        )}
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
          <a className={link} href={`https://nvd.nist.gov/vuln/detail/${id}`} target="_blank" rel="noreferrer">NVD<ArrowTopRightOnSquareIcon className="size-3.5" aria-hidden /></a>
          <a className={link} href={`https://security-tracker.debian.org/tracker/${id}`} target="_blank" rel="noreferrer">Debian<ArrowTopRightOnSquareIcon className="size-3.5" aria-hidden /></a>
          <a className={link} href={`https://ubuntu.com/security/${id}`} target="_blank" rel="noreferrer">Ubuntu<ArrowTopRightOnSquareIcon className="size-3.5" aria-hidden /></a>
          <a className={link} href={`https://access.redhat.com/security/cve/${id.toLowerCase()}`} target="_blank" rel="noreferrer">Red Hat<ArrowTopRightOnSquareIcon className="size-3.5" aria-hidden /></a>
          {c.cwes?.map((w: string) => <a key={w} className={link} href={`https://cwe.mitre.org/data/definitions/${w.slice(4)}.html`} target="_blank" rel="noreferrer">{w}<ArrowTopRightOnSquareIcon className="size-3.5" aria-hidden /></a>)}
        </div>
        {c.references?.length > 0 && (
          <details className="text-[13px]">
            <summary className="cursor-pointer text-fg2 hover:text-fg">{t("References ({n})", { n: c.references.length })}</summary>
            <ul className="mt-2 flex flex-col gap-1">{c.references.map((r: any) => <li key={r.url} className="truncate"><a className="text-accent hover:underline" href={r.url} target="_blank" rel="noreferrer">{r.url}</a>{r.tags?.length ? <span className="ml-2 text-xs text-fg3">{r.tags.join(", ")}</span> : null}</li>)}</ul>
          </details>
        )}
        <p className="text-xs text-fg3">{t(c.source === "nvd" ? "From the NVD (NIST). Only the CVE id was sent, when you opened it." : "From the CVE Program, as the NVD has not scored it yet. Only the CVE id was sent, when you opened it.")}</p>
      </>}
    </Modal>
  )
}
