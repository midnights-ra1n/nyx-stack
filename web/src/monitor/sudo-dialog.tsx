import { useEffect, useState } from "react"
import { Button, Check, Copy, ErrorNote, Input, Modal, Mono } from "../ui/components"
import { t } from "../ui/i18n"
import { api, AUTH_LOST } from "../ui/lib"
import { asksFor, type Body, type Credentials, fingerprint, sealFor, type Sudo, type SudoHost, wireAction } from "./sudo"

type Target = SudoHost & { sudo: Sudo }
interface Result { id: string; host: string; ok: boolean; output: string }
interface Asked { hosts: Target[]; action: string; done: (who: Credentials | null) => void }

/** Memory of this page only, so that one password serves for a few clicks in a row. */
const KEEP_MS = 15 * 60_000
const kept = new Map<string, Credentials & { until: number }>()
/** Checked when used too: a computer that slept wakes up with its timers late. */
const remembered = (host: string) => {
  const k = kept.get(host)
  return k && k.until > Date.now() ? { user: k.user, password: k.password } : undefined
}
let show: ((a: Asked) => void) | null = null

const LABELS: Record<string, string> = {
  update_system: "System updates", clean_system: "Clean-up", firewall: "Firewall", repos: "Package sources", service: "Starting and stopping services",
  update_oci: "Container images", container: "Docker containers", power_off: "Shutdown by the UPS", install_in_ct: "Agents in LXC containers",
}

/** The boxes for the hosts that ask for one, by host. Throws when the person gives up. */
async function boxes(hosts: Target[], action: object, name: string): Promise<Record<string, string>> {
  const who = new Map(hosts.map((h) => [h, h.sudo.offered ? undefined : remembered(h.id)]))
  const missing = hosts.filter((h) => !who.get(h))
  if (missing.length) {
    const typed = await new Promise<Credentials | null>((done) => show!({ hosts: missing, action: name, done }))
    if (!typed) throw new Error(t("Cancelled: nothing was sent."))
    for (const h of missing) who.set(h, typed)
  }
  return Object.fromEntries(await Promise.all([...who].map(async ([h, w]) => [h.id, await sealFor(h.sudo.key, w!, action)] as const)))
}

const results = () => api<Result[]>("/api/results").catch((): Result[] => [])

/** A refused password is not used again. `old`: the results from before it was sent. */
async function forgetRefused(old: Result[], hosts: string[]) {
  const before = new Set(old.map((r) => r.id))
  for (let i = 0; i < 30 && hosts.some((h) => kept.has(h)); i++) {
    await new Promise((r) => setTimeout(r, 3000))
    for (const r of await results()) if (!before.has(r.id) && !r.ok && r.output.startsWith("sudo: ")) kept.delete(r.host)
  }
}

/** Queues a command on a host, with a sudo password when the one that runs it asks for it. */
export async function command(id: string, body: Body): Promise<{ id: string }> {
  const host = await api<SudoHost>(`/api/hosts/${id}`)
  // A container is made again by its Proxmox host.
  const runs = body.action === "update_oci" && host.parent ? await api<SudoHost>(`/api/hosts/${host.parent}`) : host
  if (!runs.sudo || !asksFor(runs.sudo, body)) return api(`/api/hosts/${id}/command`, { body })
  const sudo = (await boxes([{ ...runs, sudo: runs.sudo }], wireAction(body, host), body.action))[runs.id]
  const old = await results()
  const sent = await api<{ id: string }>(`/api/hosts/${id}/command`, { body: { ...body, sudo } })
  forgetRefused(old, [runs.id])
  return sent
}

/** Updates these hosts and their agents. */
export async function updateHosts(hosts: SudoHost[]) {
  const asking = hosts.filter((h): h is Target => asksFor(h.sudo, { action: "update_system" }))
  const sudo = await boxes(asking, { type: "update_system" }, "update_system")
  const old = asking.length ? await results() : []
  await api("/api/hosts/update-all", { body: { ids: hosts.map((h) => h.id), sudo } })
  forgetRefused(old, asking.map((h) => h.id))
}

function Fingerprint({ of }: { of: string }) {
  const [text, setText] = useState("")
  useEffect(() => { if (of && crypto.subtle) fingerprint(of).then(setText, () => setText("")) }, [of])
  return <Mono>{text || "—"}</Mono>
}

/** What a host asks a password for, and its key: on the host's page, to compare at leisure. */
export function SudoFacts({ sudo }: { sudo: Sudo }) {
  return (
    <div className="flex flex-col gap-1 text-[13px]">
      <p className="text-fg2">{t("Runs without rights on this host. A sudo password is asked for:")} {sudo.asks.map((a) => t(LABELS[a] ?? a)).join(", ") || t("nothing")}</p>
      <p className="text-fg3">{t("Key of this host:")} <Fingerprint of={sudo.key || sudo.offered!} />{!sudo.key && ` · ${t("not compared yet")}`}</p>
      {sudo.key && sudo.offered && <p className="text-warn">{t("Its agent gives another key than the one trusted here. You can compare them when a password is asked.")}</p>}
    </div>
  )
}

/**
 * A key to compare before any password is typed: the first one of a host, or another one. Either is
 * a new install, or an agent someone broke into that wants the password.
 */
function NewKey({ h, onTrust }: { h: Target; onTrust: () => void }) {
  const [error, setError] = useState("")
  const trust = async () => {
    try { await api(`/api/hosts/${h.id}`, { method: "PATCH", body: { sudo_key: h.sudo.offered } }); onTrust() } catch (e) { setError((e as Error).message) }
  }
  return (
    <div role="alert" className="flex flex-col gap-2 rounded-box bg-warn-soft px-4 py-3 text-[13px]">
      {h.sudo.key ? <>
        <p className="text-warn">{t("The key of {name} changed. That is expected if its agent was installed again. If not, someone may be after your password: do not go on.", { name: h.name })}</p>
        <p>{t("Trusted until now:")} <Fingerprint of={h.sudo.key} /></p>
      </> : <p className="text-warn">{t("First password for {name}. Compare its key once, so that only this host can read what you type. If you do not know this host, do not go on.", { name: h.name })}</p>}
      <p>{t("Given now:")} <Fingerprint of={h.sudo.offered!} /></p>
      <p className="text-fg2">{t("Compare with what this prints on the host:")} <Mono>sudo nyx-agent sudo-key</Mono></p>
      <ErrorNote>{error}</ErrorNote>
      <div><Button variant={h.sudo.key ? "danger" : "primary"} onClick={trust}>{t(h.sudo.key ? "Trust the new key" : "It is the same: trust it")}</Button></div>
    </div>
  )
}

/** Mounted once next to the app. */
export function SudoDialog() {
  const [a, setA] = useState<Asked | null>(null)
  const [, redraw] = useState(0)
  useEffect(() => {
    // The next person to sign in on this page may be another one.
    const forget = () => kept.clear()
    show = setA
    addEventListener(AUTH_LOST, forget)
    return () => { show = null; removeEventListener(AUTH_LOST, forget) }
  }, [])
  if (!a) return null
  const end = (who: Credentials | null) => { a.done(who); setA(null) }
  const names = a.hosts.map((h) => h.name).join(", ")
  const changed = a.hosts.filter((h) => h.sudo.offered)
  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    const who = { user: String(f.get("user")).trim(), password: String(f.get("password")) }
    for (const h of f.get("keep") ? a.hosts : []) {
      const k = { ...who, until: Date.now() + KEEP_MS }
      kept.set(h.id, k)
      setTimeout(() => { if (kept.get(h.id) === k) kept.delete(h.id) }, KEEP_MS)
    }
    end(who)
  }
  return (
    <Modal title={t("Sudo password for {name}", { name: names })} onClose={() => end(null)}>
      {!crypto.subtle ? <>
        <p className="text-fg2">{t("A password is only typed over HTTPS, where nobody on the network can change this page. Open Nyx over HTTPS, or let this action through without a password, from the host:")}</p>
        <Copy text={`sudo nyx-agent allow ${a.action}`} />
      </> : changed.length ? changed.map((h) => <NewKey key={h.id} h={h} onTrust={() => { h.sudo = { ...h.sudo, key: h.sudo.offered!, offered: null }; redraw((n) => n + 1) }} />) : (
        <form className="flex flex-col gap-4" onSubmit={submit}>
          <p className="text-fg2">{t(a.hosts.length > 1 ? "This changes the system. Enter an account that may use sudo on each of these hosts." : "This changes the system. Enter an account of this host that may use sudo.")}</p>
          <Input label="User name" name="user" autoComplete="off" autoCapitalize="none" spellCheck={false} required autoFocus />
          <Input label="Password" name="password" type="password" autoComplete="off" required hint="Encrypted here for this host alone. Nyx carries it without being able to read it, and keeps it nowhere." />
          <Check label="Do not ask again for 15 minutes" hint="Kept in the memory of this page, gone when you close or reload it." name="keep" defaultChecked />
          <div className="flex justify-end gap-3">
            <Button type="button" onClick={() => end(null)}>{t("Cancel")}</Button>
            <Button type="submit" variant="primary">{t("Continue")}</Button>
          </div>
        </form>
      )}
    </Modal>
  )
}
