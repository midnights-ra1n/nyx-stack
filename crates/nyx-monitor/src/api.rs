//! Browser-facing API.

use crate::{
    ingest,
    state::{host_issues, host_status, pct, App, Host},
};
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    routing::{get, post},
    Extension, Json, Router,
};
use jiff::{SignedDuration, Timestamp, ZonedDateTime};
use nyx_proto::{Action, Command, HostKind};
use nyx_srv::{audit::Trail, auth::{Person, Session, Via}, pb_date, pb_quote, ApiError, ApiResult};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

pub const SETTINGS: [&str; 18] = ["reports", "apps", "costs", "thresholds", "maintenance", "tempo", "tempo_calendar", "meross", "ups", "proxmox", "nextdns", "updates", "map_layout", "log_ignore", "probe_dns", "agent_dns", "charts", "monitor_dashboard"];
const MAX_POINTS: usize = 400;

fn summary(h: &Host, now: i64, st: &crate::state::State) -> Value {
    let th = &st.thresholds;
    let live = h.live.as_ref();
    let parent = st.hosts.get(&h.parent).and_then(|p| p.live.as_ref());
    let r = live.map(|l| &l.report);
    json!({
        "id": h.id, "name": h.name, "kind": h.kind, "parent": h.parent, "vmid": h.vmid, "guest_vmid": h.guest_vmid, "hostname": h.hostname, "ip": h.ip,
        "os": h.os, "kernel": h.kernel, "arch": h.arch, "agent_version": h.agent_version, "pve_node": h.pve_node, "muted": h.muted, "muted_until": h.muted_until, "maintained": h.maintained, "full_days": h.full_days, "mcp_hidden": h.mcp_hidden, "tags": h.tags,
        "ct_autoinstall": h.ct_autoinstall, "dns": r.map(|r| &r.dns), "last_seen": h.last_seen, "status": host_status(h, now, th),
        "issues": host_issues(h, now, th).into_iter().map(|(level, message)| json!({"level": level, "message": message})).collect::<Vec<_>>(),
        "installed": h.last_seen > 0,
        // Only where they differ from the settings'.
        "thresholds": Some(h.alerting.thresholds(th)).filter(|own| own != th),
        "oci": parent.is_some_and(|p| p.guests.iter().any(|g| g.vmid == h.vmid && g.oci)),
        "oci_image": h.oci_image, "oci_outdated": st.images.oci_outdated(h), "oci_known": !h.oci_digest.is_empty(),
        "cpu": r.map(|r| r.cpu_pct), "mem": r.map(|r| pct(r.mem_used, r.mem_total)),
        "swap": r.map(|r| pct(r.swap_used, r.swap_total)), "uptime_s": r.map(|r| r.uptime_s), "temp": r.and_then(|r| r.temp_c),
        "rx": r.map(|r| r.net_rx_bps), "tx": r.map(|r| r.net_tx_bps),
        "updates": live.map_or(0, |l| l.updates.len()),
        "security": live.map_or(0, |l| l.updates.iter().filter(|u| u.security).count()),
        "disk": r.and_then(|r| r.disks.iter().map(|d| pct(d.used, d.total)).reduce(f32::max)),
        "agent_outdated": h.agent_behind(&st.agent_target()),
        // What takes a sudo password, the key to seal it with, and the one the host gives when it is another.
        "sudo": live.and_then(|l| l.sudo.as_ref()).map(|s| json!({"asks": s.asks, "key": h.sudo_key, "offered": Some(&s.key).filter(|k| **k != h.sudo_key)})),
        "reboot_required": r.is_some_and(|r| r.reboot_required),
        // How soon, and why: empty from agents that do not say what waits for the restart.
        "restart": r.filter(|r| r.reboot_required).map(|r| {
            let (urgency, cves) = live.map(|l| crate::state::restart_urgency(&r.reboot_for, &l.fixes)).unwrap_or(("recommended", vec![]));
            json!({"urgency": if r.reboot_for.is_empty() { "" } else { urgency }, "for": r.reboot_for, "cves": cves})
        }),
        "update": h.update.as_ref().map(|u| u.to_json(now, h.last_seen, r.and_then(|r| r.progress.as_ref()))),
        "containers_running": live.map_or(0, |l| l.containers.iter().filter(|c| c.state == "running").count()),
        "containers_total": live.map_or(0, |l| l.containers.len()),
        "services_running": live.map_or(0, |l| l.services.iter().filter(|s| s.sub == "running").count()),
        "services_failed": live.map_or(0, |l| l.services.iter().filter(|s| s.active == "failed").count()),
        "services_total": live.map_or(0, |l| l.services.len()),
        "guests": live.map_or(vec![], |l| l.guests.clone()),
        "vpn": live.map_or(vec![], |l| l.vpn.clone()),
    })
}

/// Every host; for the MCP server (`mcp`), those it may tell about.
pub fn hosts_json(app: &App, mcp: bool) -> Vec<Value> {
    let now = Timestamp::now().as_second();
    let st = app.lock();
    let mut v: Vec<&Host> = st.hosts.values().filter(|h| !(mcp && h.mcp_hidden)).collect();
    v.sort_by(|a, b| a.name.cmp(&b.name));
    v.iter().map(|h| summary(h, now, &st)).collect()
}

async fn map(_: Session, State(app): State<Arc<App>>) -> Json<Value> {
    Json(crate::pages::map_json(&app))
}

/// Every pending package, by host: what the updates page lists package by package.
async fn updates(_: Session, State(app): State<Arc<App>>) -> Json<Value> {
    let st = app.lock();
    Json(json!(st.hosts.values().filter_map(|h| Some(json!({"id": h.id, "name": h.name, "packages": h.live.as_ref()?.updates}))).collect::<Vec<_>>()))
}

async fn hosts(_: Session, State(app): State<Arc<App>>) -> Json<Vec<Value>> {
    Json(hosts_json(&app, false))
}

/// Fleet totals; for the MCP server (`mcp`), without the hosts and probes it must not tell about.
pub fn overview_json(app: &App, mcp: bool) -> Value {
    let now = Timestamp::now().as_second();
    let st = app.lock();
    let hosts: Vec<&Host> = st.hosts.values().filter(|h| !(mcp && h.mcp_hidden)).collect();
    let alerts: Vec<_> = st.alerts.iter().filter(|(k, _)| !(mcp && st.mcp_hides(k))).map(|(_, a)| a).collect();
    let probes = st.probes.iter().filter(|(_, p)| !(mcp && p.def.mcp_hidden)).map(|(id, _)| id);
    let online = hosts.iter().filter(|h| host_status(h, now, &st.thresholds) != "off").count();
    let (mut running, mut total) = (0, 0);
    let (mut cpu, mut mem, mut n) = (0.0, 0.0, 0.0);
    let mut storage = vec![];
    for h in &hosts {
        let Some(l) = h.live.as_ref().filter(|_| h.online(now)) else { continue };
        running += l.containers.iter().filter(|c| c.state == "running").count();
        total += l.containers.len();
        cpu += l.report.cpu_pct;
        mem += pct(l.report.mem_used, l.report.mem_total);
        n += 1.0;
        for d in &l.report.disks {
            storage.push(json!({"host": h.name, "host_id": h.id, "mount": d.mount, "used": d.used, "total": d.total, "pct": pct(d.used, d.total)}));
        }
    }
    let crit = alerts.iter().filter(|a| a.severity == "crit").count();
    json!({
        "hosts_online": online, "hosts_total": hosts.len(),
        "alerts": alerts.len(), "alerts_crit": crit, "alerts_acked": alerts.iter().filter(|a| a.acked).count(),
        "hosts_to_update": hosts.iter().filter(|h| h.live.as_ref().is_some_and(|l| !l.updates.is_empty())).count(),
        // Hosts whose update is still running, so every page can say so, not only the updates page.
        "hosts_updating": hosts.iter().filter(|h| h.updating(now)).count(),
        "containers_running": running, "containers_total": total,
        "availability_7d": st.uptime.availability(probes, ZonedDateTime::now().date(), 7),
        "cpu": if n > 0.0 { cpu / n } else { 0.0 }, "mem": if n > 0.0 { mem / n } else { 0.0 },
        "storage": storage, "thresholds": st.thresholds,
        // Null on any monitor but one that stands in for another.
        "standin": st.cluster.standin.as_ref().map(|s| json!({"active": s.active_since.is_some(), "since": s.active_since})),
    })
}

async fn overview(_: Session, State(app): State<Arc<App>>) -> Json<Value> {
    Json(overview_json(&app, false))
}

pub fn host_json(app: &App, id: &str) -> Option<Value> {
    let now = Timestamp::now().as_second();
    let st = app.lock();
    let h = st.hosts.get(id)?;
    let mut v = summary(h, now, &st);
    v["alerting"] = json!(h.alerting);
    if let Some(l) = &h.live {
        v["disks"] = json!(l.report.disks);
        v["smart"] = json!(l.smart);
        v["update_list"] = json!(l.updates);
        v["firewall"] = json!(l.firewall);
        v["repos"] = json!(l.repos);
        v["guests"] = json!(l.guests);
        v["logs"] = l.logs.iter().filter(|line| !st.ignores(id, line)).cloned().collect();
        v["services"] = json!(l.services);
        v["pools"] = json!(l.pools);
        v["ups"] = json!(l.ups);
        v["gpus"] = json!(l.gpus);
        v["zfs"] = json!(l.zfs);
        v["truenas"] = json!(l.truenas);
        v["load"] = json!(l.report.load);
        v["cpus"] = json!(l.report.cpus);
        v["cpu_model"] = json!(l.report.cpu_model);
        v["sensors"] = json!(l.report.sensors);
        v["fans"] = json!(l.report.fans);
        v["nics"] = json!(l.report.nics);
        v["disk_io"] = json!(l.report.disk_io);
        v["containers"] = l.containers.iter().map(|c| { let mut j = json!(c); j["outdated"] = json!(st.images.outdated(c)); j }).collect();
    }
    v["results"] = st.results.iter().filter(|r| r["host"] == id).cloned().collect();
    Some(v)
}

async fn host(_: Session, State(app): State<Arc<App>>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    host_json(&app, &id).map(Json).ok_or_else(ApiError::not_found)
}

#[derive(Deserialize)]
struct NewHost {
    name: String,
    kind: String,
    #[serde(default)]
    parent: String,
    #[serde(default)]
    ct_autoinstall: bool,
}

/// `relay` is the relay key, given only when `public_url` is the Cloudflare relay.
/// `dns` is the `agent_dns` setting, so that a new agent starts with it.
fn install_info(public_url: &str, token: &str, key: &str, kind: &str, ct: bool, relay: Option<&str>, dns: &[std::net::IpAddr]) -> Value {
    let flag = if ct { " --ct-autoinstall" } else { "" };
    let relay_flag = relay.map(|k| format!(" --relay-key {k}")).unwrap_or_default();
    let dns: Vec<String> = dns.iter().map(ToString::to_string).collect();
    let dns_flag = if dns.is_empty() { String::new() } else { format!(" --dns {}", dns.join(",")) };
    let mut info = json!({
        "curl": format!("curl -fsSL {public_url}/install.sh | sudo sh -s -- --url {public_url} --token {token} --key {key} --kind {kind}{flag}{dns_flag}{relay_flag}"),
        // Shown on their own so an agent that is configured by hand, such as the
        // Windows tray agent, can copy them without parsing the install command.
        "token": token,
        "key": key,
        "kind": kind,
        "ct_autoinstall": ct,
        "dns": dns,
        "relay_key": relay,
        "ansible": {"nyx_agent_url": public_url, "nyx_agent_token": token, "nyx_agent_key": key, "nyx_agent_kind": kind, "nyx_agent_ct_autoinstall": ct, "nyx_agent_dns": dns},
    });
    if let Some(k) = relay {
        info["ansible"]["nyx_agent_relay_key"] = k.into();
    }
    info
}

fn relay_key<'a>(env: &'a nyx_srv::Env, url: &str) -> Option<&'a str> {
    env.relay_key.as_deref().filter(|_| env.relay_url.as_deref() == Some(url))
}

async fn add_host(_: Session, State(app): State<Arc<App>>, Extension(trail): Extension<Trail>, Json(b): Json<NewHost>) -> ApiResult<Json<Value>> {
    trail.note(&b.name, "");
    let kind = HostKind::parse(&b.kind).ok_or_else(|| ApiError::bad_request("unknown deployment type"))?;
    if b.name.trim().is_empty() {
        return Err(ApiError::bad_request("name is required"));
    }
    if app.lock().hosts.values().any(|h| h.name.eq_ignore_ascii_case(b.name.trim())) {
        return Err(ApiError::bad_request("a host has this name already: open it to see its install command"));
    }
    let ct = b.ct_autoinstall && kind == HostKind::Proxmox;
    if !b.parent.is_empty() && !app.lock().hosts.get(&b.parent).is_some_and(|p| HostKind::parse(&p.kind).is_some_and(HostKind::has_physical_disks)) {
        return Err(ApiError::bad_request("a host can only run on a physical server"));
    }
    let (token, key, id) = ingest::create_host(&app, b.name.trim(), kind.as_str(), &b.parent, 0, ct, "").await?;
    let env = &app.core.env;
    let dns = app.lock().agent_dns.clone();
    let mut info = install_info(&env.public_url, &token, &key, kind.as_str(), ct, relay_key(env, &env.public_url), &dns);
    info["id"] = id.into();
    Ok(Json(info))
}

#[derive(Deserialize)]
struct InstallQuery {
    url: Option<String>,
}

/// The address ends up in a shell command, so it may only hold what a URL needs.
pub fn agent_url(given: Option<&str>, default: &str) -> ApiResult<String> {
    let Some(url) = given.map(|u| u.trim().trim_end_matches('/')).filter(|u| !u.is_empty()) else { return Ok(default.into()) };
    let safe = url.chars().all(|c| c.is_ascii_alphanumeric() || "-._~:/[]%".contains(c));
    let parsed = reqwest::Url::parse(url).ok().filter(|u| ["http", "https"].contains(&u.scheme()) && u.host().is_some());
    if !safe || parsed.is_none() {
        return Err(ApiError::bad_request("enter a full address, such as https://monitor.example.org"));
    }
    Ok(url.into())
}

async fn install_line(_: Person, State(app): State<Arc<App>>, Path(id): Path<String>, Query(q): Query<InstallQuery>) -> ApiResult<Json<Value>> {
    let url = agent_url(q.url.as_deref(), &app.core.env.public_url)?;
    let st = app.lock();
    let h = st.hosts.get(&id).ok_or_else(ApiError::not_found)?;
    Ok(Json(install_info(&url, &h.token, &h.key, &h.kind, h.ct_autoinstall, relay_key(&app.core.env, &url), &st.agent_dns)))
}

async fn delete_host(_: Session, State(app): State<Arc<App>>, Path(id): Path<String>, Extension(trail): Extension<Trail>) -> ApiResult<Json<Value>> {
    trail.note(&app.lock().hosts.get(&id).map(|h| h.name.clone()).unwrap_or_default(), "");
    // Containers go with their node. A VM has its own agent and stays, at the top level.
    let (containers, others): (Vec<String>, Vec<String>) = {
        let mut st = app.lock();
        if !st.hosts.contains_key(&id) {
            return Err(ApiError::not_found());
        }
        let (containers, others): (Vec<&mut Host>, Vec<&mut Host>) = st.hosts.values_mut().filter(|c| c.parent == id).partition(|c| c.is_container());
        (containers.iter().map(|c| c.id.clone()).collect(), others.into_iter().map(|c| { c.parent.clear(); c.id.clone() }).collect())
    };
    for c in others {
        app.core.pb.update("hosts", &c, &json!({"parent": ""})).await?;
    }
    for c in containers {
        ingest::forget_host(&app, &c).await?;
    }
    ingest::forget_host(&app, &id).await?;
    Ok(Json(Value::Null))
}

#[derive(Deserialize)]
struct HostPatch {
    muted: Option<bool>,
    /// With `muted`: epoch seconds it alerts again at. Absent, until someone says so.
    muted_until: Option<i64>,
    mcp_hidden: Option<bool>,
    alerting: Option<crate::state::Alerting>,
    tags: Option<Vec<String>>,
    /// The name shown in Nyx. The machine's hostname stays as it is.
    name: Option<String>,
    /// The physical server it runs on, empty for the top level: where it sits in the tree.
    parent: Option<String>,
    /// Proxmox OCI container: the image it follows, empty for none.
    oci_image: Option<String>,
    /// Seal passwords with this key from now on: the one the host gives, compared by a person.
    sudo_key: Option<String>,
}

/// Renames a host, sets its tags and what it alerts on, keeps it out of alerts and
/// notifications or out of the MCP server's answers. Muted, its open alerts close quietly;
/// unmuted, it alerts again from its next report.
async fn patch_host(session: Session, State(app): State<Arc<App>>, Path(id): Path<String>, Extension(trail): Extension<Trail>, Json(b): Json<HostPatch>) -> ApiResult<Json<Value>> {
    let tags = b.tags.as_ref().map(|t| crate::state::parse_tags(t.iter().map(String::as_str)));
    let alerting = b.alerting.map(|a| a.clean().map_err(ApiError::bad_request)).transpose()?;
    let name = b.name.as_deref().map(str::trim);
    let mut rec = serde_json::Map::new();
    if name == Some("") {
        return Err(ApiError::bad_request("name is required"));
    }
    let oci_image = b.oci_image.as_deref().map(str::trim);
    if oci_image.is_some_and(|i| !i.is_empty() && !nyx_proto::oci_image_ok(i)) {
        return Err(ApiError::bad_request("not an image reference, such as docker.io/library/nginx:latest"));
    }
    {
        let mut st = app.lock();
        if let Some(n) = name {
            if st.hosts.values().any(|h| h.id != id && h.name.eq_ignore_ascii_case(n)) {
                return Err(ApiError::bad_request("a host has this name already"));
            }
        }
        let moved = b.parent.as_ref().is_some_and(|p| st.hosts.get(&id).is_some_and(|h| h.parent != *p));
        if moved && st.hosts.get(&id).is_some_and(Host::is_container) {
            return Err(ApiError::bad_request("a container stays on the Proxmox host it runs on"));
        }
        if let Some(p) = b.parent.as_deref().filter(|p| !p.is_empty()) {
            let server = st.hosts.get(p).is_some_and(|s| HostKind::parse(&s.kind).is_some_and(HostKind::has_physical_disks));
            if p == id || !server {
                return Err(ApiError::bad_request("a host can only run on a physical server"));
            }
        }
        // Tie a VM to its Proxmox guest while the old name still finds it.
        let guest = st.hosts.get(&id).and_then(|h| ingest::vm_guest(h, st.hosts.get(&h.parent)?.live.as_ref()?.guests.as_slice()));
        let h = st.hosts.get_mut(&id).ok_or_else(ApiError::not_found)?;
        if let Some(vmid) = guest.filter(|_| name.is_some()) {
            h.guest_vmid = vmid;
            rec.insert("guest_vmid".into(), vmid.into());
        }
        if let Some(n) = name {
            h.name = n.into();
        }
        if let Some(p) = b.parent.as_ref().filter(|_| moved) {
            // Moved elsewhere, the guest it was tied to is found again on the new server.
            (h.parent, h.guest_vmid) = (p.clone(), 0);
            rec.insert("parent".into(), p.clone().into());
            rec.insert("guest_vmid".into(), 0.into());
        }
        if let Some(m) = b.muted {
            (h.muted, h.muted_until) = (m, if m { b.muted_until.unwrap_or(0).max(0) } else { 0 });
        }
        if let Some(m) = b.mcp_hidden {
            h.mcp_hidden = m;
        }
        if let Some(a) = &alerting {
            h.alerting = a.clone();
        }
        if let Some(t) = &tags {
            h.tags = t.clone();
        }
        // Another image: what it runs is unknown until Nyx makes it from that one.
        if let Some(i) = oci_image.filter(|i| *i != h.oci_image) {
            (h.oci_image, h.oci_digest) = (i.into(), String::new());
            rec.insert("oci_image".into(), i.into());
            rec.insert("oci_digest".into(), "".into());
        }
        if let Some(k) = b.sudo_key {
            // A person compares it, and a script that holds a token cannot.
            if session.1 == Via::Token {
                return Err(ApiError::new(StatusCode::FORBIDDEN, "an API token cannot trust a key: compare it in the web interface"));
            }
            // It may have changed again since the person looked.
            if h.live.as_ref().and_then(|l| l.sudo.as_ref()).is_none_or(|s| s.key != k) {
                return Err(ApiError::bad_request("the host gives another key now: compare it again"));
            }
            trail.note(&h.name, "sudo key trusted");
            rec.insert("sudo_key".into(), k.clone().into());
            h.sudo_key = k;
        }
    }
    if let Some(n) = name {
        rec.insert("name".into(), n.into());
    }
    if let Some(m) = b.muted {
        rec.insert("muted".into(), m.into());
        let until = b.muted_until.filter(|u| m && *u > 0).and_then(|u| Timestamp::from_second(u).ok());
        rec.insert("muted_until".into(), until.map(pb_date).unwrap_or_default().into());
    }
    if let Some(m) = b.mcp_hidden {
        rec.insert("mcp_hidden".into(), m.into());
    }
    if let Some(a) = &alerting {
        rec.insert("alerting".into(), json!(a));
    }
    if let Some(t) = &tags {
        rec.insert("tags".into(), t.join(",").into());
    }
    app.core.pb.update("hosts", &id, &Value::Object(rec)).await?;
    if b.muted == Some(true) {
        app.silence(&id).await?;
    } else if alerting.is_some() {
        app.settle_alerts(&id).await?;
    }
    Ok(Json(json!({"tags": tags})))
}

/// Package sources are the largest action sealed with a password.
const MAX_BOX: usize = 2 << 20;

#[derive(Deserialize)]
struct CommandReq {
    action: String,
    kind: Option<String>,
    ct_autoinstall: Option<bool>,
    /// For `set_dns`: IP addresses, empty for the system's resolver.
    dns: Option<Vec<String>>,
    /// For `firewall`: `add` or `delete`, and the rule.
    op: Option<String>,
    rule: Option<nyx_proto::FwRule>,
    /// For `repos`: the source files to write, an empty one is deleted.
    files: Option<Vec<nyx_proto::RepoFile>>,
    /// For `container`: its name.
    name: Option<String>,
    /// The name and password of someone with sudo rights, sealed for the host that runs this.
    sudo: Option<String>,
}

/// A box waits in memory for the next report: not for a host that is away, nor for one that
/// would refuse the action without it.
fn sealed(h: &Host, action: &str, sudo: Option<String>) -> ApiResult<Option<String>> {
    match sudo {
        None if h.asks(action) => Err(ApiError::bad_request("this host asks for a sudo password, sealed in the browser: use the web interface, or run `sudo nyx-agent allow` on the host")),
        Some(b) if b.len() > MAX_BOX => Err(ApiError::bad_request("the sealed password is too long")),
        Some(_) if !h.online(Timestamp::now().as_second()) => Err(ApiError::bad_request("the host does not report: no password is kept for later")),
        s => Ok(s.filter(|_| h.asks(action))),
    }
}

async fn command(_: Session, State(app): State<Arc<App>>, Path(id): Path<String>, Extension(trail): Extension<Trail>, Json(mut b): Json<CommandReq>) -> ApiResult<Json<Value>> {
    let host = app.lock().hosts.get(&id).map(|h| h.name.clone()).unwrap_or_default();
    trail.note(&host, [Some(&b.action), b.op.as_ref(), b.name.as_ref()].into_iter().flatten().map(String::as_str).collect::<Vec<_>>().join(" "));
    let sudo = b.sudo.take();
    let name = b.action.clone();
    // Reading a service changes nothing.
    let asked = if name == "service" && !matches!(b.op.as_deref(), Some("start" | "stop" | "restart")) { "" } else { name.as_str() };
    let action = match name.as_str() {
        "check_updates" => Action::CheckUpdates,
        "update_system" => Action::UpdateSystem,
        "clean_system" => Action::CleanSystem,
        "update_agent" => Action::UpdateAgent,
        "set_kind" => Action::SetKind {
            kind: b.kind.as_deref().and_then(HostKind::parse).ok_or_else(|| ApiError::bad_request("unknown deployment type"))?,
            ct_autoinstall: b.ct_autoinstall.unwrap_or(false),
        },
        "set_dns" => Action::SetDns {
            servers: b.dns.unwrap_or_default().iter().map(|s| s.trim().parse()).collect::<Result<_, _>>().map_err(|_| ApiError::bad_request("DNS servers are IP addresses"))?,
        },
        "firewall" => {
            let mut change = nyx_proto::FirewallChange { op: b.op.unwrap_or_default(), rule: b.rule.unwrap_or_default() };
            change.normalize();
            change.check().map_err(ApiError::bad_request)?;
            Action::Firewall(change)
        }
        "repos" => {
            let files = b.files.unwrap_or_default();
            if files.is_empty() {
                return Err(ApiError::bad_request("no source file to write"));
            }
            files.iter().try_for_each(nyx_proto::RepoFile::check).map_err(ApiError::bad_request)?;
            Action::Repos { files }
        }
        "container" => {
            let (op, name) = (b.op.unwrap_or_default(), b.name.unwrap_or_default());
            if !["start", "stop", "restart", "logs"].contains(&op.as_str()) || !nyx_proto::container_name_ok(&name) {
                return Err(ApiError::bad_request("unknown operation or invalid container name"));
            }
            Action::Container { op, name }
        }
        "service" => {
            let (op, name) = (b.op.unwrap_or_default(), b.name.unwrap_or_default());
            if !["start", "stop", "restart", "logs", "status", "cat"].contains(&op.as_str()) || !nyx_proto::unit_name_ok(&name) {
                return Err(ApiError::bad_request("unknown operation or invalid service name"));
            }
            Action::Service { op, name }
        }
        "update_oci" => {
            let (parent, vmid, image) = {
                let st = app.lock();
                let h = st.hosts.get(&id).ok_or_else(ApiError::not_found)?;
                (h.parent.clone(), h.vmid, h.oci_image.clone())
            };
            if parent.is_empty() || vmid == 0 {
                return Err(ApiError::bad_request("only a container of a Proxmox host can follow an image"));
            }
            if image.is_empty() {
                return Err(ApiError::bad_request("set the image it follows first"));
            }
            let mut st = app.lock();
            let h = st.hosts.get_mut(&parent).ok_or_else(ApiError::not_found)?;
            let sudo = sealed(h, asked, sudo)?;
            let cmd = nyx_srv::random_hex(8);
            h.queue.push(Command { sudo, ..Command::new(cmd.clone(), Action::UpdateOci { vmid, image }) });
            st.oci_pending.insert(cmd.clone(), id);
            return Ok(Json(json!({"id": cmd})));
        }
        _ => return Err(ApiError::bad_request("unknown action")),
    };
    let mut st = app.lock();
    let h = st.hosts.get_mut(&id).ok_or_else(ApiError::not_found)?;
    let sudo = sealed(h, asked, sudo)?;
    let cmd = if matches!(action, Action::UpdateSystem | Action::CleanSystem | Action::UpdateAgent) {
        let cmd = h.start_update(vec![action], Timestamp::now().as_second()).ok_or_else(|| ApiError::bad_request("an update is already running on this host"))?;
        h.seal(&cmd, sudo);
        cmd
    } else {
        let cmd = nyx_srv::random_hex(8);
        h.queue.push(Command { sudo, ..Command::new(cmd.clone(), action) });
        cmd
    };
    Ok(Json(json!({"id": cmd})))
}

/// The latest command results of every host, to follow a change sent to many at once.
async fn results(_: Session, State(app): State<Arc<App>>) -> Json<Value> {
    Json(json!(app.lock().results))
}

#[derive(Deserialize, Default)]
struct UpdateAll {
    /// Only these hosts; none, every host.
    #[serde(default)]
    ids: Vec<String>,
    /// The sealed password of each host that asks for one, by host.
    #[serde(default)]
    sudo: std::collections::HashMap<String, String>,
}

async fn update_all(_: Session, State(app): State<Arc<App>>, body: Option<Json<UpdateAll>>) -> Json<Value> {
    let UpdateAll { ids, mut sudo } = body.map(|b| b.0).unwrap_or_default();
    sudo.retain(|_, b| b.len() <= MAX_BOX);
    Json(json!({"started": app.lock().update_all(Timestamp::now().as_second(), &ids, sudo)}))
}

#[derive(Deserialize)]
struct SeriesQuery {
    host: Option<String>,
    /// Several hosts at once, comma-separated: the answer is keyed by host id.
    hosts: Option<String>,
    range: Option<String>,
}

const MAX_CHART_HOSTS: usize = 24;

fn thin(mut points: Vec<Value>) -> Vec<Value> {
    if points.len() > MAX_POINTS {
        let step = points.len().div_ceil(MAX_POINTS);
        points = points.into_iter().step_by(step).collect();
    }
    points
}

/// The fleet average comes from RAM, and so does the last hour of a host. Longer
/// ranges of a host come from its rollups.
async fn series(_: Session, State(app): State<Arc<App>>, Query(q): Query<SeriesQuery>) -> ApiResult<Json<Value>> {
    let range = q.range.as_deref().unwrap_or("24h");
    let since = Timestamp::now() - SignedDuration::from_hours(range_hours(range)?);
    if let Some(ids) = q.hosts.filter(|h| !h.is_empty()) {
        let mut out = serde_json::Map::new();
        for id in ids.split(',').filter(|i| !i.is_empty()).take(MAX_CHART_HOSTS) {
            out.insert(id.to_string(), json!(host_series(&app, id, range, since).await?));
        }
        return Ok(Json(Value::Object(out)));
    }
    let Some(id) = q.host.filter(|h| !h.is_empty()) else {
        let st = app.lock();
        let points = st.fleet.iter().filter(|p| p.t >= since.as_second()).map(|p| json!({"t": p.t, "cpu": p.cpu, "mem": p.mem}));
        return Ok(Json(json!(thin(points.collect()))));
    };
    Ok(Json(json!(host_series(&app, &id, range, since).await?)))
}

/// Every measure of one host: from RAM for the last hour, from its rollups beyond.
pub async fn host_series(app: &App, id: &str, range: &str, since: Timestamp) -> ApiResult<Vec<Value>> {
    if range == "1h" {
        let (ram, first): (Vec<Value>, i64) = {
            let st = app.lock();
            let live: Vec<_> = st.hosts.get(id).and_then(|h| h.live.as_ref()).map_or(vec![], |l| l.series.iter().filter(|p| p.t >= since.as_second()).copied().collect()); // idle pace: the buffer spans 4 h
            (live.iter().map(|p| json!(p)).collect(), live.first().map_or(i64::MAX, |p| p.t))
        };
        // After a restart RAM only holds what came since: the five-minute rollups fill the hour before.
        if first - since.as_second() <= 300 {
            return Ok(ram);
        }
        let mut points = rollups(app, id, since, Timestamp::from_second(first).ok()).await?;
        points.extend(ram);
        return Ok(points);
    }
    Ok(thin(rollups(app, id, since, None).await?))
}

/// The rollups of a host from `since`, and before `until` when given.
async fn rollups(app: &App, id: &str, since: Timestamp, until: Option<Timestamp>) -> ApiResult<Vec<Value>> {
    let mut filter = format!("t >= {} && host = {}", pb_quote(&pb_date(since)), pb_quote(id));
    if let Some(u) = until {
        filter += &format!(" && t < {}", pb_quote(&pb_date(u)));
    }
    let mut points = vec![];
    app.core.pb.each("rollups", &filter, "t", "t,cpu,mem,disk,temp,rx,tx", |r| {
        points.extend(rollup_time(&r).map(|t| json!({"t": t, "cpu": r["cpu"], "mem": r["mem"], "disk": r["disk"], "temp": r["temp"], "rx": r["rx"], "tx": r["tx"]})))
    }).await?;
    Ok(points)
}

#[derive(Deserialize)]
struct RangeQuery { range: Option<String> }

/// The history of what a host reports besides its main figures, by key: `{"load1": [[t, v]]}`.
/// As [`host_series`], the last hour comes from RAM and the rest from the rollups.
async fn host_details(_: Session, State(app): State<Arc<App>>, Path(id): Path<String>, Query(q): Query<RangeQuery>) -> ApiResult<Json<Value>> {
    let range = q.range.as_deref().unwrap_or("1h");
    let since = Timestamp::now() - SignedDuration::from_hours(range_hours(range)?);
    let mut ram: Vec<(String, i64, f32)> = vec![];
    {
        let st = app.lock();
        let h = st.hosts.get(&id).ok_or_else(ApiError::not_found)?;
        if let Some(l) = h.live.as_ref().filter(|_| range == "1h") {
            ram.extend(l.details.since(since.as_second()).map(|(k, t, v)| (k.clone(), t, v)));
        }
    }
    let first = ram.iter().map(|(_, t, _)| *t).min().unwrap_or(i64::MAX);
    let mut rows = vec![];
    if first - since.as_second() > 300 {
        let mut filter = format!("t >= {} && host = {}", pb_quote(&pb_date(since)), pb_quote(&id));
        if let Ok(until) = Timestamp::from_second(first) {
            filter += &format!(" && t < {}", pb_quote(&pb_date(until)));
        }
        app.core.pb.each("rollups", &filter, "t", "t,values", |r| rows.extend(rollup_time(&r).map(|t| json!([t, r["values"]])))).await?;
    }
    let mut out: std::collections::BTreeMap<String, Vec<Value>> = Default::default();
    for row in thin(rows) {
        for (k, v) in row[1].as_object().into_iter().flatten() {
            out.entry(k.clone()).or_default().push(json!([row[0], v]));
        }
    }
    for (k, t, v) in ram {
        out.entry(k).or_default().push(json!([t, v]));
    }
    Ok(Json(json!(out)))
}

pub fn range_hours(range: &str) -> ApiResult<i64> {
    match range {
        "1h" => Ok(1),
        "24h" => Ok(24),
        "7d" => Ok(168),
        "30d" => Ok(720),
        "90d" => Ok(2160),
        "180d" => Ok(4320),
        "365d" => Ok(8760),
        _ => Err(ApiError::bad_request("unknown range")),
    }
}

fn rollup_time(r: &Value) -> Option<i64> {
    Some(r["t"].as_str()?.parse::<Timestamp>().ok()?.as_second())
}

/// Every Docker container; for the MCP server (`mcp`), those of the hosts it may tell about.
pub fn containers_json(app: &App, mcp: bool) -> Vec<Value> {
    let st = app.lock();
    st.hosts.values().filter(|h| !(mcp && h.mcp_hidden)).filter_map(|h| Some((h, h.live.as_ref()?)))
        .flat_map(|(h, l)| l.containers.iter().map(|c| json!({"host": h.name, "host_id": h.id, "name": c.name, "image": c.image, "state": c.state, "status": c.status, "cpu_pct": c.cpu_pct, "mem_used": c.mem_used, "mem_limit": c.mem_limit, "mem_pct": pct(c.mem_used, c.mem_limit), "id": c.id, "outdated": st.images.outdated(c)})))
        .collect()
}

async fn containers(_: Session, State(app): State<Arc<App>>) -> Json<Value> {
    Json(json!(containers_json(&app, false)))
}

/// Every systemd service of every host, each with its host.
async fn services(_: Session, State(app): State<Arc<App>>) -> Json<Value> {
    let st = app.lock();
    let rows: Vec<Value> = st.hosts.values().filter_map(|h| Some((h, h.live.as_ref()?)))
        .flat_map(|(h, l)| l.services.iter().map(|s| { let mut v = json!(s); v["host"] = h.name.clone().into(); v["host_id"] = h.id.clone().into(); v }))
        .collect();
    Json(json!(rows))
}

async fn storage(_: Session, State(app): State<Arc<App>>) -> Json<Value> {
    let st = app.lock();
    let now = Timestamp::now().as_second();
    let mut disks = vec![];
    let mut smart = vec![];
    let mut pools = vec![];
    for (id, h) in &st.hosts {
        let Some(l) = &h.live else { continue };
        let online = host_status(h, now, &st.thresholds) != "off"; // figures of an offline host are its last known ones
        disks.extend(l.report.disks.iter().map(|d| json!({
            "host": h.name, "host_id": id, "online": online, "mount": d.mount, "fs": d.fs, "device": d.device,
            "used": d.used, "total": d.total, "pct": pct(d.used, d.total),
        })));
        pools.extend(l.pools.iter().map(|p| { let mut v = json!(p); v["host"] = json!(h.name); v["host_id"] = json!(id); v }));
        smart.extend(l.smart.iter().map(|d| { let mut v = json!(d); v["host"] = json!(h.name); v["host_id"] = json!(id); v }));
    }
    Json(json!({"disks": disks, "smart": smart, "pools": pools, "thresholds": st.thresholds}))
}

#[derive(Deserialize)]
struct LogQuery {
    host: Option<String>,
    q: Option<String>,
    /// Adds the lines a rule hides, marked `ignored`.
    ignored: Option<bool>,
}

async fn logs(_: Session, State(app): State<Arc<App>>, Query(q): Query<LogQuery>) -> Json<Value> {
    let st = app.lock();
    let needle = q.q.unwrap_or_default().to_lowercase();
    let (mut hidden, mut lines): (Vec<_>, Vec<_>) = st.hosts.values()
        .filter(|h| q.host.as_ref().is_none_or(|id| id.is_empty() || *id == h.id))
        .filter_map(|h| Some((h, h.live.as_ref()?)))
        .flat_map(|(h, l)| l.logs.iter().map(move |line| (h, line.as_str())))
        .filter(|(_, line)| needle.is_empty() || line.to_lowercase().contains(&needle))
        .partition(|(h, line)| st.ignores(&h.id, line));
    // Cut apart, so that what is hidden never takes the place of what is not.
    for l in [&mut hidden, &mut lines] {
        l.sort_by(|a, b| b.1.cmp(a.1)); // lines start with a timestamp
        l.truncate(500);
    }
    let mut out: Vec<Value> = lines.iter().map(|(h, l)| json!({"host": h.name, "host_id": h.id, "line": l})).collect();
    if q.ignored == Some(true) {
        out.extend(hidden.iter().map(|(h, l)| json!({"host": h.name, "host_id": h.id, "line": l, "ignored": true})));
    }
    Json(json!(out))
}

#[derive(Deserialize)]
struct LiveQuery {
    after: Option<u64>,
}

/// Asking is what keeps the agent sending: it stops soon after the last request.
async fn live_logs(_: Session, State(app): State<Arc<App>>, Path(id): Path<String>, Query(q): Query<LiveQuery>) -> ApiResult<Json<Value>> {
    let now = Timestamp::now().as_second();
    let mut st = app.lock();
    st.hosts.get_mut(&id).ok_or_else(ApiError::not_found)?.watched_until = now + crate::state::LIVE_WATCH_S;
    let h = &st.hosts[&id];
    let mut lines = h.tail.since(q.after.unwrap_or(0));
    lines.retain(|line| !st.ignores(&id, line));
    Ok(Json(json!({"seq": h.tail.seq, "lines": lines, "connected": now - h.tail_seen <= crate::state::LIVE_WATCH_S})))
}

async fn probes(_: Session, State(app): State<Arc<App>>) -> Json<Vec<Value>> {
    Json(crate::probes::snapshot(&app))
}

#[derive(Deserialize)]
struct ProbeSeriesQuery {
    metric: Option<String>,
    range: Option<String>,
}

/// History of one probe: latency, or an SNMP value by label.
async fn probe_series(_: Session, State(app): State<Arc<App>>, Path(id): Path<String>, Query(q): Query<ProbeSeriesQuery>) -> ApiResult<Json<Value>> {
    let hours = range_hours(q.range.as_deref().unwrap_or("24h"))?;
    let filter = format!("probe = {} && t >= {}", pb_quote(&id), pb_quote(&pb_date(Timestamp::now() - SignedDuration::from_hours(hours))));
    let metric = q.metric.unwrap_or_default();
    let mut points = vec![];
    app.core.pb.each("probe_rollups", &filter, "t", "t,latency_ms,values", |r| {
        let v = if metric.is_empty() { r["latency_ms"].as_f64() } else { r["values"][&metric].as_f64() };
        points.extend(rollup_time(&r).zip(v).map(|(t, v)| json!({"t": t, "v": v})));
    }).await?;
    Ok(Json(json!(thin(points))))
}

async fn probes_changed(_: Session, State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    crate::probes::reload(&app).await?;
    Ok(Json(Value::Null))
}

fn check_setting(key: &str) -> ApiResult<()> {
    if SETTINGS.contains(&key) { Ok(()) } else { Err(ApiError::not_found()) }
}

async fn get_setting(_: Person, State(app): State<Arc<App>>, Path(key): Path<String>) -> ApiResult<Json<Value>> {
    check_setting(&key)?;
    let value = app.core.pb.setting(&key).await?;
    Ok(Json(match (value, key.as_str()) {
        (v, "thresholds") => json!(crate::state::Thresholds::global(v)),
        (Some(mut v), "ups") => {
            crate::ups::mask(&mut v);
            v
        }
        (Some(mut v), "apps") => {
            crate::apps::mask(&mut v);
            v
        }
        (Some(v), _) => v,
        (None, "maintenance") => json!(crate::state::Maintenance::default()),
        (None, "reports") => json!(crate::reports::Settings::default()),
        _ => json!({}),
    }))
}

async fn put_setting(_: Person, State(app): State<Arc<App>>, Path(key): Path<String>, Json(mut v): Json<Value>) -> ApiResult<Json<Value>> {
    check_setting(&key)?;
    if key == "probe_dns" || key == "agent_dns" {
        crate::probes::parse_servers(v["servers"].as_str().unwrap_or_default()).map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    }
    let overwrite = key == "thresholds" && v.as_object_mut().and_then(|o| o.remove("overwrite")) == Some(json!(true));
    if key == "thresholds" {
        serde_json::from_value::<crate::state::Thresholds>(v.clone()).map_err(|e| ApiError::bad_request(e.to_string()))?.check().map_err(ApiError::bad_request)?;
    }
    if key == "log_ignore" {
        crate::state::LogRule::parse(&v).map_err(ApiError::bad_request)?;
    }
    if key == "ups" {
        crate::ups::check(&v).map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
        crate::ups::seal(&mut v, &app.core.pb.setting("ups").await?.unwrap_or_default());
        crate::ups::save(&app, &v).await?;
    } else if key == "apps" {
        crate::apps::check(&v).map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
        crate::apps::seal(&mut v, &app.core.pb.setting("apps").await?.unwrap_or_default());
        app.core.pb.set_setting(&key, &v).await?;
        // Read them now, so the settings show at once whether each one works.
        crate::apps::tick(&app).await?;
    } else {
        app.core.pb.set_setting(&key, &v).await?;
    }
    if key == "tempo" {
        app.lock().tempo = None; // New keys must be tried right away.
    }
    app.reload_settings().await?;
    if key == "thresholds" {
        app.apply_thresholds(overwrite).await?;
    }
    if key == "maintenance" {
        ingest::refresh_beta_agents(&app).await.map_err(|e| ApiError::bad_request(format!("Saved, but the beta agents could not be fetched: {e:#}")))?;
    }
    Ok(Json(Value::Null))
}

/// Someone uses the monitor: agents report at full pace for a while, see `ingest::report`.
async fn viewed(State(app): State<Arc<App>>, req: axum::extract::Request, next: axum::middleware::Next) -> axum::response::Response {
    app.lock().viewed_until = Timestamp::now().as_second() + crate::state::VIEW_S;
    next.run(req).await
}

async fn pipelines(_: Session, State(app): State<Arc<App>>) -> Json<Value> {
    Json(json!(crate::pipelines::snapshot(&app)))
}

/// After adding or editing a pipeline: ask the forges now instead of at the next round.
async fn pipelines_refresh(_: Session, State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    crate::pipelines::tick(&app).await?;
    Ok(Json(Value::Null))
}

pub fn router(app: Arc<App>) -> Router {
    Router::new()
        .route("/api/overview", get(overview))
        .route("/api/map", get(map))
        .route("/api/hosts", get(hosts).post(add_host))
        .route("/api/hosts/update-all", post(update_all))
        .route("/api/updates", get(updates))
        .route("/api/hosts/{id}", get(host).patch(patch_host).delete(delete_host))
        .route("/api/hosts/{id}/details", get(host_details))
        .route("/api/hosts/{id}/install", get(install_line))
        .route("/api/hosts/{id}/command", post(command))
        .route("/api/results", get(results))
        .route("/api/hosts/{id}/logs/live", get(live_logs))
        .route("/api/series", get(series))
        .route("/api/containers", get(containers))
        .route("/api/services", get(services))
        .route("/api/storage", get(storage))
        .route("/api/logs", get(logs))
        .route("/api/probes", get(probes))
        .route("/api/probes/reload", post(probes_changed))
        .route("/api/probes/{id}/series", get(probe_series))
        .route("/api/pipelines", get(pipelines))
        .route("/api/pipelines/refresh", post(pipelines_refresh))
        .route("/api/settings/{key}", get(get_setting).put(put_setting))
        .route_layer(axum::middleware::from_fn_with_state(app.clone(), viewed))
        .with_state(app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn install_address_is_a_url_and_nothing_a_shell_would_run() {
        let url = |u: &str| agent_url(Some(u), "http://default:8081").ok();
        assert_eq!(url(" https://monitor.example.org:8443/ ").as_deref(), Some("https://monitor.example.org:8443"));
        assert_eq!(url("http://[fd00::1]:8081").as_deref(), Some("http://[fd00::1]:8081"));
        assert_eq!(url("").as_deref(), Some("http://default:8081"));
        assert_eq!(agent_url(None, "http://default:8081").ok().as_deref(), Some("http://default:8081"));
        for bad in ["monitor.example.org", "ftp://host", "http://", "http://a;reboot", "http://$(id)", "http://a b", "http://a|sh", "http://a'b"] {
            assert!(url(bad).is_none(), "{bad}");
        }
    }
}
