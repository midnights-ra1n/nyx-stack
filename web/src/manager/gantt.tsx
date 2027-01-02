import { BeakerIcon, CheckCircleIcon, ChevronLeftIcon, ChevronRightIcon, ClipboardDocumentListIcon, ClockIcon, ExclamationTriangleIcon, EyeIcon, HourglassIcon, MagnifyingGlassIcon, PlayIcon, PlusIcon, Squares2X2Icon, TrashIcon, WrenchScrewdriverIcon, XCircleIcon, XMarkIcon } from "../ui/icons"
import { type CSSProperties, type PointerEvent as ReactPointerEvent, useEffect, useLayoutEffect, useRef, useState } from "react"
import { Button, Empty, ErrorNote, type Icon, IconButton, Input, Panel, Pill, SearchInput, Stat, Tabs, TextArea } from "../ui/components"
import { lang, t } from "../ui/i18n"
import { api, fmt, isOverdue, type Level, levelText, useStored } from "../ui/lib"
import { PageHeader, Section } from "../ui/shell"
import { at, dragged, type Grip, lanes, NEW_LENGTH, periodAround, type Phase, PHASE_KINDS, readPhases, type Scale, shifted, STEP, ticks } from "./gantt-model"
import { CategoryDot, useCategories } from "./work-categories"
import { AddButton, isoDay, type Kind, KINDS, pathOf, stateLabel, useWork, WorkForm, type WorkItem } from "./work"

const PHASES: Record<string, { label: string; icon: Icon; color: string }> = {
  prepare: { label: "Preparation", icon: ClipboardDocumentListIcon, color: "var(--color-s3)" },
  study: { label: "Analysis", icon: MagnifyingGlassIcon, color: "var(--color-off)" },
  execute: { label: "Execution", icon: WrenchScrewdriverIcon, color: "var(--color-s7)" },
  test: { label: "Testing", icon: BeakerIcon, color: "var(--color-s5)" },
  review: { label: "Review", icon: EyeIcon, color: "var(--color-s4)" },
  wait: { label: "Waiting", icon: HourglassIcon, color: "var(--color-s6)" },
}
const SCALES: { id: Scale; label: string }[] = [{ id: "day", label: "Day" }, { id: "week", label: "Week" }, { id: "month", label: "Month" }, { id: "quarter", label: "Quarter" }]
/** What follows a phase, when the next one is added. */
const AFTER: Record<string, string> = { prepare: "execute", study: "execute", execute: "test", test: "review", review: "review", wait: "execute" }
const LANE = 40
const DAY = 86_400_000

const keyOf = (w: WorkItem) => w.kind + w.id
/** The local midnight of a stored day, which has no hour of its own. */
const midnight = (v?: string) => (v ? new Date(`${v.slice(0, 10)}T00:00`).getTime() : NaN)
/** Where closed work says how it ended: after its last phase, else on the day it was closed. */
const endOf = (w: WorkItem, phases: Phase[]) => (w.open ? NaN : phases.length ? Math.max(...phases.map((p) => at(p.end))) : midnight(w.row.done_at || w.row.completed || w.due))
const clock = (ms: number) => new Date(ms).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" })
const when = (ms: number) => new Date(ms).toLocaleString(lang, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
const toField = (iso: string) => { const d = new Date(iso); return `${isoDay(d)}T${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}` }
const running = (p: Phase, now: number) => at(p.start) <= now && now < at(p.end)

/** A phase picked or to add, and where on the screen its card points. */
interface Picked { w: WorkItem; index: number; phase: Phase; x: number; y: number }

/** The card of a phase, beside it: its kind, its dates and a note. On a phone it sits at the bottom. */
function PhaseCard({ picked, now, onSave, onOpen, onClose }: { picked: Picked; now: number; onSave: (w: WorkItem, phases: Phase[]) => void; onOpen: () => void; onClose: () => void }) {
  const { w, index, phase } = picked
  const [f, setF] = useState({ ...phase, start: toField(phase.start), end: toField(phase.end), note: phase.note ?? "" })
  const [error, setError] = useState("")
  const [place, setPlace] = useState<CSSProperties>({})
  const box = useRef<HTMLFormElement>(null)
  const others = readPhases(w.row.phases).filter((_, i) => i !== index)
  useLayoutEffect(() => {
    const { offsetWidth: width, offsetHeight: height } = box.current!
    const right = picked.x + 16
    setPlace({ "--x": `${Math.max(8, right + width < innerWidth ? right : picked.x - width - 16)}px`, "--y": `${Math.max(8, Math.min(picked.y - 48, innerHeight - height - 8))}px` } as CSSProperties)
  }, [picked])
  useEffect(() => { box.current!.querySelector<HTMLElement>("[aria-checked=true]")?.focus({ preventScroll: true }) }, [])
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose() }
    const press = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) onClose() }
    addEventListener("keydown", key)
    addEventListener("pointerdown", press)
    return () => { removeEventListener("keydown", key); removeEventListener("pointerdown", press) }
  }, [onClose])
  const save = (e: React.FormEvent) => {
    e.preventDefault()
    const next: Phase = { kind: f.kind, start: new Date(f.start).toISOString(), end: new Date(f.end).toISOString(), ...(f.note.trim() ? { note: f.note.trim() } : {}) }
    if (at(next.end) <= at(next.start)) return setError(t("The end must come after the start."))
    onSave(w, [...others, next])
  }
  return (
    <form ref={box} onSubmit={save} style={place} role="dialog" aria-label={t(index < 0 ? "Add a phase" : "Phase")}
      className="fixed left-(--x) top-(--y) z-40 flex max-h-[calc(100dvh-16px)] w-[340px] flex-col overflow-y-auto rounded-panel border border-line2 bg-surface shadow-menu transition-none max-sm:inset-x-2 max-sm:bottom-2 max-sm:top-auto max-sm:w-auto">
      <header className="flex items-center gap-2 border-b border-line py-1 pl-4 pr-1">
        <button type="button" className="min-w-0 flex-1 text-left hover:text-accent" onClick={onOpen} title={t("Open {name}", { name: w.title })}>
          <span className="block truncate font-medium">{w.title}</span>
          {w.target && <span className="block truncate text-xs text-fg3">{w.target}</span>}
        </button>
        <IconButton label="Close" icon={XMarkIcon} onClick={onClose} />
      </header>
      <div className="flex flex-col gap-3 p-4">
        <div role="radiogroup" aria-label={t("Phase")} className="grid grid-cols-2 gap-1.5">
          {PHASE_KINDS.map((k) => {
            const { label, icon: I, color } = PHASES[k]
            return (
              <button key={k} type="button" role="radio" aria-checked={f.kind === k} onClick={() => setF({ ...f, kind: k })} style={{ "--c": color } as CSSProperties}
                className={`flex h-9 items-center gap-2 rounded-control border px-2.5 text-[13px] max-sm:h-11 ${f.kind === k ? "border-(--c) bg-[color-mix(in_srgb,var(--c)_18%,var(--color-surface))]" : "border-line text-fg2 hover:border-line2"}`}>
                <I className="size-4 shrink-0 text-(--c)" aria-hidden />{t(label)}
              </button>
            )
          })}
        </div>
        <Input label="Starts" type="datetime-local" required value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} />
        <Input label="Ends" type="datetime-local" required value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} />
        <TextArea label="Note" rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
        <ErrorNote>{error}</ErrorNote>
      </div>
      <footer className="flex items-center gap-2 border-t border-line px-4 py-3">
        {index >= 0 && <IconButton label="Delete" icon={TrashIcon} className="text-crit" onClick={() => onSave(w, others)} />}
        {index >= 0 && running(phase, now) && <Button onClick={() => onSave(w, [...others, { ...phase, end: new Date(now).toISOString() }])}>{t("End now")}</Button>}
        <Button type="submit" variant="primary" className="ml-auto">{t(index < 0 ? "Add" : "Save")}</Button>
      </footer>
    </form>
  )
}

/** How a closed item ended, after its last phase. */
function Ending({ w, left }: { w: WorkItem; left: number }) {
  const level: Level = KINDS[w.kind].states.find((s) => s.id === w.state)?.level ?? "off"
  const I = level === "crit" ? XCircleIcon : level === "ok" ? CheckCircleIcon : XMarkIcon
  return <span className={`pointer-events-none absolute top-1 flex h-8 items-center gap-1.5 pl-2 text-[13px] font-medium whitespace-nowrap ${levelText[level]}`} style={{ left: `${left}%` }}><I className="size-4" aria-hidden />{t(stateLabel(w))}</span>
}

/**
 * The work of the homelab along time: a row per task, intervention, deployment or decision, and
 * a bar per phase, moved and stretched with the mouse. Everything here is set by hand.
 */
export function Gantt() {
  const { all, reload, loading, error } = useWork()
  const { cats } = useCategories()
  const [scale, setScale] = useStored<Scale>("nyx.gantt.scale", "week")
  const [day, setDay] = useState(() => new Date())
  const [kind, setKind] = useState<Kind | "">("")
  const [query, setQuery] = useState("")
  const [edit, setEdit] = useState<{ kind: Kind; row: any | null; defaults?: any }>()
  const [picked, setPicked] = useState<Picked>()
  const [note, setNote] = useState("")
  const [now, setNow] = useState(Date.now)
  // Phases as dragged or just saved, shown until the server's answer replaces those they were made from.
  const [draft, setDraft] = useState<{ key: string; from: string; phases: Phase[] }>()
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(id) }, [])
  const chart = useRef<HTMLDivElement>(null)
  // On a screen too narrow for the period, now comes into view.
  useEffect(() => {
    const el = chart.current!, side = el.querySelector<HTMLElement>(".sticky")!.offsetWidth, [a, b] = periodAround(day, scale).map(Number)
    el.scrollLeft = ((Date.now() - a) / (b - a)) * (el.scrollWidth - side) - (el.clientWidth - side) / 2
  }, [day, scale])

  const period = periodAround(day, scale), [from, to] = period.map(Number)
  const pct = (ms: number) => ((ms - from) / (to - from)) * 100
  const within = (a: number, b = a) => b >= from && a < to
  const phasesOf = (w: WorkItem) => (draft?.key === keyOf(w) && draft.from === (w.row.phases ?? "") ? draft.phases : readPhases(w.row.phases))
  const isLate = (w: WorkItem) => w.open && isOverdue(w.due)
  const nowShown = within(now)

  const save = async (w: WorkItem, phases: Phase[]) => {
    const sorted = [...phases].sort((a, b) => at(a.start) - at(b.start)), text = JSON.stringify(sorted)
    setPicked(undefined)
    setDraft({ key: keyOf(w), from: w.row.phases ?? "", phases: sorted })
    // The API of tasks takes the whole task, as Nextcloud does.
    try { await api(pathOf(w), { method: "PATCH", body: w.kind === "task" ? { ...w.row, phases: text } : { phases: text } }); setNote("") } catch (e) { setNote((e as Error).message); setDraft(undefined) }
    reload()
  }

  const needle = query.trim().toLowerCase()
  const mine = all.filter((w) => (!kind || w.kind === kind) && (!needle || [w.title, w.target, ...w.tags].some((v) => v?.toLowerCase().includes(needle))))
  const rows = mine.map((w) => ({ w, phases: phasesOf(w) })).filter(({ w, phases }) => phases.some((p) => within(at(p.start), at(p.end))) || (w.open && within(midnight(w.due))) || within(endOf(w, phases)) || (nowShown && isLate(w)))
    .sort((a, b) => first(a) - first(b) || a.w.title.localeCompare(b.w.title))
  function first({ w, phases }: { w: WorkItem; phases: Phase[] }) { return phases.length ? at(phases[0].start) : w.open ? midnight(w.due) : endOf(w, phases) }
  const undated = mine.filter((w) => w.open && !w.due && !phasesOf(w).length)

  const open = mine.filter((w) => w.open)
  const doing = open.filter((w) => w.state === "doing" || w.state === "running").length
  const waiting = open.flatMap((w) => phasesOf(w).filter((p) => p.kind === "wait" && running(p, now)))
  const finished = mine.filter((w) => !w.open && within(w.row.done_at ? midnight(w.row.done_at) : endOf(w, phasesOf(w)))).length
  const late = open.filter(isLate).length

  const add = (w: WorkItem, start: number, x: number, y: number) => {
    const last = phasesOf(w).at(-1)
    setPicked({ w, index: -1, x, y, phase: { kind: last ? AFTER[last.kind] : "prepare", start: new Date(start).toISOString(), end: new Date(start + NEW_LENGTH[scale]).toISOString() } })
  }
  /** After the last phase, else on the planned day, else now on the step: where the + of a row adds one. */
  const nextStart = (w: WorkItem) => { const last = phasesOf(w).at(-1); return last ? at(last.end) : midnight(w.due) + 9 * 3_600_000 || Math.ceil(now / STEP[scale]) * STEP[scale] }

  // A press on a bar drags it with a mouse or a pen; a finger scrolls, and a tap opens the card.
  const drag = (e: ReactPointerEvent<HTMLElement>, w: WorkItem, index: number) => {
    if (e.pointerType === "touch" || e.button) return
    const bar = e.currentTarget, rect = bar.getBoundingClientRect(), perPx = (to - from) / bar.parentElement!.clientWidth
    const edge = Math.min(8, rect.width / 4), x0 = e.clientX, phases = phasesOf(w)
    // An end cut off by the period is not the phase's own: grabbed there, the whole phase moves.
    const grip: Grip = x0 - rect.left < edge && at(phases[index].start) >= from ? "start" : rect.right - x0 < edge && at(phases[index].end) <= to ? "end" : "move"
    let next = phases
    bar.setPointerCapture(e.pointerId)
    const move = (m: PointerEvent) => {
      if (next === phases && Math.abs(m.clientX - x0) < 4) return
      next = phases.map((p, i) => (i === index ? dragged(p, grip, (m.clientX - x0) * perPx, STEP[scale]) : p))
      setDraft({ key: keyOf(w), from: w.row.phases ?? "", phases: next })
    }
    const end = (up: PointerEvent) => {
      bar.removeEventListener("pointermove", move)
      bar.removeEventListener("pointerup", end)
      bar.removeEventListener("pointercancel", end)
      if (next === phases) return
      // The browser's click that follows a drag would open the card: it is stopped, and only that one.
      const stop = (c: Event) => c.stopPropagation()
      addEventListener("click", stop, { capture: true })
      setTimeout(() => removeEventListener("click", stop, { capture: true }))
      if (up.type === "pointercancel" || JSON.stringify(next) === JSON.stringify(phases)) setDraft(undefined)
      else save(w, next)
    }
    bar.addEventListener("pointermove", move)
    bar.addEventListener("pointerup", end)
    bar.addEventListener("pointercancel", end)
  }

  const columns = ticks(period, scale)
  /** Hours on every other line and clear of the red one; weeks cut short by the quarter are too narrow for a date. */
  const labelled = (c: { from: number; to: number }, i: number) => scale === "day" ? i % 2 === 0 && !(now > c.from - 2_400_000 && now < c.from + 6_300_000) : scale !== "quarter" || c.to - c.from > 5 * DAY
  const title = scale === "day" ? day.toLocaleDateString(lang, { weekday: "long", day: "numeric", month: "long" })
    : scale === "week" ? `${new Date(from).toLocaleDateString(lang, { day: "numeric", month: "short" })} – ${new Date(to - DAY / 2).toLocaleDateString(lang, { day: "numeric", month: "short", year: "numeric" })}`
    : scale === "month" ? day.toLocaleDateString(lang, { month: "long", year: "numeric" }) : `${t("Quarter")} ${Math.floor(new Date(from).getMonth() / 3) + 1} · ${new Date(from).getFullYear()}`
  const tickLabel = (ms: number) => { const d = new Date(ms); return scale === "day" ? clock(ms) : scale === "week" ? d.toLocaleDateString(lang, { weekday: "short", day: "numeric" }) : scale === "month" ? String(d.getDate()) : d.toLocaleDateString(lang, { day: "numeric", month: "short" }) }
  const side = "sticky left-0 z-20 w-64 shrink-0 border-r border-line bg-surface max-sm:w-36"

  return <>
    <PageHeader title={t("Gantt")} subtitle={note || title} onRefresh={reload} actions={<>
      <div className="flex items-center rounded-control border border-line bg-raised">
        <IconButton label="Previous" icon={ChevronLeftIcon} onClick={() => setDay(shifted(day, scale, -1))} />
        <button type="button" className="h-9 px-2 font-medium hover:text-accent max-sm:h-11" onClick={() => setDay(new Date())}>{t("Today")}</button>
        <IconButton label="Next" icon={ChevronRightIcon} onClick={() => setDay(shifted(day, scale, 1))} />
      </div>
      <Tabs tabs={SCALES} value={scale} onChange={(v) => setScale(v as Scale)} />
      <AddButton kind={kind} onAdd={(k) => setEdit({ kind: k, row: null, defaults: k === "task" ? { due: isoDay(day) } : { scheduled_at: isoDay(day) } })} />
    </>} />
    {edit && <WorkForm key={`${edit.kind}${edit.row?.id ?? "new"}`} kind={edit.kind} row={edit.row} defaults={edit.defaults} onDone={() => { setEdit(undefined); reload() }} />}
    <Section>
      <div className="flex flex-wrap items-center gap-2">
        <Pill on={!kind} icon={Squares2X2Icon} label={t("All")} onClick={() => setKind("")} />
        {(Object.keys(KINDS) as Kind[]).map((k) => <Pill key={k} on={kind === k} icon={KINDS[k].icon} label={t(KINDS[k].label)} onClick={() => setKind(kind === k ? "" : k)} />)}
        <SearchInput placeholder={t("Title, device or tag")} value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      <ErrorNote>{error}</ErrorNote>
      <section aria-label={t("Gantt")} className="overflow-hidden rounded-panel border border-line bg-surface">
        <div className="grid grid-cols-4 border-b border-line max-md:grid-cols-2 [&>*]:px-5 [&>*]:py-3 [&>*+*]:border-l [&>*+*]:border-line max-md:[&>:nth-child(3)]:border-l-0">
          <Stat label="In progress" value={<>{doing} <span className="text-[13px] font-normal text-fg3">{t("of {n}", { n: open.length })}</span></>} />
          <Stat label="Waiting" value={<>{waiting.length} {waiting.length > 0 && <span className="text-[13px] font-normal">{t("since {date}", { date: when(Math.min(...waiting.map((p) => at(p.start)))) })}</span>}</>} level={waiting.length ? "warn" : undefined} />
          <Stat label="Late" value={late} level={late ? "crit" : undefined} />
          <Stat label="Finished" value={<>{finished} <span className="text-[13px] font-normal text-fg3">{t("in this period")}</span></>} />
        </div>
        <div ref={chart} className="overflow-x-auto">
          <div className={`relative ${scale === "week" ? "min-w-[960px]" : "min-w-[1180px]"}`}>
            <div className="flex h-9 border-b border-line text-xs text-fg3">
              <div className={side} />
              <div className="relative flex-1">
                {columns.map((c, i) => labelled(c, i) && (
                  <span key={c.from} className={`absolute inset-y-0 flex items-center truncate ${scale === "day" || scale === "quarter" ? "pl-1.5" : "justify-center"} ${scale !== "day" && c.from <= now && now < c.to ? "font-medium text-accent" : ""}`} style={{ left: `${pct(c.from)}%`, width: `${pct(c.to) - pct(c.from)}%` }}>{tickLabel(c.from)}</span>
                ))}
                {nowShown && scale === "day" && <span className="absolute top-2 z-10 -translate-x-1/2 bg-surface px-1.5 font-medium text-crit" style={{ left: `${pct(now)}%` }}>{clock(now)}</span>}
              </div>
            </div>
            <div className="relative">
              <div className="pointer-events-none absolute inset-0 flex" aria-hidden>
                <div className="w-64 shrink-0 max-sm:w-36" />
                <div className="relative flex-1">
                  {columns.map((c, i) => <div key={c.from} className={`absolute inset-y-0 ${i ? "border-l border-line" : ""} ${c.weekend ? "bg-raised/40" : ""}`} style={{ left: `${pct(c.from)}%`, width: `${pct(c.to) - pct(c.from)}%` }} />)}
                  {nowShown && <div className="absolute inset-y-0 z-10 w-0.5 -translate-x-1/2 bg-crit before:absolute before:-left-1 before:-top-1 before:size-2.5 before:rounded-full before:bg-crit" style={{ left: `${pct(now)}%` }} />}
                </div>
              </div>
              <ul className="divide-y divide-line">
                {rows.map(({ w, phases }) => {
                  const I = KINDS[w.kind].icon, lane = lanes(phases), due = midnight(w.due), cat = cats.find((c) => c.id === w.category)
                  const ending = endOf(w, phases)
                  const planned = !phases.length && w.open && within(due)
                  return (
                    <li key={keyOf(w)} className="group flex">
                      <div className={`${side} flex items-center gap-3 py-2 pl-4 pr-3 max-sm:gap-2 max-sm:pl-3`}>
                        <I className="size-4 shrink-0 text-fg3" aria-label={t(KINDS[w.kind].label)} />
                        <span className="min-w-0 flex-1">
                          <button type="button" className="block w-full truncate text-left font-medium hover:text-accent" title={w.title} onClick={() => setEdit({ kind: w.kind, row: w.row })}>{w.title}</button>
                          <span className="flex items-center gap-1.5 text-xs text-fg3">{cat && <CategoryDot cat={cat} />}{isLate(w) ? <span className="truncate text-crit">{t("Late, {date}", { date: fmt.date(w.due) })}</span> : <span className="truncate">{w.target || cat?.name || t(stateLabel(w))}</span>}</span>
                        </span>
                        <IconButton label={t("Add a phase to {name}", { name: w.title })} icon={PlusIcon} className="absolute right-1 bg-surface opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-sm:hidden" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); add(w, nextStart(w), r.right, r.top) }} />
                      </div>
                      <div className="relative flex-1 overflow-hidden" style={{ height: Math.max(1, ...lane.map((l) => l + 1)) * LANE + 16 }}
                        onClick={(e) => { if (e.target !== e.currentTarget) return; const r = e.currentTarget.getBoundingClientRect(); const start = from + ((e.clientX - r.left) / r.width) * (to - from); add(w, from + Math.floor((start - from) / STEP[scale]) * STEP[scale], e.clientX, e.clientY) }}>
                        {phases.map((p, i) => {
                          if (!within(at(p.start), at(p.end))) return null
                          const { label, icon: P, color } = PHASES[p.kind], here = running(p, now)
                          // Cut to the period, so that its name stays in view.
                          const left = Math.max(0, pct(at(p.start))), right = Math.min(100, pct(at(p.end)))
                          const on = picked && keyOf(picked.w) === keyOf(w) && picked.index === i
                          const says = `${t(label)} · ${when(at(p.start))} – ${when(at(p.end))}${p.note ? `\n${p.note}` : ""}`
                          return (
                            <button key={i} type="button" title={says} aria-label={`${w.title}, ${says}`} onPointerDown={(e) => drag(e, w, i)}
                              onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setPicked({ w, index: i, phase: p, x: Math.min(r.right, innerWidth), y: r.top }) }}
                              style={{ left: `${left}%`, width: `calc(${right - left}% - 2px)`, top: 8 + lane[i] * LANE, "--c": color } as CSSProperties}
                              className={`@container absolute h-9 min-w-1.5 cursor-grab touch-manipulation rounded-control bg-[color-mix(in_srgb,var(--c)_22%,var(--color-surface))] transition-none select-none hover:brightness-110 active:cursor-grabbing before:absolute before:inset-y-0 before:left-0 before:w-2 before:cursor-ew-resize after:absolute after:inset-y-0 after:right-0 after:w-2 after:cursor-ew-resize ${on ? "outline-2 outline-accent" : here && w.open ? "ring-1 ring-(--c) ring-inset" : ""}`}>
                              <span className="flex h-full items-center justify-center gap-1.5 overflow-hidden text-[13px] font-medium @[6rem]:justify-start @[6rem]:px-2.5">
                                <P className="hidden size-4 shrink-0 text-(--c) @[1.25rem]:block" aria-hidden />
                                <span className="hidden truncate @[6rem]:block">{t(label)}</span>
                              </span>
                            </button>
                          )
                        })}
                        {planned && (
                          <button type="button" onClick={(e) => add(w, due + 9 * 3_600_000, e.clientX, e.clientY)} title={t("No phase yet. Click to add one.")} style={{ left: `${pct(due)}%` }}
                            className={`absolute top-2 ml-0.5 flex h-9 items-center gap-1.5 rounded-control border border-dashed bg-surface px-2.5 text-[13px] whitespace-nowrap ${isLate(w) ? "border-crit text-crit" : "border-line2 text-fg2"}`}>
                            {isLate(w) ? <ExclamationTriangleIcon className="size-4" aria-hidden /> : w.state === "doing" || w.state === "running" ? <PlayIcon className="size-4" aria-hidden /> : <ClockIcon className="size-4" aria-hidden />}{t(stateLabel(w))}
                          </button>
                        )}
                        {phases.length > 0 && w.open && within(due) && <span className={`absolute bottom-0 size-2 rotate-45 ${isLate(w) ? "bg-crit" : "bg-fg2"}`} style={{ left: `calc(${pct(due + DAY)}% - 10px)` }} title={t("Due date")} />}
                        {within(ending) && <Ending w={w} left={pct(ending)} />}
                      </div>
                    </li>
                  )
                })}
              </ul>
              {!loading && !rows.length && <div className="relative z-20 bg-surface px-5 py-4"><Empty>{mine.length ? t("Nothing planned in this period.") : t("Nothing matches.")}</Empty></div>}
            </div>
          </div>
        </div>
        <footer className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line px-5 py-2.5 text-xs text-fg2">
          {PHASE_KINDS.map((k) => { const { label, icon: I, color } = PHASES[k]; return <span key={k} className="flex items-center gap-1.5"><I className="size-4" style={{ color }} aria-hidden />{t(label)}</span> })}
          <span className="ml-auto text-fg3 max-lg:hidden">{t("Click a row to add a phase, drag a bar to move it, or its ends to stretch it.")}</span>
        </footer>
      </section>
      {undated.length > 0 && (
        <Panel title={t("Without a date")} badge={<span className="text-[13px] text-fg3">{undated.length}</span>} flush>
          <ul data-flush className="divide-y divide-line">
            {undated.map((w) => { const I = KINDS[w.kind].icon; return (
              <li key={keyOf(w)} className="flex items-center gap-3 px-5 py-1.5">
                <I className="size-4 shrink-0 text-fg3" aria-label={t(KINDS[w.kind].label)} />
                <button type="button" className="min-h-9 min-w-0 flex-1 truncate text-left hover:text-accent" onClick={() => setEdit({ kind: w.kind, row: w.row })}>{w.title}{w.target && <span className="ml-2 text-fg3">{w.target}</span>}</button>
                <Button variant="ghost" onClick={(e) => add(w, nextStart(w), e.clientX, e.clientY)}>{t("Plan")}</Button>
              </li>
            ) })}
          </ul>
        </Panel>
      )}
    </Section>
    {picked && <PhaseCard key={`${keyOf(picked.w)}:${picked.index}:${picked.phase.start}`} picked={picked} now={now} onSave={save} onClose={() => setPicked(undefined)} onOpen={() => { setEdit({ kind: picked.w.kind, row: picked.w.row }); setPicked(undefined) }} />}
  </>
}
