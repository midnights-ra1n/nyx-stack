import { ServerStackIcon } from "@heroicons/react/24/outline"
import { Empty, Skeleton } from "../ui/components"
import { t } from "../ui/i18n"
import { useApi } from "../ui/lib"

/** Row height of the topology, in pixels: one DNS name per row. */
const ROW = 40
const BOX = 32

export interface DnsRecord { id: string; name: string; type?: string; value?: string; source?: string; zone?: string }
/** Who holds an address: a device, a guest, or an IPAM entry's name, by IP. */
export type Owners = Record<string, string>

export interface Graph {
  height: number
  servers: { key: string; y: number }[]
  names: { r: DnsRecord; y: number; server: string; target: string }[]
  targets: { key: string; label: string; sub?: string; y: number }[]
}

/**
 * The three columns of the DNS topology: the server that keeps each record, its name, and
 * what it points to (the machine holding the address, or the name a CNAME leads to). A
 * target shared by several names is drawn once, as near as it can to the names using it.
 */
export function dnsGraph(records: DnsRecord[], owners: Owners): Graph {
  const server = (r: DnsRecord) => r.source?.trim() || t("Not set")
  const sorted = [...records].sort((a, b) => server(a).localeCompare(server(b)) || (a.zone ?? "").localeCompare(b.zone ?? "") || a.name.localeCompare(b.name, undefined, { numeric: true }))
  const names = sorted.map((r, i) => ({ r, y: i * ROW, server: server(r), target: `${r.type === "CNAME" ? "n" : "v"}:${r.value ?? ""}` }))
  const servers = [...new Set(names.map((n) => n.server))].map((key) => {
    const ys = names.filter((n) => n.server === key).map((n) => n.y)
    return { key, y: (Math.min(...ys) + Math.max(...ys)) / 2 }
  })
  // Each target at the middle of the names using it, pushed down so that none overlaps.
  const wanted = new Map<string, number[]>()
  for (const n of names) wanted.set(n.target, [...(wanted.get(n.target) ?? []), n.y])
  const targets: Graph["targets"] = []
  for (const [key, ys] of [...wanted].sort((a, b) => avg(a[1]) - avg(b[1]))) {
    const value = key.slice(2)
    const owner = key.startsWith("v:") ? owners[value] : undefined
    const y = Math.max(avg(ys), targets.length ? targets[targets.length - 1].y + ROW : 0)
    targets.push({ key, label: owner || value || "—", sub: owner ? value : undefined, y })
  }
  const height = Math.max(ROW, ...names.map((n) => n.y + ROW), ...targets.map((x) => x.y + ROW))
  return { height, servers, names, targets }
}

const avg = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length

/** The columns, in percent of the width: where each starts and ends. */
const COLS = { server: [0, 20], name: [30, 60], target: [70, 100] } as const

/** A curve from the right edge of one column to the left edge of the next, in the SVG's percent units. */
const link = (x1: number, y1: number, x2: number, y2: number) => {
  const mid = (x1 + x2) / 2
  return `M${x1} ${y1}C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`
}

const TYPE_CLASS: Record<string, string> = { A: "text-info", AAAA: "text-info", CNAME: "text-accent" }

/** Servers, names and what they point to, linked: the DNS of the homelab at a glance. */
export function DnsTopology({ records, owners }: { records: DnsRecord[]; owners: Owners }) {
  if (!records.length) return <Empty>{t("No DNS record yet. Add one, import a CSV or paste a hosts file.")}</Empty>
  const g = dnsGraph(records, owners)
  const mid = (y: number) => y + BOX / 2
  const targetY = Object.fromEntries(g.targets.map((x) => [x.key, x.y]))
  const serverY = Object.fromEntries(g.servers.map((s) => [s.key, s.y]))
  const box = "absolute flex items-center gap-2 overflow-hidden rounded-control border px-2.5 text-[13px]"
  const place = (col: readonly [number, number], y: number) => ({ left: `${col[0]}%`, width: `${col[1] - col[0]}%`, top: y, height: BOX })
  return (
    <div className="overflow-x-auto">
      <div className="mb-2 grid min-w-[44rem] grid-cols-[20%_10%_30%_10%_30%] text-xs text-fg3">
        <span>{t("DNS server")}</span><span /><span>{t("Name")}</span><span /><span>{t("Points to")}</span>
      </div>
      <div role="img" aria-label={t("DNS topology")} className="relative min-w-[44rem]" style={{ height: g.height }}>
        <svg className="pointer-events-none absolute inset-0 size-full" viewBox={`0 0 100 ${g.height}`} preserveAspectRatio="none" aria-hidden>
          {g.names.map((n) => (
            <g key={n.r.id} fill="none" strokeWidth={1.5} vectorEffect="non-scaling-stroke" className="stroke-line2">
              <path d={link(COLS.server[1], mid(serverY[n.server]), COLS.name[0], mid(n.y))} vectorEffect="non-scaling-stroke" />
              <path d={link(COLS.name[1], mid(n.y), COLS.target[0], mid(targetY[n.target]))} vectorEffect="non-scaling-stroke" className={n.r.type === "CNAME" ? "stroke-accent/60" : "stroke-info/60"} strokeDasharray={n.r.type === "CNAME" ? "4 3" : undefined} />
            </g>
          ))}
        </svg>
        {g.servers.map((s) => (
          <div key={s.key} className={`${box} border-line2 bg-raised font-medium`} style={place(COLS.server, s.y)}>
            <ServerStackIcon className="size-4 shrink-0 text-fg3" aria-hidden /><span className="truncate">{s.key}</span>
          </div>
        ))}
        {g.names.map((n) => (
          <div key={n.r.id} title={`${n.r.name} ${n.r.type ?? ""} ${n.r.value ?? ""}`} className={`${box} border-line bg-surface`} style={place(COLS.name, n.y)}>
            <span className={`w-11 shrink-0 font-mono text-[11px] font-medium ${TYPE_CLASS[n.r.type ?? ""] ?? "text-fg3"}`}>{n.r.type || "A"}</span>
            <span className="truncate font-mono">{n.r.name}</span>
          </div>
        ))}
        {g.targets.map((x) => (
          <div key={x.key} className={`${box} border-line bg-surface`} style={place(COLS.target, x.y)} title={x.sub ? `${x.label} · ${x.sub}` : x.label}>
            <span className={`truncate ${x.sub ? "font-medium" : "font-mono"}`}>{x.label}</span>
            {x.sub && <span className="ml-auto shrink-0 font-mono text-[11px] text-fg3">{x.sub}</span>}
          </div>
        ))}
      </div>
    </div>
  )
}

/** Who holds each address, from the IPAM, then the devices' management addresses and the guests'. */
export function ownersOf(ips: any[], hardware: any[], virtual: any[]): Owners {
  const out: Owners = {}
  for (const v of virtual) if (v.ip && v.name) out[v.ip] ??= v.name
  for (const h of hardware) if (h.mgmt_ip && h.name) out[h.mgmt_ip] ??= h.name
  for (const a of ips) if (a.address && (a.device || a.hostname)) out[a.address] = a.device || a.hostname
  return out
}

/** The topology with its own data, for the DNS page and the network map. */
export function DnsTopologyLoaded({ records }: { records?: DnsRecord[] }) {
  const own = useApi(records ? null : "/api/c/dns_records?perPage=500", { poll: false })
  const ips = useApi("/api/c/ip_addresses?perPage=500", { poll: false })
  const hw = useApi("/api/c/hardware?perPage=500", { poll: false })
  const va = useApi("/api/c/virtual_assets?perPage=500", { poll: false })
  const rows = records ?? own.data?.items
  if (!rows || !ips.data || !hw.data || !va.data) return <Skeleton lines={5} />
  return <DnsTopology records={rows} owners={ownersOf(ips.data.items, hw.data.items, va.data.items)} />
}
