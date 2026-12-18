import { useState } from "react"
import { Button, Panel } from "../ui/components"
import { api, type Measure, useApi } from "../ui/lib"
import { t } from "../ui/i18n"

export const MEASURES: [Measure, string, string][] = [["cpu", "CPU", "%"], ["mem", "Memory", "%"], ["swap", "Swap", "%"], ["disk", "Disk space", "%"], ["temp", "Temperature", "°C"]]
const HEAD = [["warn", "Warning from"], ["crit", "Critical from"]]

/** One row per measure, its warning and critical level. `inherited` shows in grey where a field is empty. */
export function LevelTable({ value, onChange, inherited }: { value: Record<string, any>; onChange: (v: Record<string, any>) => void; inherited?: any }) {
  return (
    <div className="overflow-hidden rounded-box border border-line">
      <table className="w-full">
        <thead className="border-b border-line bg-raised text-left text-[13px] text-fg2">
          <tr><th scope="col" className="px-3 py-2 font-medium max-sm:px-2">{t("Measure")}</th>{HEAD.map(([k, label]) => <th key={k} scope="col" className="w-1/3 px-3 py-2 font-medium max-sm:px-2">{t(label)}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-line">
          {MEASURES.map(([m, label, unit]) => (
            <tr key={m}>
              <th scope="row" className="px-3 py-1.5 text-left font-normal max-sm:px-2">{t(label)}</th>
              {HEAD.map(([l, head]) => {
                const k = `${m}_${l}`, bad = Number(value[`${m}_warn`]) > Number(value[`${m}_crit`] || Infinity)
                return (
                  <td key={l} className="px-3 py-1.5 max-sm:px-2">
                    <span className="flex items-center gap-2 max-sm:gap-1">
                      <input type="number" min={inherited ? 0 : 1} max={m === "temp" ? 200 : 100} step="any" required={!inherited} aria-label={`${t(label)}, ${t(head)}`} aria-invalid={bad}
                        className={`h-9 w-20 rounded-control border bg-raised px-2 text-right tabular-nums placeholder:text-fg3 max-sm:h-11 max-sm:w-15 max-sm:text-base ${bad ? "border-crit" : "border-line2 hover:border-fg3"}`}
                        value={value[k] ?? ""} placeholder={inherited?.[k] != null ? String(inherited[k]) : ""} onChange={(e) => onChange({ ...value, [k]: e.target.value })} />
                      <span className="text-fg3">{unit}</span>
                    </span>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function ThresholdSettings() {
  const { data, error, reload } = useApi<any>("/api/settings/thresholds", { poll: false })
  const [form, setForm] = useState<Record<string, any>>()
  const [note, setNote] = useState("")
  const value = form ?? data ?? {}
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    const body = Object.fromEntries(MEASURES.flatMap(([m]) => ["warn", "crit"].map((l) => [`${m}_${l}`, Number(value[`${m}_${l}`])])))
    try { await api("/api/settings/thresholds", { method: "PUT", body }); setNote(t("Saved.")); setForm(undefined); reload() } catch (err) { setNote((err as Error).message) }
  }
  return (
    <Panel title={t("Thresholds")} help="CPU and memory are averaged over five minutes, so that a short peak stays quiet. Memory past its critical level is said at once. A host can have its own levels, in its alert settings.">
      <form onSubmit={save} className="flex flex-col gap-4">
        <LevelTable value={value} onChange={(v) => { setForm(v); setNote("") }} />
        <div className="flex items-center gap-3"><Button type="submit" disabled={!data}>{t("Save")}</Button><span role="status" className="text-[13px] text-fg2">{note || error}</span></div>
      </form>
    </Panel>
  )
}
