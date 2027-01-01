import { ArrowDownIcon, ArrowUpIcon, PlusIcon, TrashIcon } from "@heroicons/react/24/outline"
import { useState } from "react"
import { ask, Button, Empty, ErrorNote, IconButton, Modal } from "../ui/components"
import { t } from "../ui/i18n"
import { api, useApi } from "../ui/lib"

export interface WorkCategory { id: string; name: string; color: string; position: number }

const COLORS = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"]
const colorOf = (c: WorkCategory) => `var(--color-${COLORS.includes(c.color) ? c.color : "s1"})`
/** What most homelabs sort their work into, to start from. Created in the reader's language. */
const USUAL = ["Network", "Storage", "Security", "Backups", "Hardware", "Services"]

export function useCategories() {
  const { data, reload } = useApi("/api/c/work_categories?sort=position,name&perPage=200", { poll: false })
  return { cats: (data?.items ?? []) as WorkCategory[], reload }
}

/** For a `Select`: names are the user's, never translated. */
export const categoryChoices = (cats: WorkCategory[]) => cats.map((c) => ({ value: c.id, label: c.name, raw: true }))

export const CategoryDot = ({ cat }: { cat: WorkCategory }) => <span className="size-2.5 shrink-0 rounded-sm" style={{ background: colorOf(cat) }} aria-hidden />

export function CategoryBadge({ cat, onPick }: { cat?: WorkCategory; onPick?: (id: string) => void }) {
  if (!cat) return null
  const look = "inline-flex max-w-44 items-center gap-1.5 text-xs font-normal text-fg2"
  const body = <><CategoryDot cat={cat} /><span className="truncate">{cat.name}</span></>
  return onPick ? <button type="button" title={t("Show only {tag}", { tag: cat.name })} className={`${look} hover:text-fg`} onClick={(e) => { e.stopPropagation(); onPick(cat.id) }}>{body}</button> : <span className={look}>{body}</span>
}

/** Adds, renames, colours, orders and deletes the categories. `used` counts the work in each. */
export function CategoryManager({ cats, used, onClear, onClose, reload }: { cats: WorkCategory[]; used: (id: string) => number; /** Takes every item out of a category about to go. */ onClear: (id: string) => Promise<unknown>; onClose: () => void; reload: () => void }) {
  const [name, setName] = useState("")
  const [error, setError] = useState("")
  const run = async (f: () => Promise<unknown>) => { setError(""); try { await f() } catch (e) { setError((e as Error).message) } reload() }
  const patch = (c: WorkCategory, body: Partial<WorkCategory>) => api(`/api/c/work_categories/${c.id}`, { method: "PATCH", body })
  const create = (label: string, i: number) => api("/api/c/work_categories", { body: { name: label, color: COLORS[i % COLORS.length], position: i } })
  const add = (e: React.FormEvent) => {
    e.preventDefault()
    const label = name.trim()
    if (!label) return
    if (cats.some((c) => c.name.toLowerCase() === label.toLowerCase())) return setError(t("There is a category of this name already."))
    run(async () => { await create(label, cats.length); setName("") })
  }
  const rename = (c: WorkCategory, v: string) => { if (v.trim() && v.trim() !== c.name) run(() => patch(c, { name: v.trim() })) }
  // Positions are rewritten from the new order, so gaps and ties from older edits go away.
  const shift = (i: number, by: number) => run(() => {
    const order = [...cats]
    ;[order[i], order[i + by]] = [order[i + by], order[i]]
    return Promise.all(order.map((c, n) => c.position !== n && patch(c, { position: n })))
  })
  const remove = async (c: WorkCategory) => {
    if (await ask(t("Delete the category {name}? Its work stays, without a category.", { name: c.name }), { action: "Delete", danger: true }))
      run(async () => { await onClear(c.id); await api(`/api/c/work_categories/${c.id}`, { method: "DELETE" }) })
  }
  return (
    <Modal title="Work categories" onClose={onClose}>
      <p className="text-fg2">{t("One category per task, intervention, deployment or decision. Tags stay for everything else.")}</p>
      {cats.length === 0 ? (
        <div className="flex flex-col items-start gap-3">
          <Empty>{t("No category yet.")}</Empty>
          <Button onClick={() => run(async () => { for (const [i, label] of USUAL.entries()) await create(t(label), i) })}>{t("Add the usual ones")}</Button>
        </div>
      ) : (
        <ul className="divide-y divide-line rounded-box border border-line">
          {cats.map((c, i) => (
            <li key={c.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <input key={c.name} aria-label={t("Name")} defaultValue={c.name} onBlur={(e) => rename(c, e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur() }}
                className="field h-9 max-sm:h-11 min-w-32 flex-1 rounded-control border border-line2 bg-raised px-3" />
              <span className="text-xs text-fg3">{used(c.id)}</span>
              <fieldset className="flex items-center gap-1">
                <legend className="sr-only">{t("Colour of {name}", { name: c.name })}</legend>
                {COLORS.map((s, n) => (
                  <button key={s} type="button" aria-label={t("Colour {n}", { n: n + 1 })} aria-pressed={c.color === s} onClick={() => run(() => patch(c, { color: s }))}
                    className={`size-5 rounded-sm border-2 max-sm:size-7 ${c.color === s ? "border-fg" : "border-transparent"}`} style={{ background: `var(--color-${s})` }} />
                ))}
              </fieldset>
              <span className="flex">
                <IconButton label="Move up" icon={ArrowUpIcon} disabled={i === 0} onClick={() => shift(i, -1)} />
                <IconButton label="Move down" icon={ArrowDownIcon} disabled={i === cats.length - 1} onClick={() => shift(i, 1)} />
                <IconButton label="Delete" icon={TrashIcon} onClick={() => remove(c)} />
              </span>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={add} className="flex gap-2">
        <input aria-label={t("New category")} placeholder={t("New category")} value={name} onChange={(e) => setName(e.target.value)} className="field h-9 max-sm:h-11 min-w-0 flex-1 rounded-control border border-line2 bg-raised px-3 placeholder:text-fg3" />
        <Button type="submit" disabled={!name.trim()}><PlusIcon className="size-5" aria-hidden />{t("Add")}</Button>
      </form>
      <ErrorNote>{error}</ErrorNote>
    </Modal>
  )
}
