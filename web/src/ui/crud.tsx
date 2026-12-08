import { ArrowUpTrayIcon, CheckIcon, ChevronRightIcon, PencilSquareIcon, PlusIcon, TrashIcon, ViewColumnsIcon, XMarkIcon } from "@heroicons/react/24/outline"
import { type ReactNode, useEffect, useId, useRef, useState } from "react"
import { Button, Check, Dropdown, Empty, ErrorNote, type Icon, IconButton, Input, Panel, Select, Table, Td, TextArea, Variable, ask, SearchInput, tell } from "./components"
import { t, lang } from "./i18n"
import { api, fmt, sortRows, useApi, useStored } from "./lib"
import { Link, navigate, PageHeader, Section } from "./shell"
import { norm, parseCsv } from "./csv"
import { allTags, hasTag, splitTags, TagInput, TagList, tagOptions } from "./tags"

export interface Col {
  key: string
  label: string
  /** `tags`: a comma-separated list, edited as chips and filtered one tag at a time. */
  type?: "text" | "number" | "date" | "bool" | "area" | "select" | "tags"
  options?: string[]
  mono?: boolean
  hint?: string
  /** Shown in the form only. */
  formOnly?: boolean
  /** Shown in the list only. */
  listOnly?: boolean
  required?: boolean
  render?: (row: any) => ReactNode
  /** Heading in the form, above this field and the next ones. */
  section?: string
  /** A select shown as a row of tiles, one icon per option. */
  icons?: Record<string, Icon>
  /** Offers the values already in use while typing, plus these common ones, or ones made from the other records. */
  suggest?: boolean | string[] | ((rows: any[]) => string[])
  /** Picking a value another record has copies these fields of that record into the empty ones, such as a model's maker. */
  fills?: string[]
  /** In the form only while another field holds one of these values. */
  when?: When | When[] | ((row: Record<string, any>) => boolean)
  /** Tab of the record page, for this field and the next ones. */
  tab?: string
  /** Options of a select whose value differs from what it shows, such as a record id. */
  choices?: { value: string; label: string; group?: string }[]
  /** An editor of its own in the form, across the whole width, for a value kept as text. */
  input?: (value: string, set: (v: string) => void) => ReactNode
  /** Shown under the field, from the values being typed: a consequence of the choice. */
  after?: (form: any) => ReactNode
  /** A select changed right in the list, without opening the record. */
  inline?: boolean
}

const toInput = (c: Col, v: any) => (c.type === "date" ? (v ? String(v).slice(0, 10) : "") : v ?? "")
const fromInput = (c: Col, v: any) => {
  if (c.type === "number") return v === "" || v == null ? 0 : Number(v)
  if (c.type === "date") return v ? `${v} 00:00:00.000Z` : ""
  return v
}

function Tiles({ col, value, onChange }: { col: Col; value: string; onChange: (v: string) => void }) {
  return (
    <fieldset className="col-span-full">
      <legend className="mb-1 text-[13px] text-fg2">{t(col.label)}</legend>
      <div className="flex flex-wrap gap-2">
        {col.options?.map((o) => {
          const I = col.icons![o]
          return (
            <label key={o} className={`inline-flex h-9 cursor-pointer items-center gap-2 rounded-full border pl-3 pr-4 text-[13px] whitespace-nowrap transition-colors max-sm:h-11 has-focus-visible:outline-2 has-focus-visible:outline-accent ${value === o ? "border-accent bg-accent-soft text-fg" : "border-line2 text-fg2 hover:border-fg3 hover:text-fg"}`}>
              <input type="radio" className="sr-only" name={col.key} checked={value === o} onChange={() => onChange(o)} />
              <I className={`size-4 shrink-0 ${value === o ? "text-accent" : "text-fg3"}`} aria-hidden />{t(col.choices?.find((c) => c.value === o)?.label ?? o)}
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}

/** Fields grouped under their `section` heading. Fields before the first heading form an untitled group. */
export function groups(cols: Col[]) {
  const out: { title?: string; cols: Col[] }[] = []
  for (const c of cols) {
    if (out.length === 0 || (c.section && c.section !== out[out.length - 1].title)) out.push({ title: c.section, cols: [] })
    out[out.length - 1].cols.push(c)
  }
  return out
}

/**
 * The sections of an add form as its steps: a section of fewer than `min` fields joins the one
 * before it (the first joins the next), so that adding goes through a few full steps.
 */
export function mergeSteps(parts: { title?: string; cols: Col[] }[], min = 3) {
  const out: { title?: string; cols: Col[] }[] = []
  let carry: Col[] = []
  parts.forEach((p, i) => {
    const cols = [...carry, ...p.cols]
    carry = []
    if (!out.length && cols.length < min && i < parts.length - 1) carry = cols
    else if (out.length && p.cols.length < min) out[out.length - 1].cols.push(...cols)
    else out.push({ title: p.title, cols })
  })
  return out
}

/** A flat editor in the page, above what it edits: headings on the left, fields on the right. */
export function Editor({ title, onCancel, onSubmit, error, children, footer, steps, at = 0, onStep }: { title: string; onCancel: () => void; onSubmit: (e: React.FormEvent) => void; error?: string; children: ReactNode; footer?: ReactNode
  /** Adding in steps: one group at a time, with Next until the last, which finishes. */ steps?: string[]; at?: number; onStep?: (i: number) => void }) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "start", behavior: "smooth" })
    ref.current?.querySelector<HTMLElement>("input:not([type=radio]), select, textarea")?.focus({ preventScroll: true })
  }, [])
  return (
    <section ref={ref} aria-label={t(title)} className="mb-6 scroll-mt-4 rounded-panel border border-accent/40 bg-surface" onKeyDown={(e) => e.key === "Escape" && onCancel()}>
      <header className="flex h-12 items-center justify-between gap-3 border-b border-line pl-5 pr-2">
        <h2 className="text-[15px] font-medium">{t(title)}</h2>
        <IconButton label="Close" icon={XMarkIcon} onClick={onCancel} />
      </header>
      {steps && <div className="border-b border-line px-5 py-3"><Stepper steps={steps} at={at} onPick={(i) => onStep?.(i)} /></div>}
      <form onSubmit={onSubmit} noValidate={!!steps}>
        <div className={steps ? "" : "divide-y divide-line"}>{children}</div>
        <footer className="flex flex-wrap items-center gap-3 border-t border-line px-5 py-3">
          {steps && at > 0 && <Button type="button" onClick={() => onStep?.(at - 1)}>{t("Previous")}</Button>}
          <Button variant="primary" type="submit">{steps ? t(at < steps.length - 1 ? "Next" : "Finish adding") : t("Save")}</Button>
          <Button type="button" onClick={onCancel}>{t("Cancel")}</Button>
          {steps && <span className="text-xs text-fg3">{t("Step {n} of {total}", { n: at + 1, total: steps.length })}</span>}
          {footer}
          <div className="ml-auto"><ErrorNote>{error}</ErrorNote></div>
        </footer>
      </form>
    </section>
  )
}

/** Where an add form stands: steps done carry a tick; any step can be picked. */
export function Stepper({ steps, at, onPick, vertical }: { steps: string[]; at: number; onPick: (i: number) => void; vertical?: boolean }) {
  return (
    <ol aria-label={t("Form steps")} className={vertical ? "flex gap-1 overflow-x-auto max-lg:pb-1 lg:flex-col" : "flex items-center gap-2 overflow-x-auto"}>
      {steps.map((s, i) => (
        <li key={i} className="flex shrink-0 items-center gap-2">
          <button type="button" onClick={() => onPick(i)} aria-current={i === at ? "step" : undefined}
            className={`flex items-center gap-2.5 rounded-control pl-1.5 pr-3 text-left max-sm:min-h-11 ${vertical ? "min-h-9 w-full py-1.5 lg:whitespace-normal whitespace-nowrap" : "h-9 whitespace-nowrap"} ${i === at ? "bg-accent-soft text-fg" : "text-fg2 hover:bg-raised hover:text-fg"}`}>
            <span className={`flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-medium ${i < at ? "bg-accent text-accent-ink" : i === at ? "border-2 border-accent text-accent" : "border border-line2 text-fg3"}`}>
              {i < at ? <CheckIcon className="size-3.5" strokeWidth={3} aria-hidden /> : i + 1}
            </span>
            {t(s)}
          </button>
          {!vertical && i < steps.length - 1 && <span className={`h-px w-6 ${i < at ? "bg-accent" : "bg-line2"}`} aria-hidden />}
        </li>
      ))}
    </ol>
  )
}

type When = { key: string; in: string[] }
/** Whether a field shows for this record: every condition of its `when` must hold. */
export const visibleIn = (c: Col, row: Record<string, any>) =>
  !c.when || (typeof c.when === "function" ? c.when(row) : [c.when].flat().every((w) => w.in.includes(row[w.key] ?? "")))

/** The first wrong field in `box`, shown to the user: true when there is one. */
function reportInvalid(box: Element | null | undefined) {
  const bad = box?.querySelector<HTMLInputElement>("input:invalid, select:invalid, textarea:invalid")
  if (bad) setTimeout(() => bad.reportValidity())
  return !!bad
}

/** Puts the cursor in the first field of a step that just opened. */
const focusFirst = (box: Element | null | undefined) => setTimeout(() => box?.querySelector<HTMLElement>("input:not([type=radio]):not([type=hidden]), button[aria-haspopup=listbox], textarea")?.focus({ preventScroll: true }))

/**
 * An `Editor` filled in steps: wrap each step in `data-step={i}` inside `box`, hide it with
 * `hidden(i)`, spread `editor(titles)` on the Editor and call `held()` first on submit.
 */
export function useSteps(count: number, wanted: boolean) {
  const on = wanted && count > 1
  const [at, setAt] = useState(0)
  const step = Math.min(at, count - 1)
  const box = useRef<HTMLDivElement>(null)
  const part = (i: number) => box.current?.querySelector(`[data-step="${i}"]`)
  const go = (i: number) => {
    if (i > step && reportInvalid(part(step))) return
    setAt(i)
    focusFirst(part(i))
  }
  /** True when the submit only moved to the next step, or stopped at a wrong field. */
  const held = () => {
    if (!on) return false
    if (step < count - 1) { go(step + 1); return true }
    const bad = box.current?.querySelector("input:invalid, select:invalid, textarea:invalid")
    if (!bad) return false
    const i = Number(bad.closest<HTMLElement>("[data-step]")?.dataset.step ?? step)
    setAt(i)
    reportInvalid(part(i))
    return true
  }
  return { on, step, box, go, held, hidden: (i: number) => on && i !== step, editor: (titles: string[]) => (on ? { steps: titles, at: step, onStep: go } : {}) }
}

/** One group of an `Editor`. */
export function EditorGroup({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[180px_1fr] gap-6 px-5 py-5 max-md:grid-cols-1 max-md:gap-3">
      <h3 className="text-[13px] font-medium text-fg2">{title && t(title)}</h3>
      <div className="grid grid-cols-2 gap-4 max-sm:grid-cols-1">{children}</div>
    </div>
  )
}

/** Field values, what shows and how a record is saved: shared by the inline editor and the record page. */
function useRecord(all: Col[], row: any | null, collection: string, defaults?: any) {
  const cols = all.filter((c) => !c.listOnly)
  const [form, setForm] = useState<any>(() => Object.fromEntries(cols.map((c) => [c.key, toInput(c, (row ?? defaults)?.[c.key])])))
  const set = (k: string, v: any) => setForm((f: any) => ({ ...f, [k]: v }))
  // Hidden fields are left out of the save, so switching the category back finds them again.
  const visible = cols.filter((c) => visibleIn(c, form))
  const save = () => {
    // A new record also takes the defaults no field shows, such as the device a port belongs to.
    const body = { ...(row ? {} : defaults), ...Object.fromEntries(visible.map((c) => [c.key, fromInput(c, form[c.key])])) }
    return api(row ? `/api/c/${collection}/${row.id}` : `/api/c/${collection}`, { method: row ? "PATCH" : "POST", body })
  }
  return { form, set, visible, save }
}

function Field({ c, form, set, rows }: { c: Col; form: any; set: (k: string, v: any) => void; rows: any[] }) {
  const common = { label: c.label, hint: c.hint, required: c.required }
  const onChange = (e: any) => {
    const v = e.target.value
    set(c.key, v)
    const from = c.fills && v && rows.find((r) => r[c.key] === v)
    if (from) for (const k of c.fills!) if (!form[k] && from[k]) set(k, from[k])
  }
  const extra = typeof c.suggest === "function" ? c.suggest(rows) : Array.isArray(c.suggest) ? c.suggest : []
  const known = c.suggest ? [...new Set([...rows.map((r) => r[c.key]).filter(Boolean), ...extra])] as string[] : []
  const input = () => {
    if (c.input) return <div className="col-span-full"><span className="mb-1 block text-[13px] text-fg2">{t(c.label)}</span>{c.input(form[c.key] ?? "", (v) => set(c.key, v))}{c.hint && <span className="mt-1 block text-xs text-fg3">{t(c.hint)}</span>}</div>
    if (c.icons) return <Tiles col={c} value={form[c.key]} onChange={(v) => set(c.key, v)} />
    if (c.type === "bool") return <Check label={c.label} hint={c.hint} checked={!!form[c.key]} onChange={(e) => set(c.key, e.target.checked)} />
    if (c.type === "tags") return <div className="col-span-full"><TagInput label={c.label} hint={c.hint} value={splitTags(form[c.key])} onChange={(v) => set(c.key, v.join(", "))} known={allTags(rows, c.key)} /></div>
    if (c.type === "area") return <div className="col-span-full"><TextArea {...common} rows={4} value={form[c.key]} onChange={onChange} /></div>
    if (c.type === "select") return <Select {...common} value={form[c.key]} onChange={onChange} options={[c.choices ? { value: "", label: "None" } : "", ...(c.choices ?? c.options ?? [])]} />
    return <Input {...common} list={known.length ? `suggest-${c.key}` : undefined} type={c.type === "number" ? "number" : c.type === "date" ? "date" : "text"} step={c.type === "number" ? "any" : undefined} value={form[c.key]} onChange={onChange} />
  }
  return (
    <>
      {input()}
      {c.after && <div className="col-span-full -mt-2">{c.after(form)}</div>}
      {known.length > 0 && <datalist id={`suggest-${c.key}`}>{known.map((v) => <option key={v} value={v} />)}</datalist>}
    </>
  )
}

/** The next free name of each numbered series, such as pve-03 after pve-01 and pve-02. */
export function nextNames(rows: any[], key = "name") {
  const top = new Map<string, { n: number; width: number }>()
  for (const r of rows) {
    const m = /^(.*?)(\d+)$/.exec(String(r[key] ?? ""))
    if (!m) continue
    const was = top.get(m[1]), n = Number(m[2])
    if (!was || n > was.n) top.set(m[1], { n, width: m[2].length })
  }
  return [...top].map(([prefix, { n, width }]) => prefix + String(n + 1).padStart(width, "0"))
}

export function RecordForm({ cols, row, collection, onDone, title, defaults, rows = [], onSaved }: { cols: Col[]; row: any | null; collection: string; onDone: () => void; title: string; defaults?: any; rows?: any[]; onSaved?: (rec: any) => void }) {
  const { form, set, visible, save } = useRecord(cols, row, collection, defaults)
  const [error, setError] = useState("")
  const parts = row ? groups(visible) : mergeSteps(groups(visible))
  // Adding goes one section at a time; editing shows them all, to change one field fast.
  const steps = useSteps(parts.length, !row)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (steps.held()) return
    // Not `onSaved?.(await save())`: with no onSaved, the argument, and so the save, would be skipped.
    try { const rec = await save(); onSaved?.(rec); onDone() } catch (err) { setError((err as Error).message) }
  }
  return (
    <Editor title={title} onCancel={onDone} onSubmit={submit} error={error} {...steps.editor(parts.map((g, i) => g.title ?? (i ? "More" : "General")))}>
      <div ref={steps.box} className={steps.on ? "" : "divide-y divide-line"}>
        {parts.map((g, i) => <div key={i} data-step={i} hidden={steps.hidden(i)}><EditorGroup title={g.title}>{g.cols.map((c) => <Field key={c.key} c={c} form={form} set={set} rows={rows} />)}</EditorGroup></div>)}
      </div>
    </Editor>
  )
}

export const recordName = (r: any, singular: string) => r?.name ?? r?.title ?? r?.address ?? singular

/** A tab of the record page that is not part of the form, such as linked records. Shown once the record exists. */
export interface RecordTab {
  id: string
  label: string
  count?: number
  render: (form: any, row: any) => ReactNode
}

export interface RecordPageProps {
  /** The list, in plural: the first crumb. */
  title: string
  singular: string
  collection: string
  cols: Col[]
  /** The list's address; the record lives at `${path}/${id}`, a new one at `${path}/new`. */
  path: string
  id: string
  defaults?: any
  /** Beside the form: a summary from the values being typed. */
  aside?: (form: any, row: any | null) => ReactNode
  /** After the tabs of the form. */
  tabs?: RecordTab[]
  /** The collection keeps a history of changes: adds a History tab. */
  history?: boolean
  /** Buttons beside Delete, once the record exists. */
  actions?: (row: any) => ReactNode
}

/** Form fields per tab: a field with `tab` opens a tab, the next ones follow it. */
export function tabsOf(cols: Col[]) {
  const out: { id: string; cols: Col[] }[] = []
  for (const c of cols) {
    const id = c.tab ?? out[out.length - 1]?.id ?? "General"
    if (out[out.length - 1]?.id !== id) out.push({ id, cols: [] })
    out[out.length - 1].cols.push(c)
  }
  return out
}

/** One record on a page of its own, like an item in GLPI: tabs on the left, the open one beside them. */
export function RecordPage(p: RecordPageProps) {
  const isNew = p.id === "new"
  const rec = useApi(isNew ? null : `/api/c/${p.collection}/${p.id}`, { poll: false })
  const list = useApi(`/api/c/${p.collection}?perPage=500`, { poll: false })
  if (!isNew && rec.error) return <><PageHeader title={p.title} crumbs={[{ label: p.title, to: p.path }]} /><ErrorNote>{rec.error}</ErrorNote></>
  if (!isNew && !rec.data) return <Empty>{t("Loading…")}</Empty>
  return <RecordBody key={p.id} {...p} row={isNew ? null : rec.data} rows={list.data?.items ?? []} reload={rec.reload} />
}

function RecordBody({ title, singular, collection, cols, path, defaults, aside, tabs = [], history, actions, row, rows, reload }: RecordPageProps & { row: any | null; rows: any[]; reload: () => void }) {
  const { form, set, visible, save } = useRecord(cols, row, collection, defaults)
  const [error, setError] = useState("")
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(false)
  const [saves, setSaves] = useState(0)
  const formId = useId()
  const name = row ? recordName(row, singular) : t(`New ${singular}`)
  // Tabs come from all fields, so a field hidden by `when` never takes its tab away.
  const formTabs = tabsOf(cols.filter((c) => !c.listOnly))
  const extra: RecordTab[] = row ? [...tabs, ...(history ? [{ id: "History", label: "History", render: () => <History key={saves} collection={collection} id={row.id} cols={cols} /> }] : [])] : []
  const all = [...formTabs.map((x) => ({ id: x.id, label: x.id, count: undefined })), ...extra]
  const [tab, setTab] = useState(() => all.find((x) => x.id === decodeURIComponent(location.hash.slice(1)))?.id ?? all[0].id)
  const pick = (id: string) => { setTab(id); window.history.replaceState(window.history.state, "", `#${encodeURIComponent(id)}`) }
  const open = extra.find((x) => x.id === tab)
  // A new record is filled in steps, one section of the form after the other.
  const parts = mergeSteps(formTabs.flatMap((x) => groups(visible.filter((c) => x.cols.includes(c))).map((g, i) => ({ title: g.title ?? (i ? undefined : x.id), cols: g.cols })))).map((g) => ({ title: g.title ?? "More", cols: g.cols }))
  const wizard = !row && parts.length > 1
  const [at, setAt] = useState(0)
  const stepAt = Math.min(at, parts.length - 1)
  const formEl = useRef<HTMLFormElement>(null)
  const stepBox = (i: number) => formEl.current?.querySelector(`[data-step="${i}"]`)
  const go = (i: number) => {
    if (i > stepAt && reportInvalid(stepBox(stepAt))) return
    setAt(i)
    focusFirst(stepBox(i))
  }
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (wizard && stepAt < parts.length - 1) return go(stepAt + 1)
    // The form has no browser validation: a required field may sit on a tab that is not shown, so open it first.
    const bad = e.currentTarget.querySelector<HTMLInputElement>("input:invalid, select:invalid, textarea:invalid")
    if (bad) {
      const id = bad.closest<HTMLElement>("[data-tab]")?.dataset.tab
      const step = bad.closest<HTMLElement>("[data-step]")?.dataset.step
      if (step) setAt(Number(step))
      else if (id) pick(id)
      setTimeout(() => bad.reportValidity())
      return
    }
    setBusy(true)
    setError("")
    try {
      const saved = await save()
      if (row) { reload(); setSaves(saves + 1); setNote(t("Saved.")) } else navigate(`${path}/${saved.id}`)
    } catch (err) { setError((err as Error).message) }
    setBusy(false)
  }
  const remove = async () => {
    if (!await ask(t("Delete {name}?", { name }), { action: "Delete", danger: true })) return
    try { await api(`/api/c/${collection}/${row.id}`, { method: "DELETE" }); navigate(path) } catch (err) { setError((err as Error).message) }
  }
  const side = aside?.(form, row)
  return (
    <div>
      <PageHeader title={name} crumbs={[{ label: title, to: path }, { label: name }]}
        subtitle={row ? t("Updated {ago}", { ago: fmt.ago(row.updated) }) : undefined}
        actions={row && <>{actions?.(row)}<Button variant="danger" onClick={remove}><TrashIcon className="size-5" aria-hidden />{t("Delete")}</Button></>} />
      <div className="grid items-start gap-4 lg:grid-cols-[180px_minmax(0,1fr)]">
        {wizard ? <nav aria-label={t("{name} tabs", { name })} className="lg:sticky lg:top-4"><Stepper vertical steps={parts.map((g) => g.title)} at={stepAt} onPick={go} /></nav> :
        <nav role="tablist" aria-label={t("{name} tabs", { name })} aria-orientation="vertical" className="flex gap-1 overflow-x-auto max-lg:pb-1 lg:sticky lg:top-4 lg:flex-col">
          {all.map((x) => (
            <button key={x.id} type="button" role="tab" aria-selected={x.id === tab} onClick={() => pick(x.id)}
              className={`flex h-9 shrink-0 items-center justify-between gap-3 rounded-control px-3 text-left whitespace-nowrap max-sm:h-11 ${x.id === tab ? "bg-accent-soft text-accent" : "text-fg2 hover:bg-raised hover:text-fg"}`}>
              {t(x.label)}{x.count ? <span className="text-xs text-fg3">{x.count}</span> : null}
            </button>
          ))}
        </nav>}
        <div role="tabpanel" aria-label={t(tab)} className="min-w-0">
          <form ref={formEl} id={formId} noValidate onSubmit={submit} hidden={!!open} onKeyDown={(e) => e.key === "Escape" && navigate(path)}>
            <div className={`grid items-start gap-4 ${side ? "xl:grid-cols-[minmax(0,1fr)_320px]" : ""}`}>
              <div className="flex flex-col gap-4">
                {wizard ? parts.map((g, i) => (
                  <div key={i} data-step={i} hidden={i !== stepAt}>
                    <Panel title={g.title}><div className="grid grid-cols-2 gap-4 max-sm:grid-cols-1">{g.cols.map((c) => <Field key={c.key} c={c} form={form} set={set} rows={rows} />)}</div></Panel>
                  </div>
                )) : formTabs.map((x) => (
                  <div key={x.id} data-tab={x.id} hidden={x.id !== tab} className="flex flex-col gap-4">
                    {groups(visible.filter((c) => x.cols.includes(c))).map((g, i) => (
                      <Panel key={i} title={g.title ?? x.id}>
                        <div className="grid grid-cols-2 gap-4 max-sm:grid-cols-1">{g.cols.map((c) => <Field key={c.key} c={c} form={form} set={set} rows={rows} />)}</div>
                      </Panel>
                    ))}
                  </div>
                ))}
              </div>
              {side && <aside className="flex flex-col gap-4 xl:sticky xl:top-4">{side}</aside>}
            </div>
          </form>
          {open && <div className="flex flex-col gap-4">{open.render(form, row)}</div>}
        </div>
      </div>
      {/* Stays in reach on a long form, without covering it. The form keeps its values while another tab is open. */}
      {/* -mb-16 takes back the page's bottom padding, so nothing shows under the bar once scrolled to the end. */}
      <footer className="sticky bottom-0 z-10 -mx-1 mt-4 -mb-16 max-sm:mb-0 flex flex-wrap items-center gap-3 border-t border-line bg-bg/95 px-1 py-3 backdrop-blur">
        {wizard && stepAt > 0 && <Button onClick={() => go(stepAt - 1)}>{t("Previous")}</Button>}
        <Button variant="primary" type="submit" form={formId} disabled={busy}>{row ? t("Save") : wizard ? t(stepAt < parts.length - 1 ? "Next" : "Finish adding") : t(`Add ${singular}`)}</Button>
        <Button onClick={() => navigate(path)}>{t(row ? "Back" : "Cancel")}</Button>
        {wizard && <span className="text-xs text-fg3">{t("Step {n} of {total}", { n: stepAt + 1, total: parts.length })}</span>}
        <span role="status" className="text-fg2">{note}</span>
        <div className="ml-auto"><ErrorNote>{error}</ErrorNote></div>
      </footer>
    </div>
  )
}

const shown = (c: Col | undefined, v: any) => {
  if (v === "" || v == null) return t("empty")
  if (c?.type === "date") return fmt.date(v)
  if (c?.type === "bool") return t(v ? "Yes" : "No")
  return c?.choices?.find((o) => o.value === v)?.label ?? String(v)
}

/** Who changed what: every save from the web interface, newest first. */
function History({ collection, id, cols }: { collection: string; id: string; cols: Col[] }) {
  const { data, error } = useApi<any[]>(`/api/c/${collection}/${id}/history`, { poll: false })
  const col = (k: string) => cols.find((c) => c.key === k && !c.listOnly) ?? cols.find((c) => c.key === k)
  return (
    <Panel title={t("History")} flush>
      <ErrorNote>{error}</ErrorNote>
      {data && data.length === 0 ? <div className="px-4 pb-4"><Empty>{t("No change recorded yet. Saves made here are recorded; imports and syncs are not.")}</Empty></div> : (
        <Table head={["When", "Field", "Before", "After"]}>
          {(data ?? []).flatMap((h) => (h.action === "create" ? [{ k: "", from: "", to: "" }] : (h.changes ?? []).map((c: any) => ({ k: c.field, from: c.from, to: c.to }))).map((c: any, i: number) => (
            <tr key={`${h.id}${i}`}>
              <Td className="whitespace-nowrap text-fg2">{i === 0 ? <span title={new Date(h.created.replace(" ", "T")).toLocaleString(lang)}>{fmt.ago(h.created)}</span> : ""}</Td>
              {h.action === "create" ? <Td colSpan={3}>{t("Created")}</Td> : <>
                <Td className="font-medium">{t(col(c.k)?.label ?? c.k)}</Td>
                <Td className="text-fg3 line-through decoration-fg3/50">{shown(col(c.k), c.from)}</Td>
                <Td>{shown(col(c.k), c.to)}</Td>
              </>}
            </tr>
          )))}
        </Table>
      )}
    </Panel>
  )
}

/** Every field that can be a column, once each: the list's own version of a field wins over the form's. Long text cannot. */
export function columnChoices(cols: Col[]) {
  const by = new Map<string, Col>()
  // Deleting first moves the key to where the list's version sits.
  for (const c of cols) if (c.type !== "area" && (!by.has(c.key) || (by.get(c.key)!.formOnly && !c.formOnly))) { by.delete(c.key); by.set(c.key, c) }
  return [...by.values()]
}

const cell = (c: Col, row: any) => c.render ? c.render(row) : c.type === "tags" ? <TagList tags={row[c.key]} /> : c.type === "date" ? fmt.date(row[c.key]) : c.type === "bool" ? t(row[c.key] ? "Yes" : "No")
  : !row[c.key] && row[c.key] !== 0 ? "—" : c.choices ? c.choices.find((o) => o.value === row[c.key])?.label ?? "—" : c.type === "select" ? t(row[c.key]) : row[c.key]

/** The button that unfolds a row onto its details. */
export function Unfold({ open, name, onClick }: { open: boolean; name: string; onClick: () => void }) {
  return (
    <button type="button" aria-expanded={open} aria-label={t("Details of {name}", { name })} onClick={onClick} className="grid size-7 shrink-0 place-items-center rounded-control text-fg3 hover:bg-raised hover:text-fg max-sm:size-9">
      <ChevronRightIcon className={`size-4 ${open ? "rotate-90" : ""}`} aria-hidden />
    </button>
  )
}

/** A heading row of a grouped table, that folds the rows under it. */
export function GroupRow({ label, n, span, folded, onFold, extra }: { label: string; n: number; span: number; folded: boolean; onFold: () => void; extra?: ReactNode }) {
  return (
    <tr className="bg-bg">
      <Td colSpan={span}>
        <button type="button" aria-expanded={!folded} onClick={onFold} className="flex min-h-9 w-full items-center gap-2 text-left text-[13px] font-medium text-fg2 hover:text-fg">
          <ChevronRightIcon className={`size-4 shrink-0 text-fg3 ${folded ? "" : "rotate-90"}`} aria-hidden />{label}<span className="font-normal text-fg3">· {n}</span>{extra}
        </button>
      </Td>
    </tr>
  )
}

/** What unfolding a row shows: every field of the record that holds a value, except those already in columns. */
export function RowDetails({ cols, row, skip = [], children }: { cols: Col[]; row: any; skip?: string[]; children?: ReactNode }) {
  const keys = new Set(skip)
  const fields = cols.filter((c) => {
    // PocketBase stores an unset number as 0: it reads as empty here.
    const keep = !c.listOnly && !c.input && !keys.has(c.key) && !!String(row[c.key] ?? "").trim() && row[c.key] !== 0 && visibleIn(c, row)
    keys.add(c.key)
    return keep
  })
  return (
    <div className="flex flex-col gap-3 py-2">
      {fields.length ? (
        <dl className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-x-6 gap-y-3 text-[13px]">
          {fields.map((c) => (
            <div key={c.key} className={c.type === "area" ? "col-span-full" : "min-w-0"}>
              <dt className="text-fg3">{t(c.label)}</dt>
              <dd className={`mt-0.5 text-fg ${c.mono ? "font-mono" : ""} ${c.type === "area" ? "whitespace-pre-wrap" : "truncate"}`}>{cell(c, row)}</dd>
            </div>
          ))}
        </dl>
      ) : <p className="text-[13px] text-fg3">{t("Nothing more is recorded.")}</p>}
      {children}
    </div>
  )
}

/** A select field changed from the list: shows the cell as it reads, opens the choices on a click. */
export function InlineSelect({ col, row, collection, onDone }: { col: Col; row: any; collection: string; onDone: () => void }) {
  const options = col.choices ?? (col.options ?? []).map((o) => ({ value: o, label: o }))
  const save = (v: string) => api(`/api/c/${collection}/${row.id}`, { method: "PATCH", body: { [col.key]: v } }).then(onDone, (e) => tell((e as Error).message))
  return (
    <Dropdown label={t("{field} of {name}", { field: t(col.label), name: recordName(row, "") })} value={row[col.key] ?? ""} options={options} onChange={save}
      lead={cell(col, row)} textClass="hidden" className="-ml-1 flex h-7 max-w-full items-center gap-1 rounded-control px-1 text-left hover:bg-raised max-sm:h-9" />
  )
}

/** A click on a row opens it, unless it lands on something of its own: a link, a button, a field or an open list. */
export const ownClick = (e: React.MouseEvent) => !!(e.target as HTMLElement).closest("a, button, input, label, [role=listbox], [popover]")

/** List, add, edit and delete records of one collection. With `path`, a record opens on a page of its own rather than in the list. */
export function CrudPage({ title, heading = title, variables, singular, collection, cols, sort = "name", crumbs, extra, onChanged, defaults, path, facet, importable, actions }: { title: string; heading?: string; variables?: ReactNode; singular: string; collection: string; cols: Col[]; sort?: string; crumbs?: { label: string; to?: string }[]; extra?: ReactNode; onChanged?: () => void; defaults?: any; path?: string; facet?: string; importable?: boolean; actions?: ReactNode }) {
  const { data, reload, error } = useApi(`/api/c/${collection}?sort=${sort}&perPage=500`, { poll: false })
  const [edit, setEdit] = useState<any | null | undefined>()
  const [order, setOrder] = useStored(`nyx.sort.${collection}`, { key: "", desc: false })
  const [picks, setPicks] = useStored<Record<string, boolean>>(`nyx.cols.${collection}`, {})
  const [query, setQuery] = useState("")
  const [picked, setPicked] = useState<Record<string, string>>({})
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set())
  const [importing, setImporting] = useState(false)
  const choices = columnChoices(cols)
  // The first column names the record and always stays.
  const lead = choices.find((c) => !c.formOnly) ?? choices[0]
  const shown = [lead, ...choices.filter((c) => c !== lead && (picks[c.key] ?? !c.formOnly))]
  const filters = choices.filter((c) => c.type === "select" && !c.formOnly && c.key !== facet)
  const tagCol = cols.find((c) => c.type === "tags")
  const all: any[] = data?.items ?? []
  const needle = query.trim().toLowerCase()
  const matching = all.filter((r) => [...filters.map((c) => c.key), ...(facet ? [facet] : [])].every((k) => !picked[k] || r[k] === picked[k]) && (!tagCol || hasTag(r, picked.$tag, tagCol.key)) && (!needle || cols.some((c) => String(r[c.key] ?? "").toLowerCase().includes(needle))))
  const rows = order.key ? sortRows(matching, (r) => r[order.key], order.desc) : matching
  const chosen = rows.filter((r) => selected.has(r.id))
  const sortBy = (key: string) => setOrder({ key, desc: order.key === key && !order.desc })
  const done = () => { setEdit(undefined); setSelected(new Set()); reload(); onChanged?.() }
  const open = (row: any | null) => (path ? navigate(`${path}/${row ? row.id : "new"}`) : setEdit(row))
  const flip = (set: typeof setSelected) => (id: string) => set((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  const toggle = flip(setSelected), unfold = flip(setUnfolded)
  const remove = async (row: any) => {
    if (!await ask(t("Delete {name}?", { name: recordName(row, t("this record")) }), { action: "Delete", danger: true })) return
    await api(`/api/c/${collection}/${row.id}`, { method: "DELETE" })
    done()
  }
  const sortCol = shown.findIndex((c) => c.key === order.key)
  return (
    <>
      <PageHeader title={heading} variables={variables} crumbs={crumbs} actions={<>
        {actions}
        {importable && <Button onClick={() => setImporting(!importing)} aria-expanded={importing}><ArrowUpTrayIcon className="size-5" aria-hidden />{t("Import CSV")}</Button>}
        <Button variant="primary" disabled={edit === null} onClick={() => open(null)}><PlusIcon className="size-5" aria-hidden />{t(`Add ${singular}`)}</Button>
      </>} />
      {importing && <CsvImport cols={cols} collection={collection} defaults={defaults} existing={all} onClose={() => setImporting(false)} onDone={done} />}
      {edit !== undefined && <RecordForm key={edit?.id ?? "new"} cols={cols} row={edit} collection={collection} onDone={done} title={edit ? t("Edit {name}", { name: recordName(edit, singular) }) : t(`Add ${singular}`)} defaults={defaults} rows={all} />}
      <Section>
        {facet && all.length > 0 && <Facets col={cols.find((c) => c.key === facet && c.icons) ?? cols.find((c) => c.key === facet)!} rows={all} value={picked[facet] ?? ""} onChange={(v) => setPicked({ ...picked, [facet]: v })} />}
        {extra}
        {all.length > 0 && (
          <div className="flex flex-wrap items-center gap-3">
            <SearchInput value={query} onChange={(e) => setQuery(e.target.value)} />
            {filters.map((c) => <Variable key={c.key} label={c.label} value={picked[c.key] ?? ""} onChange={(v) => setPicked({ ...picked, [c.key]: v })} options={[{ value: "", label: "All" }, ...[...new Set(all.map((r) => r[c.key]).filter(Boolean))].map((v) => ({ value: v, label: c.choices?.find((o) => o.value === v)?.label ?? v }))]} />)}
            {tagCol && allTags(all, tagCol.key).length > 0 && <Variable label="Tag" value={picked.$tag ?? ""} onChange={(v) => setPicked({ ...picked, $tag: v })} options={tagOptions(allTags(all, tagCol.key))} />}
            {/* The table turns into a list on phones, without its headers. */}
            <div className="sm:hidden"><Variable label="Sort by" value={order.key} onChange={sortBy} options={[{ value: "", label: "Default" }, ...shown.map((c) => ({ value: c.key, label: c.label }))]} /></div>
            <details className="relative ml-auto max-sm:ml-0">
              <summary className="flex h-9 cursor-pointer list-none items-center gap-2 rounded-control border border-line2 px-4 text-fg2 hover:text-fg max-sm:h-11"><ViewColumnsIcon className="size-5" aria-hidden />{t("Columns")}</summary>
              <fieldset className="absolute right-0 z-20 mt-1 flex max-h-96 w-64 flex-col overflow-y-auto rounded-panel border border-line2 bg-surface p-3 shadow-lg max-sm:left-0">
                <legend className="sr-only">{t("Columns shown")}</legend>
                {choices.map((c) => <Check key={c.key} label={c.label} checked={shown.includes(c)} disabled={c === lead} onChange={(e) => setPicks({ ...picks, [c.key]: e.target.checked })} />)}
              </fieldset>
            </details>
          </div>
        )}
        {chosen.length > 0 && <Bulk cols={cols} rows={chosen} all={all} collection={collection} onDone={done} onClear={() => setSelected(new Set())} />}
        <Panel title={rows.length === all.length ? `${all.length} · ${t(title)}` : t("{n} of {total}", { n: rows.length, total: all.length }) + ` · ${t(title)}`} flush>
          <ErrorNote>{error}</ErrorNote>
          {all.length === 0 && data ? <div className="px-4 pb-4"><Empty>{t("Nothing here yet.")}</Empty></div> : rows.length === 0 && data ? <div className="px-4 pb-4"><Empty>{t("Nothing matches.")}</Empty></div> : (
            <Table head={[<input key="all" type="checkbox" aria-label={t("Select all shown")} className="size-4 accent-accent" checked={chosen.length > 0 && chosen.length === rows.length} ref={(el) => { if (el) el.indeterminate = chosen.length > 0 && chosen.length < rows.length }} onChange={(e) => setSelected(new Set(e.target.checked ? rows.map((r) => r.id) : []))} />, ...shown.map((c) => t(c.label)), ""]}
              sort={sortCol >= 0 ? { col: sortCol + 1, desc: order.desc } : undefined} onSort={(i) => i > 0 && i <= shown.length && sortBy(shown[i - 1].key)}>
              {rows.flatMap((row: any) => [
                <tr key={row.id} className={`${path ? "cursor-pointer hover:bg-raised" : ""} ${selected.has(row.id) ? "bg-accent-soft/40" : ""}`} onClick={path ? (e) => { if (!ownClick(e)) open(row) } : undefined}>
                  <Td className="w-16 whitespace-nowrap"><span className="flex items-center gap-1">
                    <input type="checkbox" aria-label={t("Select {name}", { name: recordName(row, singular) })} className="size-4 accent-accent" checked={selected.has(row.id)} onChange={() => toggle(row.id)} />
                    <Unfold open={unfolded.has(row.id)} name={recordName(row, singular)} onClick={() => unfold(row.id)} />
                  </span></Td>
                  {shown.map((c, i) => (
                    <Td key={c.key} mono={c.mono} className={i === 0 ? "font-medium" : "text-fg2"}>
                      {i === 0 && path ? <Link to={`${path}/${row.id}`} className="hover:text-accent">{cell(c, row)}</Link> : c.inline ? <InlineSelect col={c} row={row} collection={collection} onDone={done} /> : cell(c, row)}
                    </Td>
                  ))}
                  <Td className="w-24 whitespace-nowrap text-right">
                    <IconButton label="Edit" icon={PencilSquareIcon} onClick={() => open(row)} />
                    <IconButton label="Delete" icon={TrashIcon} onClick={() => remove(row)} />
                  </Td>
                </tr>,
                unfolded.has(row.id) && <tr key={`${row.id}:more`}><Td colSpan={shown.length + 2} className="bg-bg/60 pl-14"><RowDetails cols={cols} row={row} skip={shown.map((c) => c.key)} /></Td></tr>,
              ])}
            </Table>
          )}
        </Panel>
      </Section>
    </>
  )
}

/** Fields a CSV column can fill: everything typed in the form, once each. */
export const importFields = (cols: Col[]) => columnChoices(cols.filter((c) => !c.listOnly && !c.input))

/** The field each CSV heading fills, by key or label in English or translated; "" leaves the column out. */
export function guessMapping(head: string[], cols: Col[]) {
  const fields = importFields(cols)
  return head.map((h) => fields.find((c) => [c.key, c.label, t(c.label)].some((n) => norm(n) === norm(h)))?.key ?? "")
}

/** A CSV cell as the field keeps it: dates as PocketBase writes them, numbers with a dot, choices by value. */
export function cellValue(c: Col, raw: string): unknown {
  const v = raw.trim()
  if (c.type === "number") return v === "" ? 0 : Number(v.replace(/\s/g, "").replace(",", ".")) || 0
  if (c.type === "bool") return /^(1|y|yes|o|oui|true|vrai|x)$/i.test(v)
  if (c.type === "date") {
    const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(v), fr = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})/.exec(v)
    const d = iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : fr ? `${fr[3]}-${fr[2].padStart(2, "0")}-${fr[1].padStart(2, "0")}` : ""
    return d ? `${d} 00:00:00.000Z` : ""
  }
  if (c.type === "select") {
    const opts = c.choices ?? (c.options ?? []).map((o) => ({ value: o, label: o }))
    return opts.find((o) => [o.value, o.label, t(o.label)].some((n) => norm(n) === norm(v)))?.value ?? (c.choices ? "" : v)
  }
  if (c.type === "tags") return v.split(/[,;|]/).map((x) => x.trim()).filter(Boolean).join(",")
  return v
}

/** Rows of a CSV, as record bodies: one per line after the headings, without empty cells. */
export function csvRecords(rows: string[][], mapping: string[], cols: Col[]) {
  const fields = importFields(cols)
  return rows.map((r) => Object.fromEntries(mapping.flatMap((key, i) => {
    const c = fields.find((f) => f.key === key)
    return c && r[i]?.trim() ? [[key, cellValue(c, r[i])]] : []
  })))
}

/** A spreadsheet into the collection: pick a file, check which column fills which field, import. */
function CsvImport({ cols, collection, defaults, existing, onClose, onDone }: { cols: Col[]; collection: string; defaults?: any; existing: any[]; onClose: () => void; onDone: () => void }) {
  const [rows, setRows] = useState<string[][]>([])
  const [mapping, setMapping] = useState<string[]>([])
  const [update, setUpdate] = useState(true)
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(false)
  const fields = importFields(cols)
  const key = fields.find((c) => c.required)?.key ?? fields[0]?.key
  const load = async (file?: File) => {
    if (!file) return
    const parsed = parseCsv(await file.text())
    setRows(parsed)
    setMapping(guessMapping(parsed[0] ?? [], cols))
    setNote(parsed.length > 1 ? "" : t("This file holds no rows under its headings."))
  }
  const records = csvRecords(rows.slice(1), mapping, cols)
  const missing = fields.filter((c) => c.required && !mapping.includes(c.key))
  const run = async () => {
    setBusy(true)
    let added = 0, changed = 0
    const failed: string[] = []
    for (const [i, body] of records.entries()) {
      const same = update && key && existing.find((r) => body[key] && norm(String(r[key] ?? "")) === norm(String(body[key])))
      try {
        if (same) { await api(`/api/c/${collection}/${same.id}`, { method: "PATCH", body }); changed++ }
        else { await api(`/api/c/${collection}`, { body: { ...defaults, ...body } }); added++ }
      } catch (e) { failed.push(t("Line {n}: {error}", { n: i + 2, error: (e as Error).message })) }
    }
    setBusy(false)
    setNote([t("{n} added, {m} updated.", { n: added, m: changed }), ...failed.slice(0, 5)].join(" "))
    if (!failed.length) onDone()
  }
  return (
    <Panel title={t("Import CSV")} actions={[{ label: "Close", onClick: onClose }]}>
      <div className="flex flex-col gap-4">
        <p className="text-fg2">{t("A CSV from a spreadsheet, NetBox, phpIPAM or GLPI: the first line names the columns. Columns are matched to fields by name; change any match below before importing.")}</p>
        <input type="file" accept=".csv,text/csv,text/plain" aria-label={t("CSV file")} onChange={(e) => load(e.target.files?.[0])} className="text-fg2 file:mr-3 file:h-9 file:rounded-control file:border file:border-line2 file:bg-raised file:px-4 file:text-fg" />
        {rows.length > 1 && <>
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead><tr>{rows[0].map((h, i) => (
                <th key={i} className="min-w-40 p-1 text-left align-bottom font-normal">
                  <span className="block truncate text-fg3">{h}</span>
                  <div className="mt-1"><Dropdown label={t("Field for {column}", { column: h })} value={mapping[i]} onChange={(v) => setMapping(mapping.map((m, j) => (j === i ? v : m)))}
                    options={[{ value: "", label: "Leave out" }, ...fields.map((c) => ({ value: c.key, label: c.label }))]}
                    className="flex h-8 w-full items-center gap-2 rounded-control border border-line2 bg-raised pl-2 pr-1 text-left text-fg hover:border-fg3" /></div>
                </th>
              ))}</tr></thead>
              <tbody>{rows.slice(1, 6).map((r, i) => <tr key={i} className="border-t border-line">{rows[0].map((_, j) => <td key={j} className={`max-w-48 truncate p-1 ${mapping[j] ? "" : "text-fg3"}`}>{r[j]}</td>)}</tr>)}</tbody>
            </table>
          </div>
          <p className="text-[13px] text-fg3">{t("{n} rows, the first 5 shown.", { n: rows.length - 1 })}</p>
          {key && <Check label={t("Update the records whose {field} is already there, rather than adding them twice", { field: t(fields.find((c) => c.key === key)!.label) })} checked={update} onChange={(e) => setUpdate(e.target.checked)} />}
          {missing.length > 0 && <ErrorNote>{t("Pick a column for {fields}: it is required.", { fields: missing.map((c) => t(c.label)).join(", ") })}</ErrorNote>}
          <div><Button variant="primary" disabled={busy || missing.length > 0} onClick={run}>{t(busy ? "Importing…" : "Import {n} rows", { n: records.length })}</Button></div>
        </>}
        <p role="status" className="text-fg2">{note}</p>
      </div>
    </Panel>
  )
}

/** Fields a value can be set on for many records at once: short ones that are not unique to a record. */
export const bulkFields = (cols: Col[]) => columnChoices(cols.filter((c) => !c.listOnly && !c.required && !c.mono && c.type !== "bool" && c.type !== "number"))

/** One field set to one value on every selected record, or all of them deleted. */
function Bulk({ cols, rows, all, collection, onDone, onClear }: { cols: Col[]; rows: any[]; all: any[]; collection: string; onDone: () => void; onClear: () => void }) {
  const fields = bulkFields(cols)
  const [key, setKey] = useState(fields[0]?.key ?? "")
  const [value, setValue] = useState("")
  const [error, setError] = useState("")
  const c = fields.find((f) => f.key === key)
  const each = async (f: (r: any) => Promise<unknown>) => {
    setError("")
    const failed = (await Promise.allSettled(rows.map(f))).filter((r) => r.status === "rejected").length
    if (failed) setError(t("{n} of {total} failed.", { n: failed, total: rows.length }))
    else onDone()
  }
  const apply = (e: React.FormEvent) => { e.preventDefault(); if (c) each((r) => api(`/api/c/${collection}/${r.id}`, { method: "PATCH", body: { [c.key]: fromInput(c, value) } })) }
  const removeAll = async () => (await ask(t("Delete {n} records?", { n: rows.length }), { action: "Delete", danger: true })) && each((r) => api(`/api/c/${collection}/${r.id}`, { method: "DELETE" }))
  const known = [...new Set(all.map((r) => r[key]).filter(Boolean))] as string[]
  return (
    <form onSubmit={apply} aria-label={t("Change the selected records")} className="flex flex-wrap items-end gap-3 rounded-panel border border-accent/40 bg-surface p-3">
      <span className="flex h-9 items-center font-medium max-sm:h-11">{t("{n} selected", { n: rows.length })}</span>
      {c && <>
        <Variable label="Set" value={key} onChange={(k) => { setKey(k); setValue("") }} options={fields.map((f) => ({ value: f.key, label: f.label }))} />
        <div className="w-56 max-sm:w-full">
          {c.type === "select" ? <Select label="To" value={value} onChange={(e) => setValue(e.target.value)} options={[c.choices ? { value: "", label: "None" } : "", ...(c.choices ?? c.options ?? [])]} />
            : <><Input label="To" list={`bulk-${key}`} type={c.type === "date" ? "date" : "text"} value={value} onChange={(e) => setValue(e.target.value)} /><datalist id={`bulk-${key}`}>{known.map((v) => <option key={v} value={v} />)}</datalist></>}
        </div>
        <Button variant="primary" type="submit">{t("Apply")}</Button>
      </>}
      <Button variant="danger" onClick={removeAll}><TrashIcon className="size-5" aria-hidden />{t("Delete")}</Button>
      <Button variant="ghost" onClick={onClear}>{t("Clear selection")}</Button>
      <ErrorNote>{error}</ErrorNote>
    </form>
  )
}

/** One tile per value with its count, as a filter: the shape of the inventory at a glance. */
export function Facets({ col, rows, value, onChange }: { col: Col; rows: any[]; value: string; onChange: (v: string) => void }) {
  const count = (v: string) => rows.filter((r) => r[col.key] === v).length
  const values = (col.options ?? [...new Set(rows.map((r) => r[col.key]).filter(Boolean))]).filter((v) => count(v) > 0)
  const tile = (v: string, label: string, n: number, I?: Icon) => (
    <button key={v || "all"} type="button" aria-pressed={value === v} onClick={() => onChange(value === v && v ? "" : v)}
      className={`flex h-16 min-w-32 shrink-0 items-center gap-3 rounded-panel border px-4 text-left ${value === v ? "border-accent bg-accent-soft text-accent" : "border-line bg-surface text-fg2 hover:border-line2 hover:text-fg"}`}>
      {I && <I className="size-6 shrink-0" aria-hidden />}
      <span className="flex flex-col"><span className="text-[20px] leading-6 font-medium text-fg">{n}</span><span className="text-xs whitespace-nowrap">{t(label)}</span></span>
    </button>
  )
  return (
    <nav aria-label={t("Filter by {what}", { what: t(col.label).toLowerCase() })} className="flex flex-wrap gap-2 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:pb-1">
      {tile("", "All", rows.length)}
      {values.map((v) => tile(v, v, count(v), col.icons?.[v]))}
    </nav>
  )
}
