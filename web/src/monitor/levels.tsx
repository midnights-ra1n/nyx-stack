import { useState } from "react"
import { Button, Check, Panel, Skeleton } from "../ui/components"
import { api, useApi } from "../ui/lib"
import { t } from "../ui/i18n"

/** What a host can alert on, as the monitor names its checks. Those with a `unit` have levels. */
export interface Alert { key: string; label: string; hint: string; unit?: string; max?: number; low?: boolean }
export const ALERTS: Alert[] = [
  { key: "offline", label: "Not responding", hint: "No report from the agent." },
  { key: "cpu", label: "CPU", hint: "Share of the processor in use.", unit: "%", max: 100 },
  { key: "iowait", label: "CPU waiting for disks", hint: "I/O wait: high when the storage cannot keep up.", unit: "%", max: 100 },
  { key: "steal", label: "CPU taken by the hypervisor", hint: "Steal: time the server gave to other virtual machines.", unit: "%", max: 100 },
  { key: "mem", label: "Memory", hint: "Past its critical level, it is said at once.", unit: "%", max: 100 },
  { key: "swap", label: "Swap", hint: "Share of the swap in use.", unit: "%", max: 100 },
  { key: "disk", label: "Disk space", hint: "Any file system, and one that will be full within a week.", unit: "%", max: 100 },
  { key: "inodes", label: "Inodes", hint: "Files a file system can still hold, even with space left.", unit: "%", max: 100 },
  { key: "net", label: "Network", hint: "Received and sent, together.", unit: "MB/s", max: 100000 },
  { key: "gpu", label: "GPU", hint: "The busiest graphics card.", unit: "%", max: 100 },
  { key: "temp", label: "Temperature", hint: "The hottest sensor.", unit: "°C", max: 200 },
  { key: "load1", label: "Load over 1 minute", hint: "Processes running or waiting. Compare it to the number of cores.", unit: "", max: 1000 },
  { key: "load5", label: "Load over 5 minutes", hint: "Processes running or waiting. Compare it to the number of cores.", unit: "", max: 1000 },
  { key: "load15", label: "Load over 15 minutes", hint: "Processes running or waiting. Compare it to the number of cores.", unit: "", max: 1000 },
  { key: "battery", label: "Battery", hint: "Charge of the machine's battery and of its UPS, when it drops.", unit: "%", max: 100, low: true },
  { key: "ups", label: "UPS on battery", hint: "A power cut, a low battery or one to replace." },
  { key: "smart", label: "Disk health (SMART, ZFS, RAID, Btrfs)", hint: "A disk wearing out or failing, a degraded pool." },
  { key: "services", label: "Failed services", hint: "A systemd service that failed." },
  { key: "containers", label: "Containers", hint: "Stopped with an error, restarting or unhealthy." },
  { key: "vpn", label: "VPN tunnels down", hint: "A tunnel that was up." },
  { key: "updates", label: "Updates available", hint: "System packages and container images." },
  { key: "reboot", label: "Restart required", hint: "A kernel or system library update waits for it." },
]

/** The number fields an alert has once on. */
export const fieldsOf = (a: Alert) => (a.key === "offline" ? ["offline_min"] : a.unit != null ? [`${a.key}_warn`, `${a.key}_crit`, `${a.key}_min`] : [])
export const NUMBERS = ALERTS.flatMap(fieldsOf)

/** The body to send: the checks on, and each number, 0 where the field is empty. */
export const alertBody = (checks: string[], num: Record<string, unknown>) => ({ checks, ...Object.fromEntries(NUMBERS.map((k) => [k, Number(num[k]) || 0])) })
export const sameChecks = (a: string[], b: string[]) => a.length === b.length && a.every((c) => b.includes(c))

/** One alert per row: a switch, then its levels and how long it is averaged. `inherited` shows in grey where a field is empty. */
export function AlertList({ checks, onChecks, num, onNum, inherited, shown = ALERTS }: {
  checks: string[]; onChecks: (c: string[]) => void; num: Record<string, any>; onNum: (v: Record<string, any>) => void; inherited?: Record<string, any>; shown?: Alert[]
}) {
  const field = (a: Alert, k: string, label: string, unit: string, min: number, max: number, bad = false) => (
    <label key={k} className="flex flex-col gap-1 text-xs text-fg3">
      {t(label)}
      <span className="flex items-center gap-1.5">
        <input type="number" min={inherited ? 0 : min} max={max} step={k.endsWith("_min") ? 1 : "any"} required={!inherited} aria-label={`${t(a.label)}, ${t(label)}`} aria-invalid={bad}
          className={`h-9 w-20 rounded-control border bg-raised px-2 text-right text-sm text-fg tabular-nums placeholder:text-fg3 max-sm:h-11 max-sm:w-16 max-sm:text-base ${bad ? "border-crit" : "border-line2 hover:border-fg3"}`}
          value={num[k] ?? ""} placeholder={inherited?.[k] != null ? String(inherited[k]) : ""} onChange={(e) => onNum({ ...num, [k]: e.target.value })} />
        <span className="w-8 text-[13px]">{unit}</span>
      </span>
    </label>
  )
  return (
    <ul className="divide-y divide-line rounded-box border border-line">
      {shown.map((a) => {
        const on = checks.includes(a.key)
        const at = (l: string) => Number(num[`${a.key}_${l}`] || inherited?.[`${a.key}_${l}`] || 0)
        const bad = a.low ? at("warn") < at("crit") : at("warn") > at("crit")
        return (
          <li key={a.key} className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2.5 max-sm:px-3">
            <div className="min-w-60 flex-1"><Check label={a.label} hint={a.hint} checked={on} onChange={(e) => onChecks(e.target.checked ? [...checks, a.key] : checks.filter((c) => c !== a.key))} /></div>
            {on && a.key === "offline" && <div className="flex">{field(a, "offline_min", "For", "min", 0, 10080)}</div>}
            {on && a.unit != null && (
              <div className="flex flex-wrap gap-x-3 gap-y-2">
                {field(a, `${a.key}_warn`, a.low ? "Warning under" : "Warning from", a.unit, 0.1, a.max!, bad)}
                {field(a, `${a.key}_crit`, a.low ? "Critical under" : "Critical from", a.unit, 0.1, a.max!, bad)}
                {field(a, `${a.key}_min`, "Average over", "min", 1, 60)}
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

export function ThresholdSettings() {
  const { data, error, reload } = useApi<any>("/api/settings/thresholds", { poll: false })
  const [form, setForm] = useState<Record<string, any>>()
  const [overwrite, setOverwrite] = useState(false)
  const [note, setNote] = useState("")
  const value = form ?? data ?? {}
  const edit = (v: Record<string, any>) => { setForm({ ...value, ...v }); setNote("") }
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    // A field of an alert turned off is not on screen: it keeps its value.
    const body = { ...alertBody(value.checks, value), overwrite }
    try { await api("/api/settings/thresholds", { method: "PUT", body }); setNote(t("Saved.")); setForm(undefined); setOverwrite(false); reload() } catch (err) { setNote((err as Error).message) }
  }
  return (
    <Panel title={t("Alerts of all hosts")} help="Each alert has a switch, a warning and a critical level, and the minutes it is averaged over: at 1, the last report is enough. A host can have its own, in its alert settings. The levels of CPU, memory, swap, disks and temperature also colour the pages, even with their alert off.">
      {!data ? error ? <p className="text-crit">{error}</p> : <Skeleton lines={8} /> : (
        <form onSubmit={save} className="flex flex-col gap-4">
          <AlertList checks={value.checks ?? []} onChecks={(checks) => edit({ checks })} num={value} onNum={edit} />
          <Check label="Overwrite what hosts set for themselves" hint="Every host then follows this list. The names each one ignores stay." checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
          <div className="flex items-center gap-3"><Button type="submit" variant="primary">{t("Save")}</Button><span role="status" className="text-[13px] text-fg2">{note || error}</span></div>
        </form>
      )}
    </Panel>
  )
}
