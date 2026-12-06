import { ChevronRightIcon, ExclamationTriangleIcon } from "@heroicons/react/24/outline"
import { createContext, useContext, useEffect, useRef, useState } from "react"
import { BarGauge, ChartHover, Empty, Status } from "../../ui/components"
import { fmt, type Level, levelBg, levelSoft, levelText } from "../../ui/lib"
import { LiveMap } from "../map"
import { PipelineView } from "../../ui/pipelines"
import { TempoTiles } from "../../ui/tempo"
import { blinkParts, flashOf, nextScroll, speedVar, uptimeBar } from "./model"
import { t, tn, lang } from "../../ui/i18n"

const OVERALL: Record<string, string> = {
  ok: "All systems operational", warn: "Degraded performance", crit: "Service disruption", off: "No services selected",
}
/** Elements of the wall that never flash, from its settings. */
export const FlashSkip = createContext<string[]>([])
/** The flashing class of this element at a level, unless the wall keeps it still. */
export function useFlash(part: string) {
  const skip = useContext(FlashSkip).includes(part)
  return (level?: string) => (skip ? "" : flashOf(level))
}
/** A tile or alert with a speed of its own follows that speed's clock instead of its level's. */
const ownSpeed = (speed?: string) => (speed ? { "data-speed": speed, style: { "--on": `var(${speedVar(speed)}, 0)` } as React.CSSProperties } : {})

const COLORS = ["var(--color-s1)", "var(--color-s2)", "var(--color-s3)", "var(--color-s4)", "var(--color-ok)", "var(--color-warn)"]
const dayName = (generated: number, back: number) => new Date((generated - back * 86400) * 1000).toLocaleDateString(lang)

function Overall({ state }: { state: Level }) {
  const flash = useFlash("overall")
  return (
    <div className={`fit flex h-full items-center justify-center ${levelSoft[state]} ${flash(state)}`}>
      <div className={`flex items-center gap-3 px-4 font-medium ${levelText[state]}`} style={{ fontSize: "clamp(16px, min(45cqh, 4.5cqw), 72px)" }}>
        <span className="size-[0.6em] shrink-0 rounded-full bg-current" aria-hidden />
        {t(OVERALL[state])}
      </div>
    </div>
  )
}

function UptimeBars({ days, uptime, generated }: { days: (number | null)[]; uptime: number | null; generated: number }) {
  return (
    <div className="mt-1">
      <div className="flex h-6 gap-px" role="img" aria-label={uptime == null ? t("No uptime data yet") : t("{uptime} percent uptime over {days} days", { uptime, days: days.length })}>
        {days.map((d, i) => <span key={i} className={`min-w-0 flex-1 rounded-[2px] ${uptimeBar(d)}`} title={`${dayName(generated, days.length - 1 - i)}: ${d == null ? t("no data") : `${d} %`}`} />)}
      </div>
      <div className="mt-1 flex justify-between text-xs text-fg3"><span>{t("{v0} days ago", { v0: days.length })}</span><span>{uptime == null ? t("No data yet") : t("{n} % uptime", { n: uptime })}</span><span>{t("Today")}</span></div>
    </div>
  )
}

const RANK: Level[] = ["off", "ok", "info", "warn", "crit"]
const worstOf = (rows: any[]): Level => rows.reduce((w: Level, r) => (RANK.indexOf(r.state) > RANK.indexOf(w) ? r.state : w), "ok")

/** Rows by category, in the order the page lists them: rows without one first, with no heading. */
export function byGroup<T extends { group?: string }>(rows: T[]): { group: string; rows: T[] }[] {
  const out: { group: string; rows: T[] }[] = []
  for (const r of rows) {
    const g = r.group ?? ""
    const at = out.find((x) => x.group === g) ?? out[out.push({ group: g, rows: [] }) - 1]
    at.rows.push(r)
  }
  return out.sort((a, b) => (a.group ? 1 : 0) - (b.group ? 1 : 0))
}

function ServiceRows({ rows, generated }: { rows: any[]; generated: number }) {
  return (
    <ul className="flex flex-col divide-y divide-line">
      {rows.map((r, i) => (
        <li key={i} className="py-2.5">
          <div className="flex items-center justify-between gap-3"><span className="truncate font-medium">{r.label}</span><Status cell level={r.state} /></div>
          {r.days && <UptimeBars days={r.days} uptime={r.uptime} generated={generated} />}
        </li>
      ))}
    </ul>
  )
}

/** Better Stack style: each category folds, its heading telling the worst state inside. */
function Services({ rows, generated }: { rows: any[]; generated: number }) {
  if (!rows?.length) return <Empty>{t("No services selected.")}</Empty>
  return (
    <div className="flex flex-col gap-3">
      {byGroup(rows).map((g) => !g.group ? <ServiceRows key="" rows={g.rows} generated={generated} /> : (
        <details key={g.group} open={worstOf(g.rows) !== "ok"} className="group rounded-box border border-line">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon className="size-4 shrink-0 text-fg3 group-open:rotate-90" aria-hidden />
            <span className="min-w-0 flex-1 truncate font-medium">{g.group}</span>
            <span className="text-xs text-fg3">{g.rows.length}</span>
            <Status cell level={worstOf(g.rows)} />
          </summary>
          <div className="border-t border-line px-3"><ServiceRows rows={g.rows} generated={generated} /></div>
        </details>
      ))}
    </div>
  )
}

function Tiles({ rows }: { rows: any[] }) {
  const flash = useFlash("tiles")
  if (!rows?.length) return <Empty>{t("Nothing selected.")}</Empty>
  const groups = byGroup(rows)
  return (
    <div className="flex min-h-full flex-col gap-3">
      {groups.map((g) => (
        <section key={g.group} aria-label={g.group || undefined} className="flex flex-1 flex-col gap-2">
          {g.group && <h3 className="flex items-center gap-2 text-[13px] font-medium text-fg2"><span className={`size-2 rounded-full ${levelBg[worstOf(g.rows)]}`} aria-hidden />{g.group}</h3>}
          <ul className="grid flex-1 auto-rows-fr grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2 short:grid-cols-[repeat(auto-fill,minmax(110px,1fr))] short:gap-1">
            {g.rows.map((r, i) => (
              <li key={i} className={`flex min-h-16 flex-col justify-center rounded-box px-3 py-2 short:min-h-11 short:px-2 short:py-1 ${levelSoft[r.state as Level]} ${flash(r.state)}`} {...ownSpeed(r.speed)}>
                <span className="truncate font-medium" title={r.label}>{r.label}</span>
                <Status cell level={r.state} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

const span = (s: number) => (s < 3600 ? t("{n} min", { n: Math.max(1, Math.round(s / 60)) }) : s < 172800 ? t("{n} h", { n: fmt.num(s / 3600, 1, 0) }) : t("{n} days", { n: Math.round(s / 86400) }))

/** Past incidents by day, newest first: what was hit, how, when and for how long. Never what the alert said. */
function Incidents({ rows, generated }: { rows: any[] | null; generated: number }) {
  if (!rows?.length) return <div className="flex h-full items-center justify-center text-ok">{t("No incidents in the last 90 days.")}</div>
  const days = byGroup(rows.map((r) => ({ ...r, group: new Date(r.start * 1000).toLocaleDateString(lang, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) })))
  const time = (s: number) => new Date(s * 1000).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" })
  const flash = useFlash("incidents")
  return (
    <div className="flex flex-col gap-4">
      {days.map((d) => (
        <section key={d.group}>
          <h3 className="mb-2 border-b border-line pb-1 text-[13px] font-medium text-fg2 first-letter:uppercase">{d.group}</h3>
          <ul className="flex flex-col gap-2">
            {d.rows.map((r, i) => (
              <li key={i} className={`flex items-start gap-3 rounded-box px-3 py-2 ${levelSoft[r.level as Level]}`}>
                <span className={`mt-1.5 size-2 shrink-0 rounded-full ${levelBg[r.level as Level]}`} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{r.label} <span className={levelText[r.level as Level]}>{r.end == null ? t(r.what === "down" ? "is down" : "is degraded") : t(r.what === "down" ? "was down" : "was degraded")}</span></span>
                  <span className="text-xs text-fg2">
                    {r.end == null
                      ? <>{t("Since {time}", { time: time(r.start) })} · <span className={`rounded px-1 ${levelText[r.level as Level]} ${flash(r.level)}`}>{t("Ongoing")}</span> · {span(generated - r.start)}</>
                      : <>{time(r.start)} – {time(r.end)} · {t("Resolved after {d}", { d: span(r.end - r.start) })}</>}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

function Spark({ values, level }: { values: number[]; level: Level }) {
  if (values.length < 2) return null
  const max = Math.max(...values, 1), W = 100, H = 30
  const line = values.map((v, i) => `${i ? "L" : "M"}${((i / (values.length - 1)) * W).toFixed(2)} ${(H - (v / max) * H * 0.9).toFixed(2)}`).join(" ")
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="pointer-events-none absolute inset-x-0 bottom-0 h-2/5 w-full" aria-hidden>
      <path d={`${line} L${W} ${H} L0 ${H} Z`} fill={`var(--color-${level})`} fillOpacity="0.14" />
      <path d={line} fill="none" stroke={`var(--color-${level})`} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

function BigNumber({ data }: { data: any }) {
  const flash = useFlash("numbers")
  if (data == null) return <div className="flex h-full items-center justify-center text-fg3">{t("No data")}</div>
  const value = Number.isInteger(data.value) ? data.value : fmt.num(Number(data.value), data.value >= 100 ? 0 : 1)
  return (
    <div className="fit relative flex h-full items-center justify-center">
      <div className={`relative z-10 font-medium whitespace-nowrap ${levelText[data.level as Level]} ${flash(data.level)} flash-text`} style={{ fontSize: "clamp(22px, min(52cqh, 24cqw), 160px)", lineHeight: 1 }}>
        {value}<span className="ml-1 text-[0.45em] text-fg2">{data.unit}</span>
      </div>
      <Spark values={data.spark ?? []} level={data.level} />
    </div>
  )
}

const fixed = (rows: any[]) => rows.map((r) => ({ label: r.label, pct: r.value }))

/** All text lives in the SVG, so the gauge grows with its panel and reads from across a room. */
function ScalingGauge({ label, value, unit, level }: { label: string; value: number; unit: string; level: Level }) {
  const R = 54, len = Math.PI * R, share = unit === "%" ? Math.min(100, Math.max(0, value)) / 100 : 1
  const arc = `M ${70 - R} 66 A ${R} ${R} 0 0 1 ${70 + R} 66`
  return (
    <svg viewBox="0 0 140 90" className="h-full min-h-0 w-full min-w-0" role="img" aria-label={`${label} ${value.toFixed(0)} ${unit}`}>
      <path d={arc} fill="none" stroke="var(--color-line2)" strokeWidth="9" strokeLinecap="round" />
      {share > 0 && <path d={arc} fill="none" stroke={`var(--color-${level})`} strokeWidth="9" strokeLinecap="round" strokeDasharray={`${share * len} ${len}`} />}
      <text x="70" y="62" textAnchor="middle" fontSize="24" fontWeight="500" fill="var(--color-fg)">{value.toFixed(0)}<tspan fontSize="11" fill="var(--color-fg2)"> {unit}</tspan></text>
      <text x="70" y="84" textAnchor="middle" fontSize="10" fill="var(--color-fg2)">{label}</text>
    </svg>
  )
}

function Gauges({ rows }: { rows: any[] }) {
  if (!rows?.length) return <Empty>{t("No data.")}</Empty>
  return <div className="grid h-full auto-cols-fr grid-flow-col items-center gap-2 max-sm:grid-flow-row max-sm:grid-cols-2">{rows.map((r, i) => <ScalingGauge key={i} {...r} />)}</div>
}

/** Totals over the curves; on a wall, the most blocked domains beside them. */
function NextDns({ data }: { data: any }) {
  if (data == null) return <div className="flex h-full items-center justify-center text-fg3">{t("No NextDNS data")}</div>
  const share = fmt.num(data.total ? (data.blocked / data.total) * 100 : 0)
  const top: { domain: string; queries: number }[] = data.top_blocked ?? []
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <div className="grid shrink-0 grid-cols-3 gap-2 text-center">
        {[["Queries", data.total.toLocaleString(lang), ""], ["Blocked", data.blocked.toLocaleString(lang), "text-warn"], ["Blocked share", `${share} %`, ""]].map(([label, value, cls]) => (
          <div key={label}><div className={`text-[22px] leading-7 font-medium ${cls}`}>{value}</div><div className="text-xs text-fg2">{label}</div></div>
        ))}
      </div>
      <div className={`grid min-h-0 flex-1 gap-3 ${top.length ? "grid-cols-[2fr_1fr]" : ""}`}>
        <Chart data={data} />
        {top.length > 0 && (
          <ol className="min-h-0 overflow-hidden text-xs">
            {top.map((d) => <li key={d.domain} className="flex justify-between gap-2 border-b border-line py-1"><span className="truncate font-mono">{d.domain}</span><span className="text-fg2">{d.queries.toLocaleString(lang)}</span></li>)}
          </ol>
        )}
      </div>
    </div>
  )
}

function Chart({ data }: { data: any }) {
  const series = (data?.series ?? []).filter((s: any) => s.values.length > 1)
  const all = series.flatMap((s: any) => s.values)
  if (!all.length) return <div className="flex h-full items-center justify-center text-fg3">{t("Not enough data yet")}</div>
  const W = 600, H = 200
  const t0 = Math.min(...all.map((p: any) => p.t)), t1 = Math.max(...all.map((p: any) => p.t))
  const top = data.unit === "%" ? 100 : Math.max(...all.map((p: any) => p.v)) * 1.15 || 1
  const x = (t: number) => ((t - t0) / (t1 - t0 || 1)) * W
  const y = (v: number) => H - (Math.min(v, top) / top) * H
  return (
    <div className="flex h-full min-h-0 flex-col gap-1">
      <div className="grid min-h-0 flex-1 grid-cols-[auto_1fr] gap-2">
        <div className="flex flex-col justify-between text-right text-xs text-fg3" aria-hidden><span>{top.toFixed(0)}</span><span>0</span></div>
        <div className="relative min-h-0">
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-full min-h-0 w-full" role="img" aria-label={`Chart of ${series.map((s: any) => s.name).join(", ")}`}>
            {[0, 0.5, 1].map((f) => <line key={f} x1="0" x2={W} y1={f * H} y2={f * H} stroke="var(--color-line)" vectorEffect="non-scaling-stroke" />)}
            {series.map((s: any, i: number) => (
              <path key={s.name} d={s.values.map((p: any, n: number) => `${n ? "L" : "M"}${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join(" ")} fill="none" stroke={COLORS[i % COLORS.length]} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
            ))}
          </svg>
          <ChartHover series={series} top={top} unit={` ${data.unit}`} colors={series.map((_: any, i: number) => COLORS[i % COLORS.length])} />
        </div>
      </div>
      <ul className="flex max-h-10 flex-wrap gap-x-4 overflow-hidden text-xs text-fg2">
        {series.map((s: any, i: number) => <li key={s.name} className="whitespace-nowrap"><span className="mr-1.5 inline-block h-0.5 w-3 align-middle" style={{ background: COLORS[i % COLORS.length] }} />{s.name} <span className="font-medium text-fg">{s.values[s.values.length - 1].v.toFixed(data.unit === "%" ? 0 : 1)} {data.unit}</span></li>)}
      </ul>
    </div>
  )
}

function Alerts({ rows }: { rows: any[] | null }) {
  const flash = useFlash("alerts")
  if (!rows?.length) return <div className="flex h-full items-center justify-center text-ok">{t("No open alerts")}</div>
  return (
    <ul className="flex flex-col gap-2">
      {rows.map((a, i) => (
        <li key={i} className={`flex gap-2 rounded-box px-3 py-2 short:py-1 ${levelSoft[a.severity as Level] ?? levelSoft.warn} ${flash(a.severity ?? "warn")}`} {...ownSpeed(a.speed)}>
          <ExclamationTriangleIcon className={`mt-0.5 size-4 shrink-0 ${levelText[a.severity as Level] ?? levelText.warn}`} aria-hidden />
          <span className="min-w-0"><span className="block">{tn(a.message)}</span><span className="text-xs text-fg3">{t("Since {date}", { date: fmt.date(a.since) })}</span></span>
        </li>
      ))}
    </ul>
  )
}

/** Text with its `[blink]` and `[alarm]` parts flashing on a wall. */
export function Marked({ text }: { text: string }) {
  const still = useContext(FlashSkip).includes("text")
  return <>{blinkParts(text).map((x, i) => x.kind === "" ? x.text : <span key={i} className={x.kind === "blink" ? (still ? "" : "blink") : `${still ? "" : "flash-crit"} rounded px-1 font-medium text-crit`}>{x.text}</span>)}</>
}

function Clock() {
  const [now, setNow] = useState(new Date())
  useEffect(() => { const id = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(id) }, [])
  return (
    <div className="fit flex h-full flex-col items-center justify-center">
      <div className="font-medium" style={{ fontSize: "clamp(20px, min(48cqh, 20cqw), 120px)", lineHeight: 1.1 }}>{now.toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" })}</div>
      <div className="text-fg2" style={{ fontSize: "clamp(12px, 14cqh, 32px)" }}>{now.toLocaleDateString(lang, { weekday: "long", day: "numeric", month: "long" })}</div>
    </div>
  )
}

function Body({ p, overall, generated, paged }: { p: any; overall: Level; generated: number; paged?: boolean }) {
  switch (p.type) {
    case "overall": return <Overall state={overall} />
    case "services": return <Services rows={p.data} generated={generated} />
    case "tiles": return <Tiles rows={p.data} />
    case "stat": return <BigNumber data={p.data} />
    case "gauge": return <Gauges rows={p.data} />
    case "bars": return p.data?.length ? <BarGauge rows={fixed(p.data)} /> : <Empty>{t("No data.")}</Empty>
    case "timeseries": return <Chart data={p.data} />
    case "alerts": return <Alerts rows={p.data} />
    case "incidents": return <Incidents rows={p.data} generated={generated} />
    case "text": return <p className="whitespace-pre-wrap"><Marked text={p.text} /></p>
    case "clock": return <Clock />
    case "pipelines": return <PipelineView rows={p.data} view={p.metric || "list"} />
    case "nextdns": return <NextDns data={p.data} />
    case "map": return <LiveMap nodes={p.data ?? []} still={paged} />
    default: return null
  }
}

const EDGE_TO_EDGE = ["overall", "map"]
const PAGE_MS = 8000

/** Nobody can scroll a wall, so what does not fit comes up one page at a time. A jump, not a slide: moving text is hard to read from across a room. */
function useWallPaging(on: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  const [label, setLabel] = useState("")
  useEffect(() => {
    if (!on) return
    const id = setInterval(() => {
      const el = ref.current
      if (!el) return
      if (el.scrollHeight <= el.clientHeight + 1) { el.scrollTop = 0; setLabel(""); return }
      const box = el.getBoundingClientRect()
      const cut = [...(el.firstElementChild?.children ?? [])].find((c) => c.getBoundingClientRect().bottom > box.bottom + 1)
      // Rectangles are in zoomed pixels, scrollTop is not.
      const offset = cut ? (cut.getBoundingClientRect().top - box.top) * (el.clientHeight / box.height) : 0
      el.scrollTop = nextScroll(el.scrollTop, el.clientHeight, el.scrollHeight, offset)
      setLabel(`Page ${Math.round(el.scrollTop / el.clientHeight) + 1} of ${Math.ceil(el.scrollHeight / el.clientHeight)}`)
    }, PAGE_MS)
    return () => clearInterval(id)
  }, [on])
  return { ref, label }
}

/** A compact frame, like a Grafana panel, that fills its grid cell. */
export function DashPanel({ p, overall, generated, paged, paused }: { p: any; overall: Level; generated: number; paged?: boolean; paused?: boolean }) {
  const { ref, label } = useWallPaging(!!paged && !paused && p.type !== "tempo" && p.type !== "map")
  if (p.type === "tempo") return p.data ? <TempoTiles tempo={p.data} className="h-full auto-rows-fr" /> : <div className="flex h-full items-center justify-center rounded-panel border border-line bg-surface text-fg3">{t("No EDF Tempo data")}</div>
  return (
    <section className="relative flex h-full min-h-0 flex-col overflow-hidden rounded-panel border border-line bg-surface" aria-label={p.title || p.type}>
      {p.title && <h2 className="flex h-8 shrink-0 items-center truncate px-3 text-[13px] font-medium text-fg2 short:h-6 short:px-2 short:text-xs">{p.title}</h2>}
      <div ref={ref} className={`min-h-0 flex-1 ${paged ? "overflow-hidden" : "overflow-auto"} ${EDGE_TO_EDGE.includes(p.type) ? "" : p.title ? "px-3 pb-2 short:px-2 short:pb-1" : "p-2 short:p-1"}`}><Body p={p} overall={overall} generated={generated} paged={paged} /></div>
      {label && <span className="absolute right-3 top-1.5 rounded-control bg-raised px-2 text-xs text-fg2">{label}</span>}
    </section>
  )
}
