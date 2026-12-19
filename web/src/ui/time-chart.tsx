// Charts over time, drawn in SVG at the size of the page: lines or stacked areas, with the values
// under the pointer, on every chart that shares the same `sync`.
import { useEffect, useRef, useState, type ReactNode } from "react"
import { ArrowsPointingInIcon } from "@heroicons/react/24/outline"
import { lang, t } from "./i18n"
import { fmt } from "./lib"

export interface Sample { t: number; v: number }
export interface Series { name: string; color: string; values: Sample[]; unit?: string }

/** Round steps covering `lo`–`hi`. */
export function niceTicks(lo: number, hi: number, count = 5): number[] {
  if (hi <= lo) hi = lo + 1
  const raw = (hi - lo) / Math.max(1, count), mag = 10 ** Math.floor(Math.log10(raw)), norm = raw / mag
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag
  const out: number[] = []
  for (let v = Math.floor(lo / step) * step; v < hi + step * (1 - 1e-9) && out.length < 50; v += step) out.push(Number(v.toPrecision(12)))
  return out
}

const STEPS = [60, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 2 * 86400, 7 * 86400, 14 * 86400, 30 * 86400, 60 * 86400]
/** Round local times between two instants, `count` at most: on the hour, at midnight. */
export function timeTicks(t0: number, t1: number, count: number): number[] {
  const step = STEPS.find((s) => (t1 - t0) / s <= count) ?? (t1 - t0) / Math.max(1, count)
  const d = new Date(t0 * 1000)
  d.setHours(0, 0, 0, 0)
  const out: number[] = []
  // Days are added to the date, not in seconds: one of them lasts 23 or 25 hours.
  for (let i = 0, at = d.getTime() / 1000; at <= t1 && i < 5000; i++) {
    if (at >= t0) out.push(at)
    if (step >= 86400) { d.setDate(d.getDate() + Math.round(step / 86400)); at = d.getTime() / 1000 } else at += step
  }
  return out
}

/** Runs of samples without a silence: one lasts more than three times the pace around it, as rows every five minutes may lead to reports every few seconds. */
export function runs<S extends Sample>(values: S[]): S[][] {
  const gap = (i: number) => (i > 0 && i < values.length ? values[i].t - values[i - 1].t : 0)
  const out: S[][] = []
  values.forEach((p, i) => { if (i && gap(i) <= Math.max(90, 3 * Math.max(gap(i - 1), gap(i + 1)))) out[out.length - 1].push(p); else out.push([p]) })
  return out
}

/** The index of the instant nearest to `at` in a sorted list. */
export function nearest(times: number[], at: number) {
  let lo = 0, hi = times.length - 1
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (times[mid] <= at) lo = mid; else hi = mid }
  return at - times[lo] <= times[hi] - at ? lo : hi
}

export function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(0)
  useEffect(() => {
    if (!ref.current) return
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e.contentRect.width)))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [])
  return [ref, w] as const
}

/** The instant pointed at, shared by the charts of a group. */
const groups = new Map<string, Set<(t?: number) => void>>()
function usePointed(sync?: string) {
  const [at, setAt] = useState<number>()
  useEffect(() => {
    if (!sync) return
    const g = groups.get(sync) ?? new Set()
    groups.set(sync, g.add(setAt))
    return () => { g.delete(setAt) }
  }, [sync])
  return [at, (v?: number) => (sync ? groups.get(sync)?.forEach((f) => f(v)) : setAt(v))] as const
}

const stat = (vs: number[]) => ({ min: Math.min(...vs), max: Math.max(...vs), mean: vs.reduce((a, b) => a + b, 0) / vs.length, last: vs[vs.length - 1] })
/** Lines a tooltip lists before it only counts the others. */
const TIP_LINES = 12
const PAD = { top: 8, right: 8, bottom: 22 }

/**
 * Values over time. Without `max`, the axis fits the highest value; percentages stop at 100.
 * `stacked` piles the series up, as for the share of each container. Pointing gives every value
 * at that instant, the arrow keys too, and dragging zooms. `compact` keeps one line of figures
 * where the full chart has a table. `warn` and `crit` draw the levels that alert.
 */
export function TimeSeries({ series, max, unit = " %", format, fill = true, compact, stacked, warn, crit, sync, height = 180, zero = true, binary }: {
  series: Series[]; max?: number; unit?: string; format?: (v: number) => string; fill?: boolean; compact?: boolean; stacked?: boolean
  /** For bytes, whose round numbers count in 1024. */ binary?: boolean
  warn?: number; crit?: number; sync?: string; height?: number; /** False when the axis may start above 0, as for a temperature. */ zero?: boolean
}) {
  const [ref, width] = useWidth()
  const [hidden, setHidden] = useState<string[]>([])
  const [at, point] = usePointed(sync)
  const [zoom, setZoom] = useState<[number, number]>()
  const [drag, setDrag] = useState<[number, number]>()
  const show = format ?? ((v: number) => `${fmt.num(v, Math.abs(v) < 10 && v % 1 ? 1 : 0)}${unit}`)
  const names = series.map((s) => s.name)
  // As in Grafana: a click keeps only that series, or brings every series back; with Ctrl, ⌘ or Shift it toggles just that one.
  const pick = (name: string, e: React.MouseEvent) => setHidden(e.ctrlKey || e.metaKey || e.shiftKey
    ? (hidden.includes(name) ? hidden.filter((n) => n !== name) : [...hidden, name])
    : hidden.length === names.length - 1 && !hidden.includes(name) ? [] : names.filter((n) => n !== name))
  const inside = (p: Sample) => !zoom || (p.t >= zoom[0] && p.t <= zoom[1])
  const cut = series.map((s) => ({ ...s, values: zoom ? s.values.filter(inside) : s.values }))
  const drawn = cut.filter((s) => !hidden.includes(s.name) && s.values.length)
  const times = [...new Set(cut.flatMap((s) => s.values.map((p) => p.t)))].sort((a, b) => a - b)
  if (series.flatMap((s) => s.values).length < 2) return <p className="py-2 text-fg3">{t("Not enough data yet.")}</p>

  const t0 = zoom?.[0] ?? times[0], t1 = zoom?.[1] ?? times[times.length - 1]
  // Where each sample of a stack starts: the sum of those under it at the same instant.
  const under = new Map<number, number>()
  const layers = drawn.map((s) => ({ ...s, points: s.values.map((p) => { const base = stacked ? under.get(p.t) ?? 0 : 0; if (stacked) under.set(p.t, base + p.v); return { ...p, base, top: base + p.v } }) }))
  const tops = layers.flatMap((s) => s.points.map((p) => p.top))
  const high = tops.reduce((a, b) => Math.max(a, b), 0), low = zero ? 0 : tops.reduce((a, b) => Math.min(a, b), Infinity)
  const pct = !format && unit.trim() === "%"
  const scale = binary ? 1024 ** Math.max(0, Math.floor(Math.log2(Math.max(1, high)) / 10)) : 1
  let ticks = niceTicks((Number.isFinite(low) ? low : 0) / scale, (max ?? Math.max(high * 1.05, pct ? 5 : 0)) / scale, 4).map((v) => v * scale)
  if (max != null || (pct && !stacked)) ticks = ticks.filter((v) => v <= (max ?? 100))
  const y0 = ticks[0], y1 = max ?? ticks[ticks.length - 1]
  const text = ticks.map(show)
  const left = Math.max(...text.map((s) => s.length)) * 6.3 + 12
  const pw = Math.max(10, width - left - PAD.right), ph = height - PAD.top - PAD.bottom
  const x = (v: number) => left + ((v - t0) / (t1 - t0 || 1)) * pw
  const y = (v: number) => PAD.top + ph - ((Math.max(y0, Math.min(v, y1)) - y0) / (y1 - y0 || 1)) * ph
  const span = t1 - t0
  const clock = (v: number) => {
    const d = new Date(v * 1000)
    return span > 2 * 86400 || (d.getHours() === 0 && d.getMinutes() === 0) ? d.toLocaleDateString(lang, { day: "numeric", month: "short" }) : d.toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" })
  }
  const when = (v: number) => new Date(v * 1000).toLocaleString(lang, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", ...(span <= 3 * 3600 ? { second: "2-digit" } : {}) })

  const i = at != null && times.length && at >= t0 - 90 && at <= t1 + 90 ? nearest(times, at) : undefined
  const here = i == null ? undefined : times[i]
  // Series report at their own instants: each gives its nearest sample, unless it was silent then.
  const reach = Math.max(90, (span / Math.max(1, times.length)) * 3)
  const read = here == null ? [] : layers.flatMap((s) => { const p = s.points[nearest(s.points.map((q) => q.t), here)]; return Math.abs(p.t - here) <= reach ? [{ name: s.name, color: s.color, p }] : [] })
  const listed = [...read].sort((a, b) => b.p.v - a.p.v)
  const timeAt = (e: React.PointerEvent) => { const box = e.currentTarget.getBoundingClientRect(); return t0 + Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * span }
  const release = () => {
    if (drag && Math.abs(drag[1] - drag[0]) > span / 50) setZoom([Math.min(...drag), Math.max(...drag)])
    setDrag(undefined)
  }
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { setZoom(undefined); return }
    const by = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0
    if (!by || !times.length) return
    e.preventDefault()
    point(times[Math.max(0, Math.min(times.length - 1, (i ?? times.length) + by))])
  }
  const flip = here != null && x(here) > left + pw * 0.55
  const swatch = (color: string) => <span className="inline-block size-2.5 shrink-0 rounded-sm" style={{ background: color }} aria-hidden />
  const name = (s: Series, children?: ReactNode) => {
    const off = hidden.includes(s.name)
    const body = <>{swatch(s.color)}<span className="truncate">{s.name}</span>{children}</>
    return series.length > 1
      ? <button type="button" aria-pressed={!off} title={t("Click to show only this series, Ctrl-click to hide or show it")} onClick={(e) => pick(s.name, e)} className={`flex max-w-full items-center gap-2 text-left hover:text-fg ${off ? "opacity-40" : ""}`}>{body}</button>
      : <span className="flex items-center gap-2">{body}</span>
  }
  return (
    <div>
      <div ref={ref} className="relative outline-none focus-visible:outline-2 focus-visible:outline-accent" style={{ height }} tabIndex={0} onKeyDown={key} onBlur={() => point(undefined)} role="group" aria-label={t("Chart values. Use the arrow keys to move in time.")}>
        {width > 0 && (
          <svg width={width} height={height} className="block" role="img" aria-label={t("Chart of {names}", { names: names.join(", ") })}>
            {ticks.map((v, n) => <g key={v}><line x1={left} x2={left + pw} y1={y(v)} y2={y(v)} stroke="var(--color-line)" /><text x={left - 8} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--color-fg3)">{text[n]}</text></g>)}
            {timeTicks(t0, t1, Math.max(2, Math.floor(pw / 90))).map((v) => <g key={v}><line x1={x(v)} x2={x(v)} y1={PAD.top} y2={PAD.top + ph} stroke="var(--color-line)" strokeOpacity="0.5" />
              {x(v) > left + 12 && x(v) < left + pw - 20 && <text x={x(v)} y={height - 6} textAnchor="middle" fontSize="11" fill="var(--color-fg3)">{clock(v)}</text>}</g>)}
            {layers.map((s) => runs(s.points).map((run) => {
              const line = run.map((p, n) => `${n ? "L" : "M"}${x(p.t).toFixed(1)} ${y(p.top).toFixed(1)}`).join("")
              const back = [...run].reverse().map((p) => `L${x(p.t).toFixed(1)} ${y(p.base).toFixed(1)}`).join("")
              return run.length === 1 ? <circle key={run[0].t} cx={x(run[0].t)} cy={y(run[0].top)} r="1.5" fill={s.color} /> : (
                <g key={run[0].t}>
                  {(fill || stacked) && <path d={`${line}${back}Z`} fill={s.color} fillOpacity={stacked ? 0.35 : 0.12} />}
                  <path d={line} fill="none" stroke={s.color} strokeWidth={stacked ? 1 : 1.5} strokeLinejoin="round" />
                </g>
              )
            }))}
            {([[warn, "warn"], [crit, "crit"]] as const).map(([v, l]) => v != null && v > y0 && v < y1 && <line key={l} x1={left} x2={left + pw} y1={y(v)} y2={y(v)} stroke={`var(--color-${l})`} strokeOpacity="0.7" strokeDasharray="4 4" />)}
            {here != null && <line x1={x(here)} x2={x(here)} y1={PAD.top} y2={PAD.top + ph} stroke="var(--color-fg3)" />}
            {read.map((r) => <circle key={r.name} cx={x(r.p.t)} cy={y(r.p.top)} r="3.5" fill={r.color} stroke="var(--color-surface)" strokeWidth="1.5" />)}
            {drag && <rect x={Math.min(x(drag[0]), x(drag[1]))} width={Math.abs(x(drag[1]) - x(drag[0]))} y={PAD.top} height={ph} fill="var(--color-fg)" fillOpacity="0.08" />}
            <rect x={left} y={PAD.top} width={pw} height={ph} fill="transparent" className="touch-pan-y" style={{ cursor: "crosshair" }}
              onPointerDown={(e) => { point(timeAt(e)); if (e.pointerType === "mouse" && e.button === 0) { e.currentTarget.setPointerCapture(e.pointerId); setDrag([timeAt(e), timeAt(e)]) } }}
              onPointerMove={(e) => { point(timeAt(e)); if (drag) setDrag([drag[0], timeAt(e)]) }}
              onPointerUp={release} onPointerCancel={() => setDrag(undefined)} onDoubleClick={() => setZoom(undefined)}
              onPointerLeave={(e) => { if (e.pointerType === "mouse" && !drag) point(undefined) }} />
          </svg>
        )}
        {here != null && read.length > 0 && (
          <div role="status" className="pointer-events-none absolute z-10 max-w-72 min-w-36 rounded-box border border-line2 bg-raised px-3 py-2 text-[13px] whitespace-nowrap shadow-menu" style={{ top: PAD.top, ...(flip ? { right: width - x(here) + 10 } : { left: x(here) + 10 }) }}>
            <div className="mb-1 text-xs text-fg3">{when(here)}</div>
            {listed.slice(0, TIP_LINES).map((r) => (
              <div key={r.name} className="flex items-center gap-2">{swatch(r.color)}<span className="mr-auto truncate pr-3 text-fg2">{r.name}</span><span className="font-medium tabular-nums">{show(r.p.v)}</span></div>
            ))}
            {listed.length > TIP_LINES && <div className="text-xs text-fg3">{t("and {n} more", { n: listed.length - TIP_LINES })}</div>}
            {stacked && listed.length > 1 && <div className="mt-1 flex justify-between border-t border-line pt-1"><span className="text-fg2">{t("Total")}</span><span className="font-medium tabular-nums">{show(listed.reduce((a, r) => a + r.p.v, 0))}</span></div>}
          </div>
        )}
        {zoom && <button type="button" onClick={() => setZoom(undefined)} className="absolute right-2 top-0 flex h-7 items-center gap-1 rounded-control border border-line2 bg-raised px-2 text-xs text-fg2 hover:text-fg"><ArrowsPointingInIcon className="size-4" aria-hidden />{t("Reset zoom")}</button>}
      </div>
      {compact ? (
        <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg3">
          {cut.map((s) => {
            const a = s.values.length ? stat(s.values.map((p) => p.v)) : undefined
            return <li key={s.name} className="min-w-0 max-w-full">{name(s, <span className="tabular-nums text-fg2">{!a ? "—" : t1 - s.values[s.values.length - 1].t > reach ? "—" : series.length > 3 ? show(a.last) : t("{last} now, {mean} on average, {max} at most", { last: show(a.last), mean: show(a.mean), max: show(a.max) })}</span>)}</li>
          })}
        </ul>
      ) : (
        <table className="mt-3 w-full border-t border-line text-[13px]">
          <thead className="text-xs text-fg3"><tr><th className="py-2 text-left font-normal">{t("Series")}</th>{["Min", "Mean", "Max", "Last"].map((h) => <th key={h} className="pl-3 text-right font-normal">{t(h)}</th>)}</tr></thead>
          <tbody>
            {cut.map((s) => {
              const a = s.values.length ? stat(s.values.map((p) => p.v)) : undefined
              return (
                <tr key={s.name} className={hidden.includes(s.name) ? "opacity-40" : ""}>
                  <td className="max-w-0 w-full py-1">{name(s)}</td>
                  {(["min", "mean", "max", "last"] as const).map((k) => <td key={k} className={`pl-3 text-right whitespace-nowrap tabular-nums ${k === "last" ? "font-medium" : "text-fg2"}`}>{a ? show(a[k]) : "—"}</td>)}
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </div>
  )
}
