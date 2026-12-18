import { DevicePhoneMobileIcon, XMarkIcon } from "@heroicons/react/24/outline"
import { useEffect, useState } from "react"
import { t } from "../ui/i18n"
import { usePath } from "../ui/shell"

/** The record a page shows, as the iOS app opens it: `/hardware/<id>` or `/virtual/<id>`. */
export function appLink(path: string, origin: string): string | null {
  if (!/^\/(hardware|virtual)\/[A-Za-z0-9]{1,40}$/.test(path)) return null
  return `nyx://open?url=${encodeURIComponent(origin + path)}`
}

const KEY = "nyx.app"
const onIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)

/**
 * On an iPhone, a label's QR code read by the Camera app opens the record's page here: this
 * offers to open it in the Nyx app instead. Once the person has done so, a page opened straight
 * from a scan (no referrer) goes to the app by itself. Nothing is shown elsewhere.
 */
export function OpenInApp() {
  const path = usePath()
  const [hidden, setHidden] = useState(false)
  const link = onIOS() ? appLink(path, location.origin) : null

  useEffect(() => {
    if (link && localStorage.getItem(KEY) === "1" && !document.referrer) location.href = link
    // Only the page the scan opened, not every record visited after it.
  }, [])

  if (!link || hidden) return null
  return (
    <div role="region" aria-label={t("Nyx app")} className="fixed inset-x-3 top-[max(0.75rem,env(safe-area-inset-top))] z-50 flex items-center gap-3 rounded-panel border border-line bg-raised p-3 shadow-menu">
      <DevicePhoneMobileIcon className="size-6 shrink-0 text-accent" aria-hidden />
      <p className="min-w-0 flex-1 text-sm text-fg2">{t("Open this record in the Nyx app.")}</p>
      <a href={link} onClick={() => localStorage.setItem(KEY, "1")} className="rounded-control bg-accent px-3 py-2 text-sm font-medium text-accent-ink">{t("Open")}</a>
      <button type="button" onClick={() => { localStorage.removeItem(KEY); setHidden(true) }} aria-label={t("Close")} className="grid size-9 place-items-center rounded-control text-fg3">
        <XMarkIcon className="size-5" aria-hidden />
      </button>
    </div>
  )
}
