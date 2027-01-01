import { ChevronRightIcon, ServerStackIcon } from "@heroicons/react/24/outline"
import { useState } from "react"
import { Empty, Meter, Mono, Pill, SearchInput, Status, Variable } from "../ui/components"
import { t } from "../ui/i18n"
import { fmt, levelOf, levelText, useStored } from "../ui/lib"
import { Link } from "../ui/shell"
import { type Fs, type FsGroup, fsGroups, type FsHost, type FsSort } from "./fs-groups"
import { HostIcon, hostType } from "./hosts"

interface Host { id: string; name: string; parent?: string }
interface Levels { warn: number; crit: number }
const SORTS: { value: FsSort; label: string }[] = [{ value: "pct", label: "Fullest first" }, { value: "free", label: "Least free first" }, { value: "total", label: "Largest first" }, { value: "name", label: "Name" }]
// The same columns in every group, so that bars and figures line up down the page.
const ROW = "grid grid-cols-[minmax(0,1fr)_minmax(4rem,8rem)_2.75rem_5.5rem] items-center gap-3 px-5 text-[13px]"

/** One mount point on one line. Its state shows only when there is something to say. */
function Mount({ d, th, lead }: { d: Fs; th: Levels; lead?: React.ReactNode }) {
  const off = d.online === false
  const level = off ? "off" : levelOf(d.pct, th.warn, th.crit)
  return (
    <li className={`${ROW} min-h-9 py-1 ${off ? "opacity-60" : ""}`}>
      <span className="flex min-w-0 items-center gap-2" title={[d.host, d.mount, d.fs, d.device].filter(Boolean).join(" · ")}>
        {lead ?? <span className="w-5 shrink-0" />}
        <Mono className="truncate text-fg2">{d.mount}</Mono>
        <span className="min-w-0 truncate text-xs text-fg3 max-lg:hidden">{[d.fs, d.device].filter(Boolean).join(" · ")}</span>
      </span>
      <Meter pct={d.pct} warn={th.warn} crit={th.crit} />
      <span className={`text-right font-medium tabular-nums ${level === "ok" ? "" : levelText[level]}`}>{fmt.num(d.pct, 0)} %</span>
      <span className="text-right leading-4 whitespace-nowrap tabular-nums" title={t("{used} of {total}", { used: fmt.bytes(d.used), total: fmt.bytes(d.total) })}>
        {fmt.bytes(d.total - d.used)}<span className="block text-xs text-fg3">{t("of {size}", { size: fmt.bytes(d.total) })}</span>
      </span>
    </li>
  )
}

/** A host: on the line of its mount point when it has one, above them when it has several. */
function HostRows({ h, hosts, th }: { h: FsHost; hosts: Host[]; th: Levels }) {
  const [boot, setBoot] = useState(false)
  const full = hosts.find((x) => x.id === h.id)
  const name = (
    <span className="flex min-w-0 shrink-0 items-center gap-2">
      <HostIcon type={full ? hostType(full, hosts) : "physical"} />
      <Link className="max-w-44 truncate font-medium" to={`/hosts/${h.id}`}>{h.name}</Link>
      {h.parent && <span className="text-xs text-fg3">{t("on {host}", { host: h.parent })}</span>}
    </span>
  )
  const single = h.main.length === 1 && !h.minor.length
  return (
    <li className="py-1">
      {!single && (
        <div className="flex min-h-8 items-center gap-3 px-5 text-[13px]">
          {name}
          {h.minor.length > 0 && <button type="button" aria-expanded={boot} className="ml-auto text-xs text-fg3 hover:text-fg" onClick={() => setBoot(!boot)}>{t(boot ? "Hide boot partitions" : "Show boot partitions")}</button>}
        </div>
      )}
      <ul>{[...h.main, ...(boot ? h.minor : [])].map((d) => <Mount key={d.mount} d={d} th={th} lead={single ? name : undefined} />)}</ul>
    </li>
  )
}

function Group({ g, hosts, th, open, onToggle }: { g: FsGroup; hosts: Host[]; th: Levels; open: boolean; onToggle: () => void }) {
  const server = hosts.find((h) => h.id === g.id)
  const name = g.id ? g.name : t("Standalone machines")
  return (
    <section aria-label={name} className="min-w-0 overflow-hidden rounded-box border border-line">
      <h3>
        <button type="button" aria-expanded={open} onClick={onToggle} className="flex min-h-12 w-full items-center gap-3 bg-raised/40 px-5 py-2 text-left hover:bg-raised">
          <ChevronRightIcon className={`size-4 shrink-0 text-fg3 ${open ? "rotate-90" : ""}`} aria-hidden />
          {server ? <HostIcon type={hostType(server, hosts)} /> : <ServerStackIcon className="size-5 shrink-0 text-fg2" aria-hidden />}
          <span className="min-w-0 flex-1"><span className="block truncate font-medium">{name}</span>
            <span className="block text-xs font-normal text-fg3">{t(g.count === 1 ? "{n} file system" : "{n} file systems", { n: g.count })} · {t("{used} of {total}", { used: fmt.bytes(g.used), total: fmt.bytes(g.total) })}</span></span>
          {/* Said here too, so that closing a group hides no problem. */}
          {!g.online ? <Status level="off" /> : g.level !== "ok" && <Status level={g.level} />}
        </button>
      </h3>
      {open && <ul className="divide-y divide-line border-t border-line">{g.hosts.map((h) => <HostRows key={h.id} h={h} hosts={hosts} th={th} />)}</ul>}
    </section>
  )
}

/** Every file system, under the server it is on, with a search, a sort and what is filling up. */
export function FileSystemGroups({ disks, hosts, th }: { disks: Fs[]; hosts: Host[]; th: Levels }) {
  const [q, setQ] = useState("")
  const [watch, setWatch] = useState(false)
  const [sort, setSort] = useStored<FsSort>("nyx.fs.sort", "pct")
  const [closed, setClosed] = useStored<string[]>("nyx.fs.closed", [])
  const groups = fsGroups(hosts, disks, { q, sort, watch, ...th })
  const filling = disks.filter((d) => d.pct >= th.warn).length
  const filtered = watch || !!q.trim()
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput placeholder="Host, mount point or device…" value={q} onChange={(e) => setQ(e.target.value)} />
        <Pill on={!watch} label={t("All")} count={disks.length} onClick={() => setWatch(false)} />
        <Pill on={watch} label={t("Filling up")} count={filling} level="warn" onClick={() => setWatch(true)} />
        <div className="ml-auto max-sm:ml-0"><Variable label="Sort" value={sort} onChange={(v) => setSort(v as FsSort)} options={SORTS} /></div>
      </div>
      {!groups.length ? <Empty>{t(watch && !q.trim() ? "No file system is filling up." : "No file system matches.")}</Empty> : (
        <div className={`grid items-start gap-4 ${groups.length > 1 ? "xl:grid-cols-2" : ""}`}>
          {/* What was searched for is never in a closed group. */}
          {groups.map((g) => <Group key={g.id} g={g} hosts={hosts} th={th} open={filtered || !closed.includes(g.id)} onToggle={() => setClosed(closed.includes(g.id) ? closed.filter((x) => x !== g.id) : [...closed, g.id])} />)}
        </div>
      )}
    </div>
  )
}
