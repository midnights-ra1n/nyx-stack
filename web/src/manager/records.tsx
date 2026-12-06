import { ArrowDownTrayIcon, BookOpenIcon, DocumentIcon, LinkIcon, PaperClipIcon, PhotoIcon, PrinterIcon, ShareIcon, TrashIcon } from "@heroicons/react/24/outline"
import { useState } from "react"
import { createPortal } from "react-dom"
import { Button, Copy, Empty, ErrorNote, IconButton, Modal, Panel, Select, Status, Table, Td, ask } from "../ui/components"
import { type Col, CrudPage, RecordPage } from "../ui/crud"
import { t } from "../ui/i18n"
import { api, download, fmt, openFile, upload, useApi, useFileUrl } from "../ui/lib"
import { Link, Logo, PageHeader, Section } from "../ui/shell"
import { Markdown } from "../ui/markdown"
import { splitTags, TagList } from "../ui/tags"
import { appLink } from "./openinapp"

/** A value quoted for a PocketBase filter. */
export const pbq = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`
const same = (a?: string, b?: string) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase()

/** Names of every device and guest of the inventory, for the fields that point at one. */
export function useNames() {
  const hw = useApi("/api/c/hardware?sort=name&perPage=500&fields=name", { poll: false })
  const va = useApi("/api/c/virtual_assets?sort=name&perPage=500&fields=name", { poll: false })
  return [...new Set([...(hw.data?.items ?? []), ...(va.data?.items ?? [])].map((r: any) => r.name as string))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
}

const size = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`)

/** An image served by this server, shown through the relay too. */
function FileImg({ path, className, style }: { path: string; className?: string; style?: React.CSSProperties }) {
  const src = useFileUrl(path)
  return src ? <img src={src} alt="" className={className} style={style} /> : <span className={`inline-block bg-raised ${className ?? ""}`} style={style} />
}

/** Invoices, photos, manuals and exported configurations kept with a record. */
export function Attachments({ coll, id }: { coll: string; id: string }) {
  const { data, reload, error } = useApi(`/api/c/attachments?filter=${encodeURIComponent(`coll = ${pbq(coll)} && record = ${pbq(id)}`)}&sort=-created&perPage=200`, { poll: false })
  const [note, setNote] = useState("")
  const [over, setOver] = useState(false)
  const rows: any[] = data?.items ?? []
  const send = async (files: FileList | null | undefined) => {
    if (!files?.length) return
    setNote(t("Sending…"))
    try {
      for (const f of files) await upload(`/api/attachments/${coll}/${id}`, f)
      setNote("")
    } catch (e) { setNote((e as Error).message) }
    reload()
  }
  const remove = async (a: any) => { if (await ask(t("Delete {name}?", { name: a.name }), { action: "Delete", danger: true })) { await api(`/api/c/attachments/${a.id}`, { method: "DELETE" }); reload() } }
  const viewable = (a: any) => /^(image\/(png|jpeg|gif|webp)|application\/pdf)$/.test(a.mime)
  return (
    <Panel title={t(rows.length === 1 ? "{n} file" : "{n} files", { n: rows.length })} flush>
      <ErrorNote>{error}</ErrorNote>
      <label onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); send(e.dataTransfer.files) }}
        className={`mx-4 mb-3 flex cursor-pointer flex-col items-center gap-1 rounded-box border border-dashed px-4 py-5 text-center has-focus-visible:outline-2 has-focus-visible:outline-accent ${over ? "border-accent bg-accent-soft" : "border-line2 hover:border-fg3"}`}>
        <PaperClipIcon className="size-6 text-fg3" aria-hidden />
        <span>{t("Drop files here or click to pick them")}</span>
        <span className="text-xs text-fg3">{t("Invoices, photos, manuals, exported configurations. Up to 50 MB each, kept on this server.")}</span>
        <input type="file" multiple className="sr-only" onChange={(e) => { send(e.target.files); e.target.value = "" }} />
      </label>
      {note && <p role="status" className="px-4 pb-3 text-fg2">{note}</p>}
      {rows.length > 0 && (
        <ul className="divide-y divide-line border-t border-line">
          {rows.map((a) => {
            const image = a.mime?.startsWith("image/") && viewable(a)
            const I = a.mime?.startsWith("image/") ? PhotoIcon : DocumentIcon
            return (
              <li key={a.id} className="flex items-center gap-3 px-4 py-2">
                {image ? <FileImg path={`/api/attachments/${a.id}`} className="size-10 shrink-0 rounded-control object-cover" /> : <span className="grid size-10 shrink-0 place-items-center rounded-control bg-raised"><I className="size-5 text-fg3" aria-hidden /></span>}
                <span className="min-w-0 flex-1">
                  {viewable(a) ? <button type="button" onClick={() => openFile(`/api/attachments/${a.id}`).catch((e) => setNote(e.message))} className="block max-w-full truncate text-left font-medium hover:text-accent">{a.name}</button> : <span className="block truncate font-medium">{a.name}</span>}
                  <span className="text-xs text-fg3">{size(a.size)} · {fmt.ago(a.created)}</span>
                </span>
                <IconButton label={t("Download {name}", { name: a.name })} icon={ArrowDownTrayIcon} onClick={() => download(`/api/attachments/${a.id}?download=true`).catch((e) => setNote(e.message))} />
                <IconButton label={t("Delete {name}", { name: a.name })} icon={TrashIcon} onClick={() => remove(a)} />
              </li>
            )
          })}
        </ul>
      )}
    </Panel>
  )
}

/** How one record leans on another, read from the source: "web depends on db". */
export const RELATION_KINDS = [
  { id: "depends_on", label: "Depends on", reverse: "Needed by", down: true },
  { id: "runs_on", label: "Runs on", reverse: "Hosts", down: true },
  { id: "powered_by", label: "Powered by", reverse: "Powers", down: true },
  { id: "uses", label: "Uses", reverse: "Used by", down: true },
  { id: "backs_up", label: "Backs up", reverse: "Backed up by", down: false },
  { id: "connected_to", label: "Connected to", reverse: "Connected to", down: false },
]

/**
 * Everything that stops when `name` stops: what depends on it, runs on it, is powered by or
 * uses it, and the guests whose Runs on names it, then the same for each of those in turn.
 * Each comes with the chain that leads to it.
 */
export function impactOf(name: string, relations: { source: string; kind: string; target: string }[], guests: { name: string; parent?: string }[]) {
  const down = new Set(RELATION_KINDS.filter((k) => k.down).map((k) => k.id))
  const seen = new Map<string, string[]>([[name.toLowerCase(), []]])
  const queue = [name]
  while (queue.length) {
    const at = queue.shift()!
    const via = seen.get(at.toLowerCase())!
    const next = [
      ...relations.filter((r) => down.has(r.kind) && same(r.target, at)).map((r) => r.source),
      ...guests.filter((g) => same(g.parent, at)).map((g) => g.name),
    ]
    for (const n of next) if (n && !seen.has(n.toLowerCase())) { seen.set(n.toLowerCase(), [...via, at]); queue.push(n) }
  }
  seen.delete(name.toLowerCase())
  return [...seen].map(([key, path]) => ({ name: [...relations.map((r) => r.source), ...guests.map((g) => g.name)].find((n) => n.toLowerCase() === key) ?? key, path }))
}

function useImpact(name: string) {
  const rel = useApi("/api/c/relations?perPage=500", { poll: false })
  const va = useApi("/api/c/virtual_assets?perPage=500&fields=name,parent", { poll: false })
  return name ? impactOf(name, rel.data?.items ?? [], va.data?.items ?? []) : []
}

/** Under an intervention's device: what will be down while it is worked on. */
export function Impact({ name }: { name: string }) {
  const hit = useImpact(name)
  if (!name || !hit.length) return null
  return <p className="rounded-box border border-warn/40 bg-warn-soft px-3 py-2 text-[13px]">{t("While {name} is down, so are: {list}", { name, list: hit.map((h) => h.name).join(", ") })}</p>
}

/** A record's links to others, both ways, and what its failure would take down. */
export function Relations({ name }: { name: string }) {
  const { data, reload, error } = useApi("/api/c/relations?perPage=500", { poll: false })
  const names = useNames()
  const [form, setForm] = useState({ kind: "depends_on", target: "", note: "" })
  const [note, setNote] = useState("")
  const all: any[] = data?.items ?? []
  const mine = all.filter((r) => same(r.source, name) || same(r.target, name))
  const hit = useImpact(name)
  const kind = (id: string) => RELATION_KINDS.find((k) => k.id === id)
  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!form.target.trim() || same(form.target, name)) return
    try { await api("/api/c/relations", { body: { source: name, ...form, target: form.target.trim() } }); setForm({ ...form, target: "", note: "" }); setNote(""); reload() } catch (err) { setNote((err as Error).message) }
  }
  const remove = async (r: any) => { await api(`/api/c/relations/${r.id}`, { method: "DELETE" }); reload() }
  return <>
    <Panel title={t("Relations")} flush help="Links between records, read from this one: depends on, runs on, backs up… The other side shows them reversed.">
      <ErrorNote>{error}</ErrorNote>
      <form onSubmit={add} className="flex flex-wrap items-end gap-2 px-4 pb-3">
        <span className="flex h-9 items-center font-medium">{name}</span>
        <div className="w-44"><Select label="Relation" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })} options={RELATION_KINDS.map((k) => ({ value: k.id, label: k.label }))} /></div>
        <label className="flex min-w-48 flex-1 flex-col gap-1"><span className="text-[13px] text-fg2">{t("Record")}</span>
          <input list="relation-names" required value={form.target} onChange={(e) => setForm({ ...form, target: e.target.value })} className="field h-9 rounded-control border border-line2 bg-raised px-3" />
          <datalist id="relation-names">{names.filter((n) => !same(n, name)).map((n) => <option key={n} value={n} />)}</datalist>
        </label>
        <label className="flex min-w-40 flex-1 flex-col gap-1"><span className="text-[13px] text-fg2">{t("Note")}</span>
          <input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} className="field h-9 rounded-control border border-line2 bg-raised px-3" /></label>
        <Button type="submit">{t("Add")}</Button>
      </form>
      {note && <p className="px-4 pb-3 text-crit">{note}</p>}
      {mine.length === 0 ? <div className="px-4 pb-4"><Empty>{t("No relation yet. Say what this record depends on, what it backs up or what powers it, to see what a failure would take down.")}</Empty></div> : (
        <Table head={["Relation", "Record", "Note", ""]}>
          {mine.map((r) => {
            const out = same(r.source, name), other = out ? r.target : r.source
            return (
              <tr key={r.id}>
                <Td className="text-fg2">{t(out ? kind(r.kind)?.label ?? r.kind : kind(r.kind)?.reverse ?? r.kind)}</Td>
                <Td className="font-medium"><Link to={`/search?q=${encodeURIComponent(other)}`} className="hover:text-accent">{other}</Link></Td>
                <Td className="text-fg2">{r.note || "—"}</Td>
                <Td className="w-12 text-right"><IconButton label={t("Delete")} icon={TrashIcon} onClick={() => remove(r)} /></Td>
              </tr>
            )
          })}
        </Table>
      )}
    </Panel>
    <Panel title={t("Impact if it stops")}>
      {hit.length === 0 ? <Empty>{t("Nothing recorded depends on it.")}</Empty> : (
        <ul className="flex flex-col gap-1.5">
          {hit.map((h) => <li key={h.name} className="flex flex-wrap items-baseline gap-2"><Status cell level="warn" label="" /><span className="font-medium">{h.name}</span>{h.path.length > 1 && <span className="text-xs text-fg3">{t("through {path}", { path: h.path.slice(1).join(" → ") })}</span>}</li>)}
        </ul>
      )}
    </Panel>
  </>
}

const SHARE_DAYS = [{ value: "7", label: "7 days" }, { value: "30", label: "30 days" }, { value: "365", label: "One year" }, { value: "0", label: "No end" }]

/** A read-only link to a record or the network map, for someone without an account. */
export function ShareButton({ coll, record = "", label }: { coll: string; record?: string; label: string }) {
  const [open, setOpen] = useState(false)
  const [days, setDays] = useState("30")
  const [url, setUrl] = useState("")
  const [error, setError] = useState("")
  const make = async () => {
    try { const r = await api("/api/shares", { body: { coll, record, label, days: Number(days) } }); setUrl(`${location.origin}/s/${r.token}`); setError("") } catch (e) { setError((e as Error).message) }
  }
  return <>
    <Button onClick={() => { setOpen(true); setUrl("") }}><ShareIcon className="size-5" aria-hidden />{t("Share")}</Button>
    {open && <Modal title="Share read-only" onClose={() => setOpen(false)}>
      <p className="text-fg2">{t("Anyone with the link sees {name} without signing in, and cannot change anything. Prices, purchase details, notes and management addresses are left out. Revoke links in Settings, Security.", { name: label })}</p>
      {url ? <><Copy text={url} /><p className="text-[13px] text-fg3">{t("Shown once: keep it now.")}</p></> : <>
        <Select label="Valid for" value={days} onChange={(e) => setDays(e.target.value)} options={SHARE_DAYS} />
        <div><Button variant="primary" onClick={make}><LinkIcon className="size-5" aria-hidden />{t("Create the link")}</Button></div>
      </>}
      <ErrorNote>{error}</ErrorNote>
    </Modal>}
  </>
}

const SHARE_COLS: Col[] = [
  { key: "label", label: "Shows", render: (s) => s.label || (s.coll === "map" ? t("Network map") : s.record) },
  { key: "coll", label: "Kind", render: (s) => t(({ hardware: "Hardware", virtual_assets: "Virtual", map: "Network map" } as Record<string, string>)[s.coll] ?? s.coll) },
  { key: "created", label: "Created", type: "date" },
  { key: "expires_at", label: "Ends", render: (s) => (s.expires_at ? fmt.date(s.expires_at) : t("Never")) },
]

/** Every read-only link given out, to revoke them. */
export function SharesSettings() {
  const { data, reload, error } = useApi("/api/c/shares?sort=-created&perPage=200", { poll: false })
  const rows: any[] = data?.items ?? []
  const revoke = async (s: any) => { if (await ask(t("Revoke this link? It stops working at once."), { action: "Revoke", danger: true })) { await api(`/api/c/shares/${s.id}`, { method: "DELETE" }); reload() } }
  return (
    <Panel title={t("Shared links")} flush help="Read-only links to a record or the network map, made with Share. They work without an account until they end or are revoked.">
      <ErrorNote>{error}</ErrorNote>
      {rows.length === 0 ? <div className="px-4 pb-4"><Empty>{t("No link shared.")}</Empty></div> : (
        <Table head={[...SHARE_COLS.map((c) => c.label), ""]}>
          {rows.map((s) => <tr key={s.id}>{SHARE_COLS.map((c) => <Td key={c.key} className={c.key === "label" ? "font-medium" : "text-fg2"}>{c.render ? c.render(s) : fmt.date(s[c.key])}</Td>)}<Td className="w-24 text-right"><Button variant="ghost" onClick={() => revoke(s)}>{t("Revoke")}</Button></Td></tr>)}
        </Table>
      )}
    </Panel>
  )
}

const PUBLIC_FIELDS = [["category", "Category"], ["type", "Type"], ["manufacturer", "Manufacturer"], ["model", "Model"], ["serial", "Serial number"], ["status", "Status"], ["location", "Location"], ["cpu", "CPU"], ["ram", "RAM"], ["storage", "Storage"], ["ports", "Network ports"], ["firmware", "OS or firmware"], ["parent", "Runs on"], ["hostname", "Hostname"], ["vcpu", "vCPU"], ["ram_mb", "RAM (MB)"], ["disk_gb", "Disk (GB)"], ["warranty_until", "Warranty until"]]

/** What a shared link shows, outside the app: no menu, no sign-in, nothing to change. */
export function PublicPage({ token }: { token: string }) {
  const { data, error } = useApi(`/api/public/${encodeURIComponent(token)}`, { poll: false })
  const r = data?.record
  return (
    <div className="flex flex-col gap-4">
      <header className="flex items-center gap-3"><Logo className="size-7" /><span className="text-fg3">{t("Shared from Nyx Manager, read-only")}</span></header>
      {error ? <Panel title={t("Link unavailable")}><p className="text-fg2">{t("This link does not exist or has expired.")}</p></Panel> : !data ? <Empty>{t("Loading…")}</Empty> : data.kind === "map" ? (
        <Panel title={data.label || t("Network map")}><img alt={t("Network map")} className="w-full" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(data.svg)}`} /></Panel>
      ) : <>
        <h1 className="text-2xl font-medium">{r.name}</h1>
        <Panel title={t("Details")}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
            {PUBLIC_FIELDS.filter(([k]) => r[k]).map(([k, label]) => <div key={k} className="contents"><dt className="text-fg2">{t(label)}</dt><dd>{k.endsWith("_until") ? fmt.date(r[k]) : String(r[k])}</dd></div>)}
          </dl>
          {r.tags && <div className="mt-3"><TagList tags={r.tags} /></div>}
        </Panel>
        {data.components?.length > 0 && <Panel title={t("Components")} flush><Table head={["Name", "Type", "Model", "Capacity", "Slot"]}>{data.components.map((c: any, i: number) => <tr key={i}><Td className="font-medium">{c.name}</Td><Td>{t(c.type || "—")}</Td><Td>{c.model || "—"}</Td><Td>{c.capacity || "—"}</Td><Td>{c.slot || "—"}</Td></tr>)}</Table></Panel>}
        {data.ports?.length > 0 && <Panel title={t("Network ports")} flush><Table head={["Port", "Speed", "VLAN"]}>{data.ports.map((p: any, i: number) => <tr key={i}><Td className="font-medium">{p.name}</Td><Td>{p.speed || "—"}</Td><Td>{p.vlan || "—"}</Td></tr>)}</Table></Panel>}
        {data.guests?.length > 0 && <Panel title={t("Runs here")} flush><Table head={["Name", "Type", "Status"]}>{data.guests.map((g: any, i: number) => <tr key={i}><Td className="font-medium">{g.name}</Td><Td>{g.type}</Td><Td>{g.status || "—"}</Td></tr>)}</Table></Panel>}
      </>}
    </div>
  )
}

/** One printed label: a QR code that opens the record, and what identifies it at a glance. */
export interface Label { key: string; title: string; lines: string[]; url?: string }

/** Labels laid out on a sheet; only the sheet prints. */
export function LabelSheet({ labels, large }: { labels: Label[]; large?: boolean }) {
  // Printed from a copy straight under <body>: the app's layout, scroll areas and dark
  // background stay out of the page, so the labels print alone and start on page one.
  return <>{sheet(labels, large)}{createPortal(<div className="print-root">{sheet(labels, large)}</div>, document.body)}</>
}

function sheet(labels: Label[], large?: boolean) {
  return (
    <div className="grid gap-2 bg-white p-2 text-black" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${large ? "90mm" : "62mm"}, 1fr))` }}>
      {labels.map((l) => (
        <div key={l.key} className="flex break-inside-avoid items-center gap-3 rounded border border-black/30 p-2" style={{ minHeight: large ? "38mm" : "26mm" }}>
          {l.url && <FileImg path={`/api/qr?text=${encodeURIComponent(l.url)}`} style={{ width: large ? "32mm" : "21mm", height: large ? "32mm" : "21mm" }} />}
          <div className="min-w-0">
            <div className={`${large ? "text-lg" : "text-sm"} font-bold leading-tight`}>{l.title}</div>
            {l.lines.filter(Boolean).map((x, i) => <div key={i} className="truncate text-[11px] leading-snug">{x}</div>)}
          </div>
        </div>
      ))}
    </div>
  )
}

/** Labels with a QR code for devices and guests, to stick on them: the code opens their page. */
export function Labels() {
  const hw = useApi("/api/c/hardware?sort=name&perPage=500", { poll: false })
  const va = useApi("/api/c/virtual_assets?sort=name&perPage=500", { poll: false })
  const [picked, setPicked] = useState<Set<string>>(() => new Set(new URLSearchParams(location.search).getAll("id")))
  const [large, setLarge] = useState(false)
  // nyx:// codes open the iPhone app straight from the Camera; https ones open the browser.
  const [toApp, setToApp] = useState(() => localStorage.getItem("nyx.labels.app") === "1")
  const pick = (on: boolean) => { setToApp(on); localStorage.setItem("nyx.labels.app", on ? "1" : "0") }
  const target = (path: string) => (toApp && appLink(path, location.origin)) || location.origin + path
  const [query, setQuery] = useState("")
  const all = [
    ...(hw.data?.items ?? []).map((h: any): Label => ({ key: h.id, title: h.name, lines: [[h.manufacturer, h.model].filter(Boolean).join(" "), h.serial && `S/N ${h.serial}`, h.mgmt_ip], url: target(`/hardware/${h.id}`) })),
    ...(va.data?.items ?? []).map((g: any): Label => ({ key: g.id, title: g.name, lines: [g.hostname, g.ip, g.parent && t("on {name}", { name: g.parent })], url: target(`/virtual/${g.id}`) })),
  ]
  const needle = query.trim().toLowerCase()
  const shown = all.filter((l) => !needle || [l.title, ...l.lines].some((x) => x?.toLowerCase().includes(needle)))
  const chosen = all.filter((l) => picked.has(l.key))
  const toggle = (k: string) => setPicked((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n })
  return <>
    <PageHeader title={t("Labels")} subtitle={t("{n} chosen", { n: chosen.length })} actions={<Button variant="primary" disabled={!chosen.length} onClick={() => print()}><PrinterIcon className="size-5" aria-hidden />{t("Print")}</Button>} />
    <Section>
      <div className="grid items-start gap-4 lg:grid-cols-[320px_1fr]">
        <Panel title={t("Records")} flush>
          <div className="flex flex-col gap-2 px-4 pb-3">
            <input aria-label={t("Search")} placeholder={t("Search…")} value={query} onChange={(e) => setQuery(e.target.value)} className="field h-9 rounded-control border border-line2 bg-raised px-3" />
            <div className="flex gap-2"><Button variant="ghost" onClick={() => setPicked(new Set(shown.map((l) => l.key)))}>{t("All shown")}</Button><Button variant="ghost" onClick={() => setPicked(new Set())}>{t("None")}</Button></div>
            <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" checked={large} onChange={(e) => setLarge(e.target.checked)} className="size-4 accent-[var(--color-accent)]" />{t("Large labels")}</label>
            <label className="flex items-start gap-2 text-[13px]"><input type="checkbox" checked={toApp} onChange={(e) => pick(e.target.checked)} className="mt-0.5 size-4 accent-[var(--color-accent)]" /><span>{t("Open in the Nyx iPhone app")}<span className="block text-xs text-fg3">{t("The iPhone Camera then opens the record in the app. Other phones cannot read these codes.")}</span></span></label>
          </div>
          <ul className="max-h-[60vh] overflow-y-auto border-t border-line">
            {shown.map((l) => <li key={l.key}><label className="flex cursor-pointer items-center gap-3 px-4 py-2 hover:bg-raised"><input type="checkbox" checked={picked.has(l.key)} onChange={() => toggle(l.key)} className="size-4 accent-[var(--color-accent)]" /><span className="min-w-0"><span className="block truncate">{l.title}</span><span className="block truncate text-xs text-fg3">{l.lines.filter(Boolean).join(" · ")}</span></span></label></li>)}
          </ul>
        </Panel>
        <Panel title={t("Preview")}>
          {chosen.length ? <LabelSheet labels={chosen} large={large} /> : <Empty>{t("Pick the records to label. Each code opens the record's page in Nyx, from a phone on the same network.")}</Empty>}
        </Panel>
      </div>
    </Section>
  </>
}

const RUNBOOK_COLS: Col[] = [
  { key: "title", label: "Title", required: true, hint: "Such as Restart the cluster, or Replace a ZFS disk." },
  { key: "assets", label: "Applies to", type: "tags", hint: "The devices or guests it is about, by name: it shows on their page." },
  { key: "tags", label: "Tags", type: "tags" },
  { key: "updated", label: "Updated", listOnly: true, render: (r) => fmt.ago(r.updated) },
  { key: "body", label: "Step by step", formOnly: true, section: "Procedure", input: (v, set) => (
    <textarea aria-label={t("Step by step")} rows={22} value={v} onChange={(e) => set(e.target.value)} spellCheck={false}
      placeholder={"# Before\n- [ ] Warn the users\n\n# Steps\n1. Put the node in maintenance\n2. `zpool replace tank sdb`"}
      className="field w-full rounded-control border border-line2 bg-raised p-3 font-mono text-[13px] leading-relaxed" />
  ) },
]

export const Runbooks = () => <CrudPage title={t("Runbooks")} singular="runbook" collection="runbooks" cols={RUNBOOK_COLS} sort="title" path="/runbooks" />

export function RunbookRecord({ id }: { id: string }) {
  const aside = (form: any) => <Panel title={t("Preview")}>{form.body?.trim() ? <Markdown source={form.body} /> : <Empty>{t("Write the steps in Markdown: # headings, - [ ] checklists, 1. numbered steps, `commands` and ``` blocks of code.")}</Empty>}</Panel>
  const tabs = [{ id: "Files", label: "Files", render: (_: any, row: any) => <Attachments coll="runbooks" id={row.id} /> }]
  return <RecordPage title={t("Runbooks")} singular="runbook" collection="runbooks" cols={RUNBOOK_COLS} path="/runbooks" id={id} aside={aside} tabs={tabs} history />
}

/** On a device's page: the runbooks that name it, to read in place. */
export function DeviceRunbooks({ name }: { name: string }) {
  const { data, error } = useApi("/api/c/runbooks?sort=title&perPage=500", { poll: false })
  const [open, setOpen] = useState<string>()
  const rows = (data?.items ?? []).filter((r: any) => splitTags(r.assets).some((a) => same(a, name)))
  return (
    <Panel title={t(rows.length === 1 ? "{n} runbook" : "{n} runbooks", { n: rows.length })} flush>
      <ErrorNote>{error}</ErrorNote>
      {rows.length === 0 ? <div className="px-4 pb-4"><Empty>{t("No runbook names this record. Write one under Work, Runbooks, and list it in Applies to.")}</Empty></div> : (
        <ul className="divide-y divide-line">
          {rows.map((r: any) => (
            <li key={r.id} className="px-4 py-2">
              <div className="flex items-center gap-3">
                <BookOpenIcon className="size-5 shrink-0 text-fg3" aria-hidden />
                <button type="button" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? undefined : r.id)} className="min-h-9 flex-1 text-left font-medium hover:text-accent">{r.title}</button>
                <Link to={`/runbooks/${r.id}`} className="text-[13px] text-accent">{t("Edit")}</Link>
              </div>
              {open === r.id && <div className="mt-2 rounded-box border border-line bg-bg p-4"><Markdown source={r.body ?? ""} /></div>}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

