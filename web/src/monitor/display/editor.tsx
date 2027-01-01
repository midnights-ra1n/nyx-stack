import { ArrowDownIcon, ArrowTopRightOnSquareIcon, ArrowUpIcon, Cog6ToothIcon, PlusIcon, TrashIcon } from "@heroicons/react/24/outline"
import { useEffect, useRef, useState } from "react"
import { Button, Check, type Choice, Copy, Dropdown, Empty, ErrorNote, IconButton, Input, Modal, Panel, Select, Status, Table, Tabs, Td, TextArea, ask } from "../../ui/components"
import { api, useApi, useMedia } from "../../ui/lib"
import { relayKey } from "../../ui/relay"
import { Link, navigate, PageHeader, Section } from "../../ui/shell"
import { addPanel, BURSTS, burstFits, FLASH_PARTS, LEVEL_SPEEDS, parseSpeed, RATES, type Box, type Item, type PageConfig, PANEL_TYPES, type PanelCfg, place, slugify, template } from "./model"
import { PIPELINE_VIEWS } from "../../ui/pipelines"
import { DashPanel } from "./panels"
import { PERIODS as NEXTDNS_PERIODS } from "../../ui/nextdns"
import { Grid } from "./viewer"
import { t } from "../../ui/i18n"
import { themeVars } from "../../ui/theme"

const MAX_LOGO = 256 * 1024
// A wall reads sealed through the relay like the rest of the interface, so its link
// carries the relay key when this page came that way. Status pages are public.
const pageUrl = (p: any) => `${location.origin}/${p.kind}/${p.slug}${p.kind === "wall" ? `#key=${p.access_key}${relayKey() ? `&relay=${relayKey()}` : ""}` : ""}`
const KINDS = [{ value: "status", label: "Public status page" }, { value: "wall", label: "Wall display" }]
const STARTS = [{ value: "standard", label: "The usual panels" }, { value: "map", label: "A live map of the homelab" }, { value: "small", label: "A small 7-inch screen" }]

const HOST_METRICS = [["cpu", "CPU"], ["mem", "Memory"], ["swap", "Swap"], ["disk", "Fullest disk"], ["temp", "Temperature"], ["rx", "Network in"], ["tx", "Network out"]]
const PROBE_METRICS = [["latency", "Latency"], ["cert_days", "Certificate days left"]]
const COUNTS = [["online", "Number online"], ["down", "Number down"], ["containers", "Running containers"], ["availability", "Availability, 90 days"], ["alerts", "Open alerts"]]
const SERIES = [["cpu", "CPU"], ["mem", "Memory"], ["disk", "Disk"], ["temp", "Temperature"], ["rx", "Network in"], ["tx", "Network out"], ["latency", "Probe latency"]]

function NewPage({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({ name: "", kind: "status", slug: "", start: "standard" })
  const [error, setError] = useState("")
  const slug = f.slug || slugify(f.name)
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    try {
      const page = await api("/api/pages", { body: { name: f.name, kind: f.kind, slug, config: template(f.kind as any, f.name, f.start) } })
      navigate(`/pages/${page.id}`)
    } catch (err) { setError((err as Error).message) }
  }
  return (
    <Modal title={t("New page")} onClose={onDone}>
      <form className="flex flex-col gap-4" onSubmit={save}>
        <Input label="Name" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <Select label="Type" value={f.kind} options={KINDS} onChange={(e) => setF({ ...f, kind: e.target.value })} />
        <Select label="Start from" value={f.start} options={f.kind === "wall" ? STARTS : STARTS.slice(0, 2)} onChange={(e) => setF({ ...f, start: e.target.value })} />
        <Input label="Address" required value={slug} className="font-mono" onChange={(e) => setF({ ...f, slug: e.target.value })} hint={`${location.origin}/${f.kind}/${slug}`} />
        <p className="text-fg2">{t(f.kind === "wall" ? "Fills the screen, or scrolls if you choose so in Appearance. Opens with a private link, no sign-in needed." : "Anyone with the address can read it once published. It shows only what you pick.")}</p>
        <ErrorNote>{error}</ErrorNote>
        <div><Button variant="primary" type="submit">{t("Create")}</Button></div>
      </form>
    </Modal>
  )
}

export function PagesList() {
  const { data, reload, error } = useApi<any[]>("/api/pages", { poll: false })
  const [adding, setAdding] = useState(false)
  const remove = async (p: any) => { if (await ask(t("Delete {name}? Its address stops working.", { name: p.name }), { action: "Delete", danger: true })) { await api(`/api/pages/${p.id}`, { method: "DELETE" }); reload() } }
  return (
    <>
      <PageHeader title={t("Status pages")} subtitle="Public status pages and wall displays." actions={<Button variant="primary" onClick={() => setAdding(true)}><PlusIcon className="size-5" aria-hidden />{t("New page")}</Button>} />
      <Section>
        <Panel title={t("{n} pages", { n: data?.length ?? 0 })} flush>
          <ErrorNote>{error}</ErrorNote>
          {data?.length === 0 ? <div className="px-4 pb-4"><Empty>{t("No pages yet.")}</Empty></div> : (
            <Table head={["Name", "Type", "Address", "State", ""]}>
              {data?.map((p) => (
                <tr key={p.id}>
                  <Td className="font-medium"><Link className="text-accent" to={`/pages/${p.id}`}>{p.name}</Link></Td>
                  <Td className="text-fg2">{t(p.kind === "wall" ? "Wall display" : "Status page")}</Td>
                  <Td mono>/{p.kind}/{p.slug}</Td>
                  <Td>{p.published ? <Status cell level="ok" label="Published" /> : <Status cell level="off" label="Draft" />}</Td>
                  <Td className="w-24 whitespace-nowrap text-right">
                    {p.published && <a href={pageUrl(p)} target="_blank" rel="noreferrer" aria-label={t("Open {name}", { name: p.name })} className="inline-flex size-10 items-center justify-center text-fg2 hover:text-fg"><ArrowTopRightOnSquareIcon className="size-5" aria-hidden /></a>}
                    <IconButton label="Delete" icon={TrashIcon} onClick={() => remove(p)} />
                  </Td>
                </tr>
              ))}
            </Table>
          )}
        </Panel>
      </Section>
      {adding && <NewPage onDone={() => setAdding(false)} />}
    </>
  )
}

function ItemPicker({ items, onChange, hint, groups }: { items: Item[]; onChange: (i: Item[]) => void; hint: string; groups?: boolean }) {
  const hosts = useApi<any[]>("/api/hosts", { poll: false }).data ?? []
  const probes = useApi<any[]>("/api/probes", { poll: false }).data ?? []
  const all: { kind: Item["kind"]; id: string; name: string }[] = [...hosts.map((h) => ({ kind: "host" as const, id: h.id, name: h.name })), ...probes.map((p) => ({ kind: "probe" as const, id: p.id, name: p.name }))]
  const known = [...new Set(items.map((i) => i.group?.trim()).filter(Boolean))] as string[]
  const field = "h-10 min-w-0 rounded-control border border-line2 bg-bg px-3"
  return (
    <fieldset className="col-span-full flex flex-col gap-1">
      <legend className="mb-1 text-[13px] text-fg2">{t("Shows")}</legend>
      <p className="mb-1 text-xs text-fg3">{t(hint)}{groups && <> {t("Items with the same category are listed together, under its name.")}</>}</p>
      {groups && <datalist id="nyx-page-groups">{known.map((g) => <option key={g} value={g} />)}</datalist>}
      {all.length === 0 && <Empty>{t("No hosts or probes yet.")}</Empty>}
      <ul className="flex max-h-64 flex-col gap-1 overflow-auto">
        {all.map((a) => {
          const on = items.find((i) => i.id === a.id)
          return (
            <li key={a.id} className={`grid min-h-9 max-sm:min-h-11 items-center gap-3 max-sm:grid-cols-1 ${groups ? "grid-cols-3" : "grid-cols-2"}`}>
              <Check label={`${a.name} (${a.kind})`} checked={!!on} onChange={(e) => onChange(e.target.checked ? [...items, { kind: a.kind, id: a.id, label: "" }] : items.filter((i) => i.id !== a.id))} />
              {on && <input aria-label={t("Public name for {name}", { name: a.name })} placeholder={t("Name shown here")} value={on.label} className={field} onChange={(e) => onChange(items.map((i) => (i.id === a.id ? { ...i, label: e.target.value } : i)))} />}
              {on && groups && <input aria-label={t("Category of {name}", { name: a.name })} placeholder={t("Category")} list="nyx-page-groups" maxLength={80} value={on.group ?? ""} className={field} onChange={(e) => onChange(items.map((i) => (i.id === a.id ? { ...i, group: e.target.value } : i)))} />}
            </li>
          )
        })}
      </ul>
    </fieldset>
  )
}

function metricOptions(p: PanelCfg, wall: boolean, probes: any[]) {
  if (p.type === "timeseries") return SERIES
  const readings = p.items.filter((i) => i.kind === "probe").flatMap((i) => (probes.find((x) => x.id === i.id)?.readings ?? []).map((r: any) => [`reading:${r.label}`, r.label]))
  const single = [...HOST_METRICS, ...PROBE_METRICS, ...readings, ["uptime", "Uptime, 90 days"]]
  return p.type === "stat" ? [...COUNTS.filter(([k]) => wall || k !== "alerts"), ...single] : single
}

function PanelForm({ panel, wall, onSave, onClose }: { panel: PanelCfg; wall: boolean; onSave: (p: PanelCfg) => void; onClose: () => void }) {
  const [p, setP] = useState(panel)
  const probes = useApi<any[]>("/api/probes", { poll: false }).data ?? []
  const set = (over: Partial<PanelCfg>) => setP({ ...p, ...over })
  const num = (k: keyof Box, label: string) => <Input label={label} type="number" min={0} value={p[k]} onChange={(e) => set({ [k]: Number(e.target.value) })} />
  const everything = p.type === "map" && p.metric === "all"
  const usesItems = !["overall", "text", "clock", "alerts", "tempo", "pipelines", "nextdns"].includes(p.type) && !everything
  const usesMetric = ["stat", "gauge", "bars", "timeseries"].includes(p.type)
  return (
    <Modal title={PANEL_TYPES.find((t) => t.type === p.type)?.label ?? "Panel"} onClose={onClose} wide>
      <form className="grid grid-cols-2 gap-4 max-sm:grid-cols-1" onSubmit={(e) => { e.preventDefault(); onSave(p) }}>
        <Input label="Title" value={p.title} onChange={(e) => set({ title: e.target.value })} hint="Leave empty for no title bar." />
        {usesMetric && <Select label="Metric" value={p.metric} onChange={(e) => set({ metric: e.target.value })} options={metricOptions(p, wall, probes).map(([value, label]) => ({ value, label }))} />}
        {p.type === "pipelines" && <Select label="View" value={p.metric || "list"} onChange={(e) => set({ metric: e.target.value })} options={PIPELINE_VIEWS.map((v) => ({ value: v.id, label: v.label }))} />}
        {p.type === "nextdns" && <Select label="Period" value={p.metric || "7"} onChange={(e) => set({ metric: e.target.value })} options={NEXTDNS_PERIODS} hint={wall ? undefined : "The most blocked domains only show on walls."} />}
        {p.type === "services" && <Check label="Show 90 days of uptime" checked={p.uptime} onChange={(e) => set({ uptime: e.target.checked })} />}
        {p.type === "map" && !wall && <div className="col-span-full"><Check label="Show every host and probe, including new ones" hint="Their real names become public." checked={everything} onChange={(e) => set({ metric: e.target.checked ? "all" : "", items: [] })} /></div>}
        {p.type === "text" && <div className="col-span-full"><TextArea label="Text" rows={5} value={p.text} onChange={(e) => set({ text: e.target.value })} hint="On a wall, [blink]text[/blink] blinks and [alarm]text[/alarm] flashes red." /></div>}
        {usesItems && <ItemPicker items={p.items} groups={p.type === "services" || p.type === "tiles"} onChange={(items) => set({ items })}
          hint={p.type === "incidents" ? "Outages and slowdowns of the last 90 days, with when and for how long, never what the alert said. Leave everything unticked to cover what the other panels show." : wall ? "Leave everything unticked to show all hosts and probes." : "Only what you tick is public. Give it another name to hide the real one."} />}
        <div className="col-span-full grid grid-cols-4 gap-3">{num("x", "Column")}{num("y", "Row")}{num("w", "Width")}{num("h", "Height")}</div>
        <div className="col-span-full"><Button variant="primary" type="submit">{t("Apply")}</Button></div>
      </form>
    </Modal>
  )
}

/** Drag a panel to move it, drag its corner to resize. Snaps to the grid. */
function EditGrid({ page, panels, onChange, onEdit }: { page: any; panels: PanelCfg[]; onChange: (p: PanelCfg[]) => void; onEdit: (p: PanelCfg) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: string; resize: boolean; px: number; py: number; start: PanelCfg[] } | null>(null)
  const start = (e: React.PointerEvent, id: string, resize: boolean) => {
    e.stopPropagation()
    drag.current = { id, resize, px: e.clientX, py: e.clientY, start: panels }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const move = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const cell = (box.current!.clientWidth + 8) / 24
    const [dx, dy] = [(e.clientX - d.px) / cell, (e.clientY - d.py) / 44]
    const p = d.start.find((x) => x.id === d.id)!
    onChange(place(d.start, d.id, d.resize ? { x: p.x, y: p.y, w: p.w + dx, h: p.h + dy } : { x: p.x + dx, y: p.y + dy, w: p.w, h: p.h }))
  }
  const end = () => { drag.current = null }
  const phone = useMedia("(max-width: 639px)")
  const data = Object.fromEntries((page?.panels ?? []).map((p: any) => [p.id, p]))
  return (
    <div ref={box}>
      <Grid page={{ panels }} render={(p: PanelCfg) => (
        <div className="relative h-full">
          <DashPanel p={{ ...p, ...data[p.id], title: p.title }} overall={page?.overall ?? "off"} generated={page?.generated ?? 0} />
          <div className={`absolute inset-0 rounded-panel border border-dashed border-line2 hover:border-accent ${phone ? "pointer-events-none" : "cursor-move touch-none"}`} onPointerDown={(e) => start(e, p.id, false)} onPointerMove={move} onPointerUp={end} />
          <div className="absolute right-1 top-0 flex">
            <IconButton label={t("Edit {name}", { name: p.title || p.type })} icon={Cog6ToothIcon} onClick={() => onEdit(p)} />
            <IconButton label={t("Remove {name}", { name: p.title || p.type })} icon={TrashIcon} onClick={() => onChange(panels.filter((x) => x.id !== p.id))} />
          </div>
          {!phone && <div aria-hidden className="absolute bottom-0 right-0 size-6 cursor-se-resize touch-none border-b-2 border-r-2 border-accent" onPointerDown={(e) => start(e, p.id, true)} onPointerMove={move} onPointerUp={end} />}
        </div>
      )} />
    </div>
  )
}

const RATE_LABELS: Record<string, string> = {
  never: "Never flashes", steady: "Lit, without flashing", "0.25": "Every 4 seconds", "0.5": "Every 2 seconds",
  "1": "Once a second", "1.5": "1.5 times a second", "2": "Twice a second", "2.5": "2.5 times a second",
}
const RATE_OPTIONS = Object.entries(RATE_LABELS).map(([value, label]) => ({ value, label }))
// As the monitor names them in alert keys: see `alert_type` in pages.rs.
const ALERT_KINDS = [["offline", "Not responding"], ["cpu", "CPU"], ["mem", "Memory"], ["swap", "Swap"], ["disk", "Disk space"], ["temp", "Temperature"], ["smart", "Disk health (SMART, ZFS, RAID, Btrfs)"], ["ups", "UPS on battery"], ["services", "Failed services"], ["containers", "Containers"], ["vpn", "VPN tunnels down"], ["updates", "Updates available"], ["reboot", "Restart required"], ["probe", "Probe down"], ["cert", "Certificate expiring"], ["snmp", "SNMP reading"], ["pipeline", "Pipeline failed"]]

/** How fast something flashes, then whether all the time or in bursts. */
function SpeedPick({ name, value, onChange }: { name: string; value: string; onChange: (v: string) => void }) {
  const { rate, every } = parseSpeed(value)
  const join = (r: string, e: number) => (burstFits(r, e) ? `${r}@${e}` : r)
  const rhythms = [{ value: "0", label: t("Continuously"), raw: true }, ...BURSTS.filter((e) => burstFits(rate, e)).map((e) => ({ value: String(e), label: t("3 flashes every {n} seconds", { n: e }), raw: true }))]
  return (
    <div className="flex gap-2 max-sm:flex-col">
      <div className="w-52 max-sm:w-full"><Dropdown label={t("Speed for {name}", { name })} value={rate} onChange={(r) => onChange(join(r, every))} options={RATE_OPTIONS} /></div>
      {RATES.includes(rate) && <div className="w-60 max-sm:w-full"><Dropdown label={t("Rhythm for {name}", { name })} value={String(every)} onChange={(e) => onChange(join(rate, Number(e)))} options={rhythms} /></div>}
    </div>
  )
}

/** What flashes on a wall and how: by level, then by kind of alert, host or probe, the most
 *  precise winning, and which elements may flash at all. */
function Flashing({ c, set }: { c: PageConfig; set: (o: Partial<PageConfig>) => void }) {
  const hosts = useApi<any[]>("/api/hosts", { poll: false }).data ?? []
  const probes = useApi<any[]>("/api/probes", { poll: false }).data ?? []
  const speeds = c.speeds ?? {}
  const skip = c.flash_skip ?? []
  const put = (k: string, v: string) => {
    const next = { ...speeds }
    if (v && v !== LEVEL_SPEEDS[k]) next[k] = v
    else delete next[k]
    set({ speeds: next })
  }
  const named: Choice[] = [
    ...ALERT_KINDS.map(([k, label]) => ({ value: `type:${k}`, label, group: "Kinds of alert" })),
    ...hosts.map((h) => ({ value: `host:${h.id}`, label: h.name, raw: true, group: "Hosts" })),
    ...probes.map((p) => ({ value: `probe:${p.id}`, label: p.name, raw: true, group: "Probes" })),
  ]
  const rows: (Choice & { fixed?: boolean })[] = [
    { value: "crit", label: "Critical states", group: "Level", fixed: true },
    { value: "warn", label: "Warnings", group: "Level", fixed: true },
    ...named.filter((o) => speeds[o.value]),
  ]
  return (
    <Panel title={t("Flashing")} help="Like a defibrillator, what needs you now flashes on the wall. Every alarm of the screen follows one clock, so they flash together. Pausing the wall stops it; a screen set to reduce motion shows alarms lit instead.">
      <div className="flex flex-col gap-4">
        <section className="flex flex-col gap-1">
          <h3 className="text-[13px] font-medium text-fg2">{t("Who flashes, how fast and how often")}</h3>
          <p className="text-[13px] text-fg3">{t("A kind of alert can have its own speed, and a host or a probe one above it. Never flashes keeps it still; in bursts, it flashes 3 times then waits.")}</p>
          <ul className="flex flex-col gap-1">
            {rows.map((o) => {
              const name = o.raw ? o.label : t(o.label)
              return (
                <li key={o.value} className="flex min-h-11 items-center gap-3 border-b border-line py-1 last:border-0 max-sm:flex-wrap">
                  <span className="min-w-0 flex-1 truncate">{name} <span className="text-[13px] text-fg3">{t(o.group ?? "")}</span></span>
                  <SpeedPick name={name} value={speeds[o.value] || LEVEL_SPEEDS[o.value] || "1"} onChange={(v) => put(o.value, v)} />
                  {o.fixed ? <span className="w-10" /> : <IconButton label="Remove" icon={TrashIcon} onClick={() => put(o.value, "")} />}
                </li>
              )
            })}
          </ul>
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-72 flex-1"><Select label="Add a speed for" value="" onChange={(e) => e.target.value && put(e.target.value, "2")} options={[{ value: "", label: "Choose a kind of alert, host or probe…" }, ...named.filter((o) => !speeds[o.value])]} /></div>
            <Button onClick={() => set({ speeds: { ...speeds, crit: "2", warn: "0.5" } })}>{t("Like a medical monitor")}</Button>
          </div>
          <p className="text-[13px] text-fg3">{t("A medical monitor (IEC 60601-1-8) flashes high-priority alarms 1.4 to 2.8 times a second and medium ones 0.4 to 0.8 times: critical states twice a second, warnings every 2 seconds.")}</p>
        </section>
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-[13px] font-medium text-fg2">{t("What may flash")}</legend>
          <div className="grid grid-cols-2 gap-x-4 max-sm:grid-cols-1">
            {FLASH_PARTS.map(([part, label]) => (
              <Check key={part} label={label} checked={!skip.includes(part)} onChange={(e) => set({ flash_skip: e.target.checked ? skip.filter((p) => p !== part) : [...skip, part] })} />
            ))}
          </div>
        </fieldset>
      </div>
    </Panel>
  )
}

function Appearance({ c, set, wall }: { c: PageConfig; set: (o: Partial<PageConfig>) => void; wall: boolean }) {
  const [error, setError] = useState("")
  const upload = (file?: File) => {
    if (!file) return
    if (file.size > MAX_LOGO) return setError("The logo must be under 256 KB.")
    const r = new FileReader()
    r.onload = () => { setError(""); set({ logo: String(r.result) }) }
    r.readAsDataURL(file)
  }
  return (
    <Panel title={t("Appearance")}>
      <div className="grid grid-cols-2 gap-4 max-sm:grid-cols-1">
        <Input label="Title" value={c.title} onChange={(e) => set({ title: e.target.value })} />
        <Input label="Description" value={c.description} onChange={(e) => set({ description: e.target.value })} />
        <Select label="Theme" value={c.preset} onChange={(e) => set({ preset: e.target.value })} options={[{ value: "nyx", label: "Nyx dark" }, { value: "graphite", label: "Graphite" }, { value: "light", label: "Light" }]} />
        <div className="flex items-end gap-3">
          <Input label="Accent colour" type="color" value={c.accent || "#e38b4f"} onChange={(e) => set({ accent: e.target.value })} className="w-20" />
          {c.accent && <Button variant="ghost" onClick={() => set({ accent: "" })}>{t("Use theme colour")}</Button>}
        </div>
        <Input label="Refresh every (seconds)" type="number" min={5} max={3600} value={c.refresh_s} onChange={(e) => set({ refresh_s: Number(e.target.value) })} />
        {wall && <div className="col-span-full"><Check label="Scroll instead of fitting the screen" hint="Panels keep the size set in the layout and long lists show in full. Scroll with the mouse, touch or arrow keys of a remote." checked={!!c.scroll} onChange={(e) => set({ scroll: e.target.checked })} /></div>}
        <Input label="Zoom on large screens" type="number" min={0.5} max={4} step={0.25} value={c.zoom} onChange={(e) => set({ zoom: Number(e.target.value) })} hint="Set 2 for a 4K wall display." />
        <div className="flex items-end gap-3">
          <Input label="Logo" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={(e) => upload(e.target.files?.[0])} hint="Stored in the page, so visitors never call a third party." />
          {c.logo && <><img src={c.logo} alt={t("Current logo")} className="h-10" /><Button variant="ghost" onClick={() => set({ logo: "" })}>{t("Remove")}</Button></>}
        </div>
        <Select label="Notice style" value={c.notice_level} onChange={(e) => set({ notice_level: e.target.value })} options={[{ value: "", label: "Information" }, { value: "warn", label: "Warning" }, { value: "crit", label: "Critical" }]} />
        <div className="col-span-full"><TextArea label="Notice" rows={2} value={c.notice} onChange={(e) => set({ notice: e.target.value })} hint="Shown at the top, for maintenance or an ongoing incident. On a wall, [blink]text[/blink] blinks and [alarm]text[/alarm] flashes red." /></div>
        <div className="col-span-full"><Input label="Footer" value={c.footer} onChange={(e) => set({ footer: e.target.value })} /></div>
        <ErrorNote>{error}</ErrorNote>
      </div>
    </Panel>
  )
}

/** A Grafana-style playlist: this wall, then the ticked pages in the order set here. */
function Rotation({ c, set, others, onCreated }: { c: PageConfig; set: (o: Partial<PageConfig>) => void; others: any[]; onCreated: () => void }) {
  const picked = (c.rotate ?? []).filter((id) => others.some((p) => p.id === id))
  const [name, setName] = useState("")
  const [error, setError] = useState("")
  const move = (i: number, by: number) => { const r = [...picked]; [r[i], r[i + by]] = [r[i + by], r[i]]; set({ rotate: r }) }
  const create = async (e: React.FormEvent) => {
    e.preventDefault()
    try {
      const page = await api("/api/pages", { body: { name, kind: "wall", slug: slugify(name), config: template("wall", name) } })
      // Published at once: a draft is skipped by the rotation. Its own link stays private.
      await api(`/api/pages/${page.id}`, { method: "PATCH", body: { published: true } })
      set({ rotate: [...picked, page.id] }); setName(""); setError(""); onCreated()
    } catch (err) { setError((err as Error).message) }
  }
  const unpicked = others.filter((p) => !picked.includes(p.id))
  return (
    <Panel title={t("Pages")}>
      <div className="flex flex-col gap-4">
        <p className="text-fg2">{t("The screen shows this wall, then each page below in this order, then starts over. Arrows and dots at the top of the screen jump between pages, as do the arrow keys. Its private link is enough for all of them.")}</p>
        {picked.length > 0 && (
          <ol className="flex flex-col divide-y divide-line">
            {picked.map((id, i) => {
              const p = others.find((x) => x.id === id)
              return (
                <li key={id} className="flex min-h-11 items-center gap-2">
                  <span className="w-6 text-fg3">{i + 2}</span>
                  <span className="min-w-0 flex-1 truncate"><Link className="text-accent" to={`/pages/${id}`}>{p.name}</Link>{!p.published && <span className="ml-2 text-xs text-warn">{t("Draft: skipped until published")}</span>}</span>
                  <IconButton label={t("Move {name} up", { name: p.name })} icon={ArrowUpIcon} disabled={i === 0} onClick={() => move(i, -1)} />
                  <IconButton label={t("Move {name} down", { name: p.name })} icon={ArrowDownIcon} disabled={i === picked.length - 1} onClick={() => move(i, 1)} />
                  <IconButton label={t("Remove {name} from the rotation", { name: p.name })} icon={TrashIcon} onClick={() => set({ rotate: picked.filter((x) => x !== id) })} />
                </li>
              )
            })}
          </ol>
        )}
        <form className="flex flex-wrap items-end gap-3" onSubmit={create}>
          <div className="w-64 max-sm:w-full"><Input label="New page" required value={name} onChange={(e) => setName(e.target.value)} placeholder={t("Storage, Network…")} /></div>
          <Button type="submit"><PlusIcon className="size-5" aria-hidden />{t("Add a page")}</Button>
        </form>
        {unpicked.length > 0 && (
          <Select label="Or add an existing page" value="" onChange={(e) => e.target.value && set({ rotate: [...picked, e.target.value] })}
            options={[{ value: "", label: "Choose a page…" }, ...unpicked.map((p) => ({ value: p.id, label: `${p.name} (${t(p.kind === "wall" ? "wall" : "status page")})` }))]} />
        )}
        <div className="w-48"><Input label="Seconds on each page" type="number" min={5} max={3600} value={c.rotate_s || 30} onChange={(e) => set({ rotate_s: Number(e.target.value) })} /></div>
        <ErrorNote>{error}</ErrorNote>
      </div>
    </Panel>
  )
}

function Sharing({ page, onChange, c, set }: { page: any; onChange: (p: any) => void; c: PageConfig; set: (o: Partial<PageConfig>) => void }) {
  const [slug, setSlug] = useState(page.slug)
  const [error, setError] = useState("")
  const patch = async (body: any) => {
    try { onChange(await api(`/api/pages/${page.id}`, { method: "PATCH", body })); setError("") } catch (e) { setError((e as Error).message) }
  }
  const rotate = async () => { if (await ask("Replace the link? Screens using the old one stop updating.", { action: "Replace link", danger: true })) onChange(await api(`/api/pages/${page.id}/key`, { method: "POST" })) }
  return (
    <Panel title={t("Sharing")}>
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1"><div className="text-[13px] text-fg2">{t(page.kind === "wall" ? "Private link" : "Public address")}</div><Copy text={pageUrl(page)} /></div>
        <p className="text-fg2">{t(page.kind === "wall" ? "Open this link on the display. It needs no account, so treat it as a password." : "Anyone with this address can read the page while it is published.")}</p>
        <div className="flex items-end gap-3">
          <div className="flex-1"><Input label="Address" className="font-mono" value={slug} onChange={(e) => setSlug(e.target.value)} /></div>
          <Button onClick={() => patch({ slug })} disabled={slug === page.slug}>{t("Change")}</Button>
        </div>
        {page.kind === "wall" && <div><Button onClick={rotate}>{t("Replace the private link")}</Button></div>}
        {page.kind === "status" && <div className="flex flex-col gap-1">
          <Check label="Let other sites show this page in a frame" checked={!!c.embed} onChange={(e) => set({ embed: e.target.checked })} />
          {c.embed && <Copy text={`<iframe src="${pageUrl(page)}" title="${c.title || page.name}" style="width:100%;height:600px;border:0"></iframe>`} />}
        </div>}
        <ErrorNote>{error}</ErrorNote>
      </div>
    </Panel>
  )
}

const TABS = [{ id: "layout", label: "Layout" }, { id: "appearance", label: "Appearance" }, { id: "sharing", label: "Sharing" }]

export function PageEditor({ id }: { id: string }) {
  const { data: pages, error: loadError, reload: reloadPages } = useApi<any[]>("/api/pages", { poll: false })
  const [page, setPage] = useState<any>()
  const [cfg, setCfg] = useState<PageConfig>()
  const [dirty, setDirty] = useState(false)
  const [tab, setTab] = useState("layout")
  const [editing, setEditing] = useState<PanelCfg>()
  const [preview, setPreview] = useState<any>()
  const [note, setNote] = useState("")

  useEffect(() => {
    const p = pages?.find((x) => x.id === id)
    if (p && !page) { setPage(p); setCfg(p.config) }
  }, [pages, id, page])

  useEffect(() => {
    if (!cfg || !page) return
    const run = () => api("/api/pages/preview", { body: { kind: page.kind, config: cfg } }).then(setPreview, (e) => setNote(e.message))
    const first = setTimeout(run, 300)
    const id = setInterval(() => { if (!document.hidden) run() }, 15000)
    return () => { clearTimeout(first); clearInterval(id) }
  }, [cfg, page])

  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    addEventListener("beforeunload", warn)
    return () => removeEventListener("beforeunload", warn)
  }, [dirty])

  if (!page || !cfg) return pages && !pages.find((x) => x.id === id) ? <p className="text-fg2">{t("Page not found.")}</p> : <ErrorNote>{loadError}</ErrorNote>
  const set = (over: Partial<PageConfig>) => { setCfg({ ...cfg, ...over }); setDirty(true); setNote("") }
  const save = async () => {
    try { setPage(await api(`/api/pages/${id}`, { method: "PATCH", body: { config: cfg } })); setDirty(false); setNote("Saved.") } catch (e) { setNote((e as Error).message) }
  }
  const publish = async (published: boolean) => {
    try { setPage(await api(`/api/pages/${id}`, { method: "PATCH", body: { config: cfg, published } })); setDirty(false); setNote(published ? "Published." : "Back to draft.") } catch (e) { setNote((e as Error).message) }
  }
  return (
    <>
      <PageHeader title={page.name} crumbs={[{ label: "Status pages", to: "/pages" }, { label: page.name }]} subtitle={note || (dirty ? "Unsaved changes." : page.published ? "Published." : "Draft: not visible yet.")}
        variables={<Tabs tabs={page.kind === "wall" ? [...TABS, { id: "rotation", label: "Pages" }] : TABS} value={tab} onChange={setTab} />}
        actions={<>
          {page.published && <a href={pageUrl(page)} target="_blank" rel="noreferrer"><Button><ArrowTopRightOnSquareIcon className="size-5" aria-hidden />{t("Open")}</Button></a>}
          <Button onClick={() => publish(!page.published)}>{page.published ? "Unpublish" : "Publish"}</Button>
          <Button variant="primary" onClick={save} disabled={!dirty}>{t("Save")}</Button>
        </>} />
      <Section>
        {tab === "appearance" && <Appearance c={cfg} set={set} wall={page.kind === "wall"} />}
        {tab === "appearance" && page.kind === "wall" && <Flashing c={cfg} set={set} />}
        {tab === "sharing" && <Sharing page={page} onChange={setPage} c={cfg} set={set} />}
        {tab === "rotation" && <Rotation c={cfg} set={set} others={(pages ?? []).filter((p) => p.id !== id)} onCreated={reloadPages} />}
        {tab === "layout" && <>
          <Select label="Add a panel" value="" onChange={(e) => e.target.value && set({ panels: addPanel(cfg.panels, e.target.value as any) })} options={[{ value: "", label: "Choose a type…" }, ...PANEL_TYPES.filter((t) => page.kind === "wall" || t.type !== "alerts").map((t) => ({ value: t.type, label: t.label }))]} />
          <div className="rounded-panel bg-bg p-2" style={themeVars(cfg.preset, cfg.accent)}>
            {cfg.panels.length ? <EditGrid page={preview} panels={cfg.panels} onChange={(panels) => set({ panels })} onEdit={setEditing} /> : <Empty>{t("Add a panel to start.")}</Empty>}
          </div>
          {page.kind === "wall" && <p className="text-[13px] text-fg3">{t(cfg.scroll ? "On the screen, panels keep this size and the page scrolls." : "On the screen, rows stretch to fill the height exactly. A panel with more than it can hold shows it one page at a time. Tick scrolling in Appearance to keep panel sizes instead.")}</p>}
        </>}
      </Section>
      {editing && <PanelForm panel={editing} wall={page.kind === "wall"} onClose={() => setEditing(undefined)} onSave={(p) => { set({ panels: place(cfg.panels.map((x) => (x.id === p.id ? p : x)), p.id, p) }); setEditing(undefined) }} />}
    </>
  )
}
