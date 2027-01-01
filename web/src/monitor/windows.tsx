import { PencilSquareIcon, PlusIcon, TrashIcon } from "@heroicons/react/24/outline"
import { useState } from "react"
import { ask, Button, Check, Empty, ErrorNote, IconButton, Input, Modal, Panel, Select, Status, Table, Td } from "../ui/components"
import { api, useApi } from "../ui/lib"
import { PageHeader } from "../ui/shell"
import { splitTags, TagInput } from "../ui/tags"
import { lang, t } from "../ui/i18n"

const REPEAT: Record<string, string> = { "": "Once", daily: "Every day", weekly: "Every week", monthly: "Every month" }
const LENGTHS = [15, 30, 60, 120, 240, 480, 1440]
const when = (s: number) => new Date(s * 1000).toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" })
/** 90 min as 1 h 30. */
export const length = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${String(m % 60).padStart(2, "0")}` : ""}`)

function soon() {
  const d = new Date(Date.now() + 3600e3)
  d.setMinutes(0)
  return new Date(d.getTime() - d.getTimezoneOffset() * 60e3).toISOString().slice(0, 16)
}

function Pick({ legend, rows, picked, onChange }: { legend: string; rows: any[]; picked: string[]; onChange: (ids: string[]) => void }) {
  return (
    <fieldset>
      <legend className="mb-1 text-[13px] text-fg2">{t(legend)}</legend>
      <div className="grid max-h-48 grid-cols-2 gap-x-4 overflow-y-auto max-sm:grid-cols-1">
        {rows.map((r) => <Check key={r.id} label={r.name} checked={picked.includes(r.id)} onChange={(e) => onChange(e.target.checked ? [...picked, r.id] : picked.filter((x) => x !== r.id))} />)}
      </div>
    </fieldset>
  )
}

function WindowForm({ row, hosts, probes, onDone }: { row: any | null; hosts: any[]; probes: any[]; onDone: () => void }) {
  const [f, setF] = useState({
    name: row?.name ?? "", start: row?.start ?? soon(), minutes: row?.minutes ?? 60, repeat: row?.repeat ?? "", everything: row?.everything ?? false,
    hosts: (row?.hosts ?? []) as string[], tags: row?.tags ?? "", probes: (row?.probes ?? []) as string[], enabled: row?.enabled ?? true,
  })
  const [error, setError] = useState("")
  const set = (part: Partial<typeof f>) => setF({ ...f, ...part })
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    try { await api(row ? `/api/c/maintenance_windows/${row.id}` : "/api/c/maintenance_windows", { method: row ? "PATCH" : "POST", body: f }); onDone() } catch (err) { setError((err as Error).message) }
  }
  const empty = !f.everything && !f.hosts.length && !f.probes.length && !splitTags(f.tags).length
  return (
    <Modal title={row ? "Edit maintenance" : "Plan maintenance"} onClose={onDone} wide>
      <form className="flex flex-col gap-4" onSubmit={save}>
        <div className="grid grid-cols-2 gap-4 max-sm:grid-cols-1">
          <Input label="Name" required value={f.name} placeholder={t("Nightly reboot of the NAS")} onChange={(e) => set({ name: e.target.value })} />
          <Select label="Repeat" value={f.repeat} onChange={(e) => set({ repeat: e.target.value })} options={Object.entries(REPEAT).map(([value, label]) => ({ value, label }))} />
          <Input label="Starts" type="datetime-local" required value={f.start} onChange={(e) => set({ start: e.target.value })} hint="In the time of the server." />
          <Select label="Lasts" value={String(f.minutes)} onChange={(e) => set({ minutes: Number(e.target.value) })} options={[...new Set([...LENGTHS, f.minutes])].sort((a, b) => a - b).map((m) => ({ value: String(m), label: length(m), raw: true }))} />
        </div>
        <Check label="Everything" hint="Every host and every probe." checked={f.everything} onChange={(e) => set({ everything: e.target.checked })} />
        {!f.everything && <>
          <Pick legend="Hosts, with what runs on them" rows={hosts} picked={f.hosts} onChange={(ids) => set({ hosts: ids })} />
          <TagInput label="Hosts with one of these tags" value={splitTags(f.tags)} known={[...new Set(hosts.flatMap((h) => h.tags ?? []))]} onChange={(v) => set({ tags: v.join(",") })} />
          {probes.length > 0 && <Pick legend="Probes" rows={probes} picked={f.probes} onChange={(ids) => set({ probes: ids })} />}
        </>}
        <Check label="Enabled" checked={f.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        <ErrorNote>{error}</ErrorNote>
        <div><Button variant="primary" type="submit" disabled={empty}>{t("Save")}</Button></div>
      </form>
    </Modal>
  )
}

/** Hosts and probes kept out of alerts at set times. */
export function Maintenance() {
  const list = useApi<any[]>("/api/maintenance", { every: 60_000 })
  const hosts = useApi<any[]>("/api/hosts", { poll: false }).data ?? []
  const probes = (useApi("/api/c/probes?sort=name&perPage=500", { poll: false }).data?.items ?? []) as any[]
  const [edit, setEdit] = useState<any | null | undefined>()
  const names = (ids: string[], rows: any[]) => (ids ?? []).map((id) => rows.find((r) => r.id === id)?.name).filter(Boolean)
  const what = (w: any) => (w.everything ? t("Everything") : [...names(w.hosts, hosts), ...splitTags(w.tags).map((x) => `#${x}`), ...names(w.probes, probes)].join(", ") || "—")
  const remove = async (w: any) => {
    if (!(await ask(t("Delete {name}?", { name: w.name }), { action: "Delete", danger: true }))) return
    await api(`/api/c/maintenance_windows/${w.id}`, { method: "DELETE" })
    list.reload()
  }
  return (
    <>
      <PageHeader title={t("Planned maintenance")} subtitle="Hosts and probes that raise no alert at set times. They stay measured." onRefresh={list.reload} actions={<Button variant="primary" onClick={() => setEdit(null)}><PlusIcon className="size-5" aria-hidden />{t("Plan maintenance")}</Button>} />
      <Panel title={t("Planned maintenance")} flush loading={!list.data && !list.error}>
        {list.data?.length ? (
          <Table head={["Name", "What", "When", "State", ""]}>
            {list.data.map((w) => (
              <tr key={w.id}>
                <Td className="font-medium">{w.name}</Td>
                <Td className="text-fg2">{what(w)}</Td>
                <Td className="text-fg2">{t(REPEAT[w.repeat ?? ""] ?? w.repeat)} · {length(w.minutes)}{w.next && <span className="text-fg3"> · {t("next {date}", { date: when(w.next) })}</span>}</Td>
                <Td>{w.until ? <Status level="info" label={t("Until {date}", { date: when(w.until) })} /> : <Status level="off" label={!w.enabled ? "Paused" : w.next ? "Planned" : "Over"} />}</Td>
                <Td className="text-right whitespace-nowrap">
                  <IconButton label="Edit" icon={PencilSquareIcon} onClick={() => setEdit(w)} />
                  <IconButton label="Delete" icon={TrashIcon} onClick={() => remove(w)} />
                </Td>
              </tr>
            ))}
          </Table>
        ) : list.data ? <div className="px-5 pb-5"><Empty>{t("Nothing planned. Plan the nightly reboot of a server, or the evening you move the switch.")}</Empty></div> : <ErrorNote>{list.error}</ErrorNote>}
      </Panel>
      {edit !== undefined && <WindowForm row={edit} hosts={hosts} probes={probes} onDone={() => { setEdit(undefined); list.reload() }} />}
    </>
  )
}
