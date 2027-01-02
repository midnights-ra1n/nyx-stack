//! UPSes of the network, which no agent sees: a NUT or apcupsd server, or the network card of
//! an Eaton, an APC or any other through SNMP. Set in the `ups` setting.

use jiff::Timestamp;
use crate::{
    snmp::{self, Item, Val},
    state::{ups_left, ups_problem, App, Wanted},
};
use anyhow::{bail, ensure, Context};
use axum::{extract::State as Ax, routing::get, Json, Router};
use nyx_proto::{Action, Command, Ups};
use nyx_srv::{auth::Session, notify};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::HashSet, sync::Arc};

/// Often: a power cut is told while there is still time to act.
pub const EVERY_S: u64 = 15;
/// Readings missed in a row before it alerts.
const MISSES: u32 = 4;

#[derive(Deserialize, Clone)]
struct Unit {
    name: String,
    kind: String,
    address: String,
    #[serde(default)]
    snmp: snmp::Config,
    /// Fingerprint of a NUT server's certificate, see [`crate::nut`].
    #[serde(default)]
    cert: String,
}

/// Hosts to shut down before the battery of a UPS is empty. None by default: NUT's own `upsmon`
/// or the card of the UPS may already do it.
#[derive(Deserialize, Clone)]
struct Policy {
    ups: String,
    /// The host whose agent reads the UPS, empty for one of the network.
    #[serde(default)]
    host: String,
    /// Shut down at this charge in %, or with these minutes left. 0 to leave it out.
    #[serde(default)]
    charge: f32,
    #[serde(default)]
    minutes: u64,
    hosts: Vec<Target>,
}

#[derive(Deserialize, Clone)]
struct Target {
    id: String,
    /// Once the others are down: what runs Nyx, the network or the storage.
    #[serde(default)]
    last: bool,
}

/// What one entry of the setting last answered. Kept as it was while it does not.
#[derive(Default)]
pub struct Live {
    pub list: Vec<Ups>,
    error: String,
    misses: u32,
    encrypted: bool,
}

impl Live {
    pub fn answers(&self) -> bool {
        self.error.is_empty()
    }
}

/// The entries of the setting, checked.
fn units(setting: &Value) -> anyhow::Result<Vec<Unit>> {
    let Some(list) = setting.get("units").filter(|u| !u.is_null()) else { return Ok(vec![]) };
    let list: Vec<Unit> = serde_json::from_value(list.clone()).context("each UPS needs a name, a kind and an address")?;
    let mut names = HashSet::new();
    for u in &list {
        ensure!(!u.name.trim().is_empty() && !u.address.trim().is_empty(), "each UPS needs a name and an address");
        ensure!(["nut", "apcupsd", "snmp"].contains(&u.kind.as_str()), "unknown kind of UPS");
        ensure!(names.insert(u.name.trim().to_lowercase()), "two UPSes have the same name");
    }
    Ok(list)
}

fn policies(setting: &Value) -> anyhow::Result<Vec<Policy>> {
    let Some(list) = setting.get("shutdown").filter(|u| !u.is_null()) else { return Ok(vec![]) };
    serde_json::from_value(list.clone()).context("each shutdown needs a UPS and hosts")
}

pub fn check(setting: &Value) -> anyhow::Result<()> {
    let units = units(setting)?;
    let mut seen = HashSet::new();
    for p in policies(setting)? {
        let of = |u: &Unit| p.ups == u.name.trim() || p.ups.starts_with(&format!("{} / ", u.name.trim()));
        ensure!(!p.host.is_empty() && !p.ups.is_empty() || units.iter().any(of), "shutdown: no UPS is named {}", p.ups);
        ensure!(seen.insert((p.host, p.ups.clone())), "shutdown: {} is there twice", p.ups);
        // Nearly full, it would stop everything at each power cut, however short.
        ensure!((0.0..=90.0).contains(&p.charge) && p.minutes <= 240, "shutdown: from 0 to 90 %, and from 0 to 240 minutes");
    }
    Ok(())
}

// SNMP -------------------------------------------------------------------------

const APC: [&str; 7] = [
    "1.3.6.1.4.1.318.1.1.1.4.1.1.0", // output status
    "1.3.6.1.4.1.318.1.1.1.2.1.1.0", // battery status
    "1.3.6.1.4.1.318.1.1.1.2.2.1.0", // charge, %
    "1.3.6.1.4.1.318.1.1.1.2.2.3.0", // time left, 1/100 s
    "1.3.6.1.4.1.318.1.1.1.4.2.3.0", // load, %
    "1.3.6.1.4.1.318.1.1.1.1.1.1.0", // model
    "1.3.6.1.4.1.318.1.1.1.2.2.4.0", // 2: the battery is to replace
];
/// The standard UPS-MIB (RFC 1628), which the cards of Eaton and most others speak.
const STANDARD: [&str; 6] = [
    "1.3.6.1.2.1.33.1.4.1.0",     // output source
    "1.3.6.1.2.1.33.1.2.1.0",     // battery status
    "1.3.6.1.2.1.33.1.2.4.0",     // charge, %
    "1.3.6.1.2.1.33.1.2.3.0",     // time left, minutes
    "1.3.6.1.2.1.33.1.4.4.1.5.1", // load of the first line, %
    "1.3.6.1.2.1.33.1.1.2.0",     // model
];

/// A reading in the words of NUT, `None` when the device has no such values.
fn from_snmp(vals: &[Val], apc: bool) -> Option<Ups> {
    let num = |i: usize| match vals.get(i) { Some(Val::Num(n)) => Some(*n), _ => None };
    let output = num(0)? as i64;
    let (on_battery, off) = if apc { (output == 3, output == 7) } else { (output == 5, output == 2) };
    // Both give 3 for a low battery; the standard has 4 for an empty one, APC 4 for a faulty one.
    let battery = num(1).unwrap_or_default() as i64;
    let flags = [(!on_battery && !off, "OL"), (on_battery, "OB"), (off, "OFF"), (battery == 3 || (battery == 4 && !apc), "LB"), (apc && (battery == 4 || num(6) == Some(2.0)), "RB")];
    Some(Ups {
        name: String::new(),
        model: match vals.get(5) { Some(Val::Text(t)) => t.clone(), _ => String::new() },
        status: flags.iter().filter(|(on, _)| *on).map(|(_, f)| *f).collect::<Vec<_>>().join(" "),
        charge_pct: num(2).map(|v| v as f32),
        runtime_s: num(3).map(|v| if apc { v / 100.0 } else { v * 60.0 } as u64),
        load_pct: num(4).map(|v| v as f32),
    })
}

async fn ask_snmp(address: &str, cfg: &snmp::Config) -> anyhow::Result<Ups> {
    for (apc, oids) in [(true, &APC[..]), (false, &STANDARD[..])] {
        let items = oids.iter().map(|o| Item { oid: (*o).into(), ..Item::default() }).collect();
        if let Some(u) = from_snmp(&snmp::poll(address, &snmp::Config { items, ..cfg.clone() }).await?, apc) {
            return Ok(u);
        }
    }
    bail!("this device answers, but not as a UPS")
}

// Polling ----------------------------------------------------------------------

async fn read(u: &Unit) -> anyhow::Result<(Vec<Ups>, String)> {
    let address = u.address.trim().to_string();
    let known = u.cert.clone();
    let (mut list, cert) = match u.kind.as_str() {
        "snmp" => (vec![ask_snmp(&address, &u.snmp).await?], String::new()),
        "apcupsd" => (vec![tokio::task::spawn_blocking(move || nyx_proto::ups::apcupsd(&address)).await??], String::new()),
        _ => tokio::task::spawn_blocking(move || crate::nut::read(&address, &known)).await??,
    };
    ensure!(!list.is_empty(), "this server has no UPS");
    ensure!(list.iter().all(|l| !l.status.is_empty()), "the server answers, but not its UPS: check the cable");
    let several = list.len() > 1;
    for l in &mut list {
        l.name = if several { format!("{} / {}", u.name.trim(), l.name) } else { u.name.trim().into() };
    }
    Ok((list, cert))
}

fn wanted(name: &str, live: &Live) -> Vec<Wanted> {
    let alert = |name: &str, severity, message, detail| Wanted { key: format!("ups:{name}"), kind: "state", severity, message, detail, host: name.into() };
    // One that went silent on battery keeps its alert: silence is no recovery.
    let mut out: Vec<Wanted> = live.list.iter().filter_map(|u| ups_problem(u).map(|(severity, what)| alert(&u.name, severity, format!("UPS {} {what}", u.name), ups_left(u)))).collect();
    if out.is_empty() && live.misses >= MISSES {
        out.push(alert(name, "warn", format!("UPS {name} does not answer"), live.error.clone()));
    }
    out
}

// Shutdowns --------------------------------------------------------------------

/// Readings in a row that must agree before anything is shut down.
const SURE: u32 = 2;
/// How long the first hosts have to stop before the last ones do.
const LAST_AFTER_S: i64 = 180;

#[derive(Default, Debug)]
pub struct Cut {
    low: u32,
    /// When the first hosts were told, and whether the last ones were.
    started: Option<i64>,
    ended: bool,
}

#[derive(PartialEq, Debug)]
enum Step {
    Wait,
    First,
    Last,
    /// The mains is back.
    Over,
}

fn on_battery(u: &Ups) -> bool {
    let has = |f: &str| u.status.split_whitespace().any(|s| s == f);
    has("OB") && !has("CAL") // a calibration empties the battery on purpose
}

impl Policy {
    fn low(&self, u: &Ups) -> bool {
        on_battery(u)
            && (u.status.split_whitespace().any(|s| s == "LB")
                || (self.charge > 0.0 && u.charge_pct.is_some_and(|c| c <= self.charge))
                || (self.minutes > 0 && u.runtime_s.is_some_and(|r| r <= self.minutes * 60)))
    }
}

impl Cut {
    /// `ups` is `None` while it does not answer: that starts nothing, and stops nothing either,
    /// as the first hosts to go may be the ones that read it.
    fn step(&mut self, p: &Policy, ups: Option<&Ups>, first_down: bool, now: i64) -> Step {
        match ups {
            Some(u) if !on_battery(u) => {
                let over = self.started.is_some();
                *self = Self::default();
                return if over { Step::Over } else { Step::Wait };
            }
            Some(u) => self.low = if p.low(u) { self.low + 1 } else { 0 },
            None => {}
        }
        match self.started {
            None if self.low >= SURE => {
                self.started = Some(now);
                Step::First
            }
            Some(at) if !self.ended && (first_down || now - at >= LAST_AFTER_S) => {
                self.ended = true;
                Step::Last
            }
            _ => Step::Wait,
        }
    }
}

/// Tells hosts to stop, `(UPS, what to say, what is left)` for each message to send.
fn shut_down(st: &mut crate::state::State, policies: &[Policy], now: i64) -> Vec<(String, String, String)> {
    let mut say = vec![];
    st.cuts.retain(|k, _| policies.iter().any(|p| p.host == k.0 && p.ups == k.1));
    st.on_battery = false;
    // A host that is down must not find the order waiting when it starts again.
    for h in st.hosts.values_mut().filter(|h| !h.online(now)) {
        h.queue.retain(|c| !matches!(c.action, Action::PowerOff));
    }
    for p in policies {
        let ups = if p.host.is_empty() {
            st.ups.values().filter(|l| l.answers()).flat_map(|l| &l.list).find(|u| u.name == p.ups)
        } else {
            st.hosts.get(&p.host).filter(|h| h.online(now)).and_then(|h| h.live.as_ref()).and_then(|l| l.ups.iter().find(|u| u.name == p.ups))
        }
        .cloned();
        let up: Vec<(&Target, String)> = p.hosts.iter().filter_map(|t| st.hosts.get(&t.id).filter(|h| h.online(now)).map(|h| (t, h.name.clone()))).collect();
        let cut = st.cuts.entry((p.host.clone(), p.ups.clone())).or_default();
        // A stand-in may not hear hosts that are up, as they report to the primary: those it never
        // heard since it took over are not taken as down, and the last ones wait their time.
        let unheard = p.hosts.iter().filter(|t| !t.last).any(|t| st.hosts.get(&t.id).is_some_and(|h| !st.cluster.vouches(h.last_seen)));
        let step = cut.step(p, ups.as_ref(), !unheard && up.iter().all(|(t, _)| t.last), now);
        st.on_battery |= cut.started.is_some() || ups.as_ref().is_some_and(on_battery);
        let left = ups.as_ref().map(ups_left).unwrap_or_default();
        let names = |last: bool| up.iter().filter(|(t, _)| t.last == last).map(|(_, n)| n.as_str()).collect::<Vec<_>>().join(", ");
        match step {
            Step::Wait => {}
            Step::Over => {
                for t in &p.hosts {
                    if let Some(h) = st.hosts.get_mut(&t.id) {
                        h.queue.retain(|c| !matches!(c.action, Action::PowerOff));
                    }
                }
            }
            Step::First | Step::Last => {
                let last = step == Step::Last;
                if last && !names(false).is_empty() {
                    say.push((p.ups.clone(), format!("UPS {} is running out: {} did not shut down", p.ups, names(false)), left.clone()));
                }
                if !names(last).is_empty() {
                    say.push((p.ups.clone(), format!("UPS {} is running out: shutting down {}", p.ups, names(last)), left));
                }
                for (t, _) in up.iter().filter(|(t, _)| t.last == last) {
                    if let Some(h) = st.hosts.get_mut(&t.id) {
                        h.queue.push(Command { id: nyx_srv::random_hex(8), action: Action::PowerOff });
                    }
                }
            }
        }
    }
    say
}

fn cards(setting: &mut Value) -> impl Iterator<Item = &mut Value> {
    setting.get_mut("units").and_then(Value::as_array_mut).into_iter().flatten().filter_map(|u| u.get_mut("snmp"))
}

/// Seals the SNMP passwords of a setting about to be saved; a masked one keeps the value
/// the card of the same name had in `old`.
pub fn seal(setting: &mut Value, old: &Value) {
    let before = |name: &Value| old["units"].as_array().into_iter().flatten().find(|u| u["name"] == *name).map_or(Value::Null, |u| u["snmp"].clone());
    for u in setting.get_mut("units").and_then(Value::as_array_mut).into_iter().flatten() {
        let old = before(&u["name"]);
        if let Some(snmp) = u.get_mut("snmp") {
            nyx_srv::vault::seal_fields(snmp, &old, nyx_srv::vault::SNMP);
        }
    }
}

pub fn mask(setting: &mut Value) {
    cards(setting).for_each(|s| nyx_srv::vault::mask_fields(s, nyx_srv::vault::SNMP));
}

/// Seals the SNMP passwords saved before they were sealed: probes and UPS cards. Once, at start.
pub async fn seal_stored(app: &App) -> anyhow::Result<()> {
    let plain = |s: &Value| nyx_srv::vault::SNMP.iter().any(|f| s[*f].as_str().is_some_and(nyx_srv::vault::is_plain));
    for mut r in app.core.pb.list("probes", "type = 'snmp'", "").await? {
        if plain(&r["snmp"]) {
            nyx_srv::vault::seal_fields(&mut r["snmp"], &Value::Null, nyx_srv::vault::SNMP);
            app.core.pb.update("probes", r["id"].as_str().unwrap_or_default(), &json!({"snmp": r["snmp"]})).await?;
        }
    }
    if let Some(mut s) = app.core.pb.setting("ups").await?.filter(|s| cards(&mut s.clone()).any(|c| plain(c))) {
        seal(&mut s, &Value::Null);
        app.core.pb.set_setting("ups", &s).await?;
    }
    Ok(())
}

/// One at a time: a save asks at once, and next to the loop it would open an alert twice.
static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Saves the setting and asks every UPS, so that the settings say at once whether it answers.
pub async fn save(app: &App, setting: &Value) -> anyhow::Result<()> {
    let _one = ONE.lock().await;
    app.core.pb.set_setting("ups", setting).await?;
    poll(app).await
}

pub async fn tick(app: &App) -> anyhow::Result<()> {
    let _one = ONE.lock().await;
    poll(app).await
}

async fn poll(app: &App) -> anyhow::Result<()> {
    let mut setting = app.core.pb.setting("ups").await?.unwrap_or_default();
    let (units, policies) = (units(&setting)?, policies(&setting)?);
    if units.is_empty() && policies.is_empty() && app.lock().ups.is_empty() {
        let mut st = app.lock();
        (st.on_battery, st.cuts) = (false, Default::default());
        return Ok(());
    }
    let mut set = tokio::task::JoinSet::new();
    for u in units.iter().cloned() {
        set.spawn(async move { (u.name.trim().to_string(), read(&u).await) });
    }
    let mut done = vec![];
    while let Some(r) = set.join_next().await {
        done.push(r?);
    }
    let mut learnt = false;
    for (i, u) in units.iter().enumerate().filter(|(_, u)| u.cert.is_empty()) {
        if let Some((_, Ok((_, cert)))) = done.iter().find(|(n, _)| n == u.name.trim()).filter(|(_, r)| r.as_ref().is_ok_and(|r| !r.1.is_empty())) {
            setting["units"][i]["cert"] = json!(cert);
            learnt = true;
        }
    }
    if learnt {
        app.core.pb.set_setting("ups", &setting).await?;
    }
    let (want, gone, say): (Vec<Wanted>, Vec<String>, _) = {
        let mut st = app.lock();
        let gone = st.ups.keys().filter(|n| !units.iter().any(|u| u.name.trim() == **n)).cloned().collect();
        st.ups.retain(|n, _| units.iter().any(|u| u.name.trim() == n));
        for (name, res) in done {
            let live = st.ups.entry(name.clone()).or_default();
            match res {
                Ok((list, cert)) => {
                    let encrypted = !cert.is_empty() || units.iter().any(|u| u.name.trim() == name && u.kind == "snmp" && u.snmp.version == "v3" && !u.snmp.priv_proto.is_empty());
                    *live = Live { list, encrypted, ..Live::default() }
                }
                Err(e) => (live.error, live.misses) = (format!("{e:#}"), live.misses + 1),
            }
        }
        let say = shut_down(&mut st, &policies, Timestamp::now().as_second());
        (st.ups.iter().flat_map(|(n, l)| wanted(n, l)).collect(), gone, say)
    };
    for (ups, title, left) in say {
        println!("{title}. {left}");
        notify::emit(&app.core, "state", "crit", &title, &left, &ups).await;
    }
    if !gone.is_empty() {
        // Removed from the settings, not recovered.
        app.close_quietly(|k| k.strip_prefix("ups:").is_some_and(|k| gone.iter().any(|n| k == n || k.starts_with(&format!("{n} / "))))).await?;
    }
    app.reconcile("ups:", want).await
}

/// Every UPS: those of the network, then those the agents read on their host.
pub fn snapshot(app: &App, mcp: bool) -> Vec<Value> {
    let (st, now) = (app.lock(), Timestamp::now().as_second());
    let row = |u: &Ups, up: bool, error: &str, host: &str, id: &str, encrypted: Option<bool>| json!({"encrypted": encrypted, "name": u.name, "model": u.model, "status": if up { u.status.as_str() } else { "" }, "charge_pct": u.charge_pct, "runtime_s": u.runtime_s, "load_pct": u.load_pct, "host": host, "host_id": id, "error": error});
    let mut out = vec![];
    for (name, l) in &st.ups {
        if l.list.is_empty() {
            out.push(row(&Ups { name: name.clone(), ..Ups::default() }, false, &l.error, "", "", None));
        }
        out.extend(l.list.iter().map(|u| row(u, l.answers(), &l.error, "", "", Some(l.encrypted))));
    }
    let mut hosts: Vec<_> = st.hosts.values().filter(|h| !(mcp && h.mcp_hidden)).collect();
    hosts.sort_by_key(|h| h.name.to_lowercase());
    for h in hosts {
        out.extend(h.live.iter().flat_map(|l| &l.ups).map(|u| row(u, h.online(now), "", &h.name, &h.id, None)));
    }
    out
}

async fn list(_: Session, Ax(app): Ax<Arc<App>>) -> Json<Value> {
    Json(json!(snapshot(&app, false)))
}

pub fn router(app: Arc<App>) -> Router {
    Router::new().route("/api/ups", get(list)).with_state(app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn card_passwords_are_sealed_masked_and_kept_by_name() {
        let dir = std::env::temp_dir().join(format!("nyx-ups-vault-{}", std::process::id()));
        nyx_srv::vault::init(&dir).unwrap();
        let mut saved = json!({"units": [{"name": "Rack", "kind": "snmp", "snmp": {"version": "v3", "user": "u", "auth_pass": "pw-123"}}]});
        seal(&mut saved, &Value::Null);
        let stored = saved["units"][0]["snmp"]["auth_pass"].clone();
        assert!(!stored.to_string().contains("pw-123"));
        let mut shown = saved.clone();
        mask(&mut shown);
        assert_eq!(shown["units"][0]["snmp"]["auth_pass"], nyx_srv::vault::MASK);
        seal(&mut shown, &saved);
        assert_eq!(shown["units"][0]["snmp"]["auth_pass"], stored, "the mask keeps the saved password");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_setting_is_checked() {
        let unit = |name: &str, kind: &str| json!({"name": name, "kind": kind, "address": "10.0.0.5"});
        assert!(check(&json!({})).is_ok());
        assert!(check(&json!({"units": [unit("Rack", "nut"), unit("Desk", "apcupsd"), unit("Card", "snmp")]})).is_ok());
        for bad in [json!([unit("a", "nut"), unit("A ", "nut")]), json!([unit("", "nut")]), json!([unit("a", "usb")]), json!([{"name": "a"}])] {
            assert!(check(&json!({"units": bad})).is_err(), "{bad}");
        }
        let cut = |ups: &str, host: &str, charge: f32| check(&json!({"units": [unit("Rack", "nut")], "shutdown": [{"ups": ups, "host": host, "charge": charge, "hosts": [{"id": "h"}]}]}));
        assert!(cut("Rack", "", 20.0).is_ok() && cut("Rack / e", "", 20.0).is_ok() && cut("ups", "h1", 0.0).is_ok());
        assert!(cut("Gone", "", 20.0).is_err() && cut("Rack", "", 100.0).is_err());
    }

    #[test]
    fn network_cards_speak_the_words_of_nut() {
        let n = |v: &[f64]| v.iter().map(|v| Val::Num(*v)).collect::<Vec<_>>();
        let apc = from_snmp(&n(&[3.0, 3.0, 12.0, 30000.0, 40.0, 0.0, 2.0]), true).unwrap();
        assert_eq!((apc.status.as_str(), apc.runtime_s, apc.charge_pct), ("OB LB RB", Some(300), Some(12.0)));
        let mut eaton = n(&[3.0, 2.0, 100.0, 42.0, 18.0]);
        eaton.push(Val::Text("Eaton 5P 1550".into()));
        let eaton = from_snmp(&eaton, false).unwrap();
        assert_eq!((eaton.status.as_str(), eaton.runtime_s, eaton.model.as_str()), ("OL", Some(2520), "Eaton 5P 1550"));
        assert_eq!(from_snmp(&n(&[5.0, 4.0]), false).unwrap().status, "OB LB");
        assert!(from_snmp(&[Val::Missing, Val::Num(2.0)], true).is_none(), "another brand");
    }

    #[test]
    fn shutdowns_go_in_two_waves_and_stop_with_the_cut() {
        let p: Policy = serde_json::from_value(json!({"ups": "Rack", "charge": 20, "minutes": 5, "hosts": []})).unwrap();
        let ups = |status: &str, charge: f32, min: u64| Ups { status: status.into(), charge_pct: Some(charge), runtime_s: Some(min * 60), ..Ups::default() };
        let (full, low, mains) = (ups("OB", 80.0, 30), ups("OB", 20.0, 30), ups("OL CHRG", 5.0, 2));
        assert!(p.low(&low) && p.low(&ups("OB", 80.0, 5)) && p.low(&ups("OB LB", 80.0, 30)));
        assert!(!p.low(&full) && !p.low(&mains) && !p.low(&ups("OB LB CAL", 5.0, 1)));

        let mut c = Cut::default();
        assert_eq!(c.step(&p, Some(&low), false, 0), Step::Wait, "one reading can be wrong");
        assert_eq!(c.step(&p, Some(&full), false, 15), Step::Wait);
        assert_eq!(c.step(&p, Some(&low), false, 30), Step::Wait);
        assert_eq!(c.step(&p, None, false, 45), Step::Wait, "silence starts nothing");
        assert_eq!(c.step(&p, Some(&low), false, 60), Step::First);
        assert_eq!(c.step(&p, Some(&low), false, 75), Step::Wait, "told once");
        assert_eq!(c.step(&p, None, false, 60 + LAST_AFTER_S), Step::Last, "what reads the UPS went first");
        assert_eq!(c.step(&p, Some(&low), true, 999), Step::Wait);
        assert_eq!(c.step(&p, Some(&mains), true, 1000), Step::Over);

        let mut c = Cut { low: 1, ..Cut::default() };
        assert_eq!((c.step(&p, Some(&low), false, 0), c.step(&p, Some(&low), true, 15)), (Step::First, Step::Last), "no need to wait once they are down");
        let mut c = Cut { low: 1, ..Cut::default() };
        assert_eq!((c.step(&p, Some(&low), false, 0), c.step(&p, Some(&mains), true, 15)), (Step::First, Step::Over), "the last ones stay up");
    }

    #[test]
    fn a_shutdown_reaches_the_hosts_that_are_up_only() {
        let mut st = crate::state::State::default();
        for (id, seen) in [("a", 1000), ("nas", 1000), ("off", 1)] {
            let mut h = crate::state::Host::from_record(&json!({"id": id, "name": id}));
            h.last_seen = seen;
            st.hosts.insert(id.into(), h);
        }
        let p = policies(&json!({"shutdown": [{"ups": "Rack", "charge": 20, "hosts": [{"id": "a"}, {"id": "off"}, {"id": "nas", "last": true}]}]})).unwrap();
        st.ups.insert("Rack".into(), Live { list: vec![Ups { name: "Rack".into(), status: "OB LB".into(), ..Ups::default() }], ..Live::default() });
        let told = |st: &crate::state::State| { let mut v: Vec<_> = st.hosts.values().filter(|h| !h.queue.is_empty()).map(|h| h.id.clone()).collect(); v.sort(); v };
        assert!(shut_down(&mut st, &p, 1000).is_empty() && st.on_battery);
        assert_eq!(shut_down(&mut st, &p, 1015)[0].1, "UPS Rack is running out: shutting down a");
        assert_eq!(told(&st), ["a"]);
        st.hosts.get_mut("a").unwrap().last_seen = 1;
        assert_eq!(shut_down(&mut st, &p, 1030)[0].1, "UPS Rack is running out: shutting down nas");
        assert_eq!(told(&st), ["nas"], "the order does not wait for a host that is down");
        st.ups.get_mut("Rack").unwrap().list[0].status = "OL".into();
        shut_down(&mut st, &p, 1045);
        assert!(told(&st).is_empty() && !st.on_battery, "called off with the mains back");
    }

    /// The primary may be the one they report to.
    #[test]
    fn a_stand_in_waits_for_hosts_it_never_heard_before_it_stops_the_last_ones() {
        let mut st = crate::state::State::default();
        for (id, seen) in [("a", 500), ("nas", 1000)] {
            st.hosts.insert(id.into(), crate::state::Host { last_seen: seen, ..crate::state::Host::from_record(&json!({"id": id, "name": id})) });
        }
        st.cluster.standin = Some(crate::standin::StandIn { active_since: Some(900), ..Default::default() });
        let p = policies(&json!({"shutdown": [{"ups": "Rack", "charge": 20, "hosts": [{"id": "a"}, {"id": "nas", "last": true}]}]})).unwrap();
        st.ups.insert("Rack".into(), Live { list: vec![Ups { name: "Rack".into(), status: "OB LB".into(), ..Ups::default() }], ..Live::default() });
        for now in [1000, 1015, 1030] {
            assert!(shut_down(&mut st, &p, now).is_empty(), "nobody it hears is to stop yet");
        }
        st.hosts.get_mut("nas").unwrap().last_seen = 1015 + LAST_AFTER_S;
        assert_eq!(shut_down(&mut st, &p, 1015 + LAST_AFTER_S).last().unwrap().1, "UPS Rack is running out: shutting down nas");
    }

    #[test]
    fn silence_alerts_but_never_closes_a_power_cut() {
        let keys = |l: &Live| wanted("Rack", l).into_iter().map(|w| (w.severity, w.message)).collect::<Vec<_>>();
        let ups = |status: &str| vec![Ups { name: "Rack".into(), status: status.into(), ..Ups::default() }];
        assert!(keys(&Live { list: ups("OL"), misses: MISSES - 1, ..Live::default() }).is_empty());
        assert_eq!(keys(&Live { list: ups("OL"), misses: MISSES, ..Live::default() }), [("warn", "UPS Rack does not answer".to_string())]);
        assert_eq!(keys(&Live { list: ups("OB LB"), misses: MISSES, ..Live::default() }), [("crit", "UPS Rack has a low battery".to_string())]);
    }
}
