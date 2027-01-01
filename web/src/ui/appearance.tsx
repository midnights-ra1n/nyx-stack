import { ChevronDownIcon, ChevronUpIcon } from "@heroicons/react/24/outline"
import { useState } from "react"
import { ask, Button, Check, ErrorNote, IconButton, Input, Panel, Select } from "./components"
import { REFRESH, setRefresh, useApi, useRefresh } from "./lib"
import { ACCENTS, arrange, type Look, MAX_TABS, ownLook, phoneTabs, resetLook, setLook, shareLook, SIZES, useLook } from "./look"
import { type NavConfig, useNavConfig } from "./shell"
import { t } from "./i18n"

const THEME_NAMES: Record<string, string> = { nyx: "Nyx dark", graphite: "Graphite", black: "Black", light: "Light", auto: "Same as the device" }
const ACCENT_NAMES: Record<string, string> = { "": "The theme's own", blue: "Blue", teal: "Teal", green: "Green", violet: "Violet", pink: "Pink" }

/** Every page of the menu, those merged under an entry too. */
const pagesOf = (nav: NavConfig) => nav.groups.flatMap((g) => g.items.flatMap((i) => [{ value: i.to, label: i.label, group: g.label }, ...(i.sub ?? []).map((s) => ({ value: s.to, label: s.label, group: g.label }))]))

/** Kept on this device, over what the server shares with all of them. */
export function AppearanceSettings() {
  const ms = useRefresh(), look = useLook(), nav = useNavConfig()
  const { data: status } = useApi("/api/auth/status", { poll: false })
  const [note, setNote] = useState("")
  const [error, setError] = useState("")
  const admin = !!status && status.role !== "viewer"
  const reset = () => {
    Object.keys(localStorage).filter((k) => k.startsWith("nyx.layout.")).forEach((k) => localStorage.removeItem(k))
    setNote("Every page is back to its default layout.")
  }
  const share = async (part: Partial<Look>, done: string) => {
    setError(""); setNote("")
    try { await shareLook(part); setNote(done) } catch (e) { setError((e as Error).message) }
  }
  const shareAll = async () => {
    if (!(await ask("Give this look and this menu to every device that has not chosen its own?", { action: "Share" }))) return
    const { name: _, ...mine } = look
    await share(mine, "Shared with every device.")
  }
  const pages = nav ? pagesOf(nav) : []
  return (
    <>
      <Panel title={t("Appearance on this device")}>
        <div className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Select label="Theme" value={look.theme} onChange={(e) => setLook({ theme: e.target.value })} options={Object.entries(THEME_NAMES).map(([value, label]) => ({ value, label }))} />
            <Select label="Accent colour" value={look.accent} onChange={(e) => setLook({ accent: e.target.value })} options={["", ...Object.keys(ACCENTS)].map((value) => ({ value, label: ACCENT_NAMES[value] }))} />
            <Select label="Size of text and controls" value={String(look.size)} onChange={(e) => setLook({ size: Number(e.target.value) })} options={SIZES.map((v) => ({ value: String(v), label: `${v} %`, raw: true }))} />
            <Select label="Auto-refresh" value={String(ms)} onChange={(e) => setRefresh(Number(e.target.value))} options={REFRESH.map(([v, l]) => ({ value: String(v), label: l }))} hint="Pages stop refreshing while their tab is hidden." />
            {pages.length > 0 && <Select label="Page shown when opening" value={pages.some((p) => p.value === look.start) ? look.start : "/"} onChange={(e) => setLook({ start: e.target.value })} options={pages} />}
          </div>
          <Check label="Compact tables and menu" hint="More rows on the screen. Phones keep rows large enough to touch." checked={look.compact} onChange={(e) => setLook({ compact: e.target.checked })} />
          <Check label="No animations" checked={look.still} onChange={(e) => setLook({ still: e.target.checked })} />
          <div className="flex flex-wrap items-center gap-3">
            {admin && <Button onClick={shareAll}>{t("Use on every device")}</Button>}
            {ownLook() && <Button variant="ghost" onClick={() => { resetLook(); setNote("This device follows the shared look again.") }}>{t("Back to the shared look")}</Button>}
            <Button variant="ghost" onClick={reset}>{t("Reset all page layouts")}</Button>
          </div>
          <ErrorNote>{error}</ErrorNote>
          {note && <p role="status" className="text-[13px] text-fg2">{t(note)}</p>}
        </div>
      </Panel>
      {nav && <MenuSettings nav={nav} look={look} />}
      {admin && <NameSettings key={look.name} look={look} save={(name) => share({ name }, "Saved.")} />}
    </>
  )
}

function MenuSettings({ nav, look }: { nav: NavConfig; look: Look }) {
  // All of them, in the order shown: the hidden ones are here to come back.
  const groups = arrange(nav.groups, { hidden: [], order: look.order })
  const all = groups.flatMap((g) => g.items.map((i) => i.to))
  const move = (to: string, by: number) => {
    const next = [...all], at = next.indexOf(to)
    ;[next[at], next[at + by]] = [next[at + by], next[at]]
    setLook({ order: next })
  }
  const pages = pagesOf(nav), known = pages.map((p) => p.value)
  const tabs = phoneTabs(look.tabs, known, nav.tabs)
  const pick = (at: number, to: string) => setLook({ tabs: (at < tabs.length ? tabs.map((x, i) => (i === at ? to : x)) : [...tabs, to]).filter((x, i, l) => x && l.indexOf(x) === i) })
  return (
    <Panel title={t("Menu on this device")}>
      <div className="flex flex-col gap-4">
        <p className="text-fg2">{t("Order the entries and take out those you do not use. A hidden page stays within reach of Go to. The desktop app has a menu of its own.")}</p>
        {groups.map((g) => (
          <div key={g.label} role="group" aria-label={t(g.label)}>
            <p className="mb-1 text-xs font-medium text-fg3">{t(g.label)}</p>
            <ul className="divide-y divide-line rounded-box border border-line">
              {g.items.map((i, n) => {
                const I = i.icon, off = look.hidden.includes(i.to), name = t(i.label)
                return (
                  <li key={i.to} className="flex items-center gap-2 py-1 pr-2 pl-4">
                    <I className="size-5 shrink-0 text-fg2" aria-hidden />
                    <span className={`flex-1 ${off ? "text-fg3" : ""}`}>{name}</span>
                    <IconButton label={t("Move {name} up", { name })} icon={ChevronUpIcon} disabled={n === 0} onClick={() => move(i.to, -1)} />
                    <IconButton label={t("Move {name} down", { name })} icon={ChevronDownIcon} disabled={n === g.items.length - 1} onClick={() => move(i.to, 1)} />
                    <input type="checkbox" className="switch" aria-label={t("Show {name} in the menu", { name })} checked={!off} disabled={i.to === "/"} onChange={(e) => setLook({ hidden: e.target.checked ? look.hidden.filter((x) => x !== i.to) : [...look.hidden, i.to] })} />
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
        <fieldset>
          <legend className="mb-1 text-xs font-medium text-fg3">{t("Tabs at the bottom of a phone")}</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            {Array.from({ length: Math.min(tabs.length + 1, MAX_TABS) }, (_, n) => (
              <Select key={n} label={`${t("Tab")} ${n + 1}`} value={tabs[n] ?? ""} onChange={(e) => pick(n, e.target.value)} options={[...(tabs.length > 1 || n > 0 ? [{ value: "", label: "None" }] : []), ...pages]} />
            ))}
          </div>
        </fieldset>
      </div>
    </Panel>
  )
}

function NameSettings({ look, save }: { look: Look; save: (name: string) => void }) {
  const [name, setName] = useState(look.name)
  return (
    <Panel title={t("Name of this install")}>
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); save(name) }}>
        <Input label="Name" value={name} maxLength={40} placeholder="Nyx" onChange={(e) => setName(e.target.value)} hint="Shown under the logo and in the browser's tab, to everyone. Handy with more than one install." />
        <div><Button type="submit" disabled={name.trim() === look.name}>{t("Save")}</Button></div>
      </form>
    </Panel>
  )
}
