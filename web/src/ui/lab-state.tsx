import { t } from "./i18n"
import { type Level, levelSoft, levelText } from "./lib"
import { Link } from "./shell"

/** The lab's state from its open alerts, as the status pages and Home Assistant's card say it. */
export const labLevel = (o: { alerts?: number; alerts_crit?: number }): Level => (o.alerts_crit ? "crit" : o.alerts ? "warn" : "ok")

const WORDS: Record<string, string> = { ok: "All systems operational", warn: "Ongoing issues", crit: "Critical issues ongoing" }
// The dot holds still when all is well, blinks on issues and twice as fast on critical ones.
const BLINK: Record<string, string> = { warn: "lab-blink", crit: "lab-blink lab-blink-fast" }

/** A large state banner; `to` makes it a link to the alerts when something is wrong. */
export function LabState({ level, to }: { level: Level; to?: string }) {
  const body = <><span className={`size-3 shrink-0 rounded-full bg-current ${BLINK[level] ?? ""}`} aria-hidden />{t(WORDS[level])}</>
  const cls = `flex h-16 w-full items-center gap-3 rounded-xl px-6 text-lg font-medium ${levelSoft[level]} ${levelText[level]}`
  return level !== "ok" && to ? <Link to={to} className={`${cls} hover:brightness-125`}>{body}</Link> : <div role="status" className={cls}>{body}</div>
}
