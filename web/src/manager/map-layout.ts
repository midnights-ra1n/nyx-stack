/** Card size and spacing of the network map. */
export const W = 176, H = 52, GAP_Y = 14, INDENT = 28, GAP_X = 56, PAD = 24
/** Room above the first row for the arcs between its cards. */
export const TOP = PAD + 64
const COL = W + INDENT + GAP_X
const ROW = H + GAP_Y

/** Machines that run guests. */
export const HOSTS = ["proxmox", "physical", "server"]
/** Network gear, drawn above the hosts in this order: from the Internet down to the access points. */
export const GEAR = ["internet", "firewall", "router", "switch", "ap"]

interface N { id: string; name: string; type?: string }
interface L { source: string; target: string }

const byName = (a: N, b: N) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })

/** Child id → host id: anything that is not a host or network gear, linked to a host. */
export function parents(nodes: N[], links: L[]): Record<string, string> {
  const type = new Map(nodes.map((n) => [n.id, n.type ?? ""]))
  const out: Record<string, string> = {}
  for (const l of links) {
    for (const [c, p] of [[l.source, l.target], [l.target, l.source]]) {
      const ct = type.get(c), pt = type.get(p)
      if (ct === undefined || pt === undefined || out[c]) continue
      if (!HOSTS.includes(ct) && !GEAR.includes(ct) && HOSTS.includes(pt)) out[c] = p
    }
  }
  return out
}

/**
 * Tidy places for every node: network gear on top, then one column per host with its
 * guests listed under it, then everything else in rows.
 */
export function arrange(nodes: N[], links: L[]): Record<string, { x: number; y: number }> {
  const parent = parents(nodes, links)
  const kids = (id: string) => nodes.filter((n) => parent[n.id] === id).sort(byName)
  const top = nodes.filter((n) => !parent[n.id])
  const gear = top.filter((n) => GEAR.includes(n.type ?? "")).sort((a, b) => GEAR.indexOf(a.type!) - GEAR.indexOf(b.type!) || byName(a, b))
  const hosts = top.filter((n) => !gear.includes(n) && (HOSTS.includes(n.type ?? "") || kids(n.id).length > 0)).sort(byName)
  const loose = top.filter((n) => !gear.includes(n) && !hosts.includes(n)).sort(byName)
  const out: Record<string, { x: number; y: number }> = {}
  let y = TOP
  gear.forEach((n, i) => { out[n.id] = { x: PAD + i * COL, y } })
  if (gear.length) y += ROW + 40
  hosts.forEach((h, i) => {
    const x = PAD + i * COL
    out[h.id] = { x, y }
    kids(h.id).forEach((k, j) => { out[k.id] = { x: x + INDENT, y: y + (j + 1) * ROW } })
  })
  if (hosts.length) y += (Math.max(...hosts.map((h) => kids(h.id).length)) + 1) * ROW + 40
  const perRow = Math.max(hosts.length, gear.length, 4)
  loose.forEach((n, i) => { out[n.id] = { x: PAD + (i % perRow) * COL, y: y + Math.floor(i / perRow) * ROW } })
  return out
}

/**
 * Places where no card covers another: a card on top of one already placed moves down a row
 * at a time until it is clear. Only for drawing; the saved places stay as they are.
 */
export function separate<T extends { id: string; x: number; y: number }>(nodes: T[], keep?: string): T[] {
  const placed: { x: number; y: number }[] = []
  const hits = (p: { x: number; y: number }) => placed.some((q) => Math.abs(q.x - p.x) < W && Math.abs(q.y - p.y) < H + 4)
  const moved = new Map<string, T>()
  // The card being dragged stays under the pointer; the others are placed top to bottom.
  for (const n of [...nodes].sort((a, b) => (a.id === keep ? -1 : b.id === keep ? 1 : a.y - b.y || a.x - b.x))) {
    const p = { x: n.x, y: n.y }
    if (n.id !== keep) while (hits(p)) p.y += ROW
    placed.push(p)
    moved.set(n.id, p.x === n.x && p.y === n.y ? n : { ...n, ...p })
  }
  return nodes.map((n) => moved.get(n.id)!)
}

/** Empty space allowed between two neighbours before the map counts as broken. */
const MAX_GAP = 2000
/**
 * Brings back what lies absurdly far from the rest, such as a card an earlier version threw
 * thousands of units away: drawn there, it shrinks the whole map to nothing. Only for
 * drawing; moving the card saves its new place.
 */
export function gather<T extends { x: number; y: number }>(items: T[]): T[] {
  const axis = (k: "x" | "y") => {
    const at = new Map<T, number>()
    let last = 0, cut = 0
    for (const n of [...items].sort((a, b) => a[k] - b[k])) {
      cut += Math.max(0, n[k] - last - MAX_GAP)
      last = n[k]
      at.set(n, n[k] - cut)
    }
    return at
  }
  const x = axis("x"), y = axis("y")
  return items.map((n) => (x.get(n) === n.x && y.get(n) === n.y ? n : { ...n, x: x.get(n)!, y: y.get(n)! }))
}

/** Frame around a host and its guests, from where they actually are. */
export function frame(host: { x: number; y: number }, kids: { x: number; y: number }[]) {
  const all = [host, ...kids]
  const x = Math.min(...all.map((p) => p.x)) - 10, y = Math.min(...all.map((p) => p.y)) - 10
  return { x, y, w: Math.max(...all.map((p) => p.x)) + W + 10 - x, h: Math.max(...all.map((p) => p.y)) + H + 10 - y }
}

/** Path from a host to one guest: down a rail on the host's left, then across. Straight when the guest was moved elsewhere. */
export function treePath(p: { x: number; y: number }, c: { x: number; y: number }) {
  const rail = p.x + INDENT / 2
  if (c.x > rail && c.y > p.y + H) return `M${rail} ${p.y + H}V${c.y + H / 2}H${c.x}`
  return `M${p.x + W / 2} ${p.y + H / 2}L${c.x + W / 2} ${c.y + H / 2}`
}

/** Where a tree link's mark goes: on its last stretch, before the child's card. */
export function treeMid(p: { x: number; y: number }, c: { x: number; y: number }) {
  const rail = p.x + INDENT / 2
  if (c.x > rail && c.y > p.y + H) return { x: (rail + c.x) / 2, y: c.y + H / 2 }
  return { x: (p.x + c.x) / 2 + W / 2, y: (p.y + c.y) / 2 + H / 2 }
}

/** A link between two cards that bends instead of crossing them straight. */
export function curve(a: { x: number; y: number }, b: { x: number; y: number }) {
  const [x1, y1, x2, y2] = [a.x + W / 2, a.y + H / 2, b.x + W / 2, b.y + H / 2]
  if (Math.abs(y1 - y2) < H) {
    // Side by side: an arc over the row, so that it clears the cards between them.
    const lift = Math.min(64, 24 + Math.abs(x2 - x1) * 0.12)
    const top = Math.min(a.y, b.y) - lift
    return { d: `M${x1} ${a.y}C${x1} ${top} ${x2} ${top} ${x2} ${b.y}`, mx: (x1 + x2) / 2, my: top + lift * 0.25, fromB: false }
  }
  const [u, d] = y1 < y2 ? [a, b] : [b, a]
  const [sx, sy, ex, ey] = [u.x + W / 2, u.y + H, d.x + W / 2, d.y]
  // `fromB`: the path starts at `b`, which tells which way the traffic dots run.
  return { d: `M${sx} ${sy}C${sx} ${(sy + ey) / 2} ${ex} ${(sy + ey) / 2} ${ex} ${ey}`, mx: (sx + ex) / 2, my: (sy + ey) / 2, fromB: u === b }
}

/** What the monitor measures of a host, by the map's device id. `rx` and `tx` are bytes per second. */
export interface Live { state: string; rx: number; tx: number }
interface Measured extends Live { name: string; hostname?: string; ip?: string }

const same = (a?: string, b?: string) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase()

/** Each device of the map with its monitored host: by name, then host name, then address. */
export function liveOf(nodes: (N & { ip?: string })[], hosts: Measured[]): Record<string, Live> {
  const out: Record<string, Live> = {}
  for (const n of nodes) {
    const h = hosts.find((h) => same(n.name, h.name)) ?? hosts.find((h) => same(n.name, h.hostname)) ?? hosts.find((h) => same(n.ip, h.ip))
    if (h) out[n.id] = { state: h.state, rx: h.rx || 0, tx: h.tx || 0 }
  }
  return out
}

/** Traffic on a link: `rx` runs toward the device `to`, `tx` away from it, in bytes per second. */
export interface Flow { to: string; rx: number; tx: number }

/**
 * What runs through each link, from the devices the monitor measures. A link to a machine
 * carries that machine's traffic. A link to network gear carries the sum of what lies behind
 * it, further from the Internet: traffic between two devices behind it is counted too, as
 * nothing measures the gear itself.
 */
export function flows(nodes: N[], links: (L & { id: string })[], parent: Record<string, string>, live: Record<string, Live>): Record<string, Flow> {
  const type = new Map(nodes.map((n) => [n.id, n.type ?? ""]))
  const rank = (id: string) => GEAR.indexOf(type.get(id) ?? "")
  const isGear = (id: string) => rank(id) >= 0
  const around = new Map<string, (L & { id: string })[]>()
  for (const l of links) for (const end of [l.source, l.target]) around.set(end, [...(around.get(end) ?? []), l])
  const other = (l: L, id: string) => (l.source === id ? l.target : l.source)
  const toward = (via: string, id: string, seen: Set<string>): { rx: number; tx: number } | null => {
    if (!isGear(id)) return live[id] ? { rx: live[id].rx, tx: live[id].tx } : null
    seen.add(id)
    let [rx, tx, any] = [0, 0, false]
    for (const l of around.get(id) ?? []) {
      const o = other(l, id)
      if (l.id === via || seen.has(o) || (isGear(o) && rank(o) < rank(id))) continue
      const f = toward(l.id, o, seen)
      if (f) [rx, tx, any] = [rx + f.rx, tx + f.tx, true]
    }
    return any ? { rx, tx } : null
  }
  const out: Record<string, Flow> = {}
  for (const l of links) {
    const [a, b] = [l.source, l.target]
    const count = (id: string) => around.get(id)?.length ?? 0
    const to = parent[a] === b ? a : parent[b] === a ? b
      : isGear(a) !== isGear(b) ? (isGear(a) ? b : a)
      : isGear(a) ? (rank(a) > rank(b) ? a : b)
      : !live[a] ? b : !live[b] ? a : count(a) < count(b) ? a : b
    const f = toward(l.id, to, new Set([other(l, to)]))
    if (f && f.rx + f.tx > 0) out[l.id] = { to, ...f }
  }
  return out
}

/** Bytes per second as bits per second, the way network gear counts: `12.3 Mb/s`, or `12.3M` in `short`. */
export function rate(bytes: number, short = false) {
  const bits = bytes * 8
  const [v, u] = bits >= 1e9 ? [bits / 1e9, "G"] : bits >= 1e6 ? [bits / 1e6, "M"] : bits >= 1e3 ? [bits / 1e3, "k"] : [bits, ""]
  const n = v >= 10 || !u ? Math.round(v).toString() : v.toFixed(1)
  return short ? `${n}${u}` : `${n} ${u}b/s`
}
