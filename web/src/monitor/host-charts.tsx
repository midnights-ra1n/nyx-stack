// The charts of one host. All share the pointer: the same instant is read on each of them.
import type { ReactNode } from "react"
import { Empty, Panel } from "../ui/components"
import { t } from "../ui/i18n"
import { fmt, limits } from "../ui/lib"
import { type Series, TimeSeries } from "../ui/time-chart"
import { pointsOf } from "./metrics"

/** What `/api/hosts/{id}/details` gives: the history of each detail, by key. */
export type Details = Record<string, [number, number][]>

const colour = (i: number) => `var(--color-s${(i % 8) + 1})`
/** Containers drawn one by one; the others are summed. */
const MAX_SHOWN = 7

const line = (d: Details, key: string, name: string, i: number): Series[] => (d[key]?.length ? [{ name, color: colour(i), values: d[key].map(([at, v]) => ({ t: at, v })) }] : [])

/** Every detail under a prefix, such as `temp:`, the highest on average first. The ones past `most` become one series, summed. */
export function family(d: Details, prefix: string, most = Infinity): Series[] {
  const all = Object.entries(d).filter(([k, p]) => k.startsWith(prefix) && p.length)
    .map(([k, p]) => ({ name: k.slice(prefix.length), values: p.map(([at, v]) => ({ t: at, v })), sum: p.reduce((a, [, v]) => a + v, 0) }))
    .sort((a, b) => b.sum - a.sum)
  const rest = new Map<number, number>()
  for (const s of all.slice(most)) for (const p of s.values) rest.set(p.t, (rest.get(p.t) ?? 0) + p.v)
  return [
    ...all.slice(0, most).map(({ name, values }, i) => ({ name, values, color: colour(i) })),
    ...(rest.size ? [{ name: t("Others"), color: "var(--color-fg3)", values: [...rest].sort(([a], [b]) => a - b).map(([at, v]) => ({ t: at, v })) }] : []),
  ]
}

/** The panels of the charts, for the host page's board. One without data is left out. */
export function chartPanels({ h, points, details: d, thresholds }: { h: any; points: any[]; details: Details; thresholds: any }) {
  const th = h.thresholds ?? thresholds
  const main = (key: "cpu" | "mem" | "disk" | "temp" | "rx" | "tx", name: string, i: number): Series => ({ name: t(name), color: colour(i), values: pointsOf(points, key) })
  const panel = (id: string, title: string, about: string, series: Series[], props: Partial<Parameters<typeof TimeSeries>[0]> = {}, always = false, none = "Not enough data yet.") => ({
    id, title, absent: !always && !series.some((s) => s.values.length),
    render: (edit: any): ReactNode => (
      <Panel title={t(title)} edit={edit}>
        <p className="-mt-2 mb-2 text-xs text-fg3">{t(about)}</p>
        {series.some((s) => s.values.length) ? <TimeSeries compact sync="host" series={series} {...props} /> : <Empty>{t(none)}</Empty>}
      </Panel>
    ),
  })
  const temps = family(d, "temp:"), plain = (v: number) => fmt.num(v, 2, 0)
  return [
    panel("cpu", "CPU", "Average use of all cores.", [main("cpu", "CPU", 0)], limits(th, "cpu"), true),
    panel("memory", "Memory", "Share of memory in use, cache left out.", [main("mem", "Memory", 1), ...line(d, "swap", t("Swap"), 3)], limits(th, "mem"), true),
    panel("disk", "Disk", "The fullest file system at each moment.", [main("disk", "Fullest disk", 2)], limits(th, "disk"), true),
    panel("bandwidth", "Bandwidth", "Traffic of the physical interfaces.", [main("rx", "Received", 0), main("tx", "Sent", 3)], { format: fmt.bps, binary: true }, true),
    panel("temperature", "Temperature", temps.length ? "Each sensor of the host." : "The hottest sensor.", temps.length ? temps : [main("temp", "Temperature", 2)], { format: fmt.temp, fill: false, zero: false, ...limits(th, "temp") }, true, "No sensor reported."),
    panel("loadavg", "Load average", "Tasks running or waiting, over 1, 5 and 15 minutes. Above the number of cores, some wait.", [...line(d, "load1", t("1 min"), 0), ...line(d, "load5", t("5 min"), 2), ...line(d, "load15", t("15 min"), 3)], { format: plain, fill: false, warn: h.cpus || undefined }),
    panel("cpuwait", "CPU waiting", "Time lost waiting for the disks, or taken by the hypervisor.", [...line(d, "iowait", t("Waiting for disks"), 2), ...line(d, "steal", t("Taken by the hypervisor"), 4)]),
    panel("diskio", "Disk traffic", "What all the disks read and write.", [...line(d, "read", t("Read"), 0), ...line(d, "write", t("Written"), 3)], { format: fmt.bps, binary: true }),
    panel("connections", "TCP connections", "Open and listening ones, and those closing.", [...line(d, "tcp", t("In use or listening"), 0), ...line(d, "tcp_closing", t("Closing"), 3)], { format: plain }),
    panel("gpuload", "Graphics card load", "How busy each graphics card is.", family(d, "gpu:")),
    panel("batterycharge", "Battery", "Charge of the battery.", line(d, "battery", t("Battery"), 1), { max: 100 }),
    panel("ctcpu", "CPU per container", "Share of the host's CPU each container takes, stacked.", family(d, "ctcpu:", MAX_SHOWN), { stacked: true }),
    panel("ctmem", "Memory per container", "What each container holds, stacked.", family(d, "ctmem:", MAX_SHOWN), { stacked: true, format: fmt.bytes, binary: true }),
  ]
}
