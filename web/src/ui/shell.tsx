import { ArrowPathIcon, Cog6ToothIcon, EllipsisHorizontalIcon, LanguageIcon, MagnifyingGlassIcon, PencilSquareIcon, ChevronDownIcon, ChevronRightIcon, ChevronUpDownIcon } from "@heroicons/react/24/outline"
import { createRoot } from "react-dom/client"
import { type ReactNode, createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react"
import { Button, Dialogs, Dropdown, ErrorNote, type Icon, Input, Tabs } from "./components"
import { api, ApiError, AUTH_LOST, markUrl, REFRESH, setRefresh, useApi, useOnline, useRefresh, useStored } from "./lib"
import { isKey } from "./envelope"
import { lang, LANGS, setLang, t } from "./i18n"
import { arrange, loadLook, phoneTabs, startLook, useLook } from "./look"
import { setRelayKey } from "./relay"

// Router: the app has few, flat routes; history API is all it needs.
const subscribe = (l: () => void) => { addEventListener("popstate", l); return () => removeEventListener("popstate", l) }
export const usePath = () => useSyncExternalStore(subscribe, () => location.pathname)
let go = (to: string) => { history.pushState(null, "", to); dispatchEvent(new PopStateEvent("popstate")) }
export const navigate = (to: string) => go(to)
/** Where links lead on a page outside a server's own app: the desktop app's home. */
export const setNavigate = (f: (to: string) => void) => { go = f }

export function Link({ to, className, children, ...p }: { to: string; className?: string; children: ReactNode } & React.AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <a href={to} {...p} className={className} onClick={(e) => { if (!e.metaKey && !e.ctrlKey) { e.preventDefault(); navigate(to) } }}>{children}</a>
}

/** `quiet`: the badge is a plain count, not a problem to look at. */
export interface NavItem { to: string; label: string; icon: Icon; badge?: number; quiet?: boolean
  /** The entry's own tab among `sub`, when the menu's label covers them all. */
  page?: string
  /** Pages merged under this entry: each shows a row of tabs over them all, and keeps the entry lit. */
  sub?: { to: string; label: string }[] }
export interface NavConfig {
  name: string
  /** Which of the two servers this is, under the logo. */
  role: string
  groups: { label: string; items: NavItem[] }[]
  /** Four bottom-bar tabs on phones; the rest goes to the "More" sheet. */
  tabs: string[]
  footer?: ReactNode
  /** Records matching a search, for the command palette. */
  search?: (q: string) => Promise<Hit[]>
}

/** One result of the command palette: a page or a record. */
export interface Hit { label: string; sub?: string; to: string; icon?: Icon }

export const Logo = ({ className = "size-8" }: { className?: string }) => <img src={markUrl()} alt="" className={className} />

const isActive = (path: string, to: string) => (to === "/" ? path === "/" : path === to || path.startsWith(`${to}/`))
/** Whether an entry stands for the page, itself or one of the pages merged under it. */
const covers = (path: string, item: NavItem) => isActive(path, item.to) || !!item.sub?.some((s) => isActive(path, s.to))

/** The interface language, kept on this device. */
export function LangSelect({ className = "" }: { className?: string }) {
  return (
    <div className={className}>
      <Dropdown label="Language" value={lang} onChange={setLang} options={LANGS.map((l) => ({ ...l, raw: true }))} lead={<LanguageIcon className="size-5 shrink-0" aria-hidden />} textClass="max-lg:sr-only max-sm:not-sr-only"
        className="flex h-9 w-full items-center gap-2 rounded-control px-3 text-left text-fg2 hover:bg-raised hover:text-fg max-sm:h-11 [&>svg:last-child]:max-lg:hidden [&>svg:last-child]:max-sm:block" />
    </div>
  )
}

const NavContext = createContext<NavConfig | null>(null)
/** The whole menu, before this device arranged it. */
export const useNavConfig = () => useContext(NavContext)

function Search() {
  const [q, setQ] = useState("")
  return (
    <form role="search" onSubmit={(e) => { e.preventDefault(); if (q.trim()) navigate(`/search?q=${encodeURIComponent(q.trim())}`) }} className="relative w-full max-w-sm">
      <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-2 size-5 text-fg3" aria-hidden />
      <input aria-label={t("Search")} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Search…")} className="h-9 w-full rounded-control border border-line bg-surface pl-10 pr-4 placeholder:text-fg3 hover:border-line2" />
    </form>
  )
}

function SideEntry({ item, path }: { item: NavItem; path: string }) {
  const active = covers(path, item), I = item.icon
  return (
    <Link to={item.to} title={t(item.label)} aria-current={active ? "page" : undefined} className={`relative flex h-9 max-sm:h-11 items-center gap-3 rounded-control px-3 max-lg:justify-center ${active ? "bg-raised text-fg before:absolute before:-left-4 before:h-5 before:w-[3px] before:rounded-r-full before:bg-accent max-lg:before:-left-3" : "text-fg2 hover:bg-raised/60 hover:text-fg"}`}>
      <I className={`size-5 shrink-0 ${active ? "text-accent" : ""}`} aria-hidden />
      <span className="flex-1 max-lg:sr-only">{t(item.label)}</span>
      {!!item.badge && <span className={`rounded-full px-2 text-xs leading-5 tabular-nums max-lg:hidden ${item.quiet ? "bg-raised text-fg2" : "bg-crit-soft text-crit"}`}>{item.badge}</span>}
    </Link>
  )
}

/** 15 rem sidebar, 72 px icon rail from 640 to 1023 px; none in the desktop app, which has its own. */
function Sidebar({ nav, path, hidden }: { nav: NavConfig; path: string; hidden: boolean }) {
  const version = useApi<{ version: string }>("/api/system/version", { poll: false }).data?.version
  const [folded, setFolded] = useStored<string[]>("nyx.nav.folded", [])
  return (
    <aside className={`fixed inset-y-0 left-0 z-10 ${hidden ? "hidden" : "flex"} w-60 flex-col gap-4 border-r border-line bg-sidebar px-4 py-4 max-lg:w-[72px] max-lg:px-3 max-sm:hidden desktop:hidden`}>
      <Link to="/" className="flex h-10 items-center gap-3 px-1 max-lg:justify-center"><Logo className="size-7" /><span className="flex flex-col max-lg:sr-only"><span className="text-base leading-5 font-medium">{nav.name}</span><span className="text-xs text-fg3">{t(nav.role)}{version && <> · <span className="font-mono text-[11px]">v{version}</span></>}</span></span></Link>
      <hr className="-mx-4 border-line max-lg:-mx-3" aria-hidden />
      <nav className="flex flex-1 flex-col gap-6 overflow-y-auto" aria-label={t("Main")}>
        {nav.groups.map((g) => {
          // The group of the open page always shows; the rail always shows every entry.
          const open = !folded.includes(g.label) || g.items.some((i) => covers(path, i))
          return (
            <div key={g.label} className="flex flex-col gap-0.5">
              <button type="button" aria-expanded={open} onClick={() => setFolded(open ? [...folded, g.label] : folded.filter((x) => x !== g.label))}
                className="group flex items-center justify-between rounded-control px-3 pb-1.5 text-left text-xs font-medium text-fg3 hover:text-fg2 max-lg:sr-only">
                {t(g.label)}<ChevronDownIcon className={`size-3.5 transition ${open ? "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" : "-rotate-90"}`} aria-hidden />
              </button>
              <div className={`flex flex-col gap-0.5 ${open ? "" : "lg:hidden"}`}>{g.items.map((i) => <SideEntry key={i.to} item={i} path={path} />)}</div>
            </div>
          )
        })}
      </nav>
      <hr className="-mx-4 border-line max-lg:-mx-3" aria-hidden />
      <SideEntry item={{ to: "/settings", label: "Settings", icon: Cog6ToothIcon }} path={path} />
    </aside>
  )
}

const mac = typeof navigator !== "undefined" && /Mac|iP(hone|ad)/.test(navigator.platform)

/**
 * Ctrl+K (⌘K on a Mac) from anywhere: type to jump to a page or a record, arrows to move,
 * Enter to open. Pages first, then the records the server's `search` finds.
 */
function Palette({ nav, onClose }: { nav: NavConfig; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [q, setQ] = useState("")
  const [records, setRecords] = useState<Hit[]>([])
  const [at, setAt] = useState(0)
  useEffect(() => { ref.current?.showModal() }, [])
  useEffect(() => {
    const needle = q.trim()
    if (!nav.search || needle.length < 2) { setRecords([]); return }
    let live = true
    const timer = setTimeout(() => nav.search!(needle).then((r) => live && setRecords(r)).catch(() => live && setRecords([])), 150)
    return () => { live = false; clearTimeout(timer) }
  }, [q, nav])
  const needle = q.trim().toLowerCase()
  const pages: Hit[] = [...nav.groups.flatMap((g) => g.items.flatMap((i): Hit[] => [{ label: t(i.label), sub: t(g.label), to: i.to, icon: i.icon }, ...(i.sub ?? []).map((s) => ({ label: t(s.label), sub: t(i.label), to: s.to, icon: i.icon }))])), { label: t("Settings"), to: "/settings", icon: Cog6ToothIcon } as Hit]
    .filter((p) => !needle || p.label.toLowerCase().includes(needle) || p.sub?.toLowerCase().includes(needle))
  const hits = [...pages, ...records].slice(0, 40)
  const go = (h?: Hit) => { if (h) { ref.current?.close(); navigate(h.to) } }
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setAt((at + 1) % Math.max(hits.length, 1)) }
    else if (e.key === "ArrowUp") { e.preventDefault(); setAt((at - 1 + hits.length) % Math.max(hits.length, 1)) }
    else if (e.key === "Enter") { e.preventDefault(); go(hits[at]) }
  }
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()} aria-label={t("Go to")} className="mx-auto mt-[12vh] w-[calc(100vw-40px)] max-w-xl overflow-hidden rounded-panel border border-line2 bg-surface p-0 text-fg backdrop:bg-black/60">
      <div className="flex items-center gap-3 border-b border-line px-4">
        <MagnifyingGlassIcon className="size-5 shrink-0 text-fg3" aria-hidden />
        <input autoFocus role="combobox" aria-expanded aria-controls="palette-list" aria-activedescendant={hits[at] ? `palette-${at}` : undefined} aria-label={t("Page or record")} placeholder={t("Go to a page, a device, an address…")}
          value={q} onChange={(e) => { setQ(e.target.value); setAt(0) }} onKeyDown={key} className="h-12 flex-1 bg-transparent placeholder:text-fg3 focus:outline-none" />
        <kbd className="rounded border border-line2 px-1.5 text-xs text-fg3">Esc</kbd>
      </div>
      <ul id="palette-list" role="listbox" className="max-h-[50vh] overflow-y-auto p-1">
        {hits.length === 0 && <li className="px-3 py-6 text-center text-fg3">{t("Nothing matches.")}</li>}
        {hits.map((h, i) => {
          const I = h.icon
          return (
            <li key={`${h.to}${i}`} id={`palette-${i}`} role="option" aria-selected={i === at} onMouseMove={() => setAt(i)} onClick={() => go(h)}
              className={`flex h-10 cursor-pointer items-center gap-3 rounded-control px-3 ${i === at ? "bg-accent-soft text-accent" : "text-fg"}`}>
              {I ? <I className="size-4 shrink-0" aria-hidden /> : <span className="size-4 shrink-0" />}
              <span className="truncate">{h.label}</span>
              {h.sub && <span className="ml-auto truncate pl-3 text-xs text-fg3">{h.sub}</span>}
            </li>
          )
        })}
      </ul>
    </dialog>
  )
}

/** Search on the left; how the fleet is doing and the language on the right. */
/** Hides the sidebar, or brings it back; not in the desktop app, whose title bar has its own. */
function SideToggle({ hidden, onToggle }: { hidden: boolean; onToggle: () => void }) {
  return (
    <button type="button" onClick={onToggle} aria-pressed={!hidden} aria-label={t(hidden ? "Show the sidebar" : "Hide the sidebar")} title={t(hidden ? "Show the sidebar" : "Hide the sidebar")}
      className="-ml-2 flex size-9 shrink-0 items-center justify-center rounded-control text-fg2 hover:bg-raised hover:text-fg desktop:hidden">
      <svg viewBox="0 0 16 16" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth={1.2} aria-hidden><rect x="1.5" y="2.5" width="13" height="11" rx="2.5" /><path d="M6 2.5v11" />{!hidden && <path d="M3.5 5h1M3.5 7h1" />}</svg>
    </button>
  )
}

function TopBar({ nav, onPalette, side }: { nav: NavConfig; onPalette: () => void; side: ReactNode }) {
  return (
    <div className="sticky top-0 z-10 flex h-14 items-center gap-4 border-b border-line bg-bg px-6 max-sm:hidden desktop:flex">
      {side}
      <Search />
      <button type="button" onClick={onPalette} className="hidden h-9 items-center gap-2 rounded-control border border-line px-3 text-[13px] text-fg3 hover:border-line2 hover:text-fg2 lg:flex">
        {t("Go to")}<kbd className="rounded border border-line2 px-1.5 text-xs">{mac ? "⌘K" : "Ctrl K"}</kbd>
      </button>
      <div className="ml-auto flex items-center gap-2">
        {nav.footer && <div className="whitespace-nowrap max-lg:hidden">{nav.footer}</div>}
        <LangSelect />
      </div>
    </div>
  )
}

/** `all`: the menu with its hidden entries, one of which can still be a tab. */
function BottomBar({ nav, all, path, onCustomize }: { nav: NavConfig; all: NavConfig; path: string; onCustomize?: () => void }) {
  const [more, setMore] = useState(false)
  const flat = (n: NavConfig) => n.groups.flatMap((g) => g.items.flatMap((i): NavItem[] => [i, ...(i.sub ?? []).map((p) => ({ ...p, icon: i.icon }))]))
  const items = flat(nav), every = flat(all)
  const tabs = nav.tabs.flatMap((to) => every.filter((i) => i.to === to))
  const rest = [...items.filter((i) => !nav.tabs.includes(i.to)), { to: "/settings", label: "Settings", icon: Cog6ToothIcon }]
  const Tab = ({ label, icon: I, active, badge, ...p }: { label: string; icon: Icon; active: boolean; badge?: number } & React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...p} aria-current={active ? "page" : undefined} className={`relative flex flex-1 flex-col items-center justify-center gap-1 text-xs ${active ? "text-accent" : "text-fg2"}`}>
      <span className={`flex h-[30px] w-14 items-center justify-center rounded-full ${active ? "bg-accent-soft" : ""}`}><I className="size-6" aria-hidden /></span>
      {t(label)}
      {!!badge && <span className="absolute top-1 left-1/2 ml-1 flex size-5 items-center justify-center rounded-full bg-crit-soft text-xs text-crit">{badge}</span>}
    </button>
  )
  return (
    <>
      {more && (
        <>
          <div className="fixed inset-0 z-20 bg-black/60 sm:hidden" onClick={() => setMore(false)} />
          <div className="fixed inset-x-2 bottom-[calc(72px+env(safe-area-inset-bottom))] z-30 rounded-panel border border-line2 bg-surface p-2 sm:hidden">
            {rest.map((i) => { const I = i.icon; return <Link key={i.to} to={i.to} onClick={() => setMore(false)} className="flex h-11 items-center gap-4 rounded-control px-4 text-base text-fg"><I className="size-5 text-fg2" aria-hidden />{t(i.label)}</Link> })}
            <LangSelect className="text-base" />
            {onCustomize && <button className="flex h-[52px] w-full items-center gap-4 border-t border-line px-3 text-base text-accent" onClick={() => { setMore(false); onCustomize() }}><PencilSquareIcon className="size-5" aria-hidden />{t("Customize screen")}</button>}
          </div>
        </>
      )}
      <nav aria-label={t("Main")} className="fixed inset-x-0 bottom-0 z-30 flex h-[calc(64px+env(safe-area-inset-bottom))] border-t border-line bg-sidebar pb-[env(safe-area-inset-bottom)] sm:hidden desktop:hidden">
        {tabs.map((t) => <Tab key={t.to} label={t.label} icon={t.icon} active={!more && covers(path, t)} badge={t.badge} onClick={() => { setMore(false); navigate(t.to) }} />)}
        <Tab label="More" icon={EllipsisHorizontalIcon} active={more} aria-expanded={more} onClick={() => setMore(!more)} />
      </nav>
    </>
  )
}

const Customize = createContext<{ editing: boolean; setEditing: (v: boolean) => void; register: (on: boolean) => void }>({ editing: false, setEditing() {}, register() {} })
export const useCustomize = () => useContext(Customize)

/** The Customize switch for a page shown without the app's frame. */
export function CustomizeArea({ children }: { children: ReactNode }) {
  const [editing, setEditing] = useState(false)
  return <Customize.Provider value={{ editing, setEditing, register() {} }}>{children}</Customize.Provider>
}

function RefreshControl({ onRefresh }: { onRefresh?: () => void }) {
  const ms = useRefresh()
  return (
    <div className="flex h-9 max-sm:h-11 items-stretch overflow-hidden rounded-control border border-line bg-raised hover:border-line2">
      <button aria-label={t("Refresh now")} className="flex w-11 items-center justify-center border-r border-line text-fg2 hover:text-fg" onClick={onRefresh}><ArrowPathIcon className="size-5" aria-hidden /></button>
      <Dropdown label="Auto-refresh interval" value={String(ms)} onChange={(v) => setRefresh(Number(v))} options={REFRESH.map(([v, l]) => ({ value: String(v), label: String(l), raw: true }))}
        className="flex h-full items-center gap-1.5 pl-3 pr-1.5 text-left text-[13px] text-fg2 hover:bg-raised hover:text-fg" />
    </div>
  )
}

/** Strings are translated; pass an element for a name, such as a host's, that must show as typed. */
/** `banner` spans the page under the title and buttons, such as the state of the whole lab. */
export function PageHeader({ title, crumbs: given, subtitle, banner, actions, variables, onRefresh }: { title: ReactNode; crumbs?: { label: ReactNode; to?: string }[]; subtitle?: ReactNode; banner?: ReactNode; actions?: ReactNode; variables?: ReactNode; onRefresh?: () => void }) {
  const nav = useContext(NavContext)
  const path = usePath()
  // As in GLPI, every page says where it sits: Home > its menu group > the page.
  const group = nav?.groups.find((g) => g.items.some((i) => i.to !== "/" && covers(path, i)))
  const merged = group?.items.find((i) => i.sub && covers(path, i))
  // Only on the lists themselves: a record's page has its own tabs.
  const pages = merged && (path === merged.to || merged.sub!.some((p) => p.to === path)) ? [{ to: merged.to, label: merged.page ?? merged.label }, ...merged.sub!] : []
  const here = path
  const crumbs: { label: ReactNode; to?: string }[] | undefined = given ? [...(group ? [{ label: group.label }] : []), ...given] : group && path !== "/" ? [{ label: group.label }] : undefined
  const tr = (v: ReactNode) => (typeof v === "string" ? t(v) : v)
  return (
    <header className="mb-6 max-sm:mb-5">
      {crumbs && (
        <nav aria-label={t("Breadcrumb")} className="mb-1.5 flex items-center gap-1.5 text-xs text-fg3 max-sm:hidden">
          <Link to="/" className="hover:text-fg">{t("Home")}</Link>
          {crumbs.map((c, i) => (
            <span key={i} className="flex items-center gap-1.5">
              <ChevronRightIcon className="size-3" aria-hidden />
              {c.to ? <Link to={c.to} className="hover:text-fg">{tr(c.label)}</Link> : tr(c.label)}
            </span>
          ))}
        </nav>
      )}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl leading-8 font-medium">{tr(title)}</h1>
          {subtitle && <p className="text-[13px] text-fg2">{typeof subtitle === "string" ? t(subtitle) : subtitle}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-3 max-sm:w-full">
          {actions}
          {onRefresh && <RefreshControl onRefresh={onRefresh} />}
        </div>
      </div>
      {banner && <div className="mt-4">{banner}</div>}
      {pages.length > 0 && (
        <nav aria-label={t(merged!.label)} className="mt-3 flex gap-1 overflow-x-auto border-b border-line">
          {pages.map((p) => (
            <Link key={p.to} to={p.to} aria-current={p.to === here ? "page" : undefined}
              className={`-mb-px shrink-0 border-b-2 px-3 pb-2 pt-1 whitespace-nowrap ${p.to === here ? "border-accent text-fg" : "border-transparent text-fg2 hover:text-fg"}`}>{t(p.label)}</Link>
          ))}
        </nav>
      )}
      {variables && <div className="mt-3 flex flex-wrap gap-3">{variables}</div>}
    </header>
  )
}

export const Section = ({ children }: { children: ReactNode }) => <div className="flex flex-col gap-5 max-sm:gap-4">{children}</div>

async function passkeyLogin(email: string) {
  const { flow, options } = await api("/api/auth/passkey/login/start", { body: { email } })
  const publicKey = (PublicKeyCredential as any).parseRequestOptionsFromJSON(options.publicKey)
  const cred = (await navigator.credentials.get({ publicKey })) as any
  await api("/api/auth/passkey/login/finish", { body: { flow, credential: cred.toJSON() } })
}

/** Waits for the server to stop and come back, as it does after a restore. */
async function backAfterRestart() {
  let stopped = false
  for (let i = 0; i < 90; i++) {
    await new Promise((r) => setTimeout(r, 1000))
    const up = await api("/api/auth/status").then(() => true, () => false)
    if (!up) stopped = true
    else if (stopped) return
  }
  throw new Error(t("Restored, but the server did not restart. Start it again by hand."))
}

function Gate({ setup, passkeys, onDone, name }: { setup: boolean; passkeys: boolean; onDone: () => void; name: string }) {
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [backup, setBackup] = useState<File>()
  const [asked, setAsked] = useState(false)
  const [code, setCode] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const run = async (f: () => Promise<unknown>) => {
    setError("")
    setBusy(true)
    // 428: the password is right, and the account asks for a code too.
    try { await f(); onDone() } catch (e) { if (e instanceof ApiError && e.status === 428) setAsked(true); else setError((e as Error).message) }
    setBusy(false)
  }
  const create = async () => {
    let data
    if (backup) {
      try { data = JSON.parse(await backup.text()) } catch { throw new Error(t("This file is not a Nyx backup.")) }
    }
    await api("/api/auth/setup", { body: { email, password, backup: data } })
    if (data) await backAfterRestart()
  }
  return (
    <main className="flex min-h-full items-center justify-center p-5">
      <form className="flex w-full max-w-sm flex-col gap-4 rounded-panel border border-line bg-surface p-6" onSubmit={(e) => { e.preventDefault(); run(setup ? create : () => api("/api/auth/login", { body: { email, password, code } })) }}>
        <div className="flex items-center gap-3"><Logo /><h1 className="text-lg font-medium">{name}</h1></div>
        <p className="text-fg2">{t(setup ? "Create the administrator account." : "Sign in to continue.")}</p>
        <Input label="Email" type="email" autoComplete="username webauthn" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <Input label="Password" type="password" autoComplete={setup ? "new-password" : "current-password"} required minLength={setup ? 10 : undefined} value={password} onChange={(e) => setPassword(e.target.value)} hint={setup ? "At least 10 characters." : undefined} />
        {asked && <Input label="Code" autoComplete="one-time-code" autoFocus required value={code} onChange={(e) => setCode(e.target.value)} hint="Six digits from your authenticator app, or a recovery code." />}
        {setup && <Input label="Restore from a backup (optional)" type="file" accept=".json,application/json" onChange={(e) => setBackup(e.target.files?.[0])} hint="Hosts, agents, probes and integrations come back as they were. Keep the same public URL so agents and passkeys reconnect." />}
        <ErrorNote>{error}</ErrorNote>
        <Button variant="primary" type="submit" disabled={busy}>{t(setup ? (busy && backup ? "Restoring…" : backup ? "Create account and restore" : "Create account") : "Sign in")}</Button>
        {!setup && passkeys && <Button onClick={() => run(() => passkeyLogin(email))} disabled={busy}>{t("Use a passkey")}</Button>}
        <LangSelect className="self-center" />
      </form>
    </main>
  )
}

/** Reached through the Cloudflare relay without its key, or with a wrong one. */
function RelayKeyForm({ name, onDone }: { name: string; onDone: () => void }) {
  const [hex, setHex] = useState("")
  return (
    <main className="flex min-h-full items-center justify-center p-5">
      <form className="flex w-full max-w-sm flex-col gap-4 rounded-panel border border-line bg-surface p-6" onSubmit={(e) => { e.preventDefault(); setRelayKey(hex); onDone() }}>
        <div className="flex items-center gap-3"><Logo /><h1 className="text-lg font-medium">{name}</h1></div>
        <p className="text-fg2">{t("This server is reached through an encrypted Cloudflare relay. Open the link from Settings, This server, or paste its relay key.")}</p>
        <Input label="Relay key" className="font-mono" autoComplete="off" spellCheck={false} required value={hex} onChange={(e) => setHex(e.target.value)} hint="64 hexadecimal characters. Kept on this device only." />
        <Button variant="primary" type="submit" disabled={!isKey(hex)}>{t("Continue")}</Button>
      </form>
    </main>
  )
}

/** First start: where this server keeps its data. It restarts on the chosen database. */
function DatabaseChoice({ name, embedded, onDone }: { name: string; embedded: boolean; onDone: () => void }) {
  const [mode, setMode] = useState(embedded ? "local" : "remote")
  const [url, setUrl] = useState("")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    setError("")
    setBusy(true)
    try {
      await api("/api/database", { body: mode === "local" ? { mode } : { mode, url, email, password } })
      for (let i = 0; i < 90; i++) {
        await new Promise((r) => setTimeout(r, 1000))
        if (await api("/api/auth/status").then((s) => !s.database_setup, () => false)) return onDone()
      }
      setError(t("The server did not come back. Check its logs."))
    } catch (e) { setError((e as Error).message) }
    setBusy(false)
  }
  return (
    <main className="flex min-h-full items-center justify-center p-5">
      <form className="flex w-full max-w-sm flex-col gap-4 rounded-panel border border-line bg-surface p-6" onSubmit={(e) => { e.preventDefault(); submit() }}>
        <div className="flex items-center gap-3"><Logo /><h1 className="text-lg font-medium">{name}</h1></div>
        <p className="text-fg2">{t("Where should {name} keep its data?", { name })}</p>
        {embedded && <Tabs tabs={[{ id: "local", label: "Local" }, { id: "remote", label: "Remote" }]} value={mode} onChange={setMode} />}
        {mode === "local"
          ? <p className="text-fg2">{t("On this server, with its own accounts. Nothing else to install.")}</p>
          : <>
              <p className="text-fg2">{t("On a nyx-db server. The monitor and the manager share the same accounts when both connect to it.")}</p>
              <Input label="Database URL" type="url" required placeholder={t("https://db.example.com")} value={url} onChange={(e) => setUrl(e.target.value)} hint="Plain HTTP only works on a private network." />
              <Input label="Email" type="email" autoComplete="off" required value={email} onChange={(e) => setEmail(e.target.value)} />
              <Input label="Password" type="password" autoComplete="off" required value={password} onChange={(e) => setPassword(e.target.value)} />
            </>}
        <ErrorNote>{error}</ErrorNote>
        <Button variant="primary" type="submit" disabled={busy}>{t(busy ? "Starting…" : "Continue")}</Button>
      </form>
    </main>
  )
}

function OfflineNote() {
  return useOnline() ? null : (
    <p role="status" className="mb-4 rounded-panel border border-line2 bg-off-soft px-4 py-2.5 text-fg2">{t("You are offline. Figures below are from your last connection.")}</p>
  )
}

// Once per visit, and not on a reload: whoever goes back to the overview means to stay there.
let opened = false
function openStart(start: string) {
  if (opened) return
  opened = true
  const how = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type
  // The desktop app opens each page by its address.
  if (location.pathname !== "/" || start === "/" || how !== "navigate" || document.documentElement.classList.contains("nyx-desktop")) return
  history.replaceState(null, "", start)
  dispatchEvent(new PopStateEvent("popstate"))
}

function Authed({ name, useNav, route, customizable }: { name: string; useNav: () => NavConfig; route: (path: string) => ReactNode; customizable?: boolean }) {
  const nav = useNav()
  const path = usePath()
  const look = useLook()
  const known = nav.groups.flatMap((g) => g.items.flatMap((i) => [i.to, ...(i.sub ?? []).map((s) => s.to)]))
  const shown = { ...nav, name: look.name || nav.name, groups: arrange(nav.groups, look), tabs: phoneTabs(look.tabs, known, nav.tabs) }
  useEffect(() => { openStart(known.includes(look.start) ? look.start : "/"); loadLook() }, []) // eslint-disable-line
  useEffect(() => { document.title = look.name ? `${look.name} · ${name}` : name }, [look.name, name])
  const [editing, setEditing] = useState(false)
  const [canCustomize, register] = useState(false)
  const [palette, setPalette] = useState(false)
  const [sideHidden, setSideHidden] = useStored("nyx.nav.hidden", false)
  useEffect(() => {
    const open = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette(true) } }
    addEventListener("keydown", open)
    return () => removeEventListener("keydown", open)
  }, [])
  return (
    <NavContext.Provider value={nav}>
    <Customize.Provider value={{ editing, setEditing, register }}>
      <Sidebar nav={shown} path={path} hidden={sideHidden} />
      <header className="sticky top-0 z-10 flex h-[calc(56px+env(safe-area-inset-top))] items-end justify-between border-b border-line bg-sidebar px-4 pt-[env(safe-area-inset-top)] sm:hidden desktop:hidden">
        <Link to="/" className="flex h-14 items-center gap-3"><Logo className="size-7" /><span className="text-base font-medium">{shown.name}</span></Link>
        <Link to="/search" aria-label={t("Search")} className="flex size-14 items-center justify-center text-fg2"><MagnifyingGlassIcon className="size-5" aria-hidden /></Link>
      </header>
      <main className={`pb-16 ${sideHidden ? "" : "pl-60 max-lg:pl-[72px]"} max-sm:pb-[calc(96px+env(safe-area-inset-bottom))] max-sm:pl-0 desktop:pb-16 desktop:pl-0`}>
        <TopBar nav={nav} onPalette={() => setPalette(true)} side={<SideToggle hidden={sideHidden} onToggle={() => setSideHidden(!sideHidden)} />} />
        <div className="px-6 pt-5 max-sm:px-4 max-sm:pt-4"><OfflineNote />{route(path)}</div>
      </main>
      <BottomBar nav={shown} all={nav} path={path} onCustomize={customizable && canCustomize ? () => setEditing(true) : undefined} />
      {palette && <Palette nav={nav} onClose={() => setPalette(false)} />}
    </Customize.Provider>
    </NavContext.Provider>
  )
}

/** Authentication gate, then navigation and the page for the current path. */
export function App({ name, useNav, route, customizable, open }: { name: string; useNav: () => NavConfig; route: (path: string) => ReactNode; customizable?: boolean; open?: (path: string) => ReactNode }) {
  const path = usePath()
  useLayoutEffect(startLook, []) // before the first paint
  // Pages anyone with the link may see, such as a shared record: no sign-in.
  const page = open?.(path)
  if (page) return <main className="mx-auto max-w-4xl p-6 max-sm:p-4">{page}</main>
  return <Gated name={name} useNav={useNav} route={route} customizable={customizable} />
}

function Gated({ name, useNav, route, customizable }: { name: string; useNav: () => NavConfig; route: (path: string) => ReactNode; customizable?: boolean }) {
  const { data: status, reload, error } = useApi("/api/auth/status", { poll: false })
  useEffect(() => {
    document.title = name
    addEventListener(AUTH_LOST, reload)
    return () => removeEventListener(AUTH_LOST, reload)
  }, [name, reload])
  if (!status && error && /relay key/i.test(error)) return <RelayKeyForm name={name} onDone={reload} />
  if (!status) return error ? <main className="flex min-h-full items-center justify-center p-5"><div className="flex flex-col items-center gap-4 text-fg2"><Logo /><p>{t("Cannot reach {name}.", { name })}</p><Button onClick={reload}>{t("Try again")}</Button></div></main> : null
  if (status.database_setup) return <DatabaseChoice name={name} embedded={status.embedded} onDone={reload} />
  if (!status.authenticated) return <Gate setup={status.needs_setup} passkeys={status.passkeys} onDone={reload} name={name} />
  return <Authed name={name} useNav={useNav} route={route} customizable={customizable} />
}

/** Render the app and install the service worker (HTTPS or localhost only). */
export function mount(app: ReactNode) {
  createRoot(document.getElementById("root")!).render(<>{app}<Dialogs /></>)
  if (import.meta.env.PROD && "serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {})
}
