import { ArrowPathIcon, CalendarDaysIcon, CheckCircleIcon, ChevronLeftIcon, ChevronRightIcon, ExclamationTriangleIcon, PencilSquareIcon, PlusIcon, RocketLaunchIcon, ScaleIcon, Squares2X2Icon, SwatchIcon, TrashIcon, WrenchScrewdriverIcon, XMarkIcon } from "../ui/icons"
import { useState } from "react"
import { Button, Empty, ErrorNote, type Icon, Dropdown, IconButton, Input, Panel, Pill, Progress, SearchInput, Select, Stat, Status, Table, Tabs, Td, TextArea, Variable, ask } from "../ui/components"
import { type Col, Editor, EditorGroup, GroupRow, ownClick, RecordForm, RowDetails, Unfold, useSteps } from "../ui/crud"
import { lang, t } from "../ui/i18n"
import { api, fmt, isOverdue, type Level, sortRows, useApi, useStored } from "../ui/lib"
import { Link, navigate, PageHeader, Section } from "../ui/shell"
import { splitTags, TagInput, TagList, tagOptions } from "../ui/tags"
import { type Item, joinChecklist, splitChecklist } from "./progress"
import { Impact } from "./records"
import { Markdown } from "../ui/markdown"
import { CategoryBadge, categoryChoices, CategoryDot, CategoryManager, useCategories, type WorkCategory } from "./work-categories"

export interface WorkState { id: string; label: string; level: Level }
export type Kind = "task" | "intervention" | "deployment" | "decision"

const TASK_STATES: WorkState[] = [{ id: "todo", label: "To do", level: "off" }, { id: "doing", label: "In progress", level: "info" }, { id: "done", label: "Done", level: "ok" }, { id: "cancelled", label: "Cancelled", level: "warn" }]
const DEPLOY_STATES: WorkState[] = [{ id: "planned", label: "Planned", level: "off" }, { id: "running", label: "Running", level: "info" }, { id: "ok", label: "Succeeded", level: "ok" }, { id: "failed", label: "Failed", level: "crit" }]
const DECISION_STATES: WorkState[] = [{ id: "proposed", label: "Proposed", level: "info" }, { id: "accepted", label: "Accepted", level: "ok" }, { id: "rejected", label: "Rejected", level: "crit" }, { id: "superseded", label: "Superseded", level: "off" }]

/** The kinds of work: their page, where each is kept, its states, and which of them close it. */
export const KINDS: Record<Kind, { label: string; add: string; quick: string; icon: Icon; api: string; path: string; states: WorkState[]; closed: string[] }> = {
  task: { label: "Tasks", add: "Add task", quick: "Add a task and press Enter…", icon: CheckCircleIcon, api: "/api/tasks", path: "/tasks", states: TASK_STATES, closed: ["done", "cancelled"] },
  intervention: { label: "Interventions", add: "Add intervention", quick: "Add an intervention and press Enter…", icon: WrenchScrewdriverIcon, api: "/api/c/interventions", path: "/interventions", states: TASK_STATES, closed: ["done", "cancelled"] },
  deployment: { label: "Deployments", add: "Add deployment", quick: "Add a deployment and press Enter…", icon: RocketLaunchIcon, api: "/api/c/deployments", path: "/deployments", states: DEPLOY_STATES, closed: ["ok", "failed"] },
  decision: { label: "Decisions", add: "Add decision", quick: "Add a decision to take and press Enter…", icon: ScaleIcon, api: "/api/c/decisions", path: "/decisions", states: DECISION_STATES, closed: ["accepted", "rejected", "superseded"] },
}

export interface WorkItem {
  id: string
  kind: Kind
  title: string
  state: string
  tags: string[]
  /** The id of its category, empty for none. */
  category: string
  due?: string
  /** Still to be done: only then a past due date is late. */
  open: boolean
  /** The device or service it is about. */
  target?: string
  /** Where it comes from, when not from Nyx. */
  from?: string
  checklist?: { done: number; total: number }
  row: any
}

export const fromTask = (x: any): WorkItem => {
  const list = splitChecklist(x.description).items
  return {
    id: x.id, kind: "task", title: x.title, state: x.status || (x.done ? "done" : "todo"), tags: splitTags(x.tags), category: x.category ?? "", due: x.due,
    open: !x.done, from: x.uid ? "Nextcloud" : "",
    checklist: { done: list.filter((i) => i.done).length, total: list.length }, row: x,
  }
}
const checklistOf = (md?: string) => { const list = splitChecklist(md).items; return { done: list.filter((i) => i.done).length, total: list.length } }

export const fromIntervention = (x: any): WorkItem => ({
  id: x.id, kind: "intervention", title: x.title, state: x.status || "todo", tags: splitTags(x.tags), category: x.category ?? "", due: x.scheduled_at,
  open: !KINDS.intervention.closed.includes(x.status), target: x.asset, from: x.every > 0 ? `${x.type || "Intervention"} · ${t("every {n} {unit}", { n: x.every, unit: t(x.every_unit || "months") })}` : x.type,
  checklist: checklistOf(x.checklist), row: x,
})
export const fromDeployment = (x: any): WorkItem => ({
  id: x.id, kind: "deployment", title: x.name, state: x.status || "planned", tags: splitTags(x.tags), category: x.category ?? "", due: x.scheduled_at,
  open: !KINDS.deployment.closed.includes(x.status), target: x.target, from: x.version, row: x,
})

export const fromDecision = (x: any): WorkItem => ({
  id: x.id, kind: "decision", title: x.title, state: x.status || "proposed", tags: splitTags(x.tags), category: x.category ?? "", due: x.scheduled_at,
  open: !KINDS.decision.closed.includes(x.status), target: x.scope, row: x,
})

/** Steps to tick, kept as a Markdown checklist in a text field. */
export function ChecklistItems({ items, setItems }: { items: Item[]; setItems: (items: Item[]) => void }) {
  const setItem = (i: number, patch: Partial<Item>) => setItems(items.map((x, j) => (j === i ? { ...x, ...patch } : x)))
  const done = items.filter((i) => i.done && i.text.trim()).length, total = items.filter((i) => i.text.trim()).length
  return (
    <div className="flex flex-col gap-2">
      {total > 0 && <div className="flex items-center gap-3 text-[13px] text-fg2"><div className="flex-1"><Progress thin pct={Math.round((done / total) * 100)} label={t("Checklist")} /></div>{done}/{total}</div>}
      {items.map((it, i) => (
        <div key={i} className="flex items-center gap-2">
          <input type="checkbox" aria-label={t("Done")} checked={it.done} onChange={(e) => setItem(i, { done: e.target.checked })} className="size-5 shrink-0 accent-[var(--color-accent)]" />
          <input aria-label={t("Step {n}", { n: i + 1 })} value={it.text} onChange={(e) => setItem(i, { text: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); setItems([...items.slice(0, i + 1), { text: "", done: false }, ...items.slice(i + 1)]) } }}
            className={`field h-9 max-sm:h-11 flex-1 rounded-control border border-line2 bg-raised px-3 ${it.done ? "text-fg3 line-through" : "text-fg"}`} />
          <IconButton label="Remove" icon={XMarkIcon} onClick={() => setItems(items.filter((_, j) => j !== i))} />
        </div>
      ))}
      <div><Button onClick={() => setItems([...items, { text: "", done: false }])}><PlusIcon className="size-5" aria-hidden />{t("Add a step")}</Button></div>
    </div>
  )
}

/** The checklist editor over a Markdown value, for the generic record form. Keeps empty steps while typing. */
function ChecklistField({ value, set }: { value: string; set: (v: string) => void }) {
  const [items, setItems] = useState<Item[]>(() => splitChecklist(value).items)
  return <ChecklistItems items={items} setItems={(next) => { setItems(next); set(joinChecklist("", next)) }} />
}

const INTERVENTION_TYPES = ["Maintenance", "Repair", "Upgrade", "Installation", "Check"]
const EVERY_UNITS = [{ value: "days", label: "days" }, { value: "weeks", label: "weeks" }, { value: "months", label: "months" }, { value: "years", label: "years" }]
const interventionCols = (assets: string[]): Col[] => [
  { key: "title", label: "Title", required: true, hint: "Such as Replace disk 2, or Clean the dust filters." },
  { key: "type", label: "Type", type: "select", options: INTERVENTION_TYPES },
  { key: "asset", label: "Device", type: "select", choices: assets.map((a) => ({ value: a, label: a })), hint: "A device or virtual asset of the inventory.", after: (form) => <Impact name={form.asset} /> },
  { key: "status", label: "State", type: "select", choices: TASK_STATES.map((s) => ({ value: s.id, label: s.label })) },
  { key: "scheduled_at", label: "Planned for", type: "date" },
  { key: "done_at", label: "Done on", type: "date", when: { key: "status", in: ["done"] } },
  { key: "owner", label: "Who", suggest: true },
  { key: "tags", label: "Tags", type: "tags" },
  { key: "every", label: "Repeat every", type: "number", section: "Repeat", hint: "Once done, the next one is planned that long after. 0 does not repeat. Such as every 3 years for a UPS battery." },
  { key: "every_unit", label: "Unit", type: "select", choices: EVERY_UNITS },
  { key: "checklist", label: "Checklist", section: "Checklist", input: (v, set) => <ChecklistField value={v} set={set} />, hint: "Copied unticked into the next one when it repeats." },
  { key: "notes", label: "Report", type: "area", section: "Report", hint: "What was found and done, the parts used, the time spent." },
]
const DEPLOYMENT_COLS: Col[] = [
  { key: "name", label: "Name", required: true },
  { key: "target", label: "Target", suggest: true, hint: "The machine or service it goes to." },
  { key: "version", label: "Version", mono: true },
  { key: "status", label: "State", type: "select", choices: DEPLOY_STATES.map((s) => ({ value: s.id, label: s.label })) },
  { key: "scheduled_at", label: "Due date", type: "date" },
  { key: "done_at", label: "Done", type: "date" },
  { key: "owner", label: "Who", suggest: true },
  { key: "tags", label: "Tags", type: "tags" },
  { key: "notes", label: "Notes", type: "area" },
]

const DECISION_COLS: Col[] = [
  { key: "title", label: "Title", required: true, hint: "The question, such as Which file system for the NAS?" },
  { key: "scope", label: "About", suggest: true, hint: "A device, a service or a part of the network." },
  { key: "status", label: "State", type: "select", choices: DECISION_STATES.map((s) => ({ value: s.id, label: s.label })) },
  { key: "scheduled_at", label: "Decide by", type: "date" },
  { key: "done_at", label: "Decided on", type: "date", when: { key: "status", in: ["accepted", "rejected", "superseded"] } },
  { key: "owner", label: "Who", suggest: true },
  { key: "tags", label: "Tags", type: "tags" },
  { key: "context", label: "Context", type: "area", section: "Record", hint: "Why a choice is needed, and what it must meet." },
  { key: "options", label: "Options considered", type: "area", hint: "One per line, with what speaks for and against each." },
  { key: "notes", label: "Decision and consequences", type: "area", hint: "What was chosen, why, and what it changes." },
]

/** The category goes before the tags of a kind's form, once there is one to choose. */
const withCategory = (cols: Col[], cats: WorkCategory[]): Col[] =>
  cats.length ? cols.flatMap((c): Col[] => (c.key === "tags" ? [{ key: "category", label: "Category", type: "select", choices: categoryChoices(cats) }, c] : [c])) : cols

/** Names of the inventory's devices and virtual assets, for what an intervention is about. */
function useAssets() {
  const hw = useApi("/api/c/hardware?sort=name&perPage=500&fields=name", { poll: false })
  const va = useApi("/api/c/virtual_assets?sort=name&perPage=500&fields=name", { poll: false })
  return [...new Set([...(hw.data?.items ?? []), ...(va.data?.items ?? [])].map((r: any) => r.name))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
}

const pbNow = () => new Date().toISOString().replace("T", " ")
export const pathOf = (w: WorkItem) => `${KINDS[w.kind].api}/${w.id}`
const DAY = 86400000
const dayOf = (d?: string) => (d ? Date.parse(d.slice(0, 10)) : NaN)
/** When finished work was closed, as near as its record tells. */
const closedOn = (w: WorkItem): string => w.row.done_at || w.row.completed || w.row.updated || ""

/** Moves an item to another state; one that closes it records the day, once. */
async function moveTo(w: WorkItem, state: string) {
  if (w.kind === "task") return api(pathOf(w), { method: "PATCH", body: { ...w.row, status: state } })
  const closing = KINDS[w.kind].closed.includes(state) && !w.row.done_at
  return api(pathOf(w), { method: "PATCH", body: { status: state, ...(closing ? { done_at: pbNow() } : {}) } })
}

/** The API of tasks takes the whole task, as Nextcloud does. */
const setCategory = (w: WorkItem, category: string) => api(pathOf(w), { method: "PATCH", body: w.kind === "task" ? { ...w.row, category } : { category } })

function Due({ item }: { item: WorkItem }) {
  if (!item.due) return <span className="text-fg3">—</span>
  const late = item.open && isOverdue(item.due)
  return <span className={`inline-flex items-center gap-1 whitespace-nowrap ${late ? "text-crit" : "text-fg2"}`}>{late && <ExclamationTriangleIcon className="size-4" aria-hidden />}{late ? t("Late, {date}", { date: fmt.date(item.due) }) : fmt.date(item.due)}</span>
}

function Checklist({ item }: { item: WorkItem }) {
  const c = item.checklist
  if (!c?.total) return null
  return <span className="mt-1 flex items-center gap-2 text-xs text-fg3"><span className="w-full max-w-32"><Progress thin pct={Math.round((c.done / c.total) * 100)} label={t("Checklist of {title}", { title: item.title })} /></span><span className="whitespace-nowrap">{c.done}/{c.total}</span></span>
}

/** What moves an item by keyboard or on a phone, where dragging does not work. */
function StateSelect({ item, onMove }: { item: WorkItem; onMove: (state: string) => void }) {
  return (
    <Dropdown label={t("State of {title}", { title: item.title })} value={item.state} onChange={onMove} options={KINDS[item.kind].states.map((s) => ({ value: s.id, label: s.label }))}
      className="flex h-7 max-w-36 items-center gap-1 rounded-control bg-raised pl-2 pr-1 text-left text-[13px] text-fg2 hover:text-fg max-sm:h-9" />
  )
}

function Kanban({ items, states, cats, onMove, onOpen, onPick }: { items: WorkItem[]; states: WorkState[]; cats: WorkCategory[]; onMove: (w: WorkItem, state: string) => void; onOpen: (w: WorkItem) => void; onPick: (t: string) => void }) {
  const [over, setOver] = useState<string>()
  const drop = (e: React.DragEvent, state: string) => {
    e.preventDefault()
    setOver(undefined)
    const item = items.find((w) => w.id === e.dataTransfer.getData("text/plain"))
    if (item && item.state !== state) onMove(item, state)
  }
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-3">
      {states.map((s) => {
        const cards = items.filter((w) => w.state === s.id)
        return (
          <section key={s.id} aria-label={t(s.label)} onDragOver={(e) => { e.preventDefault(); setOver(s.id) }} onDragLeave={() => setOver(undefined)} onDrop={(e) => drop(e, s.id)} className={`flex min-h-40 flex-col gap-2 rounded-box p-2 ${over === s.id ? "bg-accent-soft" : "bg-bg"}`}>
            <h3 className="flex items-center justify-between px-1"><Status cell level={s.level} label={s.label} /><span className="text-[13px] text-fg3">{cards.length}</span></h3>
            <ul className="flex flex-col gap-2">
              {cards.map((w) => (
                <li key={w.id} draggable onDragStart={(e) => e.dataTransfer.setData("text/plain", w.id)} className="flex cursor-grab flex-col gap-2 rounded-box border border-line bg-surface p-3 active:cursor-grabbing">
                  <CategoryBadge cat={cats.find((c) => c.id === w.category)} />
                  <button type="button" className="text-left font-medium hover:text-accent" onClick={() => onOpen(w)}>{w.title}</button>
                  {(w.target || w.from) && <span className="truncate text-[13px] text-fg3">{[w.target, w.from && t(w.from)].filter(Boolean).join(" · ")}</span>}
                  <Checklist item={w} />
                  {w.tags.length > 0 && <TagList tags={w.tags} onPick={onPick} />}
                  <div className="flex items-center justify-between gap-2 text-[13px]"><Due item={w} /><StateSelect item={w} onMove={(state) => onMove(w, state)} /></div>
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}

function TaskForm({ row, defaults, cats, onDone }: { row: any | null; defaults?: any; cats: WorkCategory[]; onDone: () => void }) {
  const split = splitChecklist(row?.description)
  const [f, setF] = useState({ title: row?.title ?? "", notes: split.notes, due: row?.due?.slice(0, 10) ?? defaults?.due ?? "", status: row ? fromTask(row).state : "todo", category: row?.category ?? defaults?.category ?? "", tags: row?.tags?.replaceAll(",", ", ") ?? "" })
  const [items, setItems] = useState<Item[]>(split.items)
  const [error, setError] = useState("")
  const steps = useSteps(3, !row)
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (steps.held()) return
    const { notes, ...rest } = f
    const body = { ...rest, description: joinChecklist(notes, items), due: f.due ? `${f.due} 00:00:00.000Z` : "" }
    try { await api(row ? `/api/tasks/${row.id}` : "/api/tasks", { method: row ? "PATCH" : "POST", body }); onDone() } catch (err) { setError((err as Error).message) }
  }
  return (
    <Editor title={row ? t("Edit {name}", { name: row.title }) : "Add task"} onCancel={onDone} onSubmit={save} error={error} {...steps.editor(["Task", "Checklist", "Notes"])}>
      <div ref={steps.box} className={steps.on ? "" : "divide-y divide-line"}>
      <div data-step={0} hidden={steps.hidden(0)}><EditorGroup title={t("Task")}>
        <div className="col-span-full"><Input label="Title" required value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
        <Select label="State" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} options={TASK_STATES.map((s) => ({ value: s.id, label: s.label }))} />
        <Input label="Due date" type="date" value={f.due} onChange={(e) => setF({ ...f, due: e.target.value })} />
        {cats.length > 0 && <Select label="Category" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} options={[{ value: "", label: "None" }, ...categoryChoices(cats)]} />}
        <div className="col-span-full"><TagInput label="Tags" value={splitTags(f.tags)} onChange={(v) => setF({ ...f, tags: v.join(", ") })} hint="They sync with Nextcloud as categories, and the progress is shown per tag." /></div>
      </EditorGroup></div>
      <div data-step={1} hidden={steps.hidden(1)}><EditorGroup title={t("Checklist")}>
        <div className="col-span-full flex flex-col gap-2">
          <ChecklistItems items={items} setItems={setItems} />
          <p className="text-xs text-fg3">{t("Steps are saved in the description as a Markdown checklist, so Nextcloud shows them too.")}</p>
        </div>
      </EditorGroup></div>
      <div data-step={2} hidden={steps.hidden(2)}><EditorGroup title={t("Notes")}>
        <div className="col-span-full"><TextArea label="Description" rows={4} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
      </EditorGroup></div>
      </div>
    </Editor>
  )
}

/** The form of any kind of work: a task with its checklist, or a record of the other two. */
export function WorkForm({ kind, row, defaults, onDone }: { kind: Kind; row: any | null; defaults?: any; onDone: () => void }) {
  const assets = useAssets()
  const { cats } = useCategories()
  if (kind === "task") return <TaskForm row={row} defaults={defaults} cats={cats} onDone={onDone} />
  const title = row ? t("Edit {name}", { name: row.title ?? row.name }) : t(KINDS[kind].add)
  if (kind === "decision") return <RecordForm cols={withCategory(DECISION_COLS, cats)} row={row} collection="decisions" title={title} defaults={{ status: "proposed", ...defaults }} onDone={onDone} />
  return kind === "intervention"
    ? <RecordForm cols={withCategory(interventionCols(assets), cats)} row={row} collection="interventions" title={title} defaults={{ status: "todo", every_unit: "months", ...defaults }} onDone={onDone} />
    : <RecordForm cols={withCategory(DEPLOYMENT_COLS, cats)} row={row} collection="deployments" title={title} defaults={{ status: "planned", ...defaults }} onDone={onDone} />
}

/** "Add" for one kind, or a choice of them all. */
export function AddButton({ kind, onAdd }: { kind: Kind | ""; onAdd: (k: Kind) => void }) {
  if (kind) return <Button variant="primary" onClick={() => onAdd(kind)}><PlusIcon className="size-5" aria-hidden />{t(KINDS[kind].add)}</Button>
  return (
    <details className="relative">
      <summary className="flex h-9 cursor-pointer list-none items-center gap-2 rounded-control bg-accent px-4 font-medium text-accent-ink hover:bg-accent-hover max-sm:h-11"><PlusIcon className="size-5" aria-hidden />{t("Add")}</summary>
      <div className="absolute right-0 z-30 mt-1 flex w-48 flex-col rounded-panel border border-line2 bg-surface p-1 shadow-menu">
        {(Object.keys(KINDS) as Kind[]).map((k) => { const I = KINDS[k].icon; return <button key={k} type="button" className="flex h-9 items-center gap-2 rounded-control px-3 text-left hover:bg-raised" onClick={(e) => { e.currentTarget.closest("details")!.open = false; onAdd(k) }}><I className="size-5 text-fg3" aria-hidden />{t(KINDS[k].add)}</button> })}
      </div>
    </details>
  )
}

const VIEWS = [{ id: "table", label: "Table" }, { id: "board", label: "Board" }]
const SHOW = [{ value: "open", label: "To do" }, { value: "closed", label: "Finished" }, { value: "all", label: "All" }]
const GROUP_BY = [{ value: "", label: "None" }, { value: "category", label: "Category" }, { value: "kind", label: "Kind" }, { value: "state", label: "State" }, { value: "target", label: "Target" }, { value: "due", label: "Due" }]
const HEAD = ["", "Title", "Target", "State", "Due", "Who", "Tags", ""]
const TITLE = 1, TARGET = 2, STATE = 3, DUE = 4, WHO = 5, TAGS = 6

/** Every kind of work, as one list. */
export function useWork() {
  const tasks = useApi<any[]>("/api/tasks")
  const interventions = useApi("/api/c/interventions?sort=-created&perPage=500")
  const deployments = useApi("/api/c/deployments?sort=-created&perPage=500")
  const decisions = useApi("/api/c/decisions?sort=-created&perPage=500")
  return {
    all: [...(tasks.data ?? []).map(fromTask), ...(interventions.data?.items ?? []).map(fromIntervention), ...(deployments.data?.items ?? []).map(fromDeployment), ...(decisions.data?.items ?? []).map(fromDecision)] as WorkItem[],
    reload: () => { tasks.reload(); interventions.reload(); deployments.reload(); decisions.reload() },
    loading: !tasks.data && !tasks.error,
    error: tasks.error || interventions.error || deployments.error || decisions.error,
  }
}

/** The figures above the work, each also a filter: what is left, late, due this week, and got done. */
const FOCUS: Record<string, (w: WorkItem, today: number) => boolean> = {
  todo: (w) => w.open,
  late: (w) => w.open && isOverdue(w.due),
  week: (w, today) => w.open && dayOf(w.due) >= today && dayOf(w.due) < today + 7 * DAY,
  done: (w, today) => !w.open && dayOf(closedOn(w)) >= today - 30 * DAY,
}
function Summary({ items, focus, onFocus }: { items: WorkItem[]; focus?: string; onFocus?: (f: string) => void }) {
  const today = new Date().setHours(0, 0, 0, 0)
  const n = (f: string) => items.filter((w) => FOCUS[f](w, today)).length
  const [late, week, done] = [n("late"), n("week"), n("done")]
  const tiles: [string, string, number, Level | undefined][] = [["todo", "To do", n("todo"), undefined], ["late", "Late", late, late ? "crit" : "ok"], ["week", "Due within 7 days", week, week ? "warn" : undefined], ["done", "Finished in 30 days", done, done ? "ok" : undefined]]
  const icons: Record<string, Icon> = { todo: WrenchScrewdriverIcon, late: ExclamationTriangleIcon, week: CalendarDaysIcon, done: CheckCircleIcon }
  if (onFocus) return (
    <nav aria-label={t("Filter")} className="flex flex-wrap gap-2 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:pb-1">
      {tiles.map(([id, label, value, level]) => <Pill key={id} on={focus === id} icon={icons[id]} label={t(label)} count={value} level={level === "ok" ? undefined : level} onClick={() => onFocus(focus === id ? "" : id)} />)}
    </nav>
  )
  return (
    <div className="grid grid-cols-4 gap-3 max-md:grid-cols-2">
      {tiles.map(([id, label, value, level]) => <div key={id} className="rounded-panel border border-line bg-surface px-5 py-3"><Stat label={label} value={value} level={level} /></div>)}
    </div>
  )
}

/** The period a due date falls in, as on the Planning page. */
export function periodOf(w: WorkItem, today = new Date().setHours(0, 0, 0, 0)) {
  const d = dayOf(w.due)
  if (Number.isNaN(d)) return "No date"
  if (d < today) return w.open ? "Late" : "Earlier"
  return d < today + DAY ? "Today" : d < today + 8 * DAY ? "Next 7 days" : d < today + 31 * DAY ? "Next 30 days" : "Later"
}
const PERIODS = ["Late", "Today", "Next 7 days", "Next 30 days", "Later", "Earlier", "No date"]
export const stateLabel = (w: WorkItem) => KINDS[w.kind].states.find((s) => s.id === w.state)?.label ?? w.state

/** Work under headings: by category, kind, state, target or due period, in a steady order. Untranslated labels. */
export function groupWork(items: WorkItem[], by: string, today?: number, cats: { id: string; name: string }[] = []): [string, WorkItem[]][] {
  const key = (w: WorkItem) => (by === "category" ? cats.find((c) => c.id === w.category)?.name ?? "No category" : by === "kind" ? KINDS[w.kind].label : by === "state" ? stateLabel(w) : by === "target" ? w.target || "No target" : periodOf(w, today))
  const order = by === "category" ? [...new Set([...cats.map((c) => c.name), "No category"])]
    : by === "kind" ? Object.values(KINDS).map((k) => k.label)
    : by === "state" ? [...new Set([...Object.values(KINDS).flatMap((k) => k.states.map((s) => s.label)), "Event"])]
    : by === "due" ? PERIODS
    : [...new Set(items.map(key))].sort((a, b) => Number(a === "No target") - Number(b === "No target") || a.localeCompare(b, undefined, { numeric: true }))
  return order.map((g) => [g, items.filter((w) => key(w) === g)] as [string, WorkItem[]]).filter(([, rows]) => rows.length)
}

/** What a work item holds beyond its row: its notes, its checklist to tick, and its dates. */
function WorkDetails({ w, onSaved }: { w: WorkItem; onSaved: () => void }) {
  const [error, setError] = useState("")
  const source = w.kind === "task" ? w.row.description : w.kind === "intervention" ? w.row.checklist : ""
  const { notes, items } = splitChecklist(source)
  const text = w.kind === "task" ? notes : w.row.notes
  const tick = async (i: number) => {
    const next = items.map((x, j) => (j === i ? { ...x, done: !x.done } : x))
    const body = w.kind === "task" ? { ...w.row, description: joinChecklist(notes, next) } : { checklist: joinChecklist("", next) }
    try { await api(pathOf(w), { method: "PATCH", body }); setError(""); onSaved() } catch (e) { setError((e as Error).message) }
  }
  const cols: Col[] = w.kind === "task" ? [] : w.kind === "intervention" ? interventionCols([]) : w.kind === "deployment" ? DEPLOYMENT_COLS : DECISION_COLS
  return (
    <RowDetails cols={[...cols, { key: "created", label: "Created", type: "date" }, { key: "updated", label: "Updated", type: "date" }]} row={w.row}
      skip={["title", "name", "asset", "target", "scope", "status", "scheduled_at", "category", "tags", "notes", "checklist"]}>
      {items.length > 0 && (
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-[13px] text-fg3">{t("Checklist")}</legend>
          {items.map((it, i) => (
            <label key={i} className="flex min-h-8 items-center gap-2"><input type="checkbox" checked={it.done} onChange={() => tick(i)} className="size-4 shrink-0 accent-[var(--color-accent)]" /><span className={it.done ? "text-fg3 line-through" : ""}>{it.text}</span></label>
          ))}
        </fieldset>
      )}
      {text?.trim() && <div className="max-w-3xl text-[13px]"><Markdown source={text} /></div>}
      <ErrorNote>{error}</ErrorNote>
    </RowDetails>
  )
}

/** Many items at once: moved to a state when all are of one kind, put in a category, finished, or deleted. */
function WorkBulk({ items, cats, onRun, onClear }: { items: WorkItem[]; cats: WorkCategory[]; onRun: (f: () => Promise<unknown>) => void; onClear: () => void }) {
  const kinds = [...new Set(items.map((w) => w.kind))]
  const all = (f: (w: WorkItem) => Promise<unknown>) => onRun(() => Promise.all(items.map(f)))
  const remove = async () => { if (await ask(t("Delete {n} items?", { n: items.length }), { action: "Delete", danger: true })) all((w) => api(pathOf(w), { method: "DELETE" })) }
  return (
    <div role="region" aria-label={t("Change the selected items")} className="flex flex-wrap items-center gap-3 rounded-panel border border-accent/40 bg-surface p-3">
      <span className="font-medium">{t("{n} selected", { n: items.length })}</span>
      {kinds.length === 1 && <div className="w-48"><Dropdown label="Move to" value="" onChange={(s) => all((w) => moveTo(w, s))} options={[{ value: "", label: "Move to…", disabled: true }, ...KINDS[kinds[0]].states.map((s) => ({ value: s.id, label: s.label }))]} /></div>}
      {cats.length > 0 && <div className="w-48"><Dropdown label="Category" value="" onChange={(c) => all((w) => setCategory(w, c === NO_CATEGORY ? "" : c))} options={[{ value: "", label: "Set category…", disabled: true }, ...categoryChoices(cats), { value: NO_CATEGORY, label: "No category" }]} /></div>}
      <Button onClick={() => all((w) => moveTo(w, KINDS[w.kind].closed[0]))}><CheckCircleIcon className="size-5" aria-hidden />{t("Mark finished")}</Button>
      <Button variant="danger" onClick={remove}><TrashIcon className="size-5" aria-hidden />{t("Delete")}</Button>
      <Button variant="ghost" onClick={onClear}>{t("Clear selection")}</Button>
    </div>
  )
}

/** Stands for "in no category" where an empty value means "any". */
const NO_CATEGORY = "none"

/** What is left and how far along each category is; a click keeps only that one. */
function Categories({ items, cats, value, onPick }: { items: WorkItem[]; cats: WorkCategory[]; value: string; onPick: (id: string) => void }) {
  // Cancelled and rejected work was not done, but is no longer to do: it counts on neither side.
  const counted = items.filter((w) => !["cancelled", "rejected"].includes(w.state))
  const rows = cats.map((c) => ({ c, all: counted.filter((w) => w.category === c.id) }))
  return (
    <ul aria-label={t("Categories")} className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-2">
      {rows.map(({ c, all }) => {
        const left = all.filter((w) => w.open), late = left.filter((w) => isOverdue(w.due)).length
        return (
          <li key={c.id}>
            <button type="button" aria-pressed={value === c.id} onClick={() => onPick(value === c.id ? "" : c.id)} className={`flex w-full flex-col gap-2 rounded-box border px-3 py-2 text-left ${value === c.id ? "border-accent bg-accent-soft" : "border-line bg-surface hover:border-line2"}`}>
              <span className="flex w-full items-center gap-2 text-[13px]"><CategoryDot cat={c} /><span className="min-w-0 flex-1 truncate font-medium">{c.name}</span>{late > 0 && <span className="text-xs text-crit">{t("{n} late", { n: late })}</span>}</span>
              <span className="flex w-full items-center gap-2 text-xs text-fg3"><span className="flex-1"><Progress thin pct={all.length ? Math.round(((all.length - left.length) / all.length) * 100) : 0} label={c.name} /></span>{t("{n} to do", { n: left.length })}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

/**
 * Everything to do on the homelab in one table: tasks (synced with Nextcloud), interventions
 * on the inventory's devices, deployments and decisions. Each kind has its page in the
 * sidebar, which can show it as a board too.
 */
export function Work({ initial: kind = "" }: { initial?: Kind | "" }) {
  const { all, reload, loading, error } = useWork()
  const { cats, reload: reloadCats } = useCategories()
  const [category, setCategoryFilter] = useState("")
  const [managing, setManaging] = useState(false)
  const [show, setShow] = useStored("nyx.work.show", "open")
  const [view, setView] = useStored("nyx.work.view", "table")
  const [order, setOrder] = useStored("nyx.work.sort.v2", { col: DUE, desc: false })
  const [group, setGroup] = useStored("nyx.work.group", "")
  const [folded, setFolded] = useStored<string[]>("nyx.work.folded", [])
  const [focus, setFocus] = useState("")
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set())
  const [tag, setTag] = useState("")
  const [query, setQuery] = useState("")
  const [quick, setQuick] = useState("")
  const [note, setNote] = useState("")
  const [edit, setEdit] = useState<{ kind: Kind; row: any | null; defaults?: any }>()
  const run = async (f: () => Promise<unknown>) => { try { await f(); setNote(""); setSelected(new Set()); reload() } catch (e) { setNote((e as Error).message); reload() } }
  const keyOf = (w: WorkItem) => `${w.kind}${w.id}`
  const flip = (set: typeof setSelected, k: string) => set((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n })

  const mine = all.filter((w) => !kind || w.kind === kind)
  const needle = query.trim().toLowerCase()
  const catOf = (w: WorkItem) => cats.find((c) => c.id === w.category)
  const inCategory = (w: WorkItem) => !category || (category === NO_CATEGORY ? !catOf(w) : w.category === category)
  const matching = mine.filter((w) => inCategory(w) && (!tag || w.tags.includes(tag)) && (!needle || [w.title, w.target, w.from, catOf(w)?.name, ...w.tags].some((v) => v?.toLowerCase().includes(needle))))
  // Work added while a category is shown belongs to it.
  const inherited = category && category !== NO_CATEGORY ? { category } : {}
  // The board shows every state in its columns; the table only what is asked.
  const today = new Date().setHours(0, 0, 0, 0)
  // A summary tile picked overrides the To do / Finished choice: it says itself which it shows.
  const shown = matching.filter((w) => focus ? FOCUS[focus](w, today) : show === "all" || (show === "open") === w.open)
  const tags = [...new Set(mine.flatMap((w) => w.tags))].sort()
  const pending = all.filter((w) => w.open)
  const late = pending.filter((w) => isOverdue(w.due)).length
  const count = (k: Kind | "") => pending.filter((w) => !k || w.kind === k).length
  const value = (w: WorkItem) => (order.col === TITLE ? w.title : order.col === TARGET ? w.target : order.col === STATE ? KINDS[w.kind].states.findIndex((s) => s.id === w.state) : order.col === TAGS ? w.tags.join() : order.col === WHO ? w.row.owner : w.due)
  const sorted = sortRows(shown, value, order.desc)
  const chosen = sorted.filter((w) => selected.has(keyOf(w)))
  const editable = sorted
  const quickKind = KINDS[kind || "task"]

  const open = (w: WorkItem) => setEdit({ kind: w.kind, row: w.row })
  const remove = async (w: WorkItem) => { if (await ask(t("Delete {name}?", { name: w.title }), { action: "Delete", danger: true })) run(() => api(pathOf(w), { method: "DELETE" })) }
  const add = (e: React.FormEvent) => {
    e.preventDefault()
    const title = quick.trim(), k = kind || "task"
    if (!title) return
    run(async () => { await api(KINDS[k].api, { body: { ...inherited, ...(k === "deployment" ? { name: title, status: "planned" } : { title, status: k === "decision" ? "proposed" : "todo" }) } }); setQuick("") })
  }

  return (
    <>
      <PageHeader title={t(kind ? KINDS[kind].label : "Work")} subtitle={note || [t("{n} to do", { n: pending.length }), late > 0 && t("{n} late", { n: late })].filter(Boolean).join(" · ")} onRefresh={reload} actions={<>
        {(kind === "" || kind === "task") && <Button onClick={() => run(() => api("/api/sync", { method: "POST" }))}><ArrowPathIcon className="size-5" aria-hidden />{t("Sync")}</Button>}
        <Button onClick={() => setManaging(true)}><SwatchIcon className="size-5" aria-hidden />{t("Categories")}</Button>
        <AddButton kind={kind} onAdd={(k) => setEdit({ kind: k, row: null, defaults: inherited })} />
      </>} />
      {edit && <WorkForm key={`${edit.kind}${edit.row?.id ?? "new"}`} kind={edit.kind} row={edit.row} defaults={edit.defaults} onDone={() => { setEdit(undefined); reload() }} />}
      {managing && <CategoryManager cats={cats} used={(id) => all.filter((w) => w.category === id).length} onClose={() => setManaging(false)} reload={() => { reloadCats(); reload() }}
        onClear={(id) => { if (category === id) setCategoryFilter(""); return Promise.all(all.filter((w) => w.category === id).map((w) => setCategory(w, ""))) }} />}
      <Section>
        <Summary items={mine} focus={focus} onFocus={setFocus} />
        {cats.length > 0 && <Categories items={mine} cats={cats} value={category} onPick={setCategoryFilter} />}
        <div className="flex flex-wrap items-center gap-3">
          <nav aria-label={t("Filter")} className="flex flex-wrap gap-2">
            <Pill on={!kind} icon={Squares2X2Icon} label={t("All")} count={count("")} onClick={() => navigate("/work")} />
            {(Object.keys(KINDS) as Kind[]).map((k) => <Pill key={k} on={kind === k} icon={KINDS[k].icon} label={t(KINDS[k].label)} count={count(k)} onClick={() => navigate(kind === k ? "/work" : KINDS[k].path)} />)}
          </nav>
          <SearchInput placeholder={t("Title, device or tag")} value={query} onChange={(e) => setQuery(e.target.value)} />
          {!(kind && view === "board") && !focus && <Variable label="Show" value={show} onChange={setShow} options={SHOW} />}
          {!(kind && view === "board") && <Variable label="Group by" value={group} onChange={setGroup} options={GROUP_BY} />}
          {cats.length > 0 && <Variable label="Category" value={category} onChange={setCategoryFilter} options={[{ value: "", label: "All" }, ...categoryChoices(cats), { value: NO_CATEGORY, label: "No category" }]} />}
          {tags.length > 0 && <Variable label="Tag" value={tag} onChange={setTag} options={tagOptions(tags)} />}
          {kind && <div className="ml-auto max-sm:ml-0"><Tabs tabs={VIEWS} value={view} onChange={setView} /></div>}
        </div>
        <ErrorNote>{error}</ErrorNote>
        {chosen.length > 0 && !(kind && view === "board") && <WorkBulk items={chosen} cats={cats} onRun={run} onClear={() => setSelected(new Set())} />}
        {kind && view === "board" ? <Kanban items={matching} states={KINDS[kind].states} cats={cats} onMove={(w, s) => run(() => moveTo(w, s))} onOpen={open} onPick={setTag} /> : (
          <Panel title={t(kind ? KINDS[kind].label : "Everything to do")} flush loading={loading}>
            <form onSubmit={add} className="flex gap-2 px-5 pb-3">
              <input aria-label={t(quickKind.add)} placeholder={t(quickKind.quick)} value={quick} onChange={(e) => setQuick(e.target.value)} className="field h-9 max-sm:h-11 flex-1 rounded-control border border-line2 bg-raised px-4 placeholder:text-fg3 max-sm:text-base" />
              <Button type="submit" disabled={!quick.trim()}>{t("Add")}</Button>
            </form>
            {!loading && shown.length === 0 ? <div className="px-5 pb-5"><Empty>{mine.length ? t("Nothing matches.") : t(kind === "decision" ? "No decision yet. Write down the choices that shape the homelab, such as a file system or a VLAN plan, and why." : "Nothing to do. Add a task, plan an intervention on a device or a deployment, or link Nextcloud in Settings to sync your tasks.")}</Empty></div> : (
              <Table head={[<input key="all" type="checkbox" aria-label={t("Select all shown")} className="size-4 accent-accent" checked={chosen.length > 0 && chosen.length === editable.length} ref={(el) => { if (el) el.indeterminate = chosen.length > 0 && chosen.length < editable.length }} onChange={(e) => setSelected(new Set(e.target.checked ? editable.map(keyOf) : []))} />, ...HEAD.slice(1)]}
                sort={order} onSort={(col) => col >= TITLE && col <= TAGS && setOrder({ col, desc: order.col === col && !order.desc })}>
                {(group ? groupWork(sorted, group, undefined, cats) : [["", sorted] as [string, WorkItem[]]]).flatMap(([name, rows]) => [
                  name ? <GroupRow key={`g:${name}`} label={t(name)} n={rows.length} span={HEAD.length} folded={folded.includes(`${group}:${name}`)} onFold={() => setFolded(folded.includes(`${group}:${name}`) ? folded.filter((f) => f !== `${group}:${name}`) : [...folded, `${group}:${name}`])} /> : null,
                  ...(name && folded.includes(`${group}:${name}`) ? [] : rows.flatMap((w) => {
                  const I = KINDS[w.kind].icon, k = keyOf(w), late = w.open && isOverdue(w.due)
                  return [
                    <tr key={k} className={`cursor-pointer hover:bg-raised ${selected.has(k) ? "bg-accent-soft/40" : ""}`} onClick={(e) => { if (!ownClick(e)) open(w) }}>
                      <Td className={`w-16 whitespace-nowrap ${late ? "shadow-[inset_3px_0_0_var(--color-crit)]" : ""}`}><span className="flex items-center gap-1">
                        <input type="checkbox" aria-label={t("Select {name}", { name: w.title })} className="size-4 accent-accent" checked={selected.has(k)} onChange={() => flip(setSelected, k)} />
                        <Unfold open={unfolded.has(k)} name={w.title} onClick={() => flip(setUnfolded, k)} />
                      </span></Td>
                      <Td className={w.open ? "font-medium" : "text-fg3"}>
                        <span className="flex items-center gap-2">
                          {!kind && <I className="size-4 shrink-0 text-fg3" aria-label={t(KINDS[w.kind].label)} />}
                          <button type="button" className="min-h-9 max-sm:min-h-11 text-left hover:text-accent" onClick={() => open(w)}>{w.title}</button>
                        </span>
                        {(w.from || catOf(w)) && <span className="flex flex-wrap items-center gap-x-3 text-xs font-normal text-fg3"><CategoryBadge cat={catOf(w)} onPick={setCategoryFilter} />{w.from && t(w.from)}</span>}
                        <Checklist item={w} />
                      </Td>
                      <Td className="text-fg2">{w.target ? <Link to={`/search?q=${encodeURIComponent(w.target)}`} className="hover:text-accent">{w.target}</Link> : "—"}</Td>
                      <Td><StateSelect item={w} onMove={(s) => run(() => moveTo(w, s))} /></Td>
                      <Td className="text-[13px]"><Due item={w} /></Td>
                      <Td className="text-fg2">{w.row.owner || "—"}</Td>
                      <Td><TagList tags={w.tags} onPick={setTag} /></Td>
                      <Td className="w-24 whitespace-nowrap text-right">
                        <IconButton label="Edit" icon={PencilSquareIcon} onClick={() => open(w)} />
                        <IconButton label="Delete" icon={TrashIcon} onClick={() => remove(w)} />
                      </Td>
                    </tr>,
                    unfolded.has(k) && <tr key={`${k}:more`}><Td colSpan={HEAD.length} className="bg-bg/60 pl-14"><WorkDetails w={w} onSaved={reload} /></Td></tr>,
                  ]
                }))])}
              </Table>
            )}
          </Panel>
        )}
      </Section>
    </>
  )
}

/** Groups of dated work: under each heading, its items in date order. */
function Timeline({ groups, empty, onOpen, onMove }: { groups: [string, WorkItem[]][]; empty: string; onOpen: (w: WorkItem) => void; onMove?: (w: WorkItem, s: string) => void }) {
  const shown = groups.filter(([, items]) => items.length)
  if (!shown.length) return <Panel title={t("Nothing here")}><Empty>{t(empty)}</Empty></Panel>
  return <>{shown.map(([title, items]) => (
    <Panel key={title} title={t(title)} badge={<span className="text-[13px] text-fg3">{items.length}</span>} flush>
      <ul className="divide-y divide-line">
        {items.map((w) => {
          const I = KINDS[w.kind].icon, s = KINDS[w.kind].states.find((x) => x.id === w.state)
          return (
            <li key={`${w.kind}${w.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2.5">
              <span className="grid size-8 shrink-0 place-items-center rounded-control bg-raised"><I className="size-4 text-fg2" aria-label={t(KINDS[w.kind].label)} /></span>
              <span className="min-w-0 flex-1">
                <button type="button" className="min-h-9 text-left font-medium hover:text-accent" onClick={() => onOpen(w)}>{w.title}</button>
                {(w.target || w.from) && <span className="block truncate text-xs text-fg3">{[w.target, w.from && t(w.from)].filter(Boolean).join(" · ")}</span>}
              </span>
              {w.tags.length > 0 && <TagList tags={w.tags} />}
              {onMove ? <StateSelect item={w} onMove={(x) => onMove(w, x)} /> : s && <Status cell level={s.level} label={s.label} />}
              <span className="w-36 text-right text-[13px] max-sm:w-auto">{onMove ? <Due item={w} /> : <span className="text-fg2">{fmt.date(closedOn(w))}</span>}</span>
            </li>
          )
        })}
      </ul>
    </Panel>
  ))}</>
}

export const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
/** The day and the time of a stored date, as written: calendar times are wall-clock times. */
const dayPart = (v?: string) => (v ?? "").slice(0, 10)
const timePart = (v?: string) => { const hm = (v ?? "").slice(11, 16); return hm && hm !== "00:00" ? hm : "" }

/** An event made here, or one to make: a title on a day, at a time or all day long. */
function EventForm({ row, day, onDone }: { row: any | null; day: string; onDone: () => void }) {
  const [f, setF] = useState({ title: row?.title ?? "", day: dayPart(row?.due) || day, time: timePart(row?.due), description: row?.description ?? "" })
  const [error, setError] = useState("")
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    const body = { title: f.title, description: f.description, due: `${f.day} ${f.time || "00:00"}:00.000Z`, kind: "event" }
    try { await api(row ? `/api/tasks/${row.id}` : "/api/tasks", { method: row ? "PATCH" : "POST", body }); onDone() } catch (err) { setError((err as Error).message) }
  }
  const remove = async () => {
    if (!await ask(t("Delete {name}?", { name: row.title }), { action: "Delete", danger: true })) return
    try { await api(`/api/tasks/${row.id}`, { method: "DELETE" }); onDone() } catch (err) { setError((err as Error).message) }
  }
  return (
    <Editor title={row ? t("Edit {name}", { name: row.title }) : "Add event"} onCancel={onDone} onSubmit={save} error={error}
      footer={row && <Button variant="danger" onClick={remove}><TrashIcon className="size-5" aria-hidden />{t("Delete")}</Button>}>
      <EditorGroup title={t("Event")}>
        <div className="col-span-full"><Input label="Title" required value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
        <Input label="Day" type="date" required value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} />
        <Input label="Time" type="time" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} hint="Empty: all day." />
        <div className="col-span-full"><TextArea label="Description" rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
      </EditorGroup>
    </Editor>
  )
}

/** One entry of the calendar: an event, or dated work of any kind. */
interface Entry { key: string; title: string; day: string; time: string; icon: Icon; event: boolean; done: boolean; late: boolean; open: () => void }

/**
 * A month calendar: the events of the linked Nextcloud calendar and those made here, with the
 * tasks, interventions, deployments and decisions on their due day. A day opens its agenda,
 * where anything can be added on that day.
 */
export function Calendar() {
  const { all, reload, error } = useWork()
  const events = useApi<any[]>("/api/events")
  const today = isoDay(new Date())
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1) })
  const [day, setDay] = useState(today)
  const [edit, setEdit] = useState<{ kind: Kind; row: any | null; defaults?: any }>()
  const [event, setEvent] = useState<any | null | undefined>()
  const refresh = () => { reload(); events.reload() }
  const entries: Entry[] = [
    ...(events.data ?? []).map((x): Entry => ({ key: `e${x.id}`, title: x.title, day: dayPart(x.due), time: timePart(x.due), icon: CalendarDaysIcon, event: true, done: false, late: false,
      open: () => setEvent(x) })),
    ...all.filter((w) => w.due).map((w): Entry => ({ key: `${w.kind}${w.id}`, title: w.title, day: dayPart(w.due), time: "", icon: KINDS[w.kind].icon, event: false, done: !w.open,
      late: w.open && isOverdue(w.due), open: () => setEdit({ kind: w.kind, row: w.row }) })),
  ]
  const on = (d: string) => sortRows(entries.filter((e) => e.day === d), (e) => `${e.event ? 0 : 1}${e.time || "  "}${e.title}`)
  // Six weeks from the Monday on or before the 1st, so every month has the same height.
  const first = new Date(month)
  first.setDate(1 - ((month.getDay() + 6) % 7))
  const cells = Array.from({ length: 42 }, (_, i) => { const d = new Date(first); d.setDate(first.getDate() + i); return d })
  const weekdays = cells.slice(0, 7).map((d) => d.toLocaleDateString(lang, { weekday: "short" }))
  const shift = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1))
  const goToday = () => { const d = new Date(); setMonth(new Date(d.getFullYear(), d.getMonth(), 1)); setDay(today) }
  const picked = on(day)
  const chip = (e: Entry) => {
    const I = e.icon
    return (
      <button key={e.key} type="button" onClick={(ev) => { ev.stopPropagation(); e.open() }} title={[e.time, e.title].filter(Boolean).join(" ")}
        className={`flex w-full min-w-0 items-center gap-1 rounded-sm px-1 text-left text-xs leading-5 ${e.event ? "bg-accent-soft text-fg hover:bg-accent/30" : "hover:bg-raised"} ${e.done ? "text-fg3 line-through" : e.late ? "text-crit" : ""}`}>
        {!e.event && <I className="size-3 shrink-0 text-fg3" aria-hidden />}
        {e.time && <span className="shrink-0 font-mono text-[11px] text-fg2">{e.time}</span>}
        <span className="truncate">{e.title}</span>
      </button>
    )
  }
  return <>
    <PageHeader title={t("Calendar")} subtitle={t("{n} without a date", { n: all.filter((w) => w.open && !w.due).length })} onRefresh={refresh} actions={<>
      <Button onClick={() => setEvent(null)}><CalendarDaysIcon className="size-5" aria-hidden />{t("Add event")}</Button>
      <AddButton kind="" onAdd={(k) => setEdit({ kind: k, row: null, defaults: k === "task" ? { due: day } : { scheduled_at: day } })} />
    </>} />
    {edit && <WorkForm key={`${edit.kind}${edit.row?.id ?? "new"}`} kind={edit.kind} row={edit.row} defaults={edit.defaults} onDone={() => { setEdit(undefined); refresh() }} />}
    {event !== undefined && (event && event.uid && !event.uid.startsWith("nyx-")
      ? <Panel title={event.title} actions={[{ label: "Close", onClick: () => setEvent(undefined) }]}>
          <p className="text-fg2">{[fmt.date(event.due), timePart(event.due)].filter(Boolean).join(" · ")}</p>
          {event.description && <div className="mt-2 max-w-3xl text-[13px]"><Markdown source={event.description} /></div>}
          <p className="mt-3 text-xs text-fg3">{t("Made in another calendar app: change it there, Nyx follows.")}</p>
        </Panel>
      : <EventForm key={event?.id ?? `new${day}`} row={event} day={day} onDone={() => { setEvent(undefined); refresh() }} />)}
    <ErrorNote>{error || events.error}</ErrorNote>
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
      <section aria-label={t("Calendar")} className="rounded-panel border border-line bg-surface">
        <header className="flex items-center gap-2 border-b border-line px-5 py-2">
          <h2 className="flex-1 text-[15px] font-medium first-letter:uppercase">{month.toLocaleDateString(lang, { month: "long", year: "numeric" })}</h2>
          <Button onClick={goToday}>{t("Today")}</Button>
          <IconButton label="Previous month" icon={ChevronLeftIcon} onClick={() => shift(-1)} />
          <IconButton label="Next month" icon={ChevronRightIcon} onClick={() => shift(1)} />
        </header>
        <div className="grid grid-cols-7 border-b border-line text-center text-xs text-fg3">{weekdays.map((w) => <div key={w} className="py-1.5">{w}</div>)}</div>
        <div className="grid grid-cols-7">
          {cells.map((d, i) => {
            const iso = isoDay(d), items = on(iso), out = d.getMonth() !== month.getMonth()
            return (
              <div key={iso} role="button" tabIndex={0} aria-pressed={iso === day} aria-label={t("{day}, {n} items", { day: d.toLocaleDateString(lang, { dateStyle: "full" }), n: items.length })}
                onClick={() => setDay(iso)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setDay(iso) } }}
                className={`flex min-h-[max(7rem,calc((100dvh-18rem)/6))] min-w-0 cursor-pointer flex-col gap-0.5 p-1 outline-none max-md:min-h-16 ${i % 7 ? "border-l border-line" : ""} ${i >= 7 ? "border-t border-line" : ""} ${iso === day ? "bg-accent-soft/40" : "hover:bg-raised/50"} focus-visible:outline-2 focus-visible:outline-accent`}>
                <span className={`mb-0.5 grid size-6 place-items-center rounded-full text-xs ${iso === today ? "bg-accent font-medium text-accent-ink" : out ? "text-fg3" : "text-fg2"}`}>{d.getDate()}</span>
                <div className="flex min-w-0 flex-col gap-0.5 max-md:hidden">
                  {items.slice(0, 3).map(chip)}
                  {items.length > 3 && <span className="px-1 text-xs text-fg3">{t("{n} more", { n: items.length - 3 })}</span>}
                </div>
                {items.length > 0 && <span className="flex gap-0.5 px-1 md:hidden" aria-hidden>{items.slice(0, 4).map((e) => <span key={e.key} className={`size-1.5 rounded-full ${e.event ? "bg-accent" : "bg-fg3"}`} />)}</span>}
              </div>
            )
          })}
        </div>
      </section>
      <Panel title={new Date(`${day}T12:00:00`).toLocaleDateString(lang, { weekday: "long", day: "numeric", month: "long" })} flush>
        {picked.length === 0 ? <div className="px-5 pb-5"><Empty>{t("Nothing on this day.")}</Empty></div> : (
          <ul className="divide-y divide-line">
            {picked.map((e) => { const I = e.icon; return (
              <li key={e.key}>
                <button type="button" onClick={e.open} className="flex w-full items-center gap-3 px-5 py-2 text-left hover:bg-raised">
                  <I className={`size-4 shrink-0 ${e.event ? "text-accent" : "text-fg3"}`} aria-hidden />
                  <span className={`min-w-0 flex-1 truncate ${e.done ? "text-fg3 line-through" : e.late ? "text-crit" : ""}`}>{e.title}</span>
                  <span className="text-xs text-fg3">{e.time || (e.event ? t("All day") : "")}</span>
                </button>
              </li>
            ) })}
          </ul>
        )}
        <div className="flex flex-wrap gap-2 border-t border-line px-5 py-3">
          <Button onClick={() => setEvent(null)}><PlusIcon className="size-5" aria-hidden />{t("Event")}</Button>
          <Button onClick={() => setEdit({ kind: "task", row: null, defaults: { due: day } })}><PlusIcon className="size-5" aria-hidden />{t("Task")}</Button>
        </div>
      </Panel>
    </div>
  </>
}

/** What got done, newest first, by month: the homelab's logbook. */
export function Journal() {
  const { all, reload, error } = useWork()
  const [edit, setEdit] = useState<{ kind: Kind; row: any }>()
  const done = sortRows(all.filter((w) => !w.open && closedOn(w)), closedOn, true)
  const groups = new Map<string, WorkItem[]>()
  for (const w of done) {
    const month = new Date(dayOf(closedOn(w))).toLocaleDateString(undefined, { month: "long", year: "numeric" })
    groups.set(month, [...(groups.get(month) ?? []), w])
  }
  return <>
    <PageHeader title={t("Journal")} subtitle={t("{n} finished", { n: done.length })} onRefresh={reload} />
    {edit && <WorkForm key={edit.row.id} kind={edit.kind} row={edit.row} onDone={() => { setEdit(undefined); reload() }} />}
    <Section>
      <ErrorNote>{error}</ErrorNote>
      <div className="grid items-start gap-5 min-[1900px]:grid-cols-2"><Timeline groups={[...groups]} empty="Nothing finished yet. Work that is done, deployed or decided lands here, by month." onOpen={(w) => setEdit({ kind: w.kind, row: w.row })} /></div>
    </Section>
  </>
}

const same = (a?: string, b?: string) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase()

/** On a device's page: what was done to it and what is planned, as GLPI's intervention history. */
export function DeviceInterventions({ name }: { name: string }) {
  const { data, reload, error } = useApi("/api/c/interventions?sort=-scheduled_at&perPage=500", { poll: false })
  const [edit, setEdit] = useState<any | null | undefined>()
  const rows = (data?.items ?? []).filter((x: any) => same(x.asset, name)).map(fromIntervention)
  const done = () => { setEdit(undefined); reload() }
  return <>
    {edit !== undefined && <WorkForm key={edit?.id ?? "new"} kind="intervention" row={edit} defaults={{ asset: name }} onDone={done} />}
    <Panel title={t(rows.length === 1 ? "{n} intervention" : "{n} interventions", { n: rows.length })} flush loading={!data && !error} actions={[{ label: "Add intervention", onClick: () => setEdit(null) }]}>
      <ErrorNote>{error}</ErrorNote>
      {rows.length === 0 ? <div className="px-5 pb-5"><Empty>{t("No intervention yet. Plan a repair, an upgrade or a check, then write down what was done.")}</Empty></div> : (
        <Table head={["Intervention", "Type", "State", "Date", ""]}>
          {rows.map((w: WorkItem) => (
            <tr key={w.id}>
              <Td className={w.open ? "font-medium" : "text-fg2"}><button type="button" className="min-h-9 text-left hover:text-accent" onClick={() => setEdit(w.row)}>{w.title}</button></Td>
              <Td className="text-fg2">{w.from ? t(w.from) : "—"}</Td>
              <Td><StateSelect item={w} onMove={async (s) => { await moveTo(w, s); reload() }} /></Td>
              <Td className="text-[13px]">{w.open ? <Due item={w} /> : <span className="text-fg2">{fmt.date(w.row.done_at || w.due)}</span>}</Td>
              <Td className="w-12 text-right"><IconButton label={t("Edit {name}", { name: w.title })} icon={PencilSquareIcon} onClick={() => setEdit(w.row)} /></Td>
            </tr>
          ))}
        </Table>
      )}
    </Panel>
  </>
}
