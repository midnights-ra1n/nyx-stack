import { PhoneArrowUpRightIcon, PhoneIcon, QrCodeIcon, ArchiveBoxArrowDownIcon, ArrowsRightLeftIcon, DevicePhoneMobileIcon, Bars4Icon, BoltIcon, CircleStackIcon, CommandLineIcon, ComputerDesktopIcon, CpuChipIcon, CubeIcon, CubeTransparentIcon, PencilSquareIcon, PlusIcon, PowerIcon, PrinterIcon, RectangleStackIcon, ServerIcon, ShieldCheckIcon, SignalIcon, TrashIcon, ViewColumnsIcon, WifiIcon } from "@heroicons/react/24/outline"
import { useEffect, useState } from "react"
import { Button, Empty, ErrorNote, type Icon, IconButton, Input, Mono, Panel, SearchInput, Select, Status, Table, Tabs, Td, Variable, ask } from "../ui/components"
import { TagList } from "../ui/tags"
import { t } from "../ui/i18n"
import { type Col, CrudPage, Facets, GroupRow, InlineSelect, nextNames, ownClick, RecordForm, RecordPage, RowDetails, Unfold } from "../ui/crud"
import { api, fmt, type Level, levelText, sortRows, useApi, useStored } from "../ui/lib"
import { Link, navigate, PageHeader, Section } from "../ui/shell"
import { spot } from "./racks"
import { DeviceInterventions } from "./work"
import { DeviceBackups } from "./assets"
import { Attachments, DeviceRunbooks, pbq, Relations, ShareButton } from "./records"

export const STATUS_LEVEL: Record<string, Level> = { "In service": "ok", Spare: "info", Broken: "crit", Retired: "off" }
export const CATEGORIES: Record<string, Icon> = { Server: ServerIcon, Switch: ArrowsRightLeftIcon, Router: SignalIcon, Firewall: ShieldCheckIcon, NAS: CircleStackIcon, UPS: BoltIcon, "Access point": WifiIcon, "Patch panel": Bars4Icon, PDU: PowerIcon, Printer: PrinterIcon, Phone: DevicePhoneMobileIcon, "Phone system": PhoneArrowUpRightIcon, Other: CubeIcon }
const categoryCell = (h: any) => {
  const I = CATEGORIES[h.category]
  return h.category ? <span className="flex items-center gap-2">{I && <I className="size-4" aria-hidden />}{t(h.category)}</span> : "—"
}

// Common values offered while typing, beside those already in the inventory: a homelab's usual makers and places.
const MAKERS = ["Dell", "HPE", "Lenovo", "Supermicro", "Fujitsu", "ASRock Rack", "Intel", "Minisforum", "Beelink", "Raspberry Pi", "Synology", "QNAP", "Samsung", "Google", "Xiaomi", "Fairphone", "Mitel", "Alcatel-Lucent", "Yealink", "Avaya", "Panasonic", "Snom", "Grandstream", "Poly", "Fanvil", "Gigaset", "TrueNAS", "Ubiquiti", "MikroTik", "TP-Link", "Netgear", "Cisco", "Juniper", "Netgate", "Protectli", "APC", "Eaton", "CyberPower", "Apple"]
const PART_MAKERS = ["Seagate", "Western Digital", "Toshiba", "Samsung", "Crucial", "Kingston", "Corsair", "Intel", "AMD", "NVIDIA", "Mellanox", "Broadcom", "Seasonic", "Supermicro"]
const PLACES = ["Rack", "Server room", "Garage", "Office", "Living room", "Basement", "Attic", "Closet"].map((p) => t(p))
const SUPPLIERS = ["Amazon", "eBay", "LDLC", "Materiel.net", "Rue du Commerce", "Back Market", "AliExpress", "Leboncoin"]
// Picking a model already in the inventory fills its maker, category and specifications.
const SAME_MODEL = ["manufacturer", "category", "cpu", "ram", "storage", "ports", "wifi", "firmware", "rack_units"]

// Which details each category has. Plain text, so that "32 GB DDR4 ECC" fits as typed.
const COMPUTE = ["Server", "NAS", "Router", "Firewall"]
const NETWORK = ["Server", "NAS", "Switch", "Router", "Firewall", "Access point"]
const MANAGED = ["Server", "NAS", "Switch", "Router", "Firewall", "Access point", "UPS", "Printer", "Phone system"]
/** Shown for these categories; among phones, only for mobiles, or only for SIP desk phones (those without a kind too). */
const mobile = (only: string[]) => (r: Record<string, any>) => only.includes(r.category) && (r.category !== "Phone" || r.phone_kind === "Mobile")
const desk = (only: string[]) => (r: Record<string, any>) => only.includes(r.category) && (r.category !== "Phone" || r.phone_kind !== "Mobile")
const spec = (key: string, label: string, only: string[], extra: Partial<Col> = {}): Col =>
  ({ key, label, section: "Specifications", formOnly: true, suggest: true, when: { key: "category", in: only }, ...extra })
const SPECS: Col[] = [
  spec("cpu", "CPU", COMPUTE, { hint: "Model, cores and threads.", suggest: ["Intel N100", "Intel Core i5-12500T", "Intel Xeon E-2236", "AMD Ryzen 7 5700U", "AMD EPYC 7302P", "ARM Cortex-A76"] }),
  spec("phone_kind", "Kind of phone", ["Phone"], { type: "select", suggest: false, options: ["SIP", "Mobile"], icons: { SIP: PhoneIcon, Mobile: DevicePhoneMobileIcon }, choices: [{ value: "SIP", label: "SIP desk phone" }, { value: "Mobile", label: "Mobile phone" }], hint: "A SIP phone (Mitel, Yealink, Snom…) registers to a phone server; a mobile has an IMEI." }),
  spec("ram", "RAM", ["Server", "NAS", "Firewall", "Phone"], { when: mobile(["Server", "NAS", "Firewall", "Phone"]), hint: "Such as 64 GB DDR4 ECC.", suggest: ["8 GB DDR4", "16 GB DDR4", "32 GB DDR4", "64 GB DDR4 ECC", "128 GB DDR4 ECC", "32 GB DDR5", "64 GB DDR5"] }),
  spec("storage", "Storage", ["Server", "NAS", "Printer", "Phone"], { when: mobile(["Server", "NAS", "Printer", "Phone"]), hint: "Disks and bays, such as 4 × 8 TB HDD, 2 free bays." }),
  spec("ports", "Network ports", NETWORK, { hint: "Such as 24 × 1 GbE, 4 × SFP+, PoE 370 W.", suggest: ["2 × 1 GbE", "4 × 1 GbE", "2 × 2.5 GbE", "2 × 10 GbE SFP+", "8 × 1 GbE PoE", "24 × 1 GbE, 4 × SFP+", "48 × 1 GbE, 4 × SFP+"] }),
  spec("wifi", "Wi-Fi", ["Access point", "Router"], { hint: "Standard and bands, such as Wi-Fi 6E, 2.4/5/6 GHz.", suggest: ["Wi-Fi 5, 2.4/5 GHz", "Wi-Fi 6, 2.4/5 GHz", "Wi-Fi 6E, 2.4/5/6 GHz", "Wi-Fi 7, 2.4/5/6 GHz"] }),
  spec("battery_at", "Battery replaced", ["UPS"], { type: "date", suggest: false }),
  spec("firmware", "OS or firmware", [...MANAGED, "Phone"], { suggest: ["Proxmox VE 9", "Proxmox Backup Server 4", "TrueNAS SCALE", "Unraid", "Debian 13", "Ubuntu 24.04 LTS", "OPNsense", "pfSense", "OpenWrt", "RouterOS 7", "UniFi OS", "DSM 7", "iOS 26", "Android 16", "GrapheneOS"] }),
  spec("phone_number", "Phone number", ["Phone"], { suggest: false, hint: "Kept out of shared links." }),
  spec("sip_extension", "Extension", ["Phone"], { mono: true, suggest: false, when: desk(["Phone"]), hint: "The internal number, such as 201." }),
  spec("sip_server", "SIP server", ["Phone"], { mono: true, when: desk(["Phone"]), hint: "The phone system it registers to: a Mitel MiVoice, 3CX, FreePBX, Asterisk or a provider's address." }),
  spec("imei", "IMEI", ["Phone"], { mono: true, suggest: false, when: mobile(["Phone"]), hint: "Dial *#06# to show it. Kept out of shared links." }),
  spec("mgmt_ip", "Management address", [...MANAGED, "Phone"], { mono: true, suggest: false, when: desk([...MANAGED, "Phone"]), hint: "Web interface, IPMI or iDRAC; a SIP phone's web page." }),
]

export const HARDWARE: Col[] = [
  { key: "category", label: "Category", type: "select", options: Object.keys(CATEGORIES), icons: CATEGORIES, formOnly: true },
  { key: "name", label: "Name", required: true, section: "Identity", suggest: nextNames, hint: "The next name of a numbered series is offered, such as pve-03." },
  { key: "category", label: "Category", type: "select", options: Object.keys(CATEGORIES), render: categoryCell, listOnly: true },
  { key: "manufacturer", label: "Manufacturer", suggest: MAKERS },
  { key: "model", label: "Model", suggest: true, fills: SAME_MODEL, hint: "A model already in the inventory fills its maker and specifications." },
  { key: "serial", label: "Serial number", mono: true },
  ...SPECS,
  { key: "location", label: "Location", suggest: PLACES, section: "Where it is" },
  { key: "status", label: "Status", type: "select", inline: true, options: Object.keys(STATUS_LEVEL), render: (h) => h.status ? <Status cell level={STATUS_LEVEL[h.status] ?? "off"} label={h.status} /> : "—" },
  { key: "tags", label: "Tags", type: "tags", hint: "Free labels such as lab, prod or rack-A, to group and filter." },
  { key: "notes", label: "Notes", type: "area", formOnly: true, section: "Notes" },
  // GLPI's financial information.
  { key: "supplier", label: "Supplier", suggest: SUPPLIERS, formOnly: true, tab: "Management", section: "Purchase" },
  { key: "order_number", label: "Order number", mono: true, formOnly: true },
  { key: "invoice_number", label: "Invoice number", mono: true, formOnly: true },
  { key: "price", label: "Price", type: "number", formOnly: true, hint: "Taxes included, in your currency." },
  { key: "purchased_at", label: "Purchased", type: "date", formOnly: true },
  { key: "plug", label: "Metered plug", suggest: true, formOnly: true, section: "Electricity", hint: "The name of its plug in the linked monitor, for the cost per machine. Devices on one plug share what it draws." },
  { key: "in_service_at", label: "In service since", type: "date", formOnly: true, section: "Warranty and life" },
  { key: "warranty_until", label: "Warranty until", type: "date", render: (h) => { const w = warranty(h.warranty_until); return w ? <span className={levelText[w.level]}>{w.label}</span> : "—" } },
]
export const HW_DEFAULTS = { phone_kind: "SIP", category: "Server", status: "In service" }

/** The hardware fields, with where the device sits among the racks of the Racks page. */
/** The phone systems a desk phone can belong to: devices of category Phone system, then every VM or container. */
function usePbxChoices() {
  const hw = useApi(`/api/c/hardware?filter=${encodeURIComponent(`category = 'Phone system'`)}&sort=name&perPage=200`, { poll: false })
  const va = useApi("/api/c/virtual_assets?sort=name&perPage=500", { poll: false })
  return [
    ...(hw.data?.items ?? []).map((h: any) => ({ value: `hardware:${h.id}`, label: h.name, group: t("Phone systems") })),
    ...(va.data?.items ?? []).map((v: any) => ({ value: `virtual:${v.id}`, label: v.name, group: t("Virtual") })),
  ]
}

function useHardwareCols() {
  const { data } = useApi("/api/c/racks?sort=name&perPage=200", { poll: false })
  const racks: any[] = data?.items ?? []
  const pbx = usePbxChoices()
  const where = (h: any) => { const r = racks.find((x) => x.id === h.rack); return r ? `${r.name}${h.rack_u ? ` · ${spot(r, h)}` : ""}` : "" }
  const cols = HARDWARE.flatMap((c): Col[] => c.key === "phone_kind" ? [c,
    { key: "pbx", label: "Phone system", type: "select", formOnly: true, suggest: false, section: "Specifications", choices: pbx, when: desk(["Phone"]),
      hint: "The PABX or IPBX it belongs to: an appliance of category Phone system (Alcatel-Lucent OXO, Mitel…), or the VM or container of a FreePBX, 3CX or Asterisk." },
  ] : c.key !== "location" ? [c] : [c,
    { key: "rack", label: "Place", type: "select", choices: racks.map((x) => ({ value: x.id, label: x.name })), render: (h) => where(h) || "—", hint: "A rack, a shelving unit or a desk. Drag it into place on the Places page." },
    { key: "rack_u", label: "Position (U or level)", type: "number", formOnly: true, hint: "The lowest unit it fills in a rack, or the level of a shelf, 1 at the bottom." },
    { key: "rack_units", label: "Height (U)", type: "number", formOnly: true },
  ])
  return { cols, where }
}

const VIRTUAL_LABELS: Record<string, string> = { vm: "Virtual machine", container: "Container", docker: "Docker" }

// Columns of the inventory tree, and how each sorts the devices of a group.
const TREE_HEAD = ["Name", "Type", "Model or resources", "Address", "Status", "Warranty", "Tags"]
const TREE_SORT: ((h: any) => unknown)[] = [
  (h) => h.name, (h) => t(h.category || "Other"), (h) => [h.manufacturer, h.model].filter(Boolean).join(" "), (h) => h.mgmt_ip,
  (h) => Object.keys(STATUS_LEVEL).indexOf(h.status), (h) => h.warranty_until || "9999", (h) => String(h.tags ?? ""),
]
// Shown as columns, so left out of the unfolded details.
const TREE_SHOWN = ["name", "category", "manufacturer", "model", "mgmt_ip", "status", "warranty_until", "tags", "rack", "rack_u"]

/**
 * The inventory as one table, grouped by place, category or status: each device is followed by
 * what runs on it, and that by what runs inside, as their Runs on field says. Groups fold, rows
 * unfold onto every detail recorded, and the status changes right in the list.
 */
function InventoryTree({ toggle }: { toggle: React.ReactNode }) {
  const hw = useApi("/api/c/hardware?sort=name&perPage=500", { poll: false })
  const racks = useApi("/api/c/racks?sort=name&perPage=200", { poll: false })
  const va = useApi("/api/c/virtual_assets?sort=name&perPage=500", { poll: false })
  const [query, setQuery] = useState("")
  const [status, setStatus] = useState("")
  const [group, setGroup] = useStored("nyx.inventory.group", "place")
  const [order, setOrder] = useStored("nyx.inventory.sort", { col: 0, desc: false })
  const [folded, setFolded] = useStored<string[]>("nyx.inventory.folded", [])
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set())
  const { cols } = useHardwareCols()
  const all: any[] = hw.data?.items ?? []
  const virtual: any[] = va.data?.items ?? []
  const places: any[] = racks.data?.items ?? []
  const placeOf = (h: any) => places.find((p) => p.id === h.rack && h.rack_u > 0)
  const needle = query.trim().toLowerCase()
  const hit = (r: any) => !needle || [r.name, r.model, r.manufacturer, r.serial, r.location, r.ip, r.mgmt_ip, r.hostname, r.cpu, r.firmware, r.tags].some((v) => String(v ?? "").toLowerCase().includes(needle))
  // shortcut: a guest naming itself as its own parent would loop; depth stops at 3, enough for host, VM, Docker.
  const inside = (name: string, depth = 0): any[] => (depth > 2 ? [] : virtual.filter((g) => same(g.parent, name)))
  const matches = (r: any, depth = 0): boolean => hit(r) || inside(r.name, depth).some((g) => matches(g, depth + 1))
  const shown = sortRows(all.filter((h) => (!status || h.status === status) && matches(h)), TREE_SORT[order.col] ?? TREE_SORT[0], order.desc)
  const loose = status ? [] : virtual.filter((g) => !g.parent || ![...all, ...virtual].some((r) => same(g.parent, r.name))).filter((g) => matches(g, 1))
  const groups: [string, any[]][] = group === "place"
    ? [...places.map((p) => [p.name, shown.filter((h) => placeOf(h) === p)] as [string, any[]]), [t("Not placed"), shown.filter((h) => !placeOf(h))]]
    : group === "category" ? Object.keys(CATEGORIES).map((c) => [t(c), shown.filter((h) => (h.category || "Other") === c)] as [string, any[]])
    : group === "status" ? [...Object.keys(STATUS_LEVEL).map((s) => [t(s), shown.filter((h) => h.status === s)] as [string, any[]]), [t("No status"), shown.filter((h) => !STATUS_LEVEL[h.status])]]
    : [["", shown]]
  const flip = (id: string) => setUnfolded((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  const fold = (name: string) => setFolded(folded.includes(name) ? folded.filter((f) => f !== name) : [...folded, name])
  const everything = [...all, ...virtual].map((r) => r.id)
  const allOpen = everything.length > 0 && everything.every((id) => unfolded.has(id))
  const SPAN = TREE_HEAD.length
  const more = (r: any, rowCols: Col[], skip: string[], depth: number) => unfolded.has(r.id) && (
    <tr key={`${r.id}:more`}><Td colSpan={SPAN} className="bg-bg/60" style={{ paddingLeft: `${3.5 + depth * 1.5}rem` }}><RowDetails cols={rowCols} row={r} skip={skip} /></Td></tr>
  )
  const go = (e: React.MouseEvent, to: string) => { if (!ownClick(e)) navigate(to) }

  /** A virtual asset, then what runs inside it, indented one step further. */
  const guestRows = (g: any, depth: number): React.ReactNode[] => {
    const G = VIRTUAL_TYPES[g.type] ?? CubeIcon
    return [
      <tr key={g.id} className="cursor-pointer hover:bg-raised" onClick={(e) => go(e, `/virtual/${g.id}`)}>
        <Td><span className="flex items-center gap-1.5" style={{ paddingLeft: `${depth * 1.5}rem` }}>
          <Unfold open={unfolded.has(g.id)} name={g.name} onClick={() => flip(g.id)} />
          {depth > 0 && <span className="text-fg3" aria-hidden>└</span>}<G className="size-4 shrink-0 text-fg3" aria-hidden />
          <Link to={`/virtual/${g.id}`} className="hover:text-accent">{g.name}</Link>
        </span>{depth === 0 && g.parent && <span className="block pl-9 text-xs text-fg3">{t("Runs on {name}, not in the inventory", { name: g.parent })}</span>}</Td>
        <Td className="text-fg2">{t(VIRTUAL_LABELS[g.type] ?? "Other")}</Td>
        <Td className="text-fg2">{[g.vcpu && `${g.vcpu} vCPU`, g.ram_mb && `${g.ram_mb} MB`, g.disk_gb && `${g.disk_gb} GB`].filter(Boolean).join(" · ") || "—"}</Td>
        <Td mono>{g.ip || "—"}</Td>
        <Td className="text-fg2">{g.status || "—"}</Td>
        <Td className="text-fg3">—</Td>
        <Td><TagList tags={g.tags} onPick={setQuery} /></Td>
      </tr>,
      more(g, VIRTUAL, ["name", "type", "vcpu", "ram_mb", "disk_gb", "ip", "status", "tags", "parent"], depth),
      ...under(g.name, depth + 1),
    ]
  }
  const under = (name: string, depth: number) => inside(name, depth).filter((g) => matches(g, depth)).flatMap((g) => guestRows(g, depth))
  /** Besides the count, how many of the group are not in service, in their colour. */
  const breakdown = (rows: any[]) => Object.entries(STATUS_LEVEL).filter(([s]) => s !== "In service").map(([s, level]) => [s, level, rows.filter((h) => h.status === s).length] as const).filter(([, , n]) => n > 0)
    .map(([s, level, n]) => <span key={s} className={`text-xs font-normal ${levelText[level]}`}>{n} {t(s).toLowerCase()}</span>)
  const heading = (name: string, rows: any[], n = rows.length) => name ? <GroupRow key={`g:${name}`} label={name} n={n} span={SPAN} folded={folded.includes(name)} onFold={() => fold(name)} extra={breakdown(rows)} /> : null
  const hwRows = (h: any) => {
    const I = CATEGORIES[h.category] ?? CubeIcon, w = warranty(h.warranty_until), place = placeOf(h)
    return [
      <tr key={h.id} className="cursor-pointer hover:bg-raised" onClick={(e) => go(e, `/hardware/${h.id}`)}>
        <Td className="font-medium">
          <span className="flex items-center gap-1.5"><Unfold open={unfolded.has(h.id)} name={h.name} onClick={() => flip(h.id)} /><I className="size-4 shrink-0 text-fg3" aria-hidden /><Link to={`/hardware/${h.id}`} className="hover:text-accent">{h.name}</Link></span>
          {(group !== "place" && place || h.serial) && <span className="block pl-[3.25rem] text-xs font-normal text-fg3">{[group !== "place" && place && `${place.name} · ${spot(place, h)}`, h.serial && `S/N ${h.serial}`].filter(Boolean).join(" · ")}</span>}
        </Td>
        <Td className="text-fg2">{t(h.category || "Other")}</Td>
        <Td className="text-fg2"><span className="block">{[h.manufacturer, h.model].filter(Boolean).join(" ") || "—"}</span>{(h.cpu || h.ram) && <span className="block text-xs text-fg3">{[h.cpu, h.ram].filter(Boolean).join(" · ")}</span>}</Td>
        <Td mono>{h.mgmt_ip || "—"}</Td>
        <Td><InlineSelect col={cols.find((c) => c.key === "status")!} row={h} collection="hardware" onDone={hw.reload} /></Td>
        <Td className={w ? levelText[w.level] : "text-fg3"}>{w?.label ?? "—"}</Td>
        <Td><TagList tags={h.tags} onPick={setQuery} /></Td>
      </tr>,
      more(h, cols, TREE_SHOWN, 0),
      ...under(h.name, 1),
    ]
  }
  return (
    <>
      <PageHeader title={t("Inventory")} variables={toggle} actions={<Button variant="primary" onClick={() => navigate("/hardware/new")}><PlusIcon className="size-5" aria-hidden />{t("Add hardware")}</Button>} />
      <Section>
        <ErrorNote>{hw.error || va.error}</ErrorNote>
        {all.length > 0 && <Facets col={cols.find((c) => c.key === "status")!} rows={all} value={status} onChange={setStatus} />}
        <div className="flex flex-wrap items-center gap-3">
          <SearchInput placeholder="Name, model, address, CPU or serial number" value={query} onChange={(e) => setQuery(e.target.value)} />
          <Variable label="Group by" value={group} onChange={setGroup} options={[{ value: "place", label: "Place" }, { value: "category", label: "Category" }, { value: "status", label: "Status" }, { value: "", label: "None" }]} />
          <div className="sm:hidden"><Variable label="Sort by" value={String(order.col)} onChange={(v) => setOrder({ col: Number(v), desc: false })} options={TREE_HEAD.map((h, i) => ({ value: String(i), label: h }))} /></div>
          <Button variant="ghost" className="ml-auto max-sm:ml-0" onClick={() => setUnfolded(new Set(allOpen ? [] : everything))}>{t(allOpen ? "Fold every row" : "Unfold every row")}</Button>
        </div>
        <Panel title={t("{n} devices, {m} virtual", { n: all.length, m: virtual.length })} flush loading={!hw.data || !va.data}>
          {all.length === 0 && virtual.length === 0 ? <div className="px-5 pb-5"><Empty>{t("No hardware yet. Add your servers, switches and other devices, then give them a place.")}</Empty></div>
            : shown.length === 0 && loose.length === 0 ? <div className="px-5 pb-5"><Empty>{t("Nothing matches.")}</Empty></div> : (
            <Table head={TREE_HEAD} sort={order} onSort={(col) => setOrder({ col, desc: order.col === col && !order.desc })}>
              {groups.filter(([, rows]) => rows.length).flatMap(([name, rows]) => [heading(name, rows), ...(name && folded.includes(name) ? [] : rows.flatMap(hwRows))])}
              {loose.length > 0 && [heading(t("Not on a device"), [], loose.length), ...(folded.includes(t("Not on a device")) ? [] : loose.flatMap((g) => guestRows(g, 0)))]}
            </Table>
          )}
        </Panel>
      </Section>
    </>
  )
}

export function Hardware() {
  const { cols } = useHardwareCols()
  const [mode, setMode] = useStored("nyx.inventory.mode", "table")
  const toggle = <Tabs tabs={[{ id: "table", label: "Table" }, { id: "tree", label: "Tree" }]} value={mode === "table" ? "table" : "tree"} onChange={setMode} />
  if (mode !== "table") return <InventoryTree toggle={toggle} />
  return <CrudPage title={t("Hardware")} heading={t("Inventory")} variables={toggle} singular="hardware" collection="hardware" cols={cols} defaults={HW_DEFAULTS} path="/hardware" facet="category" importable />
}

// The parts inside the hardware, after GLPI's components: what they are, where they are
// fitted, and whether they are used, kept as spares or decommissioned.
export const PART_TYPES: Record<string, Icon> = { "Hard disk": CircleStackIcon, SSD: RectangleStackIcon, CPU: CpuChipIcon, RAM: ViewColumnsIcon, GPU: ComputerDesktopIcon, "Network card": ArrowsRightLeftIcon, Other: CubeIcon }
const PART_STATUS: Record<string, Level> = { "In service": "ok", Spare: "info", Decommissioned: "off" }
const partType = (c: any) => { const I = PART_TYPES[c.type]; return c.type ? <span className="flex items-center gap-2">{I && <I className="size-4" aria-hidden />}{t(c.type)}</span> : "—" }
const partStatus = (c: any) => c.status ? <Status cell level={PART_STATUS[c.status] ?? "off"} label={c.status} /> : "—"

function partCols(devices: any[], places: any[] = []): Col[] {
  const name = (id: string) => devices.find((h) => h.id === id)?.name
  const shelf = (id: string) => places.find((p) => p.id === id)?.name
  return [
    { key: "type", label: "Type", type: "select", options: Object.keys(PART_TYPES), icons: PART_TYPES, formOnly: true },
    { key: "name", label: "Name", required: true, section: "Identity", hint: "Such as Disk 2 of nas-01.", suggest: nextNames },
    { key: "type", label: "Type", type: "select", options: Object.keys(PART_TYPES), render: partType, listOnly: true },
    { key: "manufacturer", label: "Manufacturer", suggest: PART_MAKERS },
    { key: "model", label: "Model", suggest: true, fills: ["manufacturer", "type", "capacity"], hint: "A model already listed fills its maker, type and capacity." },
    { key: "capacity", label: "Capacity", suggest: ["1 TB", "2 TB", "4 TB", "8 TB", "12 TB", "16 TB", "20 TB", "8 GB DDR4", "16 GB DDR4", "32 GB DDR4 ECC", "32 GB DDR5"], hint: "Size, speed or cores, such as 8 TB, 32 GB DDR4-3200 or 8 cores." },
    { key: "serial", label: "Serial number", mono: true, formOnly: true },
    { key: "device", label: "Fitted in", type: "select", section: "Where it is", choices: sortRows(devices.map((h) => ({ value: h.id, label: h.name })), (o) => o.label),
      render: (c) => name(c.device) ? <Link to={`/hardware/${c.device}`} className="hover:text-accent">{name(c.device)}</Link> : <span className="text-fg3">{shelf(c.stock_place) ? t("In stock, {place}", { place: shelf(c.stock_place)! }) : t("In stock")}</span>,
      hint: "The machine it is in. Leave it empty for a part kept in stock." },
    { key: "slot", label: "Slot", suggest: ["Bay 1", "Bay 2", "Bay 3", "Bay 4", "DIMM A1", "DIMM B1", "M.2 1", "PCIe 1"], hint: "Bay, memory slot or PCIe slot.", when: { key: "device", in: devices.map((h) => h.id) } },
    { key: "stock_place", label: "Stored in", type: "select", formOnly: true, choices: sortRows(places.map((p) => ({ value: p.id, label: p.name })), (o) => o.label), when: { key: "device", in: [""] }, hint: "A drawer, a box or a cupboard, added under Stock." },
    { key: "quantity", label: "Quantity", type: "number", render: (c) => qty(c), hint: "How many alike, such as 4 for four identical sticks of memory. 1 when empty." },
    { key: "min_quantity", label: "Warn below", type: "number", formOnly: true, when: { key: "device", in: [""] }, hint: "Shown as low stock under this many. 0: never." },
    { key: "status", label: "Status", type: "select", inline: true, options: Object.keys(PART_STATUS), render: partStatus },
    { key: "decommissioned_at", label: "Decommissioned on", type: "date", formOnly: true, when: { key: "status", in: ["Decommissioned"] } },
    { key: "purchased_at", label: "Purchased", type: "date", formOnly: true, section: "Purchase and warranty" },
    { key: "warranty_until", label: "Warranty until", type: "date", formOnly: true },
    { key: "tags", label: "Tags", type: "tags", formOnly: true },
    { key: "notes", label: "Notes", type: "area", formOnly: true, section: "Notes" },
  ]
}
export const PART_DEFAULTS = { type: "Hard disk", status: "In service", quantity: 1 }
const qty = (c: any) => Math.max(1, Number(c.quantity) || 1)
/** A part kept in stock, not fitted and not decommissioned. */
const inStock = (c: any) => !c.device && c.status !== "Decommissioned"
const low = (c: any) => inStock(c) && Number(c.min_quantity) > 0 && qty(c) < Number(c.min_quantity)
/** Fits one of a stocked part in a device: the last one moves into it, else one is split off. */
async function fitPart(c: any, device: string) {
  const fitted = { device, status: "In service", stock_place: "", quantity: 1, min_quantity: 0 }
  if (qty(c) <= 1) return api(`/api/c/components/${c.id}`, { method: "PATCH", body: fitted })
  const { id, created, updated, collectionId, collectionName, ...copy } = c
  await api("/api/c/components", { body: { ...copy, ...fitted } })
  return api(`/api/c/components/${id}`, { method: "PATCH", body: { quantity: qty(c) - 1 } })
}

export const STOCK_PLACE: Col[] = [
  { key: "name", label: "Name", required: true, hint: "Such as Drawer 2, or Box of disks." },
  { key: "location", label: "Location", suggest: PLACES, hint: "The room it is in." },
  { key: "notes", label: "Notes", type: "area" },
]

/** Where spare parts are kept: each drawer or box with what it holds, and what runs low. */
function Stock({ toggle }: { toggle: React.ReactNode }) {
  const places = useApi("/api/c/stock_places?sort=name&perPage=500", { poll: false })
  const parts = useApi("/api/c/components?sort=type,name&perPage=500", { poll: false })
  const hw = useApi("/api/c/hardware?sort=name&perPage=500", { poll: false })
  const [edit, setEdit] = useState<any | null | undefined>()
  const [part, setPart] = useState<{ row: any | null; defaults?: any }>()
  const [fit, setFit] = useState<any>()
  const rows: any[] = places.data?.items ?? []
  const stock: any[] = (parts.data?.items ?? []).filter(inStock)
  const devices: any[] = hw.data?.items ?? []
  const cols = partCols(devices, rows)
  const reload = () => { places.reload(); parts.reload() }
  const removePlace = async (p: any) => {
    if (!await ask(t("Delete {name}? Its parts stay in stock, without a place.", { name: p.name }), { action: "Delete", danger: true })) return
    await Promise.all(stock.filter((c) => c.stock_place === p.id).map((c) => api(`/api/c/components/${c.id}`, { method: "PATCH", body: { stock_place: "" } })))
    await api(`/api/c/stock_places/${p.id}`, { method: "DELETE" })
    reload()
  }
  const fitInto = async (c: any, device: string) => { await fitPart(c, device); setFit(undefined); reload() }
  const table = (list: any[]) => (
    <Table head={["Component", "Type", "Capacity", "Quantity", ""]}>
      {list.map((c) => (
        <tr key={c.id}>
          <Td className="font-medium"><span className="block">{c.name}</span><span className="block text-xs font-normal text-fg3">{[c.manufacturer, c.model].filter(Boolean).join(" ")}</span></Td>
          <Td className="text-fg2">{partType(c)}</Td>
          <Td className="text-fg2">{c.capacity || "—"}</Td>
          <Td className={low(c) ? "text-warn" : ""}>{qty(c)}{low(c) && <span className="ml-2 text-xs">{t("low, under {n}", { n: c.min_quantity })}</span>}</Td>
          <Td className="w-48 whitespace-nowrap text-right">
            <Button onClick={() => setFit(c)}>{t("Fit in a machine")}</Button>
            <IconButton label={t("Edit {name}", { name: c.name })} icon={PencilSquareIcon} onClick={() => setPart({ row: c })} />
          </Td>
        </tr>
      ))}
    </Table>
  )
  const loose = stock.filter((c) => !rows.some((p) => p.id === c.stock_place))
  const lows = stock.filter(low)
  return <>
    <PageHeader title={t("Components")} variables={toggle} actions={<>
      <Button onClick={() => setEdit(null)}><PlusIcon className="size-5" aria-hidden />{t("Add stock place")}</Button>
      <Button variant="primary" onClick={() => setPart({ row: null, defaults: { ...PART_DEFAULTS, status: "Spare" } })}><PlusIcon className="size-5" aria-hidden />{t("Add to stock")}</Button>
    </>} />
    {edit !== undefined && <RecordForm key={edit?.id ?? "new"} cols={STOCK_PLACE} row={edit} collection="stock_places" rows={rows} title={edit ? t("Edit {name}", { name: edit.name }) : "Add stock place"} onDone={() => { setEdit(undefined); reload() }} />}
    {part && <RecordForm key={part.row?.id ?? "new"} cols={cols} row={part.row} collection="components" rows={parts.data?.items ?? []} defaults={part.defaults} title={part.row ? t("Edit {name}", { name: part.row.name }) : "Add to stock"} onDone={() => { setPart(undefined); reload() }} />}
    {fit && (
      <Panel title={t("Fit {name} in a machine", { name: fit.name })} actions={[{ label: "Cancel", onClick: () => setFit(undefined) }]}>
        <div className="max-w-sm"><Select label="Machine" value="" onChange={(e) => e.target.value && fitInto(fit, e.target.value)} options={[{ value: "", label: "Choose a device…" }, ...devices.map((h) => ({ value: h.id, label: h.name }))]} /></div>
        <p className="mt-2 text-xs text-fg3">{t("One is taken out of stock and listed under the machine's components.")}</p>
      </Panel>
    )}
    <Section>
      <ErrorNote>{places.error || parts.error}</ErrorNote>
      {lows.length > 0 && <p className="rounded-panel border border-warn/40 bg-warn-soft px-5 py-2.5">{t("Low stock: {names}.", { names: lows.map((c) => c.name).join(", ") })}</p>}
      {rows.length === 0 && stock.length === 0 && <Empty>{t("Nothing in stock. Add a stock place, such as a drawer or a box, then the spare parts kept in it.")}</Empty>}
      <div className="grid items-start gap-4 xl:grid-cols-2">
        {rows.map((p) => {
          const here = stock.filter((c) => c.stock_place === p.id)
          return (
            <Panel key={p.id} title={p.name} badge={<span className="text-[13px] text-fg3">{[p.location, t("{n} parts", { n: here.reduce((n, c) => n + qty(c), 0) })].filter(Boolean).join(" · ")}</span>} flush
              actions={[{ label: "Add to stock", onClick: () => setPart({ row: null, defaults: { ...PART_DEFAULTS, status: "Spare", device: "", stock_place: p.id } }) }, { label: "Edit", onClick: () => setEdit(p) }, { label: "Delete", onClick: () => removePlace(p) }]}>
              {here.length ? table(here) : <div className="px-5 pb-5"><Empty>{t("Empty.")}</Empty></div>}
            </Panel>
          )
        })}
        {loose.length > 0 && <Panel title={t("In stock, no place")} flush>{table(loose)}</Panel>}
      </div>
    </Section>
  </>
}

export function Components() {
  const hw = useApi("/api/c/hardware?sort=name&perPage=500", { poll: false })
  const places = useApi("/api/c/stock_places?sort=name&perPage=500", { poll: false })
  const [mode, setMode] = useStored("nyx.components.mode", "all")
  const toggle = <Tabs tabs={[{ id: "all", label: "All" }, { id: "stock", label: "Stock" }]} value={mode === "stock" ? "stock" : "all"} onChange={setMode} />
  if (mode === "stock") return <Stock toggle={toggle} />
  return <CrudPage title={t("Components")} variables={toggle} singular="component" collection="components" cols={partCols(hw.data?.items ?? [], places.data?.items ?? [])} defaults={PART_DEFAULTS} facet="type" importable />
}

/** The parts fitted in one device, on its page: added new, or taken from the stock. */
function Fitted({ device, parts }: { device: any; parts: ReturnType<typeof useApi<any>> }) {
  const [edit, setEdit] = useState<any | null | undefined>()
  const spares = useApi("/api/c/components?filter=" + encodeURIComponent("device = '' && status != 'Decommissioned'") + "&sort=type,name&perPage=500", { poll: false })
  const rows: any[] = parts.data?.items ?? []
  const cols = partCols([device])
  const reload = () => { parts.reload(); spares.reload() }
  const remove = async (c: any) => { if (await ask(t("Delete {name}?", { name: c.name }), { action: "Delete", danger: true })) { await api(`/api/c/components/${c.id}`, { method: "DELETE" }); reload() } }
  const takeOut = async (c: any) => { await api(`/api/c/components/${c.id}`, { method: "PATCH", body: { device: "", slot: "", status: "Spare" } }); reload() }
  const fit = async (id: string) => {
    const c = (spares.data?.items ?? []).find((x: any) => x.id === id)
    if (c) { await fitPart(c, device.id); reload() }
  }
  const stock: any[] = spares.data?.items ?? []
  return <>
    {edit !== undefined && <RecordForm key={edit?.id ?? "new"} cols={cols} row={edit} collection="components" rows={rows} title={edit ? t("Edit {name}", { name: edit.name }) : "Add component"}
      defaults={{ ...PART_DEFAULTS, device: device.id }} onDone={() => { setEdit(undefined); reload() }} />}
    <Panel title={t(rows.length === 1 ? "{n} component" : "{n} components", { n: rows.length })} flush actions={[{ label: "Add component", onClick: () => setEdit(null) }, { label: "All components", onClick: () => navigate("/components") }]}>
      <ErrorNote>{parts.error}</ErrorNote>
      {stock.length > 0 && (
        <div className="max-w-md px-5 pb-3">
          <Select label="Fit from stock" value="" onChange={(e) => fit(e.target.value)} options={[{ value: "", label: "Choose a spare part…" }, ...stock.map((c) => ({ value: c.id, label: [c.name, c.capacity, qty(c) > 1 && `× ${qty(c)}`].filter(Boolean).join(" · ") }))]} />
        </div>
      )}
      {rows.length === 0 ? <div className="px-5 pb-5"><Empty>{t("No component yet. Add its disks, memory or CPU to know what it holds, what is spare and what was decommissioned.")}</Empty></div> : (
        <Table head={["Component", "Type", "Capacity", "Slot", "Status", ""]}>
          {rows.map((c) => (
            <tr key={c.id} className={c.status === "Decommissioned" ? "text-fg3" : ""}>
              <Td className="font-medium"><span className="block">{c.name}</span><span className="block text-xs font-normal text-fg3">{[c.manufacturer, c.model, c.serial].filter(Boolean).join(" · ")}</span></Td>
              <Td className="text-fg2">{partType(c)}</Td>
              <Td className="text-fg2">{c.capacity || "—"}</Td>
              <Td className="text-fg2">{c.slot || "—"}</Td>
              <Td>{partStatus(c)}</Td>
              <Td className="w-32 whitespace-nowrap text-right">
                <IconButton label={t("Put {name} back in stock", { name: c.name })} icon={ArchiveBoxArrowDownIcon} onClick={() => takeOut(c)} />
                <IconButton label={t("Edit {name}", { name: c.name })} icon={PencilSquareIcon} onClick={() => setEdit(c)} />
                <IconButton label={t("Delete {name}", { name: c.name })} icon={TrashIcon} onClick={() => remove(c)} />
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </Panel>
  </>
}

/** What the warranty of a device says today: gone, ending within 60 days, or running. */
export function warranty(until: string | undefined, now = Date.now()): { level: Level; label: string } | null {
  const end = until ? Date.parse(until.slice(0, 10)) : NaN
  if (Number.isNaN(end)) return null
  const days = Math.ceil((end - now) / 86_400_000)
  if (days < 0) return { level: "crit", label: t("Expired") }
  if (days <= 60) return { level: "warn", label: days === 0 ? t("Ends today") : t("Ends in {n} days", { n: days }) }
  return { level: "ok", label: t("Until {date}", { date: fmt.date(until) }) }
}

const same = (a?: string, b?: string) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase()

/** Addresses of the IPAM held by a device of this name. */
function LinkedAddresses({ device }: { device: string }) {
  const { data } = useApi("/api/c/ip_addresses?perPage=500", { poll: false })
  const rows = (data?.items ?? []).filter((a: any) => same(a.device, device) || same(a.hostname, device))
  return (
    <Panel title={t("Network addresses")} actions={[{ label: "Open IPAM", onClick: () => navigate("/ipam") }]}>
      {rows.length ? (
        <ul className="divide-y divide-line">{rows.map((a: any) => <li key={a.id} className="flex justify-between gap-3 py-1.5"><Mono>{a.address}</Mono><span className="truncate text-fg3">{a.hostname || a.kind || ""}</span></li>)}</ul>
      ) : <Empty>{device ? "No address in the IPAM names this device." : "Name the device to find its addresses."}</Empty>}
    </Panel>
  )
}

function HardwareAside(form: any, rack: string) {
  const I = CATEGORIES[form.category] ?? CubeIcon
  const w = warranty(form.warranty_until)
  const age = form.purchased_at ? Math.floor((Date.now() - Date.parse(form.purchased_at)) / (365.25 * 86_400_000)) : null
  return <>
    <Panel title={t("Summary")}>
      <div className="flex items-center gap-4">
        <span className="flex size-14 shrink-0 items-center justify-center rounded-panel bg-raised text-fg2"><I className="size-8" aria-hidden /></span>
        <div className="min-w-0">
          <div className="truncate text-[17px] font-medium">{form.name || t("Unnamed")}</div>
          <div className="truncate text-fg2">{[form.manufacturer, form.model].filter(Boolean).join(" ") || form.category}</div>
        </div>
      </div>
      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[13px]">
        <dt className="text-fg2">{t("Status")}</dt><dd>{form.status ? <Status cell level={STATUS_LEVEL[form.status] ?? "off"} label={form.status} /> : "—"}</dd>
        <dt className="text-fg2">{t("Warranty")}</dt><dd className={w ? levelText[w.level] : "text-fg3"}>{w?.label ?? t("Not set")}</dd>
        <dt className="text-fg2">{t("Age")}</dt><dd>{age == null || Number.isNaN(age) ? "—" : age < 1 ? t("Under a year") : t(age > 1 ? "{n} years" : "{n} year", { n: age })}</dd>
        <dt className="text-fg2">{t("Location")}</dt><dd className="truncate">{form.location || "—"}</dd>
        <dt className="text-fg2">{t("Place")}</dt><dd className="truncate">{rack ? <Link to="/racks" className="text-accent">{rack}</Link> : "—"}</dd>
        {form.mgmt_ip && <><dt className="text-fg2">{t("Management")}</dt><dd><a className="font-mono text-accent" href={/^https?:\/\//.test(form.mgmt_ip) ? form.mgmt_ip : `https://${form.mgmt_ip}`} target="_blank" rel="noreferrer noopener">{form.mgmt_ip}</a></dd></>}
      </dl>
    </Panel>
  </>
}

/** Virtual assets that say they run on this device. */
function RunsHere({ host }: { host: string }) {
  const { data } = useApi("/api/c/virtual_assets?perPage=500", { poll: false })
  const rows = (data?.items ?? []).filter((a: any) => same(a.parent, host))
  return (
    <Panel title={t("Runs here ({n})", { n: rows.length })}>
      {rows.length ? <ul className="divide-y divide-line">{rows.map((a: any) => <li key={a.id} className="flex justify-between gap-3 py-1.5"><Link to={`/virtual/${a.id}`} className="truncate hover:text-accent">{a.name}</Link><span className="text-fg3">{a.type}</span></li>)}</ul>
        : <Empty>{t("No virtual asset names this device under Runs on.")}</Empty>}
    </Panel>
  )
}

/** The desk phones that belong to this phone system; nothing when none does. */
function PbxPhones({ pbx }: { pbx: string }) {
  const { data } = useApi(`/api/c/hardware?filter=${encodeURIComponent(`pbx = '${pbx}'`)}&sort=sip_extension,name&perPage=500`, { poll: false })
  const rows: any[] = data?.items ?? []
  if (!rows.length) return null
  return (
    <Panel title={t("Phones on this system ({n})", { n: rows.length })} flush>
      <Table head={["Phone", "Extension", "Model", "Status"]}>
        {rows.map((p) => (
          <tr key={p.id}>
            <Td><Link to={`/hardware/${p.id}`} className="font-medium hover:text-accent">{p.name}</Link></Td>
            <Td className="font-mono">{p.sip_extension || "—"}</Td>
            <Td className="text-fg2">{[p.manufacturer, p.model].filter(Boolean).join(" ") || "—"}</Td>
            <Td>{p.status ? <Status cell level={STATUS_LEVEL[p.status] ?? "off"} label={p.status} /> : "—"}</Td>
          </tr>
        ))}
      </Table>
    </Panel>
  )
}

const CONTAINER_LEVEL: Record<string, Level> = { running: "ok", restarting: "warn", paused: "warn", exited: "off", created: "off", dead: "crit" }

/**
 * The Docker containers of a machine: those of the virtual inventory that run on it, and
 * those its agent sees, through the linked monitor, with a button to record them.
 */
function Containers({ host }: { host: any }) {
  const assets = useApi("/api/c/virtual_assets?perPage=500", { poll: false })
  const monitor = useApi<any[] | null>("/api/monitor/hosts", { poll: false })
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState("")
  const mine = (assets.data?.items ?? []).filter((a: any) => a.type === "docker" && same(a.parent, host.name))
  const agent = (monitor.data ?? []).find((h) => same(h.name, host.name) || same(h.hostname, host.name) || same(h.name, host.hostname) || same(h.hostname, host.hostname))
  const seen: any[] = agent?.containers ?? []
  const record = (c: any) => mine.find((a: any) => same(a.name, c.name))
  const missing = seen.filter((c) => !record(c))
  const add = async (list: any[]) => {
    setError("")
    try {
      for (const c of list) await api("/api/c/virtual_assets", { method: "POST", body: { name: c.name, type: "docker", parent: host.name, image: c.image, status: c.state } })
    } catch (err) { setError((err as Error).message) }
    assets.reload()
  }
  const rows = [...mine.map((a: any) => ({ a, c: seen.find((c) => same(c.name, a.name)) })), ...missing.map((c) => ({ a: null, c }))]
  return <>
    {adding && <RecordForm cols={VIRTUAL} row={null} collection="virtual_assets" rows={assets.data?.items ?? []} defaults={{ type: "docker", parent: host.name }} title="Add container" onDone={() => { setAdding(false); assets.reload() }} />}
    <Panel title={t("Docker containers ({n})", { n: rows.length })} actions={[
      ...(missing.length ? [{ label: t("Record {n} seen by the agent", { n: missing.length }), onClick: () => add(missing) }] : []),
      { label: "Add container", onClick: () => setAdding(true) },
    ]}>
      <ErrorNote>{error}</ErrorNote>
      {rows.length ? (
        <Table head={["Name", "Image", "State", "Inventory"]}>
          {rows.map(({ a, c }) => (
            <tr key={a?.id ?? c.name}>
              <Td>{a ? <Link to={`/virtual/${a.id}`} className="hover:text-accent">{a.name}</Link> : c.name}</Td>
              <Td mono className="text-fg2">{c?.image || a?.image || "—"}</Td>
              <Td>{c ? <Status cell level={CONTAINER_LEVEL[c.state] ?? "info"} label={c.status || c.state} /> : <span className="text-fg3">{a.status || t("Not seen by an agent")}</span>}</Td>
              <Td>{a ? <span className="text-fg2">{t("Recorded")}</span> : <Button onClick={() => add([c])}><PlusIcon className="size-4" aria-hidden />{t("Record")}</Button>}</Td>
            </tr>
          ))}
        </Table>
      ) : <Empty>{agent ? "Its agent sees no container. Add one by hand, or set its Runs on field to this machine." : "No container recorded. Add those it runs, or link the monitor: the agent's containers are then listed here to record."}</Empty>}
    </Panel>
  </>
}

/** The port at the other end of the cable. The link is kept on one of the two ports, either one. */
export const peerOf = (p: any, ports: any[]) => ports.find((q) => p.peer && q.id === p.peer) ?? ports.find((q) => q.peer === p.id)

const PORT_TAB = "Network ports"

/** Network ports of a device, each cabled to a port of another device, as in GLPI. */
function Ports({ device, onChange }: { device: any; onChange: () => void }) {
  const ports = useApi("/api/c/ports?perPage=500", { poll: false })
  const hw = useApi("/api/c/hardware?perPage=500", { poll: false })
  const [edit, setEdit] = useState<any | null | undefined>()
  const devices: any[] = hw.data?.items ?? []
  const deviceName = (id: string) => devices.find((h) => h.id === id)?.name ?? ""
  // shortcut: loads every port to find the far ends; filter on the server if inventories reach thousands of ports.
  const all: any[] = (ports.data?.items ?? []).filter((p: any) => deviceName(p.device))
  const mine = sortRows(all.filter((p) => p.device === device.id), (p) => p.name)
  const free = all.filter((q) => q.device !== device.id && (!peerOf(q, all) || peerOf(q, all)?.id === edit?.id))
  const cols: Col[] = [
    { key: "name", label: "Name", required: true, hint: "As the device labels it, such as eno1 or port 12." },
    { key: "speed", label: "Speed", suggest: ["100 Mb", "1 GbE", "2.5 GbE", "10 GbE", "10 GbE SFP+", "25 GbE SFP28", "40 GbE QSFP+"], hint: "Such as 1 GbE, 10 GbE SFP+." },
    { key: "mac", label: "MAC address", mono: true },
    { key: "vlan", label: "VLAN", hint: "Such as 10, or 10,20 tagged." },
    { key: "peer", label: "Cabled to", type: "select", choices: sortRows(free.map((q) => ({ value: q.id, label: `${deviceName(q.device)} · ${q.name}` })), (o) => o.label) },
    { key: "note", label: "Note" },
    { key: "cable_label", label: "Cable label", section: "Cable", hint: "What is written on the cable. Also on the Cabling page." },
    { key: "cable_color", label: "Cable colour", type: "select", options: ["Blue", "Yellow", "Green", "Red", "Orange", "Purple", "Grey", "White", "Black", "Pink"] },
    { key: "cable_length", label: "Cable length", suggest: ["0.25 m", "0.5 m", "1 m", "2 m", "3 m", "5 m", "10 m"] },
  ]
  // A port holds one cable: unlink whatever pointed here and is no longer the far end.
  const tidy = async (saved: any) => {
    await Promise.all(all.filter((q) => q.peer === saved.id && q.id !== saved.peer).map((q) => api(`/api/c/ports/${q.id}`, { method: "PATCH", body: { peer: "" } })))
    changed()
  }
  const changed = () => { ports.reload(); onChange() }
  const remove = async (p: any) => { if (await ask(t("Delete port {name}?", { name: p.name }), { action: "Delete", danger: true })) { await api(`/api/c/ports/${p.id}`, { method: "DELETE" }); changed() } }
  return <>
    {edit !== undefined && <RecordForm key={edit?.id ?? "new"} cols={cols} row={edit && { ...edit, peer: peerOf(edit, all)?.id ?? "" }} collection="ports" title={edit ? t("Edit port {name}", { name: edit.name }) : "Add port"}
      defaults={{ device: device.id }} rows={all} onSaved={tidy} onDone={() => { setEdit(undefined); changed() }} />}
    <Panel title={t(mine.length === 1 ? "{n} port" : "{n} ports", { n: mine.length })} flush actions={[{ label: "Add port", onClick: () => setEdit(null) }]}>
      <ErrorNote>{ports.error}</ErrorNote>
      {mine.length === 0 ? <div className="px-5 pb-5"><Empty>{t("No port yet. Add them to cable this device to others; cables show on the network map.")}</Empty></div> : (
        <Table head={["Port", "Speed", "MAC", "VLAN", "Cabled to", ""]}>
          {mine.map((p) => {
            const q = peerOf(p, all)
            return (
              <tr key={p.id}>
                <Td className="font-medium">{p.name}</Td>
                <Td className="text-fg2">{p.speed || "—"}</Td>
                <Td mono>{p.mac || "—"}</Td>
                <Td className="text-fg2">{p.vlan || "—"}</Td>
                <Td>{q ? <Link className="text-accent" to={`/hardware/${q.device}#${encodeURIComponent(PORT_TAB)}`}>{deviceName(q.device)} · {q.name}</Link> : <span className="text-fg3">{t("Not cabled")}</span>}</Td>
                <Td className="w-24 whitespace-nowrap text-right">
                  <IconButton label={t("Edit port {name}", { name: p.name })} icon={PencilSquareIcon} onClick={() => setEdit(p)} />
                  <IconButton label={t("Delete port {name}", { name: p.name })} icon={TrashIcon} onClick={() => remove(p)} />
                </Td>
              </tr>
            )
          })}
        </Table>
      )}
    </Panel>
  </>
}

export function HardwareRecord({ id }: { id: string }) {
  const ports = useApi(id === "new" ? null : `/api/c/ports?filter=${encodeURIComponent(`device = '${id}'`)}&perPage=500`, { poll: false })
  const parts = useApi(id === "new" ? null : `/api/c/components?filter=${encodeURIComponent(`device = '${id}'`)}&sort=type,name&perPage=500`, { poll: false })
  const tabs = [
    { id: "Components", label: "Components", count: parts.data?.totalItems, render: (_: any, row: any) => <Fitted device={row} parts={parts} /> },
    { id: PORT_TAB, label: PORT_TAB, count: ports.data?.totalItems, render: (_: any, row: any) => <Ports device={row} onChange={ports.reload} /> },
    { id: "Interventions", label: "Interventions", render: (_: any, row: any) => <DeviceInterventions name={row.name} /> },
    { id: "Links", label: "Links", render: (form: any) => <><LinkedAddresses device={form.name} /><RunsHere host={form.name} />{form.id && <PbxPhones pbx={`hardware:${form.id}`} />}</> },
    { id: "Containers", label: "Containers", render: (_: any, row: any) => <Containers host={row} /> },
    ...recordTabs("hardware"),
  ]
  const { cols, where } = useHardwareCols()
  return <RecordPage title={t("Hardware")} singular="hardware" collection="hardware" cols={cols} path="/hardware" id={id} defaults={HW_DEFAULTS} aside={(form) => HardwareAside(form, where(form))} tabs={tabs} history actions={(row) => recordActions("hardware", row)} />
}

/** Tabs every device and guest has: what it depends on, its backups, runbooks and files. */
const recordTabs = (coll: string) => [
  { id: "Relations", label: "Relations", render: (_: any, row: any) => <Relations name={row.name} /> },
  { id: "Backups", label: "Backups", render: (_: any, row: any) => <DeviceBackups name={row.name} /> },
  { id: "Runbooks", label: "Runbooks", render: (_: any, row: any) => <DeviceRunbooks name={row.name} /> },
  { id: "Files", label: "Files", render: (_: any, row: any) => <Attachments coll={coll} id={row.id} /> },
]

const recordActions = (coll: string, row: any) => <>
  <Button onClick={() => navigate(`/labels?id=${row.id}`)}><QrCodeIcon className="size-5" aria-hidden />{t("Label")}</Button>
  <ShareButton coll={coll} record={row.id} label={row.name} />
</>

function consoleUrl(pve: string, a: any) {
  if (!pve || !a.vmid || !a.pve_node) return ""
  return `/api/proxmox/console?console=${a.type === "vm" ? "kvm" : "lxc"}&vmid=${a.vmid}&vmname=${encodeURIComponent(a.name)}&node=${encodeURIComponent(a.pve_node)}`
}

const VIRTUAL_TYPES: Record<string, Icon> = { vm: ComputerDesktopIcon, container: CubeIcon, docker: CubeTransparentIcon }
const VIRTUAL: Col[] = [
  { key: "type", label: "Type", type: "select", options: Object.keys(VIRTUAL_TYPES), icons: VIRTUAL_TYPES, formOnly: true },
  { key: "name", label: "Name", required: true, section: "Identity", suggest: nextNames },
  { key: "type", label: "Type", type: "select", options: Object.keys(VIRTUAL_TYPES), listOnly: true },
  { key: "parent", label: "Runs on", suggest: true, hint: "The name of a device of the hardware inventory." },
  { key: "image", label: "Image", formOnly: true, suggest: true, when: { key: "type", in: ["docker"] }, hint: "Such as nginx:1.27 or ghcr.io/owner/app:latest." },
  { key: "hostname", label: "Hostname", formOnly: true },
  { key: "ip", label: "Address", mono: true },
  { key: "status", label: "Status", suggest: ["running", "stopped", "paused", "template"] },
  { key: "vcpu", label: "vCPU", type: "number", formOnly: true, section: "Resources" },
  { key: "ram_mb", label: "RAM (MB)", type: "number", formOnly: true },
  { key: "disk_gb", label: "Disk (GB)", type: "number", formOnly: true },
  { key: "vmid", label: "Proxmox VMID", type: "number", formOnly: true, section: "Proxmox", when: { key: "type", in: ["vm", "container"] } },
  { key: "pve_node", label: "Proxmox node", formOnly: true, when: { key: "type", in: ["vm", "container"] } },
  { key: "tags", label: "Tags", type: "tags", hint: "Free labels such as lab, prod or rack-A, to group and filter." },
  { key: "notes", label: "Notes", type: "area", formOnly: true, section: "Notes" },
]

export function Virtual() {
  const proxmox = useApi("/api/settings/proxmox", { poll: false })
  const cols: Col[] = [...VIRTUAL, { key: "console", label: "Console", listOnly: true, render: (a) => { const url = consoleUrl(proxmox.data?.url ?? "", a); return url ? <a className="text-accent" target="_blank" rel="noreferrer" href={url}>{t("Console")}</a> : "—" } }]
  return <CrudPage title={t("Virtual")} singular="asset" collection="virtual_assets" cols={cols} path="/virtual" facet="type" defaults={{ type: "vm" }} importable />
}

export function VirtualRecord({ id }: { id: string }) {
  const proxmox = useApi("/api/settings/proxmox", { poll: false })
  const devices = useApi("/api/c/hardware?perPage=500", { poll: false })
  const aside = (form: any) => {
    const url = consoleUrl(proxmox.data?.url ?? "", form)
    const host = devices.data?.items.find((h: any) => same(h.name, form.parent))
    const hw = form.parent && <Link to={host ? `/hardware/${host.id}` : `/search?q=${encodeURIComponent(form.parent)}`} className="text-accent">{form.parent}</Link>
    return <>
      <Panel title={t("Summary")}>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[13px]">
          <dt className="text-fg2">{t("Runs on")}</dt><dd className="truncate">{hw || "—"}</dd>
          <dt className="text-fg2">{t("Resources")}</dt><dd>{[form.vcpu && `${form.vcpu} vCPU`, form.ram_mb && `${form.ram_mb} MB`, form.disk_gb && `${form.disk_gb} GB`].filter(Boolean).join(" · ") || "—"}</dd>
          <dt className="text-fg2">{t("Address")}</dt><dd className="font-mono">{form.ip || "—"}</dd>
        </dl>
        {url && <a href={url} target="_blank" rel="noreferrer" className="mt-4 inline-block"><Button><CommandLineIcon className="size-5" aria-hidden />{t("Console")}</Button></a>}
      </Panel>
    </>
  }
  const tabs = [
    { id: "Interventions", label: "Interventions", render: (_: any, row: any) => <DeviceInterventions name={row.name} /> },
    { id: "Links", label: "Links", render: (form: any) => <><LinkedAddresses device={form.name} />{form.id && <PbxPhones pbx={`virtual:${form.id}`} />}</> },
    { id: "Containers", label: "Containers", render: (_: any, row: any) => row.type === "docker" ? <Empty>{t("A Docker container runs no other container.")}</Empty> : <Containers host={row} /> },
    ...recordTabs("virtual_assets"),
  ]
  return <RecordPage title={t("Virtual")} singular="asset" collection="virtual_assets" cols={VIRTUAL} path="/virtual" id={id} defaults={{ type: "vm" }} aside={aside} tabs={tabs} history actions={(row) => recordActions("virtual_assets", row)} />
}

const VPN: Col[] = [
  { key: "name", label: "Name", required: true },
  { key: "kind", label: "Type", type: "select", options: ["WireGuard", "Tailscale", "NetBird", "OpenVPN", "ZeroTier", "IPsec", "Mesh VPN", "Other"] },
  { key: "side_a", label: "From", suggest: true, hint: "A device name. With both ends on the network map, the link is drawn there." },
  { key: "side_b", label: "To", suggest: true, hint: "Leave empty for a mesh." },
  { key: "subnet", label: "Tunnel subnet", mono: true },
  { key: "endpoint", label: "Public endpoint", mono: true },
  { key: "status", label: "Status", type: "select", inline: true, options: ["Active", "Planned", "Disabled"] },
  { key: "notes", label: "Notes", type: "area", formOnly: true },
]

export const Vpn = () => <CrudPage title={t("VPN links")} singular="VPN link" collection="vpn_links" cols={VPN} defaults={{ status: "Active" }} />


/** What the search looks in: each collection, the fields searched (the first names the hit) and where a hit leads. */
export const SEARCHED: { coll: string; kind: string; to: string; fields: string[]; record?: boolean }[] = [
  { coll: "hardware", kind: "Hardware", to: "/hardware", fields: ["name", "serial", "model", "location", "mgmt_ip"], record: true },
  { coll: "components", kind: "Components", to: "/components", fields: ["name", "serial", "model", "capacity"] },
  { coll: "virtual_assets", kind: "Virtual", to: "/virtual", fields: ["name", "hostname", "ip"], record: true },
  { coll: "ip_addresses", kind: "IPAM", to: "/ipam", fields: ["address", "device", "hostname", "mac"] },
  { coll: "subnets", kind: "Subnets", to: "/ipam/subnet", fields: ["name", "cidr", "description", "section"], record: true },
  { coll: "vlans", kind: "VLANs", to: "/ipam", fields: ["name", "domain", "description"] },
  { coll: "ports", kind: "Network ports", to: "/cabling", fields: ["name", "mac", "cable_label", "vlan"] },
  { coll: "dns_records", kind: "DNS", to: "/dns", fields: ["name", "value", "zone"] },
  { coll: "tasks", kind: "Tasks", to: "/tasks", fields: ["title", "tags"] },
  { coll: "interventions", kind: "Interventions", to: "/interventions", fields: ["title", "asset", "type"] },
  { coll: "deployments", kind: "Deployments", to: "/deployments", fields: ["name", "target", "version"] },
  { coll: "decisions", kind: "Decisions", to: "/decisions", fields: ["title", "scope", "tags"] },
  { coll: "runbooks", kind: "Runbooks", to: "/runbooks", fields: ["title", "assets", "tags"], record: true },
  { coll: "subscriptions", kind: "Licences", to: "/subscriptions", fields: ["name", "vendor", "asset"] },
  { coll: "backups", kind: "Backups", to: "/backups", fields: ["asset", "target", "tool"] },
  { coll: "vpn_links", kind: "VPN links", to: "/vpn", fields: ["name", "side_a", "side_b", "subnet"] },
]

/** Records whose fields hold `q`, a few per collection, found by the server. */
export async function searchRecords(q: string, per = 5): Promise<{ label: string; sub: string; to: string; kind: string }[]> {
  const found = await Promise.all(SEARCHED.map(async (s) => {
    // Tasks have their own endpoint, kept in step with Nextcloud.
    const rows: any[] = s.coll === "tasks" ? (await api<any[]>("/api/tasks")).filter((r) => s.fields.some((f) => String(r[f] ?? "").toLowerCase().includes(q.toLowerCase()))).slice(0, per)
      : (await api(`/api/c/${s.coll}?perPage=${per}&filter=${encodeURIComponent(s.fields.map((f) => `${f} ~ ${pbq(q)}`).join(" || "))}`).catch(() => ({ items: [] }))).items
    return rows.map((r) => ({ label: String(r[s.fields[0]] ?? ""), sub: [t(s.kind), ...s.fields.slice(1).map((f) => r[f]).filter(Boolean)].join(" · "), to: s.record ? `${s.to}/${r.id}` : s.to, kind: s.kind }))
  }))
  return found.flat()
}

function Hits({ q }: { q: string }) {
  const [hits, setHits] = useState<Awaited<ReturnType<typeof searchRecords>>>()
  useEffect(() => {
    let live = true
    const timer = setTimeout(() => searchRecords(q, 50).then((h) => live && setHits(h)).catch(() => live && setHits([])), 200)
    return () => { live = false; clearTimeout(timer) }
  }, [q])
  if (!hits) return <Empty>{t("Searching…")}</Empty>
  if (!hits.length) return <Empty>{t("Nothing matches.")}</Empty>
  return <ul className="flex flex-col gap-2">{hits.map((h, i) => <li key={i}><Link className="text-accent" to={h.to}>{h.label}</Link> <span className="text-fg3">{h.sub}</span></li>)}</ul>
}

export function SearchPage() {
  const [q, setQ] = useState(new URLSearchParams(location.search).get("q") ?? "")
  const n = q.trim().toLowerCase()
  return (
    <>
      <PageHeader title={t("Search")} />
      <Section>
        <Input label="Search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} />
        <Panel title={t("Results")}>
          {n ? <Hits q={n} /> : <Empty>{t("Type a name, address, serial number or repository.")}</Empty>}
        </Panel>
      </Section>
    </>
  )
}
