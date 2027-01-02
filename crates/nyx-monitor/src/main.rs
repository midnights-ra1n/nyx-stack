//! nyx-monitor: receives agent reports, runs probes, raises alerts.
//!
//! Disk-write budget: metrics stay in RAM and reach PocketBase as one batched
//! rollup every five minutes. Only state *transitions* are written immediately.
#![recursion_limit = "256"] // the host summary is one large json! literal

mod alerts;
mod api;
mod apps;
mod assistant;
mod cluster;
mod compact;
mod cve;
mod depends;
mod forecast;
mod images;
mod ingest;
mod integrations;
mod link;
mod metrics;
mod nut;
mod pages;
mod pipelines;
mod power;
mod probes;
mod reports;
mod runbooks;
mod snmp;
mod standin;
mod state;
mod ups;
mod windows;

use axum::{middleware::from_fn_with_state, routing::get, Router};
use nyx_srv::{auth, autobackup, backup, crud, interface, mcp, notify, system, web, Core, Env};
use rust_embed::Embed;
use state::App;
use std::{sync::Arc, time::Duration};

#[derive(Embed)]
#[folder = "../../web/dist/monitor"]
struct Ui;

const COLLECTIONS: &[crud::Spec] = &[
    crud::Spec { name: "hosts", hidden: &["key", "token", "sudo_key"], history: false },
    crud::Spec { name: "alerts", hidden: &[], history: false },
    crud::Spec { name: "probes", hidden: &[], history: false },
    crud::Spec { name: "probe_categories", hidden: &[], history: false },
    crud::Spec { name: "pipelines", hidden: &[], history: false },
    crud::Spec { name: "maintenance_windows", hidden: &[], history: false },
    crud::Spec { name: "mcp_tokens", hidden: &["token_hash"], history: false },
    crud::Spec { name: "notif_channels", hidden: &[], history: false },
    crud::Spec { name: "notif_rules", hidden: &[], history: false },
    crud::Spec { name: "notif_events", hidden: &[], history: false },
];

#[tokio::main(flavor = "current_thread")]
async fn main() -> anyhow::Result<()> {
    let env = Env::load("0.0.0.0:8081")?;
    let core = Core::start::<Ui>(env, COLLECTIONS).await?;
    let app = Arc::new(App::load(core.clone()).await?);
    if let Err(e) = ups::seal_stored(&app).await {
        eprintln!("sealing SNMP passwords: {e:#}");
    }
    cluster::init(&app).await?;
    notify::spawn(core.clone());
    spawn_loops(app.clone());
    let history = app.clone();
    tokio::spawn(async move {
        if let Err(e) = pages::load_history(history.clone()).await {
            eprintln!("uptime history: {e:#}");
        }
        // Only now: retention deletes rows, which would make the paged read above skip others.
        web::every(Duration::from_secs(86400), "retention", move || {
            let a = history.clone();
            async move { a.retention().await }
        });
    });

    let shared = auth::router().merge(crud::router()).merge(notify::router()).merge(system::router()).merge(nyx_srv::proxmox::router()).merge(nyx_srv::nextdns::router()).merge(nyx_srv::prices::router()).merge(backup::router()).merge(autobackup::router("monitor")).merge(interface::router("interface_monitor")).with_state(core.clone());
    let router = Router::new()
        .route("/api/health", get(|| async { "ok" }))
        .merge(shared)
        .merge(api::router(app.clone()))
        .merge(alerts::router(app.clone()))
        .merge(runbooks::router(app.clone()))
        .merge(windows::router(app.clone()))
        .merge(ingest::router(app.clone()))
        .merge(link::router(app.clone()))
        .merge(cluster::router(app.clone()))
        .merge(standin::router(app.clone()))
        .merge(metrics::router(app.clone()))
        .merge(integrations::router(app.clone()))
        .merge(apps::router(app.clone()))
        .merge(power::router(app.clone()))
        .merge(ups::router(app.clone()))
        .merge(cve::router(app.clone()))
        .merge(probes::router(app.clone()))
        .merge(pages::router(app.clone()))
        .merge(reports::router(app.clone()))
        .merge(mcp::router(core.clone(), assistant::tools(app.clone())))
        .fallback(web::spa::<Ui>)
        .layer(from_fn_with_state(app.clone(), standin::guard))
        .layer(from_fn_with_state(core.clone(), auth::inject));

    nyx_srv::audit::spawn(core.clone());
    autobackup::spawn(core.clone(), "monitor");
    nyx_srv::relay::spawn(router.clone(), &core.env);
    web::serve(router, &core).await?;
    let flushed = app.flush().await; // keep the last partial rollup across restarts
    core.stop_db().await;
    flushed
}

fn spawn_loops(app: Arc<App>) {
    macro_rules! task {
        ($secs:expr, $name:literal, $body:expr) => {{
            let a = app.clone();
            web::every(Duration::from_secs($secs), $name, move || {
                let a = a.clone();
                async move { $body(a).await }
            });
        }};
    }
    // What a stand-in leaves to its primary while that one answers: see `standin.rs`.
    macro_rules! own {
        ($secs:expr, $name:literal, $body:expr) => {
            task!($secs, $name, |a: Arc<App>| async move { if a.lock().cluster.passive() { Ok(()) } else { $body(a).await } })
        };
    }
    // Before what alerts, so that a window already covers it.
    own!(windows::EVERY_S, "maintenance windows", |a: Arc<App>| async move { windows::tick(&a).await });
    own!(15, "offline sweep", |a: Arc<App>| async move { a.sweep_offline().await });
    task!(300, "rollup flush", |a: Arc<App>| async move { a.flush().await });
    task!(60, "maintenance", |a: Arc<App>| async move { a.maintenance().await });
    task!(5, "probes", |a: Arc<App>| async move { probes::tick(&a).await });
    task!(60, "probe reload", |a: Arc<App>| async move { probes::reload(&a).await });
    own!(pipelines::EVERY_S, "pipelines", |a: Arc<App>| async move { pipelines::tick(&a).await });
    own!(forecast::EVERY_S, "disk forecast", |a: Arc<App>| async move { forecast::run(&a).await });
    own!(60, "escalation", |a: Arc<App>| async move { alerts::escalate(&a).await });
    own!(600, "image updates", |a: Arc<App>| async move { images::tick(&a).await });
    own!(7, "cve severities", |a: Arc<App>| async move { cve::fill(&a).await });
    // Often, so the page follows the plugs live and the energy between two readings tracks the draw.
    own!(5, "meross", |a: Arc<App>| async move { integrations::poll_power(&a).await });
    own!(ups::EVERY_S, "ups", |a: Arc<App>| async move { ups::tick(&a).await });
    task!(cluster::SYNC_S, "cluster", |a: Arc<App>| async move { cluster::tick(&a).await });
    task!(900, "reports", |a: Arc<App>| async move { reports::tick(&a).await });
    task!(3600, "beta agents", |a: Arc<App>| async move { ingest::refresh_beta_agents(&a).await });
    own!(apps::EVERY_S, "apps", |a: Arc<App>| async move { apps::tick(&a).await });
    own!(300, "nextdns", |a: Arc<App>| async move { pages::refresh_nextdns(&a).await });
    own!(3600, "tempo", |a: Arc<App>| async move { integrations::tempo_tick(&a).await });
    // Shared with the manager: the CRE's regulated tariffs, when the costs settings ask for them.
    let core = app.core.clone();
    web::every(Duration::from_secs(43200), "electricity prices", move || {
        let c = core.clone();
        async move { nyx_srv::prices::run(&c).await }
    });
    own!(3600, "tempo calendar", |a: Arc<App>| async move { integrations::sync_tempo_calendar(&a, false).await.map(drop) });
}
