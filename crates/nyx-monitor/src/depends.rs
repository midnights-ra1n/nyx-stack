//! What is reached through what: a service behind a switch, a switch behind the router. When the
//! router falls, one alert says so, and not one for each thing behind it.

use crate::{
    probes::ProbeDef,
    state::{explained_by, State},
};
use std::{collections::{HashMap, HashSet}, time::Instant};

const HOST: &str = "host:";
/// What is behind a switch that is just back may still be starting, or waiting for its next check.
const BACK_S: i64 = 120;
/// More links than any homelab has between a service and its router.
const DEEP: usize = 8;

/// Whether something on the way, from `on` up, explains a silence that began at `since`. A probe
/// not checked since then is checked at once, and the answer waits for it: the service is often
/// seen down before the switch it is behind. A muted probe explains nothing, as it does not alert
/// for what is behind it: the answer is further up.
pub fn blocked(st: &mut State, on: &str, since: i64, now: i64) -> bool {
    let mut on = on.to_string();
    for _ in 0..DEEP {
        if let Some(id) = on.strip_prefix(HOST) {
            return st.hosts.get(id).is_some_and(|h| explained_by(h, now, &st.thresholds));
        }
        // None left, paused or deleted.
        let Some(p) = st.probes.get_mut(&on) else { return false };
        if !p.def.muted {
            if p.up == Some(false) || (p.back_at > 0 && now - p.back_at < BACK_S) {
                return true;
            }
            if p.up == Some(true) && p.checked_at < since && p.def.kind != "push" {
                p.next = Instant::now();
                return true;
            }
        }
        on = p.def.depends_on.clone();
    }
    false
}

/// Whether the way from `on` up comes back to this host: a server reached through the router that
/// runs on it. Each would explain the other, and nobody would be told, so the host alerts.
pub fn circles(st: &State, on: &str, host: &str) -> bool {
    let (mut todo, mut seen) = (vec![on.to_string()], HashSet::new());
    while let Some(at) = todo.pop() {
        if at.is_empty() || !seen.insert(at.clone()) {
            continue;
        }
        if let Some(id) = at.strip_prefix(HOST) {
            if id == host {
                return true;
            }
            if let Some(h) = st.hosts.get(id) {
                todo.push(h.alerting.depends_on.clone());
                todo.extend(Some(&h.parent).filter(|p| !p.is_empty()).map(|p| format!("{HOST}{p}")));
            }
        } else if let Some(p) = st.probes.get(&at) {
            todo.push(p.def.depends_on.clone());
        }
    }
    false
}

/// The names of what is right behind a probe, for its alert.
pub fn behind(st: &State, id: &str) -> Vec<String> {
    let probes = st.probes.values().filter(|p| p.def.depends_on == id).map(|p| p.def.name.clone());
    let mut names: Vec<String> = probes.chain(st.hosts.values().filter(|h| h.alerting.depends_on == id).map(|h| h.name.clone())).collect();
    names.sort_unstable();
    names.dedup();
    names
}

/// Cuts loops: two probes behind one another would explain each other's silence for ever.
pub fn untie(defs: &mut [ProbeDef]) {
    let on: HashMap<String, String> = defs.iter().map(|d| (d.id.clone(), d.depends_on.clone())).collect();
    for d in defs {
        let mut at = on.get(&d.id);
        for _ in 0..on.len() {
            match at {
                Some(next) if *next == d.id => {
                    d.depends_on.clear();
                    break;
                }
                Some(next) => at = on.get(next),
                None => break,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{probes::{parse_def, ProbeLive}, state::Host};
    use serde_json::json;

    fn probe(st: &mut State, id: &str, on: &str, up: bool, checked_at: i64) {
        let mut p = ProbeLive::new(parse_def(&json!({"id": id, "name": id, "type": "ping", "target": "x", "depends_on": on})));
        (p.up, p.checked_at) = (Some(up), checked_at);
        st.probes.insert(id.into(), p);
    }

    #[test]
    fn a_silence_is_explained_from_any_link_up() {
        let mut st = State::default();
        probe(&mut st, "router", "", false, 1000);
        probe(&mut st, "switch", "router", true, 1000);
        assert!(blocked(&mut st, "switch", 990, 1010), "the router is down");
        st.probes.get_mut("router").unwrap().up = Some(true);
        assert!(!blocked(&mut st, "switch", 990, 1010), "the way is clear: the service itself is down");
        assert!(blocked(&mut st, "switch", 1005, 1010), "the switch was not checked since");
        assert!(st.probes["switch"].next <= Instant::now());
        st.probes.get_mut("switch").unwrap().back_at = 1000;
        assert!(blocked(&mut st, "switch", 990, 1010) && !blocked(&mut st, "switch", 990, 1000 + BACK_S));
        assert!(!blocked(&mut st, "gone", 0, 1010) && !blocked(&mut st, "", 0, 1010));
    }

    #[test]
    fn a_muted_link_leaves_the_answer_to_those_above() {
        let mut st = State::default();
        probe(&mut st, "router", "", true, 1000);
        probe(&mut st, "switch", "router", false, 1000);
        st.probes.get_mut("switch").unwrap().def.muted = true;
        assert!(!blocked(&mut st, "switch", 990, 1010), "nobody would be told");
        st.probes.get_mut("router").unwrap().up = Some(false);
        assert!(blocked(&mut st, "switch", 990, 1010));
    }

    #[test]
    fn a_server_reached_through_the_router_it_runs_is_found_out() {
        let mut st = State::default();
        for (id, parent) in [("pve", ""), ("opnsense", "pve"), ("nas", "")] {
            st.hosts.insert(id.into(), Host::from_record(&json!({"id": id, "name": id, "parent": parent})));
        }
        probe(&mut st, "router", "host:opnsense", false, 0);
        probe(&mut st, "switch", "router", false, 0);
        assert!(circles(&st, "switch", "pve") && circles(&st, "router", "opnsense"));
        assert!(!circles(&st, "switch", "nas") && !circles(&st, "", "pve") && !circles(&st, "gone", "pve"));
    }

    #[test]
    fn a_host_that_is_silent_explains_what_it_serves() {
        let mut st = State::default();
        st.hosts.insert("nas".into(), Host { last_seen: 1000, ..Host::from_record(&json!({"id": "nas", "name": "nas"})) });
        assert!(!blocked(&mut st, "host:nas", 1005, 1010) && blocked(&mut st, "host:nas", 1005, 2000));
    }

    #[test]
    fn loops_are_cut_and_chains_kept() {
        let mut defs: Vec<ProbeDef> = [("a", "b"), ("b", "a"), ("c", "c"), ("d", "e"), ("e", "")].iter().map(|(id, on)| parse_def(&json!({"id": id, "depends_on": on}))).collect();
        untie(&mut defs);
        assert_eq!(defs.iter().map(|d| d.depends_on.as_str()).collect::<Vec<_>>(), ["", "", "", "e", ""]);
    }

    #[test]
    fn an_alert_names_what_is_behind() {
        let mut st = State::default();
        probe(&mut st, "web", "switch", false, 0);
        let mut nas = Host::from_record(&json!({"id": "nas", "name": "nas"}));
        nas.alerting.depends_on = "switch".into();
        st.hosts.insert("nas".into(), nas);
        assert_eq!(behind(&st, "switch"), ["nas", "web"]);
    }
}
