import { ArchiveBoxIcon, ArrowPathIcon, BellIcon, ChartBarIcon, Cog6ToothIcon, PuzzlePieceIcon, ServerStackIcon, ShieldCheckIcon, TrashIcon } from "../ui/icons"
import { AuditLog, PeopleSettings } from "../ui/accounts"
import { useState } from "react"
import { ask, Button, Check, Copy, ErrorNote, IconButton, Input, Mono, Panel, Select, Status, TextArea } from "../ui/components"
import { api, fmt, useApi } from "../ui/lib"
import { AboutPanel, AccountSettings, ApiTokenSettings, BackupSettings, CodeSettings, AppearanceSettings, McpSettings, NotificationSettings, PasskeySettings, ProxmoxSettings, SettingForm, SettingsPage, SystemUpdates } from "../ui/settings"
import { SnmpAccess } from "./pages"
import { upsState } from "./hardware"
import { NextDnsSettings } from "../ui/nextdns"
import { Apps } from "./apps"
import { ThresholdSettings } from "./levels"
import { t } from "../ui/i18n"

/** Host names come from the monitor, for the host filter of rules. */
function Notifications() {
  const hosts = useApi<any[]>("/api/hosts", { poll: false })
  return <NotificationSettings alerts hosts={(hosts.data ?? []).map((h) => h.name)} />
}

interface Plug { name: string; ip: string; mac: string }
const MAC = /^([0-9a-f]{2}[:-]?){5}[0-9a-f]{2}$/i

function Meross() {
  const { data, reload } = useApi("/api/settings/meross", { poll: false })
  const power = useApi("/api/integrations/power", { poll: false })
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [plugs, setPlugs] = useState<Plug[]>()
  const [note, setNote] = useState("")
  const list: Plug[] = plugs ?? (data?.plugs ?? []).map((p: any) => ({ name: p.name ?? "", ip: p.ip ?? "", mac: p.mac ?? "" }))
  const edit = (i: number, k: keyof Plug, v: string) => setPlugs(list.map((p, j) => (j === i ? { ...p, [k]: v } : p)))
  const signIn = async () => {
    setNote("Signing in…")
    try { await api("/api/integrations/meross/login", { body: { email, password } }); setPassword(""); setNote("Signed in. The password was not kept."); reload() } catch (e) { setNote((e as Error).message) }
  }
  const save = async () => {
    const bad = list.find((p) => !p.name.trim() || !p.ip.trim() || !MAC.test(p.mac.trim()))
    if (bad) return setNote(t("Each plug needs a name, an IP address and a MAC address (12 hex digits): check {v0}.", { v0: bad.name || "the new line" }))
    try { await api("/api/settings/meross", { method: "PUT", body: { ...data, plugs: list.map((p) => ({ name: p.name.trim(), ip: p.ip.trim(), mac: p.mac.trim() })) } }); setPlugs(undefined); setNote("Saved."); reload() } catch (e) { setNote((e as Error).message) }
  }
  const signedIn = !!data?.key
  return (
    <Panel title={t("Meross plugs")} badge={<Status level={signedIn ? "ok" : "off"} label={signedIn ? (data.email ? t("Signed in as {email}", { email: data.email }) : t("Signed in")) : "Not signed in"} />}>
      <div className="flex flex-col gap-4">
        <p className="text-fg2">{t("Sign in with your Meross account once: it gives Nyx the key that signs requests to your plugs. The password is used for that call and not stored. After this, the plugs are read over your local network only.")}</p>
        <div className="grid grid-cols-2 gap-4 max-sm:grid-cols-1">
          <Input label="Meross e-mail" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Input label="Meross password" type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <div><Button onClick={signIn} disabled={!email || !password}>{signedIn ? "Sign in again" : "Sign in"}</Button></div>
        <div className="flex flex-col gap-2">
          <h3 className="text-[13px] font-medium text-fg2">{t("Plugs")}</h3>
          {list.map((p, i) => (
            <div key={i} className="grid grid-cols-[1fr_1fr_1fr_auto] items-end gap-2 max-sm:grid-cols-1">
              <Input label="Name" value={p.name} onChange={(e) => edit(i, "name", e.target.value)} />
              <Input label="IP address" className="font-mono" placeholder="192.168.10.50" value={p.ip} onChange={(e) => edit(i, "ip", e.target.value)} />
              <Input label="MAC address" className="font-mono" placeholder={t("48:e1:e9:00:11:22")} value={p.mac} onChange={(e) => edit(i, "mac", e.target.value)} />
              <IconButton label={t("Remove {name}", { name: p.name || t("plug") })} icon={TrashIcon} onClick={() => setPlugs(list.filter((_, j) => j !== i))} />
            </div>
          ))}
          <div><Button onClick={() => setPlugs([...list, { name: "", ip: "", mac: "" }])}>{t("Add a plug")}</Button></div>
          <p className="text-[13px] text-fg3">{t("The MAC address is on the plug's label and in the Meross app. Nyx checks it on every reading, so a plug whose address changed is reported instead of mixed up with another device.")}</p>
        </div>
        {(power.data?.problems ?? []).map((p: any) => <ErrorNote key={p.name}>{`${p.name}: ${p.message}`}</ErrorNote>)}
        <div className="flex items-center gap-3"><Button onClick={save}>{t("Save plugs")}</Button><span className="text-[13px] text-fg2" role="status">{note}</span></div>
      </div>
    </Panel>
  )
}

const UPS_KINDS = [{ value: "nut", label: "NUT server (Eaton, APC, CyberPower…)" }, { value: "apcupsd", label: "apcupsd server (APC)" }, { value: "snmp", label: "Network card, by SNMP (Eaton, APC…)" }]
const UPS_ADDRESS: Record<string, string> = { nut: "192.168.1.20", apcupsd: "192.168.1.20", snmp: "192.168.1.30" }

interface Cut { ups: string; host: string; charge: number; minutes: number; hosts: { id: string; last?: boolean }[] }

/** Which hosts stop before the battery is empty. Nothing does until a line is added here. */
function UpsShutdown({ cuts, ups, set }: { cuts: Cut[]; ups: any[]; set: (next: Cut[]) => void }) {
  const hosts = useApi<any[]>("/api/hosts", { poll: false })
  // The Windows agent only reports: it takes no orders.
  const all = (hosts.data ?? []).filter((h) => !/windows/i.test(h.os ?? ""))
  const edit = (i: number, change: Partial<Cut>) => set(cuts.map((c, j) => (j === i ? { ...c, ...change } : c)))
  const key = (u: { host: string; ups: string }) => `${u.host}|${u.ups}`
  const known = ups.map((u) => ({ host: u.host_id ?? "", ups: u.name, label: u.host ? `${u.name} (${u.host})` : u.name }))
  const free = known.find((u) => !cuts.some((c) => key(c) === key(u)))
  return (
    <div className="flex flex-col gap-3 border-t border-line pt-4">
      <h3 className="font-medium">{t("Shut down hosts when the battery runs out")}</h3>
      <p className="text-fg2">{t("Off unless you add it. Leave it off when something else does it, such as NUT's upsmon or the card of the UPS. For a Proxmox server, pick the server alone: it stops its guests itself.")}</p>
      {cuts.map((c, i) => {
        const left = all.filter((h) => !c.hosts.some((x) => x.id === h.id))
        const options = known.filter((u) => key(u) === key(c) || !cuts.some((o) => key(o) === key(u)))
        if (!options.some((u) => key(u) === key(c))) options.push({ host: c.host, ups: c.ups, label: t("{name} (not found)", { name: c.ups }) })
        return (
          <fieldset key={i} className="flex flex-col gap-3 rounded-box border border-line p-5">
            <legend className="px-1 text-[13px] font-medium text-fg2">{t("When {name} runs out", { name: c.ups })}</legend>
            <div className="grid grid-cols-[1fr_1fr_1fr_auto] items-end gap-2 max-sm:grid-cols-1">
              <Select label="UPS" value={key(c)} options={options.map((u) => ({ value: key(u), label: u.label, raw: true }))} onChange={(e) => { const u = options.find((o) => key(o) === e.target.value); if (u) edit(i, { ups: u.ups, host: u.host }) }} />
              <Input label="At this charge (%)" type="number" min={0} max={90} value={c.charge} onChange={(e) => edit(i, { charge: Number(e.target.value) })} />
              <Input label="Or with minutes left" type="number" min={0} max={240} value={c.minutes} onChange={(e) => edit(i, { minutes: Math.round(Number(e.target.value)) })} />
              <IconButton label={t("Remove the shutdown of {name}", { name: c.ups })} icon={TrashIcon} onClick={() => set(cuts.filter((_, j) => j !== i))} />
            </div>
            <p className="text-[13px] text-fg3">{t("Also when the UPS itself says its battery is low. 0 leaves a value out.")}</p>
            {c.hosts.map((x) => {
              const h = hosts.data?.find((h) => h.id === x.id)
              const name = h?.name ?? (hosts.data ? t("Deleted host") : "…")
              return (
                <div key={x.id} className="flex flex-wrap items-end gap-2">
                  <p className="min-w-0 flex-1 truncate py-2">{name}</p>
                  <div className="w-56 max-w-full"><Select label="Order" value={x.last ? "last" : "first"} options={[{ value: "first", label: "Shut down first" }, { value: "last", label: "Shut down last" }]} onChange={(e) => edit(i, { hosts: c.hosts.map((o) => (o.id === x.id ? { id: o.id, last: e.target.value === "last" } : o)) })} /></div>
                  <IconButton label={t("Leave {name} on", { name })} icon={TrashIcon} onClick={() => edit(i, { hosts: c.hosts.filter((o) => o.id !== x.id) })} />
                  {h?.agent_outdated && <p className="basis-full text-[13px] text-warn">{t("Its agent is older than the monitor: update it, or it may not know this order.")}</p>}
                </div>
              )
            })}
            {left.length > 0 && <Select label="Add a host" value="" options={[{ value: "", label: "Choose a host…" }, ...left.map((h) => ({ value: h.id, label: h.name, raw: true }))]} onChange={(e) => e.target.value && edit(i, { hosts: [...c.hosts, { id: e.target.value }] })} />}
            <p className="text-[13px] text-fg3">{t("Last: what runs Nyx, the network or the storage of the others. It stops once the others are down, or after 3 minutes.")}</p>
          </fieldset>
        )
      })}
      <div><Button disabled={!free} onClick={() => free && set([...cuts, { ups: free.ups, host: free.host, charge: 20, minutes: 5, hosts: [] }])}>{t("Add a shutdown")}</Button></div>
    </div>
  )
}

/** UPSes of the network. Those plugged into a monitored host are read by its agent. */
function Ups() {
  const { data, reload } = useApi("/api/settings/ups", { poll: false })
  const live = useApi<any[]>("/api/ups")
  const [units, setUnits] = useState<any[]>()
  const [cuts, setCuts] = useState<Cut[]>()
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(false)
  const list: any[] = units ?? data?.units ?? []
  const cutList: Cut[] = cuts ?? data?.shutdown ?? []
  const ofUnit = (ups: string, name: string) => ups === name || ups.startsWith(`${name} / `)
  const edit = (i: number, change: any) => {
    const before = list[i].name
    // Its shutdown follows its name, and another server has another certificate.
    if (change.name !== undefined && before && cutList.length) setCuts(cutList.map((c) => (!c.host && ofUnit(c.ups, before) ? { ...c, ups: change.name + c.ups.slice(before.length) } : c)))
    if (change.address !== undefined || change.kind !== undefined) change = { ...change, cert: undefined }
    setUnits(list.map((u, j) => (j === i ? { ...u, ...change } : u)))
  }
  const save = async () => {
    setBusy(true); setNote(t("Asking the UPSes…"))
    try {
      await api("/api/settings/ups", { method: "PUT", body: { units: list.map((u) => ({ ...u, name: u.name.trim(), address: u.address.trim(), snmp: u.kind === "snmp" ? u.snmp : undefined })), shutdown: cutList } })
      setUnits(undefined); setCuts(undefined); setNote("Saved."); reload(); live.reload()
    } catch (e) { setNote((e as Error).message) } finally { setBusy(false) }
  }
  const state = (name: string) => (live.data ?? []).filter((u) => !u.host_id && ofUnit(u.name, name))
  return (
    <Panel title={t("UPS")}>
      <div className="flex flex-col gap-4">
        <p className="text-fg2">{t("A UPS plugged by USB into a monitored host needs nothing here: with NUT or apcupsd on that host, its agent reads it. Add the others: one shared by a NAS or another server, or one with its own network card.")}</p>
        {list.map((u, i) => (
          <fieldset key={i} className="flex flex-col gap-3 rounded-box border border-line p-5">
            <legend className="px-1 text-[13px] font-medium text-fg2">{u.name || t("New UPS")}</legend>
            <div className="grid grid-cols-[1fr_1fr_1fr_auto] items-end gap-2 max-sm:grid-cols-1">
              <Input label="Name" value={u.name} onChange={(e) => edit(i, { name: e.target.value })} />
              <Select label="Read through" value={u.kind} options={UPS_KINDS} onChange={(e) => edit(i, { kind: e.target.value, snmp: u.snmp ?? { version: "v2c", community: "public" } })} />
              <Input label="Address" className="font-mono" placeholder={UPS_ADDRESS[u.kind]} value={u.address} onChange={(e) => edit(i, { address: e.target.value })} />
              <IconButton label={t("Remove {name}", { name: u.name || t("UPS") })} icon={TrashIcon} onClick={() => { setUnits(list.filter((_, j) => j !== i)); if (u.name) setCuts(cutList.filter((c) => c.host || !ofUnit(c.ups, u.name))) }} />
            </div>
            {u.kind === "snmp" && <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1"><SnmpAccess snmp={u.snmp} set={(k, v) => edit(i, { snmp: { ...u.snmp, [k]: v } })} /></div>}
            {!units && state(u.name).map((s) => {
              const [level, label] = upsState(s.status)
              return <div key={s.name} className="flex flex-wrap items-center gap-2 text-[13px] text-fg2" role="status"><Status level={level} label={label} />{s.error || [s.name !== u.name && s.name, s.model, s.encrypted ? t("Encrypted") : t("Not encrypted")].filter(Boolean).join(" · ")}</div>
            })}
            {u.kind === "nut" && u.cert && <div className="flex flex-wrap items-center gap-3"><span className="min-w-0 flex-1 text-[13px] text-fg3">{t("Its certificate is known: Nyx refuses any other, and any reading in clear text.")}</span><Button onClick={() => edit(i, { cert: undefined })}>{t("Forget the certificate")}</Button></div>}
            {u.kind === "apcupsd" && <p className="text-[13px] text-fg3">{t("apcupsd cannot encrypt. To keep it off the network, install the Nyx agent on that machine instead: it reads the UPS there.")}</p>}
          </fieldset>
        ))}
        <div><Button onClick={() => setUnits([...list, { name: "", kind: "nut", address: "" }])}>{t("Add a UPS")}</Button></div>
        <UpsShutdown cuts={cutList} ups={live.data ?? []} set={setCuts} />
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary" onClick={save} disabled={(!units && !cuts) || busy}>{t("Save")}</Button>
          <span className="text-[13px] text-fg2" role="status">{note}</span>
        </div>
      </div>
    </Panel>
  )
}

/** Asks RTE right now, so a refused key shows here and not later on the dashboard. */
function TempoTest() {
  const [note, setNote] = useState("")
  const test = async () => {
    setNote(t("Asking RTE…"))
    try {
      const r = await api("/api/integrations/tempo")
      setNote(r.configured ? t("RTE answers. Today is {color}.", { color: t(r.today ?? "not published").toLowerCase() }) : t("Save a client ID and a client secret first."))
    } catch (e) { setNote((e as Error).message) }
  }
  return <div className="flex flex-wrap items-center gap-3"><Button onClick={test}>{t("Test the connection")}</Button><span role="status" className="text-[13px] text-fg2">{note}</span></div>
}

/** Sends the whole season again, so that this also repairs deleted events. */
function TempoCalendarSync() {
  const [note, setNote] = useState("")
  const sync = async () => {
    setNote("Sending the season to Nextcloud…")
    try { const r = await api("/api/integrations/tempo/calendar", { method: "POST" }); setNote(t("{sent} days are in the calendar.", { sent: r.sent })) } catch (e) { setNote((e as Error).message) }
  }
  return <div className="flex flex-wrap items-center gap-3"><Button onClick={sync}>{t("Sync now")}</Button><span role="status" className="text-[13px] text-fg2">{note}</span></div>
}

/** Home Assistant pushes the plugs it knows, whatever their brand, with the Nyx integration. */
function HomeAssistant() {
  const [token, setToken] = useState("")
  return (
    <Panel title={t("Home Assistant")}>
      <div className="flex flex-col gap-3">
        <p className="text-fg2">{t("Sends the power, energy, voltage and current of the plugs Home Assistant knows, Meross, Shelly, Tapo or any other, as soon as they change, and shows a summary of the lab in Home Assistant: a few sensors and a dashboard card. Copy the nyx folder of nyx-home-assistant.zip, from the release, into custom_components, restart Home Assistant, then add the Nyx integration with this address and a token. Creating a token replaces the previous one.")}</p>
        <Copy text={window.location.origin} />
        <div><Button onClick={async () => setToken((await api("/api/integrations/power/token", { method: "POST" })).token)}>{t("Create Home Assistant token")}</Button></div>
        {token && <Copy text={token} />}
      </div>
    </Panel>
  )
}

function ManagerLink() {
  const [token, setToken] = useState("")
  return (
    <Panel title={t("Manager link")}>
      <div className="flex flex-col gap-3">
        <p className="text-fg2">{t("Optional. Lets a Nyx Manager show the fleet's health, EDF Tempo and the pipelines on its overview. It reads only. Creating a token replaces the previous one.")}</p>
        <div><Button onClick={async () => setToken((await api("/api/link/token", { method: "POST" })).token)}>{t("Create link token")}</Button></div>
        {token && <Copy text={token} />}
      </div>
    </Panel>
  )
}

const NO_JOIN = { primary: "", token: "", name: "", takeover: false, address: "" }

/** This monitor as the primary of a cluster, or as a node of another one. */
function Cluster() {
  const { data, reload } = useApi("/api/cluster", { poll: true, every: 15000 })
  const [token, setToken] = useState("")
  const [form, setForm] = useState(NO_JOIN)
  const [error, setError] = useState("")
  const join = async (body: typeof form & { keep?: boolean }) => {
    setError("")
    try { await api("/api/cluster", { method: "PUT", body }); setForm(NO_JOIN); reload() } catch (e) { setError((e as Error).message) }
  }
  const forget = async (name: string) => { await api(`/api/cluster/nodes/${encodeURIComponent(name)}`, { method: "DELETE" }); reload() }
  const allow = async (yes: boolean) => { setToken((await api("/api/cluster/standins", { method: "PUT", body: { allow: yes } })).token ?? ""); reload() }
  const j = data?.join, s = j?.standin
  return (
    <>
      <Panel title={t("Nodes of this monitor")}>
        <div className="flex flex-col gap-3">
          <p className="text-fg2">{t("Another Nyx monitor, at another site, runs the probes of this one and says what it sees. A probe it sees up does not alert here. When it goes silent, one alert says so, and the probes it last saw up and the hosts tagged with its name wait for it instead of alerting: with this monitor on a VPS and a node at home, a cut of the home internet sends one message, not one per service.")}</p>
          {data?.nodes?.length > 0 && (
            <ul className="divide-y divide-line rounded-box border border-line">
              {data.nodes.map((n: any) => (
                <li key={n.name} className="flex items-center gap-3 px-4 py-2.5">
                  <div className="min-w-0 flex-1"><p className="font-medium">{n.name}{n.address && <span className="ml-2 text-xs font-normal text-fg3">{t("Stand-in")} · {n.address}</span>}</p><p className="text-xs text-fg3">{t("{up} up, {down} down", { up: n.up, down: n.down })} · {fmt.ago(n.last_seen)}{n.version && ` · ${n.version}`}</p></div>
                  <Status level={n.online ? "ok" : "crit"} label={n.online ? "Calling" : "Silent"} />
                  <IconButton label={t("Forget {name}", { name: n.name })} icon={TrashIcon} onClick={() => forget(n.name)} />
                </li>
              ))}
            </ul>
          )}
          <div><Button onClick={async () => { setToken((await api("/api/cluster/token", { method: "POST" })).token); reload() }}>{t(data?.token ? "Replace node token" : "Create node token")}</Button></div>
          {!j && <>
            <p className="text-fg2">{t("A node can also stand in for this monitor when it is out of reach, with a token of its own: it then copies everything from here, passwords and agent keys included, and agents learn its address. Only for a node you trust as much as this monitor. Replacing the token, or turning it off, shuts out the stand-ins that used it.")}</p>
            <div className="flex flex-wrap gap-3">
              <Button onClick={() => allow(true)}>{t(data?.standins ? "Replace stand-in token" : "Create stand-in token")}</Button>
              {data?.standins && <Button variant="ghost" onClick={() => allow(false)}>{t("Turn off")}</Button>}
            </div>
          </>}
          {token && <><p className="text-fg2">{t("Copy this token now, it will not be shown again. Enter it on the node with this address:")}</p><Copy text={window.location.origin} /><Copy text={token} /></>}
        </div>
      </Panel>
      <Panel title={t("Node of another monitor")}>
        {j ? (
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3"><p className="min-w-0 truncate">{t("{name}, node of", { name: j.name })} <Mono>{j.primary}</Mono></p><Status level={j.error ? "crit" : j.synced ? "ok" : "off"} label={j.error ? "Not reaching it" : j.synced ? "In touch" : "Waiting"} /></div>
            <p className="text-[13px] text-fg2">{j.synced ? t("Last answer {ago}, {n} probes to run.", { ago: fmt.ago(j.synced), n: j.probes }) : t("No answer yet.")}</p>
            {j.error && <ErrorNote>{j.error}</ErrorNote>}
            {s && (
              <div className="flex items-center justify-between gap-3">
                <p className="text-[13px] text-fg2">
                  {s.active ? t("Agents report here until the primary answers again.") : s.copied ? t("Copied from the primary {ago}.", { ago: fmt.ago(s.copied) }) : t(s.copying ? "First copy under way." : "Nothing copied yet.")}
                  {!s.active && s.to_hand_back && ` ${t("What was recorded meanwhile is still to be sent back.")}`}
                </p>
                <Status level={s.active ? "warn" : "ok"} label={s.active ? "Standing in" : "Standing by"} />
              </div>
            )}
            {s?.error && <ErrorNote>{s.error}</ErrorNote>}
            {error && <ErrorNote>{error}</ErrorNote>}
            {!s ? <div><Button variant="ghost" onClick={() => join(NO_JOIN)}>{t("Leave the cluster")}</Button></div> : (
              <>
                <p className="text-[13px] text-fg2">{t("If the primary is gone for good, or was installed again without its data, leave and keep the copy: this monitor becomes one of its own.")}</p>
                <div className="flex flex-wrap gap-3">
                  <Button onClick={async () => { if (await ask("Leave the cluster and keep the copy? This monitor then works on its own, with the hosts, probes and settings of the primary. If the primary still works, both will alert.", { action: "Leave and keep the copy" })) join({ ...NO_JOIN, keep: true }) }}>{t("Leave and keep the copy")}</Button>
                  <Button variant="danger" onClick={async () => { if (await ask(s.known ? "Leave the cluster and delete the copied hosts and probes from this monitor?" : "The primary does not know this node, or has lost its data: this copy may be all that is left. Delete it all the same?", { action: "Leave and delete the copy", danger: true })) join({ ...NO_JOIN, keep: false }) }}>{t("Leave and delete the copy")}</Button>
                </div>
              </>
            )}
          </div>
        ) : (
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); join(form) }}>
            <p className="text-fg2">{t("Makes this monitor run the probes of a primary and send it what it sees, every 30 seconds. It calls the primary: nothing needs to reach it.")}</p>
            <Input label="Primary address" value={form.primary} onChange={(e) => setForm({ ...form, primary: e.target.value })} placeholder="https://monitor.example.com" />
            <Input label={form.takeover ? "Stand-in token" : "Node token"} type="password" value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })} />
            <Input label="Node name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="home" hint="Tag the hosts of this site with it on the primary." />
            <Check label="Stand in when the primary is out of reach" hint="Keeps a copy of the primary, and takes agents and alerts over after 90 seconds without it. Needs the stand-in token of the primary. For a monitor without hosts or probes of its own." checked={form.takeover} onChange={(e) => setForm({ ...form, takeover: e.target.checked, address: form.address || window.location.origin })} />
            {form.takeover && <Input label="Address agents reach this monitor at" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="http://192.168.1.10:8081" />}
            {error && <ErrorNote>{error}</ErrorNote>}
            <div><Button type="submit" variant="primary">{t("Join")}</Button></div>
          </form>
        )}
      </Panel>
    </>
  )
}

function Grafana() {
  const { data, reload } = useApi("/api/metrics", { poll: false })
  const [token, setToken] = useState("")
  const create = async () => { setToken((await api("/api/metrics/token", { method: "POST" })).token); reload() }
  const disable = async () => { await api("/api/metrics", { method: "DELETE" }); setToken(""); reload() }
  const url = new URL(data?.url ?? "http://monitor:8081/metrics")
  const env = `NYX_METRICS_TOKEN=${token || "<your token>"}\n# Only when Grafana runs apart from this monitor:\n#NYX_METRICS_HOST=${url.host}\n#NYX_METRICS_SCHEME=${url.protocol.replace(":", "")}`
  return (
    <Panel title={t("Grafana (Prometheus metrics)")}>
      <div className="flex flex-col gap-3">
        <p className="text-fg2">{t("Exposes every host, disk, SMART, container, guest, probe, pipeline, alert, power, Tempo, NextDNS and app figure at")} <Mono>{data?.url ?? "/metrics"}</Mono> {t("in the Prometheus format. The")} <Mono>{"grafana"}</Mono> {t("profile of the Docker setup runs Grafana with its dashboard: see the Grafana guide in the docs. Creating a token replaces the previous one.")}</p>
        <div className="flex gap-3">
          <Button onClick={create}>{data?.enabled ? "Replace token" : "Create token"}</Button>
          {data?.enabled && <Button variant="ghost" onClick={disable}>{t("Turn off")}</Button>}
        </div>
        {token && <><p className="text-fg2">{t("Copy this token now, it will not be shown again.")}</p><Copy text={token} /></>}
        {data?.enabled && <><p className="text-fg2">{t("Put these lines in")} <Mono>{".env"}</Mono>{t(", then run")} <Mono>{"docker compose --profile grafana up -d"}</Mono>:</p><Copy text={env} /></>}
      </div>
    </Panel>
  )
}

export function Settings() {
  return (
    <SettingsPage sections={[
      { id: "general", label: "General", icon: Cog6ToothIcon, description: "This server, and its look on this device.", body: <><AboutPanel /><AppearanceSettings /></> },
      { id: "monitoring", label: "Monitoring", icon: ChartBarIcon, description: "What counts as a problem, and how long history is kept.", body: <>
        <ThresholdSettings />
        <SettingForm title={t("Daily maintenance")} setting="maintenance" fields={[
          { key: "check_frequency", label: "Check frequency", type: "select", options: [{ value: "daily", label: "Every day" }, { value: "weekdays", label: "Selected days of the week" }, { value: "monthly", label: "Selected days of the month" }] },
          { key: "check_days", label: "Days", hint: "Comma-separated. Weekdays: 0=Monday..6=Sunday. Month: 1..31. Empty means every day." },
          { key: "check_hour", label: "Update check hour", type: "number", hint: "Local hour of the server (0-23)." },
          { key: "auto_install", label: "Install system updates automatically", type: "checkbox", hint: "When on, the scheduled check installs pending updates instead of only reporting them. Hosts that ask for a sudo password are only checked." },
          { key: "agent_auto_update", label: "Update agents automatically", type: "checkbox" },
          { key: "agent_beta", label: "Use beta agents", type: "checkbox", hint: "Agents take the newest release from GitHub rather than the version this server ships. Update this server first when a beta comes out for both." },
          { key: "eco_pace", label: "Slow agents down while nobody looks", type: "checkbox", hint: "Off, agents report every 15 seconds, so Grafana and the pages stay live. On, they report every minute until someone opens the monitor: four times fewer requests, but graphs scraped meanwhile move in steps." },
          { key: "cve_lookup", label: "Look up the severity of CVEs at the NVD", type: "checkbox", hint: "The monitor asks the NVD (NIST) for the score of each CVE the pending updates fix, one every 7 seconds, and shows it on the updates page. Only CVE ids are sent. Off, a CVE shows the distribution's severity until you open it." },
          { key: "image_updates", label: "Look for newer container images", type: "checkbox", hint: "Once a day, the monitor asks Docker Hub and the other registries whether the images your containers run have a newer version. They learn which images you use. Private images are left out." },
          { key: "retention_days", label: "Keep history for (days)", type: "number", hint: "From 30 to 365. Past 7 days, history is stored hour by hour, so a year takes about 3 MB per host. Resolved alerts stay at least 90 days." }]} />
        <SettingForm title={t("Reports")} setting="reports" fields={[
          { key: "week", label: "Write a report each week", type: "checkbox", hint: "On Monday: what happened, next to the week before. To get them as messages, add Weekly and monthly reports to a notification rule." },
          { key: "month", label: "Write a report each month", type: "checkbox" },
          { key: "hour", label: "Report hour", type: "number", hint: "Local hour of the server (0-23)." }]} />
        <SettingForm title={t("DNS for probes")} setting="probe_dns" fields={[
          { key: "servers", label: "DNS servers", hint: "IP addresses separated by commas, for example 1.1.1.1, 9.9.9.9. Ping, website, certificate and DNS probes resolve names through them, which keeps them out of a local NextDNS or Pi-hole log. A probe's own DNS server still wins. Empty uses this server's resolver." }]} />
        <SettingForm title={t("DNS for new agents")} setting="agent_dns" fields={[
          { key: "servers", label: "DNS servers", hint: "IP addresses separated by commas. Every host added from now on resolves the monitor through them: the install command carries them, and an agent installed otherwise, by Ansible or in a container, takes them with its first report. Empty uses each host's resolver." }]} />
      </> },
      { id: "integrations", label: "Integrations", icon: PuzzlePieceIcon, description: "Optional links to the services around the monitor.", body: <>
        <ManagerLink />
        <Grafana />
        <Apps />
        <SettingForm title={t("EDF Tempo (RTE)")} setting="tempo" needs={["client_id", "client_secret"]} fields={[{ key: "client_id", label: "Client ID" }, { key: "client_secret", label: "Client secret", type: "password" }]}>
          <p className="text-fg2">{t("Your application on data.rte-france.com must be subscribed to the Tempo Like Supply Contract API. The calls come from this server, so it works over plain HTTP too.")}</p>
        </SettingForm>
        <Panel title={t("Check EDF Tempo")}><TempoTest /></Panel>
        <SettingForm title={t("EDF Tempo in Nextcloud")} setting="tempo_calendar" needs={["url", "user", "password", "calendar"]} fields={[
          { key: "url", label: "Nextcloud URL" }, { key: "user", label: "User" },
          { key: "password", label: "App password", type: "password" },
          { key: "calendar", label: "Calendar", hint: "The name in the calendar's link, for example tempo. Create it in Nextcloud first." }]}>
          <p className="text-fg2">{t("Adds an all-day event for each day: 🔵 Bleu, ⚪️ Blanc or 🔴 Rouge. Checked every hour; RTE publishes tomorrow's colour around 11:00.")}</p>
        </SettingForm>
        <Panel title={t("Send the Tempo days to Nextcloud")}><TempoCalendarSync /></Panel>
        <ProxmoxSettings />
        <NextDnsSettings />
        <Ups />
        <Meross />
        <HomeAssistant />
      </> },
      { id: "cluster", label: "Cluster (beta)", icon: ServerStackIcon, description: "Other monitors that check from other sites.", body: <Cluster /> },
      { id: "notifications", label: "Notifications", icon: BellIcon, description: "Channels say where a message goes, rules say what and when.", body: <Notifications /> },
      { id: "security", label: "Security", icon: ShieldCheckIcon, description: "Your account, and what can reach this server without it.", body: <><AccountSettings /><PasskeySettings /><CodeSettings /><PeopleSettings /><McpSettings /><ApiTokenSettings /><AuditLog /></> },
      { id: "backup", label: "Backup", icon: ArchiveBoxIcon, description: "Everything needed to rebuild this server elsewhere.", body: <BackupSettings /> },
      { id: "updates", label: "Updates", icon: ArrowPathIcon, description: "The version of this server and its agents.", body: <SystemUpdates agents /> },
    ]} />
  )
}
