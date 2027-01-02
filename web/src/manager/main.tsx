import "../ui/tokens.css"
import { ArchiveBoxIcon, AtSymbolIcon, BanknotesIcon, BookOpenIcon, CalendarDaysIcon, CheckCircleIcon, CpuChipIcon, DocumentTextIcon, GlobeAltIcon, KeyIcon, LinkIcon, LockClosedIcon, MagnifyingGlassCircleIcon, MapIcon, QrCodeIcon, RectangleStackIcon, ServerStackIcon, ServerIcon, Squares2X2Icon, ExclamationTriangleIcon, GanttIcon } from "../ui/icons"
import { t } from "../ui/i18n"
import { useApi } from "../ui/lib"
import { App, Link, mount, type NavConfig } from "../ui/shell"
import { Backups, Costs, Discovery, MachineCosts, Subscriptions } from "./assets"
import { CostPrices } from "../ui/power"
import { Gantt } from "./gantt"
import { Components, Hardware, HardwareRecord, SearchPage, searchRecords, Virtual, VirtualRecord, Vpn } from "./inventory"
import { Cabling, Dns } from "./network"
import { Labels, PublicPage, RunbookRecord, Runbooks } from "./records"
import { Ipam, SubnetPage } from "./ipam"
import { NetworkMap } from "./map"
import { OpenInApp } from "./openinapp"
import { Overview } from "./overview"
import { Racks } from "./racks"
import { Settings } from "./settings"
import { Calendar, Journal, Work } from "./work"

function route(path: string) {
  if (path === "/") return <Overview />
  if (path === "/hardware") return <Hardware />
  if (path.startsWith("/hardware/")) return <HardwareRecord key={path} id={path.slice(10)} />
  if (path === "/components") return <Components />
  if (path === "/racks") return <Racks />
  if (path === "/virtual") return <Virtual />
  if (path.startsWith("/virtual/")) return <VirtualRecord key={path} id={path.slice(9)} />
  if (path === "/ipam") return <Ipam />
  if (path.startsWith("/ipam/subnet/")) return <SubnetPage id={path.slice(13)} />
  if (path === "/discovery") return <Discovery />
  if (path === "/subscriptions") return <Subscriptions />
  if (path === "/backups") return <Backups />
  if (path === "/costs") return <Costs />
  if (path === "/costs/prices") return <CostPrices />
  if (path === "/costs/machines") return <MachineCosts />
  if (path === "/labels") return <Labels />
  if (path === "/dns") return <Dns />
  if (path === "/cabling") return <Cabling />
  if (path === "/runbooks") return <Runbooks />
  if (path.startsWith("/runbooks/")) return <RunbookRecord key={path} id={path.slice(10)} />
  if (path === "/map") return <NetworkMap />
  if (path === "/vpn") return <Vpn />
  // One page per kind of work; the key gives each its own filters.
  if (path === "/work") return <Work key={path} />
  if (path === "/tasks") return <Work key={path} initial="task" />
  if (path === "/interventions") return <Work key={path} initial="intervention" />
  if (path === "/deployments") return <Work key={path} initial="deployment" />
  if (path === "/decisions") return <Work key={path} initial="decision" />
  if (path === "/gantt") return <Gantt />
  if (path === "/calendar" || path === "/planning") return <Calendar />
  if (path === "/journal") return <Journal />
  if (path === "/settings") return <Settings />
  if (path === "/search") return <SearchPage />
  return <p className="text-fg2">{t("Page not found.")}</p>
}

function useNav(): NavConfig {
  const { data } = useApi("/api/overview")
  const copy = useApi("/api/mirror", { poll: true, every: 60000 }).data?.copy
  const conflicts = data?.conflicts.length ?? 0
  return {
    name: "Nyx",
    role: "Manager",
    tabs: ["/", "/hardware", "/ipam", "/work"],
    groups: [
      // GLPI's menus: the assets, the network they sit on, then the work done on them.
      { label: "Assets", items: [
        { to: "/", label: "Overview", icon: Squares2X2Icon },
        { to: "/hardware", label: "Inventory", icon: ServerIcon, sub: [
          { to: "/virtual", label: "Virtual" }, { to: "/components", label: "Components" }, { to: "/racks", label: "Places" },
          { to: "/discovery", label: "Discovery" }, { to: "/labels", label: "Labels" }] },
        { to: "/costs", label: "Costs", page: "Electricity costs", icon: BanknotesIcon, sub: [{ to: "/costs/machines", label: "Cost per machine" }, { to: "/costs/prices", label: "Electricity prices" }, { to: "/subscriptions", label: "Licences and subscriptions" }] },
        { to: "/backups", label: "Backups", icon: ArchiveBoxIcon },
      ] },
      { label: "Network", items: [
        { to: "/ipam", label: "IPAM", icon: GlobeAltIcon, badge: conflicts, sub: [{ to: "/dns", label: "DNS" }] },
        { to: "/map", label: "Network map", icon: MapIcon, sub: [{ to: "/cabling", label: "Cabling" }, { to: "/vpn", label: "VPN links" }] },
      ] },
      { label: "Work", items: [
        { to: "/work", label: "Work", icon: CheckCircleIcon, badge: (data?.open_tasks ?? 0) + (data?.open_interventions ?? 0), quiet: true },
        { to: "/gantt", label: "Gantt", icon: GanttIcon },
        { to: "/calendar", label: "Calendar", icon: CalendarDaysIcon },
        { to: "/runbooks", label: "Runbooks", icon: DocumentTextIcon, sub: [{ to: "/journal", label: "Journal" }] },
      ] },
    ],
    search: searchRecords,
    footer: data && (
      <div className={`flex items-center gap-2 text-xs ${conflicts ? "text-warn" : "text-fg3"}`}>
        {copy && <Link to="/settings#backup" className="mr-2 rounded-full bg-accent-soft px-2.5 py-1 text-accent hover:underline">{t("Read-only copy")}</Link>}
        {conflicts > 0 ? <ExclamationTriangleIcon className="size-4" aria-hidden /> : <CpuChipIcon className="size-4" aria-hidden />}
        {conflicts ? t(conflicts > 1 ? "{n} addressing conflicts" : "{n} addressing conflict", { n: conflicts }) : t("Inventory only")}
      </div>
    ),
  }
}

// A shared link opens without signing in; the token is the whole path after /s/.
const open = (path: string) => (path.startsWith("/s/") ? <PublicPage token={path.slice(3)} /> : null)

mount(<><App name="Nyx Manager" useNav={useNav} route={route} customizable open={open} /><OpenInApp /></>)
