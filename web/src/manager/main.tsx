import "../ui/tokens.css"
import { ArchiveBoxIcon, AtSymbolIcon, BanknotesIcon, BookOpenIcon, CalendarDaysIcon, CheckCircleIcon, ClipboardDocumentListIcon, CpuChipIcon, DocumentTextIcon, GlobeAltIcon, KeyIcon, LinkIcon, LockClosedIcon, MagnifyingGlassCircleIcon, MapIcon, QrCodeIcon, RectangleStackIcon, RocketLaunchIcon, ScaleIcon, ServerStackIcon, ServerIcon, Squares2X2Icon, ExclamationTriangleIcon, WrenchScrewdriverIcon } from "@heroicons/react/24/outline"
import { t } from "../ui/i18n"
import { useApi } from "../ui/lib"
import { App, mount, type NavConfig } from "../ui/shell"
import { Backups, Costs, Discovery, Subscriptions } from "./assets"
import { Components, Hardware, HardwareRecord, SearchPage, searchRecords, Virtual, VirtualRecord, Vpn } from "./inventory"
import { Cabling, Dns } from "./network"
import { Labels, PublicPage, RunbookRecord, Runbooks } from "./records"
import { Ipam, SubnetPage } from "./ipam"
import { NetworkMap } from "./map"
import { OpenInApp } from "./openinapp"
import { Overview } from "./overview"
import { Racks } from "./racks"
import { Settings } from "./settings"
import { Journal, Planning, Work } from "./work"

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
  if (path === "/planning") return <Planning />
  if (path === "/journal") return <Journal />
  if (path === "/settings") return <Settings />
  if (path === "/search") return <SearchPage />
  return <p className="text-fg2">{t("Page not found.")}</p>
}

function useNav(): NavConfig {
  const { data } = useApi("/api/overview")
  const conflicts = data?.conflicts.length ?? 0
  return {
    name: "Nyx",
    role: "Manager",
    tabs: ["/", "/hardware", "/ipam", "/work"],
    groups: [
      // GLPI's menus: the assets, the network they sit on, then the work done on them.
      { label: "Assets", items: [
        { to: "/", label: "Overview", icon: Squares2X2Icon },
        { to: "/hardware", label: "Inventory", icon: ServerIcon },
        { to: "/components", label: "Components", icon: CpuChipIcon },
        { to: "/racks", label: "Places", icon: ServerStackIcon },
        { to: "/virtual", label: "Virtual", icon: RectangleStackIcon },
        { to: "/discovery", label: "Discovery", icon: MagnifyingGlassCircleIcon },
        { to: "/subscriptions", label: "Licences and subscriptions", icon: KeyIcon },
        { to: "/backups", label: "Backups", icon: ArchiveBoxIcon },
        { to: "/costs", label: "Costs", icon: BanknotesIcon },
        { to: "/labels", label: "Labels", icon: QrCodeIcon },
      ] },
      { label: "Network", items: [
        { to: "/ipam", label: "IPAM", icon: GlobeAltIcon, badge: conflicts },
        { to: "/dns", label: "DNS", icon: AtSymbolIcon },
        { to: "/map", label: "Network map", icon: MapIcon },
        { to: "/cabling", label: "Cabling", icon: LinkIcon },
        { to: "/vpn", label: "VPN links", icon: LockClosedIcon },
      ] },
      { label: "Work", items: [
        { to: "/work", label: "All work", icon: ClipboardDocumentListIcon },
        { to: "/tasks", label: "Tasks", icon: CheckCircleIcon, badge: data?.open_tasks ?? 0, quiet: true },
        { to: "/interventions", label: "Interventions", icon: WrenchScrewdriverIcon, badge: data?.open_interventions ?? 0, quiet: true },
        { to: "/deployments", label: "Deployments", icon: RocketLaunchIcon },
        { to: "/decisions", label: "Decisions", icon: ScaleIcon },
        { to: "/planning", label: "Planning", icon: CalendarDaysIcon },
        { to: "/runbooks", label: "Runbooks", icon: DocumentTextIcon },
        { to: "/journal", label: "Journal", icon: BookOpenIcon },
      ] },
    ],
    search: searchRecords,
    footer: data && (
      <div className={`flex items-center gap-2 text-xs ${conflicts ? "text-warn" : "text-fg3"}`}>
        {conflicts > 0 ? <ExclamationTriangleIcon className="size-4" aria-hidden /> : <CpuChipIcon className="size-4" aria-hidden />}
        {conflicts ? t(conflicts > 1 ? "{n} addressing conflicts" : "{n} addressing conflict", { n: conflicts }) : t("Inventory only")}
      </div>
    ),
  }
}

// A shared link opens without signing in; the token is the whole path after /s/.
const open = (path: string) => (path.startsWith("/s/") ? <PublicPage token={path.slice(3)} /> : null)

mount(<><App name="Nyx Manager" useNav={useNav} route={route} customizable open={open} /><OpenInApp /></>)
