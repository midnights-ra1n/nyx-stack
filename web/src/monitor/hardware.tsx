import { Panel, Stat, Status, Table, Td, Mono } from "../ui/components"
import { fmt, type Level } from "../ui/lib"
import { Link } from "../ui/shell"
import { t, tn } from "../ui/i18n"

const POOL_KIND: Record<string, string> = { zfs: "ZFS", raid: "Linux RAID", btrfs: "Btrfs" }

/** ZFS pools, Linux software RAID and Btrfs file systems. */
export function Pools({ rows, hosts }: { rows: any[]; hosts?: boolean }) {
  return (
    <Table head={[...(hosts ? ["Host"] : []), "Pool", "Type", "Space", "Detail", "State"]}>
      {rows.map((p) => (
        <tr key={(p.host_id ?? "") + p.name}>
          {hosts && <Td className="font-medium whitespace-nowrap"><Link to={`/hosts/${p.host_id}`}>{p.host}</Link></Td>}
          <Td mono>{p.name}</Td>
          <Td className="whitespace-nowrap">{POOL_KIND[p.kind] ?? p.kind} · <Mono>{p.state}</Mono></Td>
          <Td className="whitespace-nowrap">{p.size ? <>{fmt.bytes(p.allocated)} / {fmt.bytes(p.size)}<span className="block text-xs text-fg3">{fmt.pct((p.allocated / p.size) * 100)}{p.frag_pct != null && ` · ${t("{n} % fragmented", { n: p.frag_pct })}`}</span></> : "—"}</Td>
          <Td className="w-full text-fg2">{p.reason && <span className="block">{tn(p.reason)}</span>}{p.activity && <span className="block text-xs text-fg3">{p.activity}</span>}{p.errors > 0 && <span className="block text-xs text-warn">{t("{n} disk errors", { n: p.errors })}</span>}</Td>
          <Td><Status level={p.health} label={p.health === "ok" ? "Healthy" : p.health === "warn" ? "Attention" : "Critical"} /></Td>
        </tr>
      ))}
    </Table>
  )
}

/** The ZFS cache, then each dataset: what it holds, what is left, how well it compresses. */
export function ZfsPanel({ zfs, edit }: { zfs: any; edit?: any }) {
  const reads = zfs.arc_hits + zfs.arc_misses
  return (
    <Panel title={t("ZFS")} flush edit={edit} help="The ARC is the memory ZFS keeps as a cache; Nyx counts it as free memory, as the kernel gives it back on demand. The hit ratio is the share of reads it answered since boot.">
      <div className="grid grid-cols-3 gap-4 px-5 pb-4">
        <Stat label="ARC size" value={fmt.bytes(zfs.arc_size)} sub={t("of {max} at most", { max: fmt.bytes(zfs.arc_max) })} />
        <Stat label="Hit ratio" value={reads ? fmt.pct((zfs.arc_hits / reads) * 100) : "—"} />
        <Stat label="Datasets" value={zfs.datasets.length} />
      </div>
      {zfs.datasets.length > 0 && (
        <Table head={["Dataset", "Used", "Available", "Compression"]}>
          {zfs.datasets.map((d: any) => (
            <tr key={d.name}>
              <Td mono>{d.name}{d.mount && <span className="block font-sans text-xs text-fg3">{d.mount}</span>}</Td>
              <Td className="whitespace-nowrap">{fmt.bytes(d.used)}{d.quota > 0 && <span className="block text-xs text-fg3">{t("quota {q}", { q: fmt.bytes(d.quota) })}</span>}</Td>
              <Td className="whitespace-nowrap">{fmt.bytes(d.avail)}</Td>
              <Td className="whitespace-nowrap">{d.compress_ratio.toFixed(2)}×</Td>
            </tr>
          ))}
        </Table>
      )}
    </Panel>
  )
}

export function FansPanel({ fans, edit }: { fans: { name: string; rpm: number }[]; edit?: any }) {
  return (
    <Panel title={t("Fans")} flush edit={edit}>
      <Table head={["Fan", "Speed"]}>
        {fans.map((f) => <tr key={f.name}><Td mono>{f.name}</Td><Td>{f.rpm ? t("{n} rpm", { n: f.rpm }) : <span className="text-fg3">{t("Stopped")}</span>}</Td></tr>)}
      </Table>
    </Panel>
  )
}

/** What each whole disk reads and writes now, and how busy it is. */
export function DiskIoPanel({ rows, edit }: { rows: any[]; edit?: any }) {
  return (
    <Panel title={t("Disk activity")} flush edit={edit} help="Since the last report. Busy is the share of the time the disk was working, as iostat shows it.">
      <Table head={["Disk", "Read", "Written", "Busy"]}>
        {rows.map((d) => <tr key={d.device}><Td mono>{d.device}</Td><Td>{fmt.bps(d.read_bps)}</Td><Td>{fmt.bps(d.write_bps)}</Td><Td>{fmt.pct(d.busy_pct)}</Td></tr>)}
      </Table>
    </Panel>
  )
}

const NAS_LEVEL: Record<string, Level> = { INFO: "info", NOTICE: "info", WARNING: "warn", ERROR: "crit", CRITICAL: "crit", ALERT: "crit", EMERGENCY: "crit" }
const TASK_KIND: Record<string, string> = { replication: "Replication", snapshot: "Snapshots", cloudsync: "Cloud sync" }

/** The state of a TrueNAS task's last run. */
function taskLevel(state: string): [Level, string] {
  if (["SUCCESS", "FINISHED"].includes(state)) return ["ok", "Succeeded"]
  if (["RUNNING", "PENDING", "WAITING"].includes(state)) return ["info", "Running"]
  if (["ERROR", "FAILED", "ABORTED"].includes(state)) return ["crit", "Failed"]
  return ["off", "Not run yet"]
}

/** What TrueNAS's middleware says: its alerts, and its replication, snapshot and cloud sync tasks. */
export function TrueNasPanel({ nas, edit }: { nas: any; edit?: any }) {
  return (
    <Panel title={`TrueNAS ${nas.version}`} flush edit={edit} help="Read from the TrueNAS middleware every 5 minutes. Warnings and errors also open alerts in Nyx; dismiss them in TrueNAS.">
      {nas.alerts.length === 0 ? <p className="px-5 pb-4 text-[13px] text-fg2">{t("No TrueNAS alert.")}</p> : (
        <ul className="divide-y divide-line border-b border-line">
          {nas.alerts.map((a: any, i: number) => <li key={i} className="flex items-start gap-3 px-5 py-2.5 text-[13px]"><Status level={NAS_LEVEL[a.level] ?? "info"} label={a.level.charAt(0) + a.level.slice(1).toLowerCase()} /><span className="min-w-0 flex-1">{a.text}</span></li>)}
        </ul>
      )}
      {nas.tasks.length > 0 && (
        <Table head={["Task", "Kind", "Last run", "State"]}>
          {nas.tasks.map((k: any) => {
            const [level, label] = k.enabled ? taskLevel(k.state) : ["off" as Level, "Disabled"]
            return (
              <tr key={k.kind + k.name}>
                <Td className="font-medium">{k.name}{k.error && <span className="block text-xs font-normal text-crit">{k.error}</span>}</Td>
                <Td className="text-fg2">{t(TASK_KIND[k.kind] ?? k.kind)}</Td>
                <Td className="whitespace-nowrap text-fg2">{k.last_run ? fmt.ago(k.last_run) : "—"}</Td>
                <Td><Status level={level} label={label} /></Td>
              </tr>
            )
          })}
        </Table>
      )}
    </Panel>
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
