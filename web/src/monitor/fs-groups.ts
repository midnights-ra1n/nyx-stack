/** A file system as `/api/storage` gives it. */
export interface Fs { host: string; host_id: string; online?: boolean; mount: string; fs?: string; device?: string; used: number; total: number; pct: number }
export type FsSort = "pct" | "free" | "total" | "name"
export interface FsHost { id: string; name: string; /** What a guest runs on. */ parent?: string; main: Fs[]; /** Boot partitions with nothing to say, folded. */ minor: Fs[] }
/** A server with its guests, or the machines that stand alone (`id` empty). */
export interface FsGroup { id: string; name: string; hosts: FsHost[]; count: number; online: boolean; level: "ok" | "warn" | "crit"; used: number; free: number; total: number }

const MINOR = /^\/(boot|efi)(\/|$)|^\/mnt\/boot(\/|$)/
const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
const free = (d: Fs) => d.total - d.used

/** Total space of file systems. The datasets of a ZFS pool share its free space, so that counts once. */
export function capacity(disks: { host_id?: string; fs?: string; device?: string; used: number; total: number }[]) {
  const pools = new Set<string>()
  let used = 0, free = 0
  for (const d of disks) {
    used += d.used
    const pool = d.fs === "zfs" ? `${d.host_id}/${d.device?.split("/")[0]}` : `${d.host_id}/${d.device}`
    if (!pools.has(pool)) { pools.add(pool); free += d.total - d.used }
  }
  return { used, free, total: used + free }
}

/** What `d` is compared by: the smallest comes first. */
const rank = (sort: FsSort, d: Fs) => (sort === "pct" ? -d.pct : sort === "free" ? free(d) : sort === "total" ? -d.total : 0)
const best = (sort: FsSort, ds: Fs[]) => Math.min(...ds.map((d) => rank(sort, d)))

/**
 * File systems under their host, and hosts under the server they run on. Servers come first,
 * then the machines without guests, together. A search matches the host, the mount point, the
 * device and the type; `watch` keeps what is at a level or more.
 */
export function fsGroups(hosts: { id: string; name: string; parent?: string }[], disks: Fs[], { q = "", sort = "pct", watch = false, warn = 80, crit = 90 }: { q?: string; sort?: FsSort; watch?: boolean; warn?: number; crit?: number } = {}): FsGroup[] {
  const byId = new Map(hosts.map((h) => [h.id, h]))
  // Up to the machine nothing known holds; a loop of parents stops where it began.
  const rootOf = (id: string) => {
    const seen = new Set<string>()
    for (let h = byId.get(id); h?.parent && byId.has(h.parent) && !seen.has(id); h = byId.get(id)) { seen.add(id); id = h.parent }
    return id
  }
  const roots = new Map<string, string>([...new Set(disks.map((d) => d.host_id))].map((id) => [id, rootOf(id)]))
  // Of all the hosts, not of those left by a filter: a server keeps its group whatever shows in it.
  const servers = new Set([...roots].filter(([id, root]) => id !== root).map(([, root]) => root))
  const needle = q.trim().toLowerCase()
  const shown = disks.filter((d) => (!watch || d.pct >= warn) && (!needle || [d.host, d.mount, d.device, d.fs].some((x) => x?.toLowerCase().includes(needle))))

  const perHost = new Map<string, Fs[]>()
  for (const d of shown) perHost.set(d.host_id, [...(perHost.get(d.host_id) ?? []), d])
  const groups = new Map<string, { hosts: FsHost[]; disks: Fs[] }>()
  for (const [id, all] of perHost) {
    const sorted = [...all].sort((a, b) => rank(sort, a) - rank(sort, b) || names.compare(a.mount, b.mount))
    // Alone, searched for or filling up, a boot partition is what there is to see.
    const quiet = (d: Fs) => !needle && d.pct < warn && MINOR.test(d.mount) && all.some((x) => !MINOR.test(x.mount))
    const root = roots.get(id)!
    const key = servers.has(root) ? root : ""
    const g = groups.get(key) ?? { hosts: [], disks: [] }
    const parent = byId.get(id)?.parent
    g.hosts.push({ id, name: all[0].host, parent: parent && parent !== root ? byId.get(parent)?.name : undefined, main: sorted.filter((d) => !quiet(d)), minor: sorted.filter(quiet) })
    g.disks.push(...all)
    groups.set(key, g)
  }
  return [...groups].map(([id, g]): FsGroup => {
    const worst = Math.max(...g.disks.filter((d) => d.online !== false).map((d) => d.pct), 0)
    // The server itself first, then its guests in the order asked for.
    g.hosts.sort((a, b) => Number(b.id === id) - Number(a.id === id) || best(sort, a.main) - best(sort, b.main) || names.compare(a.name, b.name))
    return { id, name: byId.get(id)?.name ?? "", hosts: g.hosts, count: g.disks.length, online: g.disks.some((d) => d.online !== false), level: worst >= crit ? "crit" : worst >= warn ? "warn" : "ok", ...capacity(g.disks) }
  }).sort((a, b) => Number(!a.id) - Number(!b.id) || names.compare(a.name, b.name))
}
