import "../ui/tokens.css"
import { ArrowPathIcon, BeakerIcon, BellIcon, BoltIcon, ChartBarIcon, DocumentChartBarIcon, QueueListIcon, CircleStackIcon, CodeBracketSquareIcon, CommandLineIcon, CubeIcon, GlobeAltIcon, MapIcon, PresentationChartBarIcon, ServerStackIcon, Squares2X2Icon, ExclamationTriangleIcon } from "../ui/icons"
import { t } from "../ui/i18n"
import { useApi } from "../ui/lib"
import { App, Link, mount, type NavConfig } from "../ui/shell"
import { PageEditor, PagesList } from "./display/editor"
import { DisplayPage } from "./display/viewer"
import { Storage } from "./disks"
import { Logs } from "./logs"
import { MapPage } from "./map"
import { Alerts, Containers, Network, SearchPage } from "./pages"
import { AddHostPage, HostDetail, Hosts } from "./hosts"
import { Overview } from "./overview"
import { Power } from "./power"
import { CostPrices } from "../ui/power"
import { Pipelines } from "./pipelines"
import { Reports } from "./reports"
import { Maintenance } from "./windows"
import { Charts } from "./charts"
import { Updates } from "./updates"
import { SudoDialog } from "./sudo-dialog"
import { ServiceDetail, ServicesPage } from "./services"
import { Settings } from "./settings"
import { lazy, Suspense } from "react"

// The simulator's page exists in the Vite dev server only: in a build, DEV is false and the
// import goes away with it.
const DevSimulator = import.meta.env.DEV ? lazy(() => import("./dev")) : null

function route(path: string) {
  if (path === "/") return <Overview />
  if (path === "/hosts") return <Hosts />
  if (path === "/hosts/new") return <AddHostPage />
  const svc = path.match(/^\/hosts\/([^/]+)\/services\/(.+)$/)
  if (svc) return <ServiceDetail key={path} hostId={svc[1]} name={decodeURIComponent(svc[2])} />
  if (path.startsWith("/hosts/")) return <HostDetail id={path.slice(7)} />
  if (path === "/services") return <ServicesPage />
  if (path === "/map") return <MapPage />
  if (path === "/charts") return <Charts />
  if (path === "/updates") return <Updates />
  if (path === "/containers") return <Containers />
  if (path === "/network") return <Network />
  if (path === "/storage") return <Storage />
  if (path === "/power") return <Power />
  if (path === "/power/prices") return <CostPrices />
  if (path === "/alerts") return <Alerts />
  if (path === "/maintenance") return <Maintenance />
  if (path === "/reports") return <Reports />
  if (path === "/pipelines") return <Pipelines />
  if (path === "/logs") return <Logs />
  if (path === "/pages") return <PagesList />
  if (path.startsWith("/pages/")) return <PageEditor key={path} id={path.slice(7)} />
  if (path === "/settings") return <Settings />
  if (path === "/search") return <SearchPage />
  if (DevSimulator && path === "/dev") return <Suspense><DevSimulator /></Suspense>
  return <p className="text-fg2">{t("Page not found.")}</p>
}

function useNav(): NavConfig {
  const { data } = useApi("/api/overview")
  const off = data ? data.hosts_total - data.hosts_online : 0
  return {
    name: "Nyx",
    role: "Monitoring",
    tabs: ["/", "/hosts", "/containers", "/alerts"],
    groups: [
      { label: "Monitoring", items: [
        { to: "/", label: "Overview", icon: Squares2X2Icon },
        { to: "/hosts", label: "Hosts", icon: ServerStackIcon, sub: [{ to: "/containers", label: "Containers" }, { to: "/storage", label: "Storage" }, { to: "/network", label: "Network" }] },
        { to: "/charts", label: "Charts", icon: ChartBarIcon },
        { to: "/map", label: "Map", icon: MapIcon },
        { to: "/services", label: "Services", icon: QueueListIcon },
        { to: "/pages", label: "Status pages", icon: PresentationChartBarIcon },
        { to: "/power", label: "Power use", icon: BoltIcon, sub: [{ to: "/power/prices", label: "Electricity prices" }] },
      ] },
      { label: "Operations", items: [
        { to: "/alerts", label: "Alerts", icon: BellIcon, badge: data && data.alerts - (data.alerts_acked ?? 0), sub: [{ to: "/maintenance", label: "Planned maintenance" }] },
        { to: "/reports", label: "Reports", icon: DocumentChartBarIcon },
        { to: "/updates", label: "Updates", icon: ArrowPathIcon, badge: data?.hosts_to_update || undefined, sub: [{ to: "/pipelines", label: "Pipelines" }] },
        { to: "/logs", label: "Logs", icon: CommandLineIcon },
      ] },
      ...(DevSimulator ? [{ label: "Development", items: [{ to: "/dev", label: "Simulator", icon: BeakerIcon }] }] : []),
    ],
    footer: data && (
      <div className="flex items-center gap-4 text-xs">
        {data.standin && <Link to="/settings#cluster" className={`rounded-full px-2.5 py-1 hover:underline ${data.standin.active ? "bg-accent-soft text-accent" : "text-fg3"}`}>{t(data.standin.active ? "Standing in for the primary" : "Copy of the primary")}</Link>}
        {/* Updates run on the server and the agents: this says so on every page, until they end. */}
        {data.hosts_updating > 0 && (
          <Link to="/updates" className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-2.5 py-1 text-accent hover:underline">
            <ArrowPathIcon className="size-3.5 animate-spin" aria-hidden />{t(data.hosts_updating === 1 ? "1 host updating" : "{n} hosts updating", { n: data.hosts_updating })}
          </Link>
        )}
        <span className={`flex items-center gap-2 ${off ? "text-warn" : "text-fg3"}`}>
          {off > 0 && <ExclamationTriangleIcon className="size-4" aria-hidden />}
          {t("{online} of {total} agents online", { online: data.hosts_online, total: data.hosts_total })}
        </span>
      </div>
    ),
  }
}

// Status pages and wall displays are anonymous: they skip the sign-in gate entirely.
const display = location.pathname.match(/^\/(?:status|wall)\/([a-z0-9-]+)$/)
mount(display ? <DisplayPage slug={display[1]} /> : <><App name="Nyx Monitor" useNav={useNav} route={route} customizable /><SudoDialog /></>)
