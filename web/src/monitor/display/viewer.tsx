import { ArrowsPointingOutIcon, ChevronLeftIcon, ChevronRightIcon, PauseIcon, PlayIcon } from "@heroicons/react/24/outline"
import { useCallback, useEffect, useRef, useState } from "react"
import { IconButton, Status } from "../../ui/components"
import { api, type Level, levelSoft, levelText, useMedia } from "../../ui/lib"
import { bottom, LEVEL_SPEEDS, phase, speedVar } from "./model"
import { DashPanel, FlashSkip, Marked, useFlash } from "./panels"
import { t, lang } from "../../ui/i18n"
import { themeVars } from "../../ui/theme"

/** These grow with their content on a phone. Charts need a fixed height. */
const FLOWING = ["services", "tiles", "alerts", "text"]

export function Grid({ page, fit, paused, render }: { page: any; fit?: boolean; paused?: boolean; render?: (p: any) => React.ReactNode }) {
  const rows = bottom(page.panels)
  const style = fit ? { height: "100%", gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` } : { gridAutoRows: "36px" }
  return (
    <div className="dash" style={style}>
      {page.panels.map((p: any) => (
        <div key={p.id} className={FLOWING.includes(p.type) ? "dash-flow" : ""} style={{ "--x": p.x, "--y": p.y, "--w": p.w, "--h": p.h, "--o": p.y * 100 + p.x } as React.CSSProperties}>
          {render ? render(p) : <DashPanel p={p} overall={page.overall} generated={page.generated} paged={fit} paused={paused} />}
        </div>
      ))}
    </div>
  )
}

function usePage(path: string, key: string | null, seconds: number, paused: boolean) {
  const [page, setPage] = useState<any>()
  const [status, setStatus] = useState<"ok" | "stale" | "gone">("ok")
  const [updated, setUpdated] = useState<Date>()
  const load = useCallback(async () => {
    try { setPage(await api(path, key ? { headers: { "x-nyx-page-key": key } } : {})); setStatus("ok"); setUpdated(new Date()) } catch (e: any) { setStatus(e.status === 404 ? "gone" : "stale") }
  }, [path, key])
  useEffect(() => {
    if (paused) return
    load()
    const id = setInterval(() => { if (!document.hidden) load() }, seconds * 1000)
    const wake = () => { if (!document.hidden) load() }
    document.addEventListener("visibilitychange", wake)
    addEventListener("online", wake)
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", wake); removeEventListener("online", wake) }
  }, [load, seconds, paused])
  return { page, status, updated }
}

/** Grafana playlist controls: previous, a dot per page, next. Arrow keys do the same. */
function Pages({ rotation, step, go }: { rotation: { count: number; titles?: string[] }; step: number; go: (s: number) => void }) {
  const at = (s: number) => (s + rotation.count) % rotation.count
  return (
    <nav aria-label={t("Pages")} className="flex items-center gap-1">
      <IconButton label="Previous page" icon={ChevronLeftIcon} onClick={() => go(at(step - 1))} />
      {Array.from({ length: rotation.count }, (_, i) => {
        const title = rotation.titles?.[i] || `Page ${i + 1}`
        return <button key={i} aria-label={title} title={title} aria-current={i === step ? "page" : undefined} onClick={() => go(i)} className="flex size-6 items-center justify-center"><span className={`block rounded-full ${i === step ? "size-2.5 bg-accent" : "size-2 bg-line2 hover:bg-fg3"}`} /></button>
      })}
      <IconButton label="Next page" icon={ChevronRightIcon} onClick={() => go(at(step + 1))} />
    </nav>
  )
}

function Header({ page, updated, compact, step, paused, onPause, go }: { page: any; updated?: Date; compact?: boolean; step: number; paused: boolean; onPause?: () => void; go: (s: number) => void }) {
  const flash = useFlash("header")
  return (
    <header className={`flex items-center gap-3 ${compact ? "h-12 shrink-0 px-1 short:h-9 short:gap-2" : "flex-wrap pb-5"}`}>
      {page.logo && <img src={page.logo} alt="" className={compact ? "h-8 short:h-6" : "h-10"} />}
      <div className="min-w-0 flex-1">
        <h1 className={`truncate font-medium ${compact ? "text-xl short:text-base" : "text-[26px] leading-[34px]"}`}>{page.title}</h1>
        {page.description && !compact && <p className="text-fg2">{page.description}</p>}
      </div>
      {compact && <span className={`rounded-md px-2 py-0.5 text-xs ${levelSoft[page.overall as Level]} ${flash(page.overall)}`}><Status cell level={page.overall} /></span>}
      {page.rotation && <Pages rotation={page.rotation} step={step} go={go} />}
      {updated && <span className="text-xs text-fg3 short:hidden">{t(paused ? "Paused at {time}" : "Updated {time}", { time: updated.toLocaleTimeString(lang) })}</span>}
      {onPause && <IconButton label={paused ? "Resume" : "Pause"} icon={paused ? PlayIcon : PauseIcon} onClick={onPause} />}
      {compact && document.fullscreenEnabled && <IconButton label="Full screen" icon={ArrowsPointingOutIcon} onClick={() => document.documentElement.requestFullscreen()} />}
    </header>
  )
}

function Notice({ page }: { page: any }) {
  const flash = useFlash("notice")
  if (!page.notice) return null
  const level: Level = page.notice_level || "info"
  return <p role="status" className={`mb-2 rounded-panel px-4 py-3 whitespace-pre-wrap short:mb-1 short:py-1.5 ${levelSoft[level]} ${levelText[level]} ${flash(level)}`}><Marked text={page.notice} /></p>
}

/** A dead link or a lost network must not look like an outage. */
function Lost({ updated }: { updated?: Date }) {
  return <p role="alert" className="mb-2 rounded-panel bg-warn-soft px-4 py-2 text-warn">{t("Connection lost. Showing data from {time}.", { time: updated?.toLocaleTimeString(lang) ?? t("earlier") })}</p>
}

/** How each level flashes on this wall, its settings over the defaults. */
const levelSpeeds = (page: any): Record<string, string> => ({ crit: page?.speeds?.crit || LEVEL_SPEEDS.crit, warn: page?.speeds?.warn || LEVEL_SPEEDS.warn })

/** One clock for every alarm of the screen. It sets `--on-crit`, `--on-warn`, `--on-blink` and
 *  one property per speed of a tile or alert to 1 while lit, waking only when one changes.
 *  On the time of day, so screens side by side flash together too. With reduced motion asked
 *  for, alarms stay lit instead. */
function useFlashClock(main: React.RefObject<HTMLElement | null>, on: boolean, page: any, layout: boolean) {
  const own = new Set<string>()
  for (const p of page?.panels ?? []) if (Array.isArray(p.data)) for (const r of p.data) if (r?.speed) own.add(r.speed)
  const levels = levelSpeeds(page)
  const key = JSON.stringify([levels.crit, levels.warn, [...own].sort()])
  useEffect(() => {
    if (!on) return
    const [crit, warn, speeds] = JSON.parse(key) as [string, string, string[]]
    // [blink] text follows critical states, or flashes once a second when those keep still.
    const vars: [string, string][] = [["--on-crit", crit], ["--on-warn", warn], ["--on-blink", crit === "never" ? "1" : crit], ...speeds.map((s): [string, string] => [speedVar(s), s])]
    let timer = 0
    const tick = () => {
      const now = Date.now()
      const still = matchMedia("(prefers-reduced-motion: reduce)").matches
      let next = Infinity
      for (const [name, speed] of vars) {
        const p = phase(speed, now)
        main.current?.style.setProperty(name, (still ? speed !== "never" : p.lit) ? "1" : "0")
        next = Math.min(next, p.next)
      }
      if (!still && next < Infinity) timer = window.setTimeout(tick, Math.max(15, next + 1))
    }
    tick()
    return () => clearTimeout(timer)
  }, [main, on, key, layout])
}

/** Screens in a room must stay awake and survive network cuts unattended. */
function useWakeLock(on: boolean) {
  const lock = useRef<any>(null)
  useEffect(() => {
    if (!on) return
    const take = () => { if (!document.hidden) (navigator as any).wakeLock?.request("screen").then((l: any) => { lock.current = l }).catch(() => {}) }
    take()
    document.addEventListener("visibilitychange", take)
    return () => { document.removeEventListener("visibilitychange", take); lock.current?.release() }
  }, [on])
}

export function DisplayPage({ slug }: { slug: string }) {
  // In the fragment, which browsers never send: it stays out of access logs.
  const key = new URLSearchParams(location.hash.slice(1)).get("key")
  const [seconds, setSeconds] = useState(30)
  const [paused, setPaused] = useState(false)
  const [step, setStep] = useState(0)
  const { page, status, updated } = usePage(`/api/public/pages/${slug}${step ? `/${step}` : ""}`, key, seconds, paused)
  const [count, delay] = [page?.rotation?.count, page?.rotation?.seconds]
  const phone = useMedia("(max-width: 639px)")
  const wall = page?.kind === "wall" || !!page?.rotation // A status page in a rotation is on the same screen.
  useWakeLock(wall)
  // Alarms flash on a wall only, never while it is paused. `flash-c` and `flash-w`: the levels that flash.
  const levels = levelSpeeds(page)
  const flash = !wall || paused ? "" : `flashing ${levels.crit === "never" ? "" : "flash-c"} ${levels.warn === "never" ? "" : "flash-w"}`
  const main = useRef<HTMLElement>(null)
  useFlashClock(main, !!flash, page, wall && !phone)
  // A touch screen on the wall has no keys: a swipe turns the page.
  const swipe = useRef<number | null>(null)
  const touch = {
    onTouchStart: (e: React.TouchEvent) => { swipe.current = e.touches.length === 1 ? e.touches[0].clientX : null },
    onTouchEnd: (e: React.TouchEvent) => {
      const dx = swipe.current == null ? 0 : e.changedTouches[0].clientX - swipe.current
      if (count && Math.abs(dx) > 60) setStep((s) => (s + (dx < 0 ? 1 : count - 1)) % count)
    },
  }
  // Restarts on every page change, so a page picked by hand gets its full time.
  useEffect(() => {
    if (!count || paused) return
    const id = setTimeout(() => setStep((s) => (s + 1) % count), delay * 1000)
    return () => clearTimeout(id)
  }, [count, delay, paused, step])
  useEffect(() => {
    if (!count) return
    const key = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") setStep((s) => (s + 1) % count)
      if (e.key === "ArrowLeft") setStep((s) => (s - 1 + count) % count)
    }
    addEventListener("keydown", key)
    return () => removeEventListener("keydown", key)
  }, [count])
  useEffect(() => {
    if (!page) return
    setSeconds(page.refresh_s)
    document.title = page.title || "Status"
    document.documentElement.style.cssText = "" // The next page of a rotation may have no theme of its own.
    const vars = themeVars(page.preset, page.accent) as Record<string, string>
    for (const [k, v] of Object.entries(vars)) k.startsWith("--") ? document.documentElement.style.setProperty(k, v) : (document.documentElement.style.colorScheme = v)
  }, [page])

  if (!page) return status === "ok" ? null : (
    <main className="flex h-dvh items-center justify-center p-5 text-center text-fg2">
      {t(status === "gone" ? "This page does not exist or is not published." : "Cannot reach this page. Retrying.")}
    </main>
  )
  if (wall && !phone) {
    const z = page.zoom || 1
    return (
      <FlashSkip.Provider value={page.flash_skip ?? []}>
        <main ref={main} className={`flex flex-col overflow-hidden bg-bg p-2 short:p-1 ${flash}`} style={{ zoom: z, height: `calc(100dvh / ${z})` }} {...touch}>
          <Header page={page} updated={updated} compact step={step} paused={paused} onPause={wall ? () => setPaused(!paused) : undefined} go={setStep} />
          {status === "stale" && <Lost updated={updated} />}
          <Notice page={page} />
          {page.scroll
            ? <div key={step} className="min-h-0 flex-1 overflow-y-auto overscroll-contain"><Grid page={page} paused={paused} /></div>
            : <div className="min-h-0 flex-1"><Grid page={page} fit paused={paused} /></div>}
        </main>
      </FlashSkip.Provider>
    )
  }
  return (
    <FlashSkip.Provider value={page.flash_skip ?? []}>
      <main ref={main} className={`min-h-dvh bg-bg ${flash}`} {...touch}>
        <div className="mx-auto max-w-[1400px] p-4 sm:p-6">
          <Header page={page} updated={updated} step={step} paused={paused} onPause={wall ? () => setPaused(!paused) : undefined} go={setStep} />
          {status === "stale" && <Lost updated={updated} />}
          <Notice page={page} />
          <Grid page={page} />
          {page.footer && <footer className="mt-6 whitespace-pre-wrap text-[13px] text-fg3">{page.footer}</footer>}
        </div>
      </main>
    </FlashSkip.Provider>
  )
}
