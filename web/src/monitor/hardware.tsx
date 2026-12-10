import { Panel, Stat, Status, Table, Td, Mono } from "../ui/components"
import { fmt, type Level } from "../ui/lib"
import { Link } from "../ui/shell"
import { t, tn } from "../ui/i18n"

const POOL_KIND: Record<string, string> = { zfs: "ZFS", raid: "Linux RAID", btrfs: "Btrfs" }

/** ZFS pools, Linux software RAID and Btrfs file systems. */
export function Pools({ rows, hosts }: { rows: any[]; hosts?: boolean }) {
  return (
    <Table head={[...(hosts ? ["Host"] : []), "Pool", "Type", "Detail", "State"]}>
      {rows.map((p) => (
        <tr key={(p.host_id ?? "") + p.name}>
          {hosts && <Td className="font-medium whitespace-nowrap"><Link to={`/hosts/${p.host_id}`}>{p.host}</Link></Td>}
          <Td mono>{p.name}</Td>
          <Td className="whitespace-nowrap">{POOL_KIND[p.kind] ?? p.kind} · <Mono>{p.state}</Mono></Td>
          <Td className="w-full text-fg2">{p.reason && <span className="block">{tn(p.reason)}</span>}{p.activity && <span className="block text-xs text-fg3">{p.activity}</span>}</Td>
          <Td><Status level={p.health} label={p.health === "ok" ? "Healthy" : p.health === "warn" ? "Attention" : "Critical"} /></Td>
        </tr>
      ))}
    </Table>
  )
}

/** The state of a UPS from the flags of NUT, as the monitor reads them for its alerts. */
export function upsState(status: string): [Level, string] {
  const has = (f: string) => status.split(/\s+/).includes(f)
  if (has("LB")) return ["crit", "Low battery"]
  if (has("OB")) return ["warn", "On battery"]
  if (has("RB")) return ["warn", "Replace the battery"]
  if (has("OFF")) return ["off", "Switched off"]
  return has("OL") ? ["ok", "On mains"] : ["off", "Not reachable"]
}

/** On the page of their host, or all of them with the host each one is read by. */
export function UpsPanel({ ups, hosts, edit }: { ups: any[]; hosts?: boolean; edit?: any }) {
  return (
    <Panel title={t("UPS")} edit={edit}>
      <div className="flex flex-col gap-5">
        {ups.map((u) => {
          const [level, label] = upsState(u.status)
          return (
            <section key={(u.host_id ?? "") + u.name} className="flex flex-col gap-3">
              <header className="flex items-center justify-between gap-3"><div className="min-w-0"><h3 className="truncate font-medium">{hosts ? u.name : u.model || u.name}</h3>{hosts && (u.model || u.host) && <p className="truncate text-xs text-fg3">{u.model}{u.model && u.host ? " · " : ""}{u.host && <Link to={`/hosts/${u.host_id}`}>{u.host}</Link>}</p>}</div><Status level={level} label={label} /></header>
              {u.error && <p className="text-[13px] text-fg2">{u.error}</p>}
              <div className="grid grid-cols-3 gap-4">
                <Stat label="Battery" value={fmt.pct(u.charge_pct)} />
                <Stat label="Time on battery" value={fmt.uptime(u.runtime_s)} />
                <Stat label="Load" value={fmt.pct(u.load_pct)} />
              </div>
            </section>
          )
        })}
      </div>
    </Panel>
  )
}

export function GpuPanel({ gpus, edit }: { gpus: any[]; edit?: any }) {
  return (
    <Panel title={t("Graphics cards")} edit={edit}>
      <div className="flex flex-col gap-5">
        {gpus.map((g, i) => (
          <section key={i} className="flex flex-col gap-3">
            <h3 className="truncate font-medium">{g.name}</h3>
            <div className="grid grid-cols-4 gap-4 max-sm:grid-cols-2">
              <Stat label="Load" value={fmt.pct(g.load_pct)} />
              <Stat label="Memory" value={g.mem_total ? fmt.bytes(g.mem_used) : "—"} sub={g.mem_total ? t("of {size}", { size: fmt.bytes(g.mem_total) }) : undefined} />
              <Stat label="Temperature" value={fmt.temp(g.temp_c)} />
              <Stat label="Power" value={g.power_w == null ? "—" : `${fmt.num(g.power_w, 0)} W`} />
            </div>
          </section>
        ))}
      </div>
    </Panel>
  )
}
