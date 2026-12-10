import { Select } from "../ui/components"
import { lang, t } from "../ui/i18n"

/** Kept out of alerts: `until` in epoch seconds, 0 for without an end. */
export interface Mute { muted: boolean; until: number }

const HOUR = 3600
const FOR = [[HOUR, "For 1 hour"], [2 * HOUR, "For 2 hours"], [8 * HOUR, "For 8 hours"], [24 * HOUR, "For 1 day"], [7 * 24 * HOUR, "For 1 week"]] as const
const when = (s: number) => new Date(s * 1000).toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" })

/** What a pick of the list means, from now. `keep` leaves things as they are. */
export function muteOf(pick: string, now: number, current: Mute): Mute {
  if (pick === "keep") return current
  if (pick === "no") return { muted: false, until: 0 }
  return { muted: true, until: pick === "always" ? 0 : now + Number(pick) }
}

/** How long a host or a probe stays out of alerts. */
export function MuteSelect({ value, onChange, hint }: { value: Mute; onChange: (m: Mute) => void; hint: string }) {
  const at = !value.muted ? "no" : value.until ? "keep" : "always"
  const options = [
    { value: "no", label: "No, alert" },
    ...(at === "keep" ? [{ value: "keep", label: t("Until {date}", { date: when(value.until) }) }] : []),
    ...FOR.map(([s, label]) => ({ value: String(s), label })),
    { value: "always", label: "Until I turn it back on" },
  ]
  return <Select label="Keep out of alerts" hint={hint} value={at} onChange={(e) => onChange(muteOf(e.target.value, Math.floor(Date.now() / 1000), value))} options={options} />
}

export const mutedText = (until: number) => (until ? t("Excluded from alerts until {date}.", { date: when(until) }) : t("Excluded from alerts: nothing about this host opens an alert or sends a notification."))
