//! nyx-manager: inventory, IPAM, network map, and the work to do on them.
//! Works alone; linking a nyx-monitor adds its panels to the overview, never its hosts.

mod api;
mod assistant;
mod dhcp;
mod dns_sync;
mod ipam;
mod link;
mod map;
mod mirror;
mod nextcloud;
mod records;
mod scan;
mod sim;
mod sync;

use axum::{middleware::from_fn_with_state, routing::get, Router};
use nyx_srv::{auth, autobackup, backup, crud, interface, mcp, notify, system, web, Core, Env};
use rust_embed::Embed;
use std::{sync::Arc, time::Duration};

#[derive(Embed)]
#[folder = "../../web/dist/manager"]
struct Ui;

const COLLECTIONS: &[crud::Spec] = &[
    crud::Spec { name: "hardware", hidden: &[], history: true },
    crud::Spec { name: "components", hidden: &[], history: false },
    crud::Spec { name: "virtual_assets", hidden: &[], history: true },
    crud::Spec { name: "subnets", hidden: &[], history: false },
    crud::Spec { name: "ip_addresses", hidden: &[], history: false },
    crud::Spec { name: "ip_finds", hidden: &[], history: false },
    crud::Spec { name: "routes", hidden: &[], history: false },
    crud::Spec { name: "vlans", hidden: &[], history: false },
    crud::Spec { name: "vrfs", hidden: &[], history: false },
    crud::Spec { name: "deployments", hidden: &[], history: false },
    crud::Spec { name: "interventions", hidden: &[], history: false },
    crud::Spec { name: "decisions", hidden: &[], history: true },
    crud::Spec { name: "work_categories", hidden: &[], history: false },
    crud::Spec { name: "attachments", hidden: &[], history: false },
    crud::Spec { name: "subscriptions", hidden: &[], history: true },
    crud::Spec { name: "relations", hidden: &[], history: false },
    crud::Spec { name: "backups", hidden: &[], history: true },
    crud::Spec { name: "dns_records", hidden: &[], history: false },
    crud::Spec { name: "runbooks", hidden: &[], history: true },
    crud::Spec { name: "shares", hidden: &["token_hash"], history: false },
    crud::Spec { name: "ports", hidden: &[], history: false },
    crud::Spec { name: "racks", hidden: &[], history: false },
    crud::Spec { name: "stock_places", hidden: &[], history: false },
    crud::Spec { name: "map_nodes", hidden: &[], history: false },
    crud::Spec { name: "map_links", hidden: &[], history: false },
    crud::Spec { name: "map_zones", hidden: &[], history: false },
    crud::Spec { name: "vpn_links", hidden: &[], history: false },
    crud::Spec { name: "mcp_tokens", hidden: &["token_hash"], history: false },
    crud::Spec { name: "notif_channels", hidden: &[], history: false },
    crud::Spec { name: "notif_rules", hidden: &[], history: false },
    crud::Spec { name: "notif_events", hidden: &[], history: false },
];

pub struct App {
    pub core: Arc<Core>,
    pub http: reqwest::Client,
    pub ctag: tokio::sync::Mutex<String>,
    pub mirror: mirror::Mirror,
    pub dhcp: dhcp::Reads,
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> anyhow::Result<()> {
    let env = Env::load("0.0.0.0:8082")?;
    let core = Core::start::<Ui>(env, COLLECTIONS).await?;
    let http = reqwest::Client::builder().timeout(Duration::from_secs(20)).build()?;
    let app = Arc::new(App { core: core.clone(), http, ctag: Default::default(), mirror: Default::default(), dhcp: Default::default() });
    mirror::init(&app).await?;
    notify::spawn(core.clone());
    spawn_loops(app.clone());

    let shared = auth::router().merge(crud::router()).merge(notify::router()).merge(system::router()).merge(nyx_srv::proxmox::router()).merge(nyx_srv::nextdns::router()).merge(nyx_srv::prices::router()).merge(backup::router()).merge(autobackup::router("manager")).merge(interface::router("interface_manager")).with_state(core.clone());
    let router = Router::new()
        .route("/api/health", get(|| async { "ok" }))
        .merge(shared)
        .merge(api::router(app.clone()))
        .merge(records::router(app.clone()))
        .merge(scan::router(app.clone()))
        .merge(dhcp::router(app.clone()))
        .merge(mirror::router(app.clone()))
        .merge(mcp::router(core.clone(), assistant::tools(app.clone())))
        .fallback(web::spa::<Ui>)
        .layer(from_fn_with_state(app.clone(), mirror::guard))
        .layer(from_fn_with_state(core.clone(), auth::inject));
    nyx_srv::audit::spawn(core.clone());
    autobackup::spawn(core.clone(), "manager");
    nyx_srv::relay::spawn(router.clone(), &core.env);
    let served = web::serve(router, &core).await;
    core.stop_db().await;
    served
}

fn spawn_loops(app: Arc<App>) {
    macro_rules! task {
        ($secs:expr, $name:literal, $f:path) => {{
            let a = app.clone();
            web::every(Duration::from_secs($secs), $name, move || {
                let a = a.clone();
                // A copy changes nothing by itself, nor tells anyone: its source does.
                async move { if a.mirror.on() { Ok(()) } else { $f(&a).await } }
            });
        }};
    }
    task!(300, "reminders", api::reminders);
    task!(300, "record reminders", records::reminders);
    task!(300, "repeating interventions", records::repeat_interventions);
    task!(3600, "attachment cleanup", records::tidy_attachments);
    task!(30, "nextcloud sync", nextcloud::sync);
    task!(300, "monitor sync", sync::sync);
    task!(300, "backup dates", sync::backups);
    task!(300, "runbooks", sync::runbooks);
    task!(300, "dns sync", dns_sync::run);
    // Before the scans, so that a device with a lease is known to them.
    task!(300, "dhcp leases", dhcp::run);
    task!(scan::EVERY_S, "subnet scans", scan::tick);
    let a = app.clone();
    web::every(Duration::from_secs(mirror::EVERY_S), "copy of the other manager", move || {
        let a = a.clone();
        async move { mirror::run(&a).await }
    });
    // The CRE changes the regulated tariffs a few times a year: twice a day is plenty, and writes only on a change.
    web::every(Duration::from_secs(43200), "electricity prices", move || {
        let a = app.clone();
        async move { if a.mirror.on() { Ok(()) } else { nyx_srv::prices::run(&a.core).await } }
    });
}
