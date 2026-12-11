import { ArrowDownTrayIcon, ArrowPathIcon, CheckCircleIcon, ClipboardDocumentListIcon, PrinterIcon } from "@heroicons/react/24/outline"
import { useState } from "react"
import { Button, Empty, ErrorNote, Modal, Panel, Select, Skeleton, Status, Table, Td, TextArea } from "../ui/components"
import { type Col, CrudPage, RecordForm } from "../ui/crud"
import { t, tn } from "../ui/i18n"
import { api, fmt, sortRows, useApi } from "../ui/lib"
import { Link, PageHeader, Section } from "../ui/shell"
import { DnsTopologyLoaded } from "./dns-topology"
import { LabelSheet } from "./records"

const TYPES = ["A", "AAAA", "CNAME", "PTR", "TXT", "MX", "SRV", "NS"]

const DNS_COLS: Col[] = [
  { key: "name", label: "Name", required: true, mono: true, hint: "The full name, such as nas.home.lan." },
  { key: "type", label: "Type", type: "select", options: TYPES },
  { key: "value", label: "Value", mono: true, hint: "An address for A and AAAA, a name for CNAME." },
  { key: "zone", label: "Zone", suggest: true, hint: "Such as home.lan." },
  { key: "source", label: "Kept in", suggest: ["Pi-hole", "AdGuard Home", "NextDNS", "Unbound", "dnsmasq", "OPNsense", "pfSense", "Bind", "Technitium", "Cloudflare", "Router"], hint: "The server that answers for it." },
  { key: "ttl", label: "TTL", type: "number", formOnly: true },
  { key: "note", label: "Note", formOnly: true },
]

/**
 * Local DNS entries from a pasted file: hosts files and Pi-hole's custom.list (`10.0.0.5 nas
 * nas.lan`), dnsmasq and AdGuard Home rules (`address=/nas.lan/10.0.0.5`), and AdGuard
 * rewrites as `nas.lan 10.0.0.5`. Comments and blank lines are skipped.
 */
export function parseHosts(text: string): { name: string; type: string; value: string }[] {
  const out: { name: string; type: string; value: string }[] = []
  const isIp = (s: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s) || (s.includes(":") && /^[0-9a-f:.]+$/i.test(s))
  const add = (name: string, value: string) => {
    if (!name || name === "localhost" || !isIp(value) || out.some((o) => o.name === name && o.value === value)) return
    out.push({ name, type: value.includes(":") ? "AAAA" : "A", value })
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim()
    if (!line) continue
    const dnsmasq = /^(?:address|host-record)=\/?([^/,]+)[/,]([^,\s]+)/.exec(line)
    if (dnsmasq) { add(dnsmasq[1], dnsmasq[2]); continue }
    const [first, ...rest] = line.split(/\s+/)
    if (isIp(first)) rest.forEach((n) => add(n, first))
    else if (rest.length === 1 && isIp(rest[0])) add(first, rest[0])
  }
  return out
}

/** Records pasted from a DNS server's file, shown as a table before they are added. */
function HostsImport({ onDone, onClose }: { onDone: () => void; onClose: () => void }) {
  const [text, setText] = useState("")
  const [source, setSource] = useState("Pi-hole")
  const [note, setNote] = useState("")
  const found = parseHosts(text)
  const run = async () => {
    let n = 0
    for (const r of found) { try { await api("/api/c/dns_records", { body: { ...r, source, zone: r.name.split(".").slice(1).join(".") } }); n++ } catch { /* counted below */ } }
    setNote(t("{n} of {total} added.", { n, total: found.length }))
    setText("")
    onDone()
  }
  return (
    <Modal title={t("Paste local DNS entries")} onClose={onClose} wide>
      <div className="flex flex-col gap-3">
        <TextArea label="Entries" rows={5} className="font-mono" value={text} onChange={(e) => setText(e.target.value)} hint="A hosts file or Pi-hole's custom.list (10.0.0.5 nas.lan), dnsmasq or AdGuard Home lines (address=/nas.lan/10.0.0.5)." />
        {found.length > 0 && (
          <div className="max-h-60 overflow-y-auto rounded-box border border-line">
            <Table head={["Name", "Type", "Value"]}>
              {found.map((r) => <tr key={r.name + r.value}><Td mono>{r.name}</Td><Td>{r.type}</Td><Td mono className="text-fg2">{r.value}</Td></tr>)}
            </Table>
          </div>
        )}
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-48"><Select label="Kept in" value={source} onChange={(e) => setSource(e.target.value)} options={["Pi-hole", "AdGuard Home", "dnsmasq", "Unbound", "Router", "Other"]} /></div>
          <Button variant="primary" disabled={!found.length} onClick={run}>{t("Add {n} records", { n: found.length })}</Button>
          <span role="status" className="text-fg2">{note}</span>
        </div>
      </div>
    </Modal>
  )
}

/** Whether each record resolves as written and agrees with the IPAM. */
function DnsCheck({ records }: { records: any[] }) {
  const [result, setResult] = useState<any[]>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const run = async () => { setBusy(true); try { setResult(await api("/api/dns/check", { method: "POST" })); setError("") } catch (e) { setError((e as Error).message) } setBusy(false) }
  const bad = (result ?? []).filter((r) => r.problems.length)
  const name = (id: string) => records.find((r) => r.id === id)
  return (
    <div className="flex flex-col gap-3" title={t("Resolves every A, AAAA and CNAME record with the manager's own resolver, and compares the addresses with the IPAM.")}>
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-3"><Button onClick={run} disabled={busy}>{t(busy ? "Checking…" : "Check the records")}</Button>{result && !bad.length && <span className="inline-flex items-center gap-1 text-ok"><CheckCircleIcon className="size-5" aria-hidden />{t("Every record agrees.")}</span>}</div>
        <ErrorNote>{error}</ErrorNote>
        {bad.length > 0 && <ul className="flex flex-col gap-1.5">{bad.map((r) => <li key={r.id} className="flex items-baseline gap-2"><Status cell level="warn" label="" /><span className="font-mono text-[13px]">{name(r.id)?.name}</span><span className="text-fg2">{r.problems.map(tn).join(" · ")}</span></li>)}</ul>}
      </div>
    </div>
  )
}

type SyncRow = { target: string; label: string; imported?: number; updated?: number; pushed?: number; removed?: number; errors: string[] }

/** The last two-way sync with NextDNS, and a button to run one. */
function DnsSync({ last, onSynced }: { last?: { at?: string; report?: SyncRow[] }; onSynced: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const run = async () => { setBusy(true); try { await api("/api/dns/sync", { method: "POST" }); setError(""); onSynced() } catch (e) { setError((e as Error).message) } setBusy(false) }
  const rows = last?.report ?? []
  return (
    <div className="flex flex-col gap-3" title={t("Records kept in NextDNS follow its rewrites, both ways, every 5 minutes and after each change here. Set it up in Settings, Integrations.")}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={run} disabled={busy}><ArrowPathIcon className={`size-5 ${busy ? "animate-spin" : ""}`} aria-hidden />{t(busy ? "Syncing…" : "Sync now")}</Button>
          {last?.at && <span className="text-fg2">{t("Last sync {time}", { time: fmt.ago(last.at) })}</span>}
        </div>
        <ErrorNote>{error}</ErrorNote>
        {last && !rows.length && <p className="text-fg2">{t("Nothing to sync: set up NextDNS rewrites in Settings, Integrations.")}</p>}
        {rows.length > 0 && <ul className="flex flex-col gap-1.5">{rows.map((r) => (
          <li key={r.target} className="flex flex-col gap-0.5">
            <span className="flex items-baseline gap-2"><Status cell level={r.errors.length ? "warn" : "ok"} label="" /><span className="font-medium">{r.label}</span>
              <span className="text-fg2">{t("{imported} imported · {updated} updated · {pushed} sent · {removed} removed", { imported: r.imported ?? 0, updated: r.updated ?? 0, pushed: r.pushed ?? 0, removed: r.removed ?? 0 })}</span></span>
            {r.errors.map((e, i) => <span key={i} className="pl-5 text-[13px] text-warn">{tn(e)}</span>)}
          </li>))}</ul>}
      </div>
    </div>
  )
}

/** The local DNS records, where they are kept, and whether they agree with reality and the IPAM. */
export function Dns() {
  const { data, reload } = useApi("/api/c/dns_records?perPage=500", { poll: false })
  const sync = useApi("/api/dns/sync", { poll: false })
  const rows: any[] = data?.items ?? []
  // A change here reaches NextDNS and the proxies at once, not at the next round.
  const changed = () => { reload(); api("/api/dns/sync", { method: "POST" }).then(sync.reload, sync.reload) }
  const [pasting, setPasting] = useState(false)
  return <CrudPage title={t("DNS records")} heading={t("DNS")} singular="DNS record" collection="dns_records" cols={DNS_COLS} defaults={{ type: "A" }} facet="type" importable onChanged={changed}
    actions={<Button onClick={() => setPasting(true)}><ClipboardDocumentListIcon className="size-5" aria-hidden />{t("Paste a hosts file")}</Button>}
    extra={<>
      {pasting && <HostsImport onDone={changed} onClose={() => setPasting(false)} />}
      <Panel title={t("Topology")} help="Each record from the server that keeps it to what it points to: the machine holding the address, after the IPAM and the inventory, or the name a CNAME leads to. Also on the network map, under DNS.">
        {data ? <DnsTopologyLoaded records={rows} /> : <Skeleton lines={5} />}
      </Panel>
      <Panel title={t("Sync and check")}>
        <div className="grid items-start gap-6 lg:grid-cols-2"><DnsSync last={sync.data} onSynced={() => { sync.reload(); reload() }} /><DnsCheck records={rows} /></div>
      </Panel>
    </>} />
}

export const CABLE_COLORS: Record<string, string> = { Blue: "#2563eb", Yellow: "#eab308", Green: "#16a34a", Red: "#dc2626", Orange: "#ea580c", Purple: "#9333ea", Grey: "#6b7280", White: "#f3f4f6", Black: "#111827", Pink: "#db2777" }

/** Each cable once: a port and the port its `peer` names, whichever side holds the link. */
export function cablesOf(ports: any[]) {
  const seen = new Set<string>()
  const out: { a: any; b: any }[] = []
  for (const p of ports) {
    const q = ports.find((x) => x.id === p.peer) ?? ports.find((x) => x.peer === p.id)
    if (!q || seen.has(p.id) || seen.has(q.id)) continue
    seen.add(p.id); seen.add(q.id)
    out.push({ a: p, b: q })
  }
  return out
}

const CABLE_FORM: Col[] = [
  { key: "cable_label", label: "Label", hint: "What is written on the cable, such as C-012." },
  { key: "cable_color", label: "Colour", type: "select", options: Object.keys(CABLE_COLORS) },
  { key: "cable_length", label: "Length", suggest: ["0.25 m", "0.5 m", "1 m", "2 m", "3 m", "5 m", "10 m"] },
]

/** Every cable between two ports, patch panels laid out port by port, labels and CSV out. */
export function Cabling() {
  const ports = useApi("/api/c/ports?sort=name&perPage=500", { poll: false })
  const hw = useApi("/api/c/hardware?sort=name&perPage=500", { poll: false })
  const [edit, setEdit] = useState<{ a: any; b: any }>()
  const [printing, setPrinting] = useState(false)
  const all: any[] = ports.data?.items ?? []
  const devices: any[] = hw.data?.items ?? []
  const dev = (id: string) => devices.find((h) => h.id === id)
  const end = (p: any) => `${dev(p.device)?.name ?? "?"} · ${p.name}`
  const cables = sortRows(cablesOf(all), (c) => c.a.cable_label || c.b.cable_label || end(c.a))
  const label = (c: { a: any; b: any }) => c.a.cable_label || c.b.cable_label
  const color = (c: { a: any; b: any }) => c.a.cable_color || c.b.cable_color
  const length = (c: { a: any; b: any }) => c.a.cable_length || c.b.cable_length
  const panels = devices.filter((h) => h.category === "Patch panel")
  const csv = () => {
    const q = (s: string) => `"${String(s ?? "").replace(/"/g, '""')}"`
    const lines = [["Label", "From device", "From port", "To device", "To port", "Colour", "Length", "Speed"].join(","), ...cables.map((c) => [label(c), dev(c.a.device)?.name, c.a.name, dev(c.b.device)?.name, c.b.name, color(c), length(c), c.a.speed || c.b.speed].map(q).join(","))]
    const a = document.createElement("a")
    a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }))
    a.download = "nyx-cables.csv"
    a.click()
    URL.revokeObjectURL(a.href)
  }
  // A cable's details are kept on both of its ports, so either side shows them.
  const save = async (form: any) => { const body = { cable_label: form.cable_label, cable_color: form.cable_color, cable_length: form.cable_length }; await api(`/api/c/ports/${edit!.b.id}`, { method: "PATCH", body }) }
  return <>
    <PageHeader title={t("Cabling")} subtitle={t("{n} cables", { n: cables.length })} onRefresh={() => { ports.reload(); hw.reload() }} actions={<>
      <Button onClick={csv} disabled={!cables.length}><ArrowDownTrayIcon className="size-5" aria-hidden />CSV</Button>
      <Button onClick={() => setPrinting(!printing)} disabled={!cables.length}><PrinterIcon className="size-5" aria-hidden />{t("Cable labels")}</Button>
    </>} />
    {edit && <RecordForm cols={CABLE_FORM} row={edit.a} collection="ports" title={t("Cable {from} ↔ {to}", { from: end(edit.a), to: end(edit.b) })} onSaved={save} onDone={() => { setEdit(undefined); ports.reload() }} />}
    <Section>
      {printing && <Panel title={t("Cable labels")} actions={[{ label: "Print", onClick: () => print() }]}>
        <LabelSheet labels={cables.map((c) => ({ key: c.a.id, title: label(c) || `${end(c.a)}`, lines: [`${end(c.a)} ↔ ${end(c.b)}`, [color(c) && t(color(c)), length(c)].filter(Boolean).join(" · ")] }))} />
      </Panel>}
      <Panel title={t("Cables")} flush loading={!ports.data}>
        <ErrorNote>{ports.error}</ErrorNote>
        {cables.length === 0 ? <div className="px-5 pb-5"><Empty>{t("No cable yet. Add ports on each device's page and say what each is cabled to.")}</Empty></div> : (
          <Table head={["Label", "From", "To", "Colour", "Length", "Speed"]}>
            {cables.map((c) => (
              <tr key={c.a.id} className="cursor-pointer hover:bg-raised" onClick={(e) => { if (!(e.target as HTMLElement).closest("a")) setEdit(c) }}>
                <Td mono className="font-medium">{label(c) || <span className="text-fg3">—</span>}</Td>
                <Td><Link to={`/hardware/${c.a.device}#${encodeURIComponent("Network ports")}`} className="hover:text-accent">{end(c.a)}</Link></Td>
                <Td><Link to={`/hardware/${c.b.device}#${encodeURIComponent("Network ports")}`} className="hover:text-accent">{end(c.b)}</Link></Td>
                <Td>{color(c) ? <span className="inline-flex items-center gap-2"><span className="size-3 rounded-full border border-line2" style={{ background: CABLE_COLORS[color(c)] ?? color(c) }} />{t(color(c))}</span> : "—"}</Td>
                <Td className="text-fg2">{length(c) || "—"}</Td>
                <Td className="text-fg2">{c.a.speed || c.b.speed || "—"}</Td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>
      {panels.map((p) => {
        const mine = sortRows(all.filter((x) => x.device === p.id), (x) => x.name.padStart(6, "0"))
        return (
          <Panel key={p.id} title={t("Patch panel {name}", { name: p.name })}>
            {mine.length === 0 ? <Empty>{t("No port on this panel yet.")}</Empty> : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-2">
                {mine.map((x) => {
                  const c = cables.find((k) => k.a.id === x.id || k.b.id === x.id)
                  const far = c && (c.a.id === x.id ? c.b : c.a)
                  return (
                    <div key={x.id} className={`flex flex-col gap-0.5 rounded-box border p-2 text-[13px] ${far ? "border-line2 bg-raised" : "border-dashed border-line text-fg3"}`} style={far && color(c!) ? { borderLeft: `4px solid ${CABLE_COLORS[color(c!)] ?? "var(--color-line2)"}` } : undefined}>
                      <span className="font-mono font-medium">{x.name}</span>
                      <span className="truncate">{far ? end(far) : t("Free")}</span>
                    </div>
                  )
                })}
              </div>
            )}
          </Panel>
        )
      })}
    </Section>
  </>
}
