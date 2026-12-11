import { GlobeAltIcon, HomeModernIcon, ServerIcon, SignalIcon } from "@heroicons/react/24/outline"
import { useRef, useState } from "react"
import { MapControls, matches, useFullscreen, usePanZoom, zoomed } from "../ui/canvas"
import { BLINK, Button, Check, Empty, ErrorNote, Status } from "../ui/components"
import { GroupedView, TreeView } from "../ui/mapviews"
import { api, fmt, type Level, levelOf, levelText, useApi, useStored } from "../ui/lib"
import { navigate, PageHeader } from "../ui/shell"
import { HOST_TYPES } from "./hosts"
import { hostTrouble } from "./overview"
import { t, tn } from "../ui/i18n"

export interface MapNode {
  id?: string; label: string; state: Level; type: string
  /** Position of the parent in the list. Top-level nodes hang from the hub. */
  parent: number | null
  x?: number | null; y?: number | null
  detail?: Record<string, string | null>; link?: string
  /** What the signed-in page adds for a taller card. A status page has none. */
  live?: Live
}
interface Live {
  /** Use of the CPU, memory and disk, as short bars. */
  bars?: { label: string; pct: number; level: Level }[]
  /** Whether each recent check of a probe passed, oldest first. */
  beats?: boolean[]
  /** What is wrong, in words. */
  note?: string
  /** Needs a look: it blinks. Not a muted host, nor one that never had an agent. */
  trouble?: boolean
}
interface At { x: number; y: number }
export { zoomed }

/** Each node is a card; columns of cards fan out from the hub, on both of its sides. */
const CARD_W = 212, CARD_H = 64, HUB_R = 38
/** A card and the room its connector needs to bend. */
const COLUMN = 300
const ROW = 84
/** Cards with bars are larger, and places are stretched as much when drawn, so that a saved place suits both sizes. */
const SMALL = { w: CARD_W, h: CARD_H, x: 1, y: 1 }
const LARGE = { w: 248, h: 92, x: 350 / COLUMN, y: 114 / ROW }
/** More siblings than this without guests take two staggered columns, or the map grows too tall to read. */
const STAGGERED = 4
const PADDING = 40
const STATES: Level[] = ["ok", "warn", "crit", "off"]
/** Seconds a dot takes to run one dash along a connector: an alert hurries. */
const FLOW: Partial<Record<Level, number>> = { ok: 1.8, info: 1.8, warn: 1.1, crit: 0.6 }
/** Milliseconds between one ring of cards popping in and the next. */
const STAGGER = 140

/**
 * The hub in the middle, top-level nodes split between its right and left so that both
 * columns stay short, children one column further out. Each leaf takes a row of its own, or
 * half of one when they are many, every other one then a column further, and a parent sits
 * level with the middle of its children, so that nothing overlaps.
 */
export function autoLayout(nodes: MapNode[]): At[] {
  const kids = (parent: number | null) => nodes.flatMap((n, i) => (n.parent === parent ? [i] : []))
  const alone = (i: number) => !kids(i).length
  /** Rows a family takes: its parents first, then those without guests. */
  const rows = (list: number[]): number => {
    const few = list.filter(alone).length
    return list.filter((i) => !alone(i)).reduce((sum, i) => sum + rows(kids(i)), 0) + (few > STAGGERED ? (few + 1) / 2 : few)
  }
  const sides: number[][] = [[], []]
  // The tallest first, so that both sides end close to level.
  const roots = kids(null)
  const load = [0, 0]
  for (const r of [...roots.filter((i) => !alone(i)).sort((a, b) => rows(kids(b)) - rows(kids(a))), ...roots.filter(alone)]) {
    const s = load[0] <= load[1] ? 0 : 1
    sides[s].push(r)
    load[s] += rows(kids(r)) || 0.5
  }
  const out = nodes.map(() => ({ x: 0, y: 0 }))
  sides.forEach((list, s) => {
    const dir = s ? -1 : 1
    let row = -(rows(list) - 1) / 2
    const put = (i: number, depth: number, y: number) => { out[i] = { x: dir * depth * COLUMN, y: Math.round(y * ROW) }; return y }
    const place = (list: number[], depth: number): number => {
      const ys = list.filter((i) => !alone(i)).map((i) => put(i, depth, place(kids(i), depth + 1)))
      const few = list.filter(alone), step = few.length > STAGGERED ? 0.5 : 1
      few.forEach((i, n) => { ys.push(put(i, depth + (step < 1 ? n % 2 : 0), row)); row += step })
      if (step < 1) row += 0.5
      return (Math.min(...ys) + Math.max(...ys)) / 2
    }
    if (list.length) place(list, 1)
  })
  return out
}

/**
 * A connector leaves the side of a box that faces the other one and bends like a cable. `aw` and
 * `bw` are the widths of both ends. Past a nearer `column` of cards it runs straight, in the gap
 * the staggered ones leave.
 */
export function connector(a: At, aw: number, b: At, bw: number, column = COLUMN) {
  const dir = b.x >= a.x ? 1 : -1
  const from = { x: a.x + (dir * aw) / 2, y: a.y }, to = { x: b.x - (dir * bw) / 2, y: b.y }
  const short = b.x - dir * (column + bw / 2)
  const past = dir * (short - from.x) > 20
  const end = past ? short : to.x
  const bend = Math.max(past ? 0 : 40, Math.abs(end - from.x) / 2)
  return { from, to, d: `M${from.x} ${from.y} C${from.x + dir * bend} ${from.y} ${end - dir * bend} ${to.y} ${end} ${to.y}${past ? ` H${to.x}` : ""}` }
}

/** A stopped guest is not an outage, but it is worth a look. */
export function hubState(nodes: MapNode[]): Level {
  if (nodes.some((n) => n.state === "crit")) return "crit"
  return nodes.some((n) => n.state === "warn" || n.state === "off") ? "warn" : "ok"
}

/** A node, the chain of hosts above it and everything below it: what a hover brings forward. */
export function family(nodes: Pick<MapNode, "parent">[], i: number) {
  const out = new Set<number>([i])
  for (let p = nodes[i].parent; p != null && !out.has(p); p = nodes[p].parent) out.add(p)
  const down = (j: number) => nodes.forEach((n, k) => { if (n.parent === j && !out.has(k)) { out.add(k); down(k) } })
  down(i)
  return out
}

/** Box around a host and everything it runs, from where the cards actually are. */
export function frameOf(at: At[], members: Iterable<number>, { w, h } = SMALL) {
  const pts = [...members].map((i) => at[i])
  const x = Math.min(...pts.map((p) => p.x)) - w / 2 - 9, y = Math.min(...pts.map((p) => p.y)) - h / 2 - 9
  return { x, y, w: Math.max(...pts.map((p) => p.x)) + w / 2 + 9 - x, h: Math.max(...pts.map((p) => p.y)) + h / 2 + 9 - y }
}

/** A node with what the lists of hosts and probes know of it: bars, trouble and the figures of the hover panel. */
export function enrich(n: MapNode, hosts: any[], probes: any[], th: any): MapNode {
  const h = hosts.find((x) => x.id === n.id), p = probes.find((x) => x.id === n.id)
  const bad = n.state === "warn" || n.state === "crit"
  if (h) {
    const on = h.status !== "off"
    const bar = (label: string, pct: number | null, warn?: number, crit?: number) => (on && pct != null ? [{ label, pct, level: levelOf(pct, warn, crit) }] : [])
    return {
      ...n,
      live: {
        bars: [...bar("CPU", h.cpu, th.warn, th.crit), ...bar("RAM", h.mem, th.warn, th.crit), ...bar("Disk", h.disk, th.disk_warn ?? th.warn, th.disk_crit ?? th.crit)],
        note: on ? [...(h.issues ?? [])].sort((a: any, b: any) => +(b.level === "crit") - +(a.level === "crit")).map((i: any) => tn(i.message)).join(" · ") || undefined : h.last_seen ? t("Last seen {ago}", { ago: fmt.ago(h.last_seen) }) : undefined,
        trouble: hostTrouble(h),
      },
      detail: {
        ...n.detail,
        ...(on && {
          Disk: fmt.pct(h.disk), "Network in": fmt.bps(h.rx), "Network out": fmt.bps(h.tx),
          Containers: h.containers_total ? `${h.containers_running} / ${h.containers_total}` : null, Uptime: fmt.uptime(h.uptime_s),
        }),
        "Pending updates": h.updates ? String(h.updates) : null, System: h.os || null,
      },
    }
  }
  if (p) {
    const up = p.uptime_90d == null ? null : `${fmt.num(p.uptime_90d)} %`
    return {
      ...n,
      live: { beats: p.history?.slice(-24), note: bad ? tn(p.message ?? "") || undefined : undefined, trouble: !p.muted && bad },
      detail: { ...n.detail, "Uptime, 90 days": up, Certificate: p.cert_days == null ? null : t("{n} days", { n: p.cert_days }) },
    }
  }
  return { ...n, live: {} }
}

/** The figures a card has room for, from what the server sent: none on a public page. */
export function figures(detail?: Record<string, string | null>) {
  return ([["CPU", detail?.CPU], ["RAM", detail?.Memory], ["", detail?.Temperature], ["", detail?.Latency]] as const)
    .filter(([, v]) => v).map(([k, v]) => (k ? `${k} ${v}` : v)).join(" · ")
}

/** How many hops from the hub, so that cards pop in ring after ring. */
const depthOf = (nodes: MapNode[], i: number) => {
  let d = 1
  for (let p = nodes[i].parent; p != null && d < nodes.length; p = nodes[p].parent) d++
  return d
}

/** `internet` is the node that VPS and hosts at a public address hang from, outside the homelab. */
const ICONS: Record<string, any> = { ...HOST_TYPES, probe: { label: "Probe", icon: SignalIcon }, internet: { label: "External providers", icon: GlobeAltIcon } }
/** The icon tile takes the colour of the kind of thing, as on the manager's map; the state has the border and the dot. */
const FAMILY: Record<string, string> = { proxmox: "text-accent", physical: "text-accent", vm: "text-s3", ct: "text-s3", oci: "text-s3", vps: "text-s4", internet: "text-s4", probe: "text-info" }
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const stroke = (l: Level) => (l === "ok" ? "var(--color-line2)" : `var(--color-${l})`)

/** The line from a parent to a child: a cable with a port at each end, and dots running down it while the child is up. */
function Connector({ d, from, to, state, lit, hot, delay }: ReturnType<typeof connector> & { state: Level; lit: boolean; hot: boolean; delay: number }) {
  const color = hot ? "var(--color-accent)" : stroke(state)
  const off = state === "off"
  const style = { "--delay": `${delay}ms`, "--flow": `${(FLOW[state] ?? 1.8) / (hot ? 2 : 1)}s` } as React.CSSProperties
  return (
    <g opacity={lit ? 1 : 0.15} className="transition-opacity" style={style}>
      {off
        ? <path d={d} fill="none" stroke={color} strokeWidth={1.5} strokeDasharray="5 5" strokeOpacity={0.7} />
        : <path d={d} fill="none" stroke={color} strokeWidth={hot ? 2.5 : 1.75} strokeOpacity={hot || state !== "ok" ? 0.9 : 0.55} pathLength={100} strokeDasharray="100" className="map-draw" />}
      {!off && <path d={d} fill="none" stroke={hot ? "var(--color-accent)" : `var(--color-${state})`} strokeWidth={3.5} strokeLinecap="round" strokeDasharray="0.5 23.5" className="map-flow" />}
      {[from, to].map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={3.5} fill="var(--color-surface)" stroke={color} strokeWidth={1.5} />)}
    </g>
  )
}

function Card({ at, n, size, blink, dim, mark, delay, onDown, onShow, onHide }: { at: At; n: MapNode; size: typeof SMALL; blink?: boolean; dim?: boolean; mark?: boolean; delay: number; onDown?: (e: React.PointerEvent) => void; onShow?: () => void; onHide?: () => void }) {
  const I = ICONS[n.type]?.icon ?? ServerIcon
  const address = n.detail?.Address ?? n.detail?.Target
  const kind = t(ICONS[n.type]?.label ?? n.type)
  const { w, h } = size
  const { bars = [], beats = [], note } = n.live ?? {}
  // With bars or checks under it, the name's second line says what is wrong, else the address.
  const large = h > CARD_H
  const third = n.state === "off" ? t("Offline") : large ? (bars.length || beats.length ? "" : n.detail?.Agent ? t("No agent") : address ? kind : "") : figures(n.detail) || (address ? kind : "")
  const top = large ? -18 : 0
  const second = large && note ? note : address ?? kind
  const box = { x: -w / 2, y: -h / 2, width: w, height: h, rx: 12 }
  return (
    <g transform={`translate(${at.x} ${at.y})`} opacity={dim ? 0.25 : 1} className={`outline-none transition-opacity [&:focus-visible_.card]:stroke-accent ${n.link ? "cursor-pointer" : ""}`} tabIndex={n.link ? 0 : undefined} role={n.link ? "link" : undefined} aria-label={`${n.label}: ${n.state}`}
      onPointerDown={onDown} onPointerEnter={onShow} onPointerLeave={onHide} onFocus={onShow} onBlur={onHide} onKeyDown={(e) => { if (e.key === "Enter" && n.link) navigate(n.link) }}>
      <g className="map-pop" style={{ "--delay": `${delay}ms` } as React.CSSProperties}>
        {n.state === "crit" && !blink && <rect {...box} fill="none" stroke="var(--color-crit)" strokeWidth={2} className="map-ping" />}
        {mark && <rect x={box.x - 6} y={box.y - 6} width={w + 12} height={h + 12} rx={16} fill="none" stroke="var(--color-accent)" strokeWidth={2} strokeDasharray="4 3" />}
        <rect {...box} fill="var(--color-surface)" stroke={stroke(n.state)} strokeOpacity={n.state === "ok" ? 0.6 : 1} strokeWidth={1.5} className="card" />
        {blink && <rect {...box} fill={`var(--color-${n.state})`} fillOpacity={0.18} stroke={`var(--color-${n.state})`} strokeWidth={3} className={`pointer-events-none ${BLINK[n.state] ?? BLINK.warn}`} />}
        <g className={FAMILY[n.type] ?? "text-fg2"}>
          <rect x={box.x + 10} y={top - 18} width={36} height={36} rx={9} fill="currentColor" fillOpacity={0.16} />
          <I x={box.x + 18} y={top - 10} width={20} height={20} />
        </g>
        <text x={box.x + 56} y={large ? top - 3 : third ? -9 : -3} fontSize={large ? 14 : 13} fontWeight={500} fill="var(--color-fg)">{short(n.label, 20)}</text>
        <text x={box.x + 56} y={large ? top + 14 : third ? 7 : 14} fontSize={11} fill={large && note && n.state !== "off" ? `var(--color-${n.state === "ok" ? "fg2" : n.state})` : "var(--color-fg3)"} fontFamily={second === address ? "var(--font-mono, monospace)" : undefined}>{short(second, second === address ? 26 : 31)}</text>
        {bars.map((b, i) => {
          const bw = (w - 24 - 20) / 3, x = box.x + 12 + i * (bw + 10)
          return (
            <g key={b.label}>
              <text x={x} y={21} fontSize={10.5} fill="var(--color-fg3)">{t(b.label)}</text>
              <text x={x + bw} y={21} fontSize={10.5} textAnchor="end" fill={b.level === "ok" ? "var(--color-fg2)" : `var(--color-${b.level})`}>{Math.round(b.pct)} %</text>
              <rect x={x} y={28} width={bw} height={4} rx={2} fill="var(--color-raised)" />
              <rect x={x} y={28} width={(bw * Math.min(100, Math.max(2, b.pct))) / 100} height={4} rx={2} fill={`var(--color-${b.level})`} />
            </g>
          )
        })}
        {beats.map((up, i) => <rect key={i} x={box.x + 12 + i * 6} y={18} width={4} height={14} rx={2} fill={up ? "var(--color-ok)" : "var(--color-crit)"} />)}
        {beats.length > 0 && <text x={w / 2 - 12} y={29} fontSize={11.5} textAnchor="end" fill="var(--color-fg2)">{n.detail?.Latency ?? ""}</text>}
        {third && <text x={large ? box.x + 12 : box.x + 56} y={large ? 28 : 23} fontSize={10.5} fill={n.state === "off" ? "var(--color-off)" : "var(--color-fg2)"}>{short(third, 28)}</text>}
        <circle cx={w / 2 - 12} cy={box.y + 12} r={4} fill={`var(--color-${n.state})`} />
      </g>
    </g>
  )
}

function Hub({ state }: { state: Level }) {
  return (
    <g aria-hidden>
      <circle r={HUB_R + 10} fill={`var(--color-${state})`} fillOpacity={0.14} className="map-breathe" />
      <g className="map-pop">
        <circle r={HUB_R} fill="var(--color-surface)" stroke={`var(--color-${state})`} strokeWidth={2.5} />
        <HomeModernIcon x={-13} y={-21} width={26} height={26} className={levelText[state]} />
        <text y={19} textAnchor="middle" fontSize={11} fill="var(--color-fg2)">Homelab</text>
      </g>
    </g>
  )
}

/** Cards around a hub, drawn from whatever the server chose to send: a public page only has names and states. A wall is `still`, as nobody can reach it. */
export function LiveMap({ nodes, still, blink, onMove }: { nodes: MapNode[]; still?: boolean; blink?: boolean; onMove?: (i: number, at: At) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const svg = useRef<SVGSVGElement>(null)
  const inner = useRef<SVGGElement>(null)
  const grab = useRef<{ i: number; px: number; py: number; scale: number; from: At; moved: boolean } | null>(null)
  // A public page scrolls with the wheel; zooming there is left to the buttons and fingers.
  const zoom = usePanZoom(svg, { enabled: !still, wheel: !!onMove })
  const full = useFullscreen(box)
  const [dragged, setDragged] = useState<{ i: number; at: At } | null>(null)
  const [shown, setShown] = useState<number | null>(null)
  const [query, setQuery] = useState("")
  // Cards this small cannot be read on a phone: the tree says the same there.
  const [mode, setMode] = useState(() => (onMove && matchMedia("(max-width: 639px)").matches ? "tree" : "map"))

  if (!nodes.length) return <div className="flex h-full items-center justify-center p-4"><Empty>{t("Nothing to show yet.")}</Empty></div>
  const auto = autoLayout(nodes)
  const size = nodes.some((n) => n.live) ? LARGE : SMALL
  const placed = nodes.map((n, i) => (n.x != null && n.y != null ? { x: n.x, y: n.y } : auto[i])).map((p) => ({ x: p.x * size.x, y: p.y * size.y }))
  const pos = (i: number) => (dragged?.i === i ? dragged.at : placed[i])
  const xs = placed.map((p) => p.x), ys = placed.map((p) => p.y)
  const [left, right] = [Math.min(-HUB_R, ...xs.map((x) => x - size.w / 2)) - PADDING, Math.max(HUB_R, ...xs.map((x) => x + size.w / 2)) + PADDING]
  const [top, low] = [Math.min(-HUB_R, ...ys.map((y) => y - size.h / 2)) - PADDING * (still ? 1 : 1.75), Math.max(HUB_R, ...ys.map((y) => y + size.h / 2)) + PADDING]
  const counts = STATES.map((l) => [l, nodes.filter((n) => n.state === l).length] as const).filter(([, n]) => n)
  const found = query.trim() ? nodes.flatMap((n, i) => (matches(query, n.label, ...Object.values(n.detail ?? {})) ? [i] : [])) : null
  const near = shown != null ? family(nodes, shown) : null
  const lit = (i: number) => (near ? near.has(i) : found ? found.includes(i) : true)
  const delay = (i: number) => depthOf(nodes, i) * STAGGER + (i % 8) * 20

  const down = (e: React.PointerEvent, i: number) => {
    if (e.button !== 0) return
    e.stopPropagation()
    svg.current!.setPointerCapture(e.pointerId)
    grab.current = { i, px: e.clientX, py: e.clientY, scale: inner.current!.getScreenCTM()?.a ?? 1, from: placed[i], moved: false }
  }
  const move = (e: React.PointerEvent) => {
    zoom.handlers.onPointerMove(e)
    const g = grab.current
    if (!g) return
    const p = zoom.inside(e)
    const [dx, dy] = [p.clientX - g.px, p.clientY - g.py]
    if (!g.moved && Math.hypot(dx, dy) < 4) return
    g.moved = true
    if (!onMove) return
    zoom.hold()
    setDragged({ i: g.i, at: { x: g.from.x + dx / g.scale, y: g.from.y + dy / g.scale } })
  }
  const up = (e: React.PointerEvent) => {
    zoom.handlers.onPointerUp(e)
    const g = grab.current
    grab.current = null
    if (!g) return
    if (dragged) onMove?.(dragged.i, { x: Math.round(dragged.at.x / size.x), y: Math.round(dragged.at.y / size.y) })
    setDragged(null)
    if (!g.moved && nodes[g.i].link) navigate(nodes[g.i].link!)
  }
  const hovered = shown == null ? undefined : nodes[shown]
  const MODES = [["map", "Map"], ["tree", "Tree"], ["groups", "By type"]]

  return (
    <div ref={box} className="relative h-full min-h-0 overflow-hidden bg-surface">
      {!still && (
        <div role="tablist" className="absolute right-2 top-2 z-10 flex rounded-control border border-line bg-surface">
          {MODES.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={mode === id} onClick={() => setMode(id)} className={`h-9 max-sm:h-11 rounded-control px-3 text-[13px] ${mode === id ? "bg-accent-soft text-accent" : "text-fg2 hover:text-fg"}`}>{t(label)}</button>)}
        </div>
      )}
      {!still && mode !== "map" && <div className="h-full overflow-auto pt-14">{mode === "tree" ? <TreeView nodes={nodes.map((n) => ({ ...n, sub: n.detail?.Address ?? n.detail?.IP ?? undefined }))} icons={ICONS} /> : <GroupedView nodes={nodes} icons={ICONS} />}</div>}
      <div className={`size-full ${!still && mode !== "map" ? "hidden" : ""}`}>
        <svg ref={svg} viewBox={zoom.frame(`${left} ${top} ${right - left} ${low - top}`)} tabIndex={still ? undefined : 0} onKeyDown={zoom.onKeyDown}
          className={`size-full select-none outline-none ${still ? "pointer-events-none" : `cursor-grab active:cursor-grabbing ${onMove ? "touch-none" : "touch-pan-y"}`}`} role="group" aria-label={t("Map of the homelab")}
          onPointerDown={zoom.handlers.onPointerDown} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
          <g ref={inner} transform={zoom.transform}>
            {nodes.map((n, i) => {
              if (!nodes.some((c) => c.parent === i)) return null
              const at = nodes.map((_, j) => pos(j))
              const f = frameOf(at, [...family(nodes, i)].filter((j) => j === i || depthOf(nodes, j) > depthOf(nodes, i)), size)
              return <rect key={`f${n.id ?? i}`} x={f.x} y={f.y} width={f.w} height={f.h} rx={16} fill="var(--color-bg)" fillOpacity={0.5} stroke="var(--color-line)" opacity={lit(i) ? 1 : 0.3} className="pointer-events-none transition-opacity" />
            })}
            {nodes.map((n, i) => {
              const [a, aw] = n.parent == null ? [{ x: 0, y: 0 }, HUB_R * 2] : [pos(n.parent), size.w]
              const on = lit(i) && (n.parent == null || lit(n.parent))
              return <Connector key={n.id ?? i} {...connector(a, aw, pos(i), size.w, COLUMN * size.x)} state={n.state} lit={on} hot={!!near && on} delay={delay(i) - STAGGER / 2} />
            })}
            <Hub state={hubState(nodes)} />
            {nodes.map((n, i) => <Card key={n.id ?? i} at={pos(i)} n={n} size={size} blink={blink && n.live?.trouble} delay={delay(i)} dim={!lit(i)} mark={!!found?.includes(i)} onDown={still ? undefined : (e) => down(e, i)} onShow={() => setShown(i)} onHide={() => setShown(null)} />)}
          </g>
        </svg>
        {!still && <MapControls className="absolute left-2 top-2" zoom={zoom} full={full} query={query} onQuery={setQuery} found={found?.length} onFind={() => found?.length && zoom.focus(pos(found[0]))} />}
        <div className="absolute bottom-2 left-3 flex gap-3">{counts.map(([l, n]) => <Status key={l} cell level={l} label={String(n)} />)}</div>
        {hovered && (
          <div className={`pointer-events-none absolute w-72 ${pos(shown!).x > 0 ? "bottom-10 left-2" : "bottom-2 right-2"} max-w-[calc(100%-1rem)] rounded-box border border-line bg-surface p-4`}>
            <p className="truncate font-medium">{hovered.label}</p>
            <p className="text-[13px] text-fg3">{t(ICONS[hovered.type]?.label ?? hovered.type)}</p>
            <div className="my-1.5"><Status cell level={hovered.state} /></div>
            {hovered.live?.note && <p className={`mb-2 text-[13px] ${levelText[hovered.state]}`}>{hovered.live.note}</p>}
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
              {Object.entries(hovered.detail ?? {}).filter(([, v]) => v).map(([k, v]) => <div key={k} className="contents"><dt className="text-fg3">{t(k)}</dt><dd className="truncate text-right">{v}</dd></div>)}
            </dl>
          </div>
        )}
      </div>
    </div>
  )
}

export function MapPage() {
  const { data, error, reload } = useApi<MapNode[]>("/api/map")
  const [moved, setMoved] = useState<Record<string, At>>({})
  const [saveError, setSaveError] = useState("")
  const [blink, setBlink] = useStored("nyx.map.blink", true)
  const hosts = useApi<any[]>("/api/hosts"), probes = useApi<any[]>("/api/probes")
  const th = useApi("/api/settings/thresholds", { poll: false }).data ?? {}
  // The figures come with the cards: they would jump to a larger size a moment later.
  const ready = data && (hosts.data || hosts.error) && (probes.data || probes.error)
  const nodes = (data ?? []).map((n) => enrich({ ...n, ...moved[n.id!] }, hosts.data ?? [], probes.data ?? [], th))
  const save = (layout: Record<string, At>) => api("/api/settings/map_layout", { method: "PUT", body: layout }).then(() => setSaveError(""), (e) => setSaveError(e.message))
  const place = (i: number, at: At) => {
    const next = { ...moved, [nodes[i].id!]: at }
    setMoved(next)
    save({ ...Object.fromEntries(nodes.filter((n) => n.x != null && n.y != null).map((n) => [n.id, { x: n.x, y: n.y }])), ...next })
  }
  const reset = async () => { await save({}); setMoved({}); reload() }
  return (
    <>
      <PageHeader title={t("Map")} subtitle="Drag a card to place it, open it with a click, hover it for its details." onRefresh={() => { reload(); hosts.reload(); probes.reload() }} actions={<><Check label="Blink on trouble" checked={blink} onChange={(e) => setBlink(e.target.checked)} /><Button onClick={reset}>{t("Reset layout")}</Button></>} />
      <ErrorNote>{error || saveError}</ErrorNote>
      <div className="h-[calc(100dvh-12.5rem)] min-h-96 overflow-hidden rounded-panel border border-line bg-surface">{ready && <LiveMap nodes={nodes} blink={blink} onMove={place} />}</div>
    </>
  )
}
