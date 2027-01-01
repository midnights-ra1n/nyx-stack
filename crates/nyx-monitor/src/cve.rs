//! What a CVE is about, for the updates page: asked of the NVD (NIST) when someone opens it,
//! else of the CVE Program's own API, and kept in memory for a day. Only the CVE's id leaves
//! the monitor, and only on that click.

use crate::state::App;
use axum::{extract::{Path, State}, routing::get, Json, Router};
use jiff::Timestamp;
use nyx_srv::{auth::Session, ApiError, ApiResult};
use serde_json::{json, Value};
use std::{collections::HashMap, sync::{Arc, Mutex}, time::Duration};

const TTL_S: i64 = 86400;
/// A CVE neither source knew, or asked while offline, is asked again after an hour.
const RETRY_S: i64 = 3600;
const CACHE_MAX: usize = 1000;
static CACHE: Mutex<Option<HashMap<String, (i64, Value)>>> = Mutex::new(None);

/// `CVE-YYYY-NNNN…`, nothing else: the id goes into a URL.
pub fn valid(id: &str) -> bool {
    let mut p = id.split('-');
    p.next() == Some("CVE")
        && p.next().is_some_and(|y| y.len() == 4 && y.bytes().all(|b| b.is_ascii_digit()))
        && p.next().is_some_and(|n| (4..=7).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit()))
        && p.next().is_none()
}

fn s(v: &Value) -> Value {
    v.as_str().map_or(Value::Null, |s| json!(s))
}

/// The NVD's record, in the shape the page reads: the newest CVSS version it has.
pub fn from_nvd(v: &Value) -> Option<Value> {
    let c = &v["vulnerabilities"][0]["cve"];
    c["id"].as_str()?;
    let en = c["descriptions"].as_array().into_iter().flatten().find(|d| d["lang"] == "en").map(|d| s(&d["value"])).unwrap_or(Value::Null);
    let metric = ["cvssMetricV40", "cvssMetricV31", "cvssMetricV30"].iter().find_map(|k| {
        let list = c["metrics"][k].as_array()?;
        // The NVD's own score when it gave one, else the one of whoever reported the flaw.
        list.iter().find(|m| m["type"] == "Primary").or(list.first()).map(|m| m["cvssData"].clone())
    });
    let m = metric.unwrap_or(Value::Null);
    let pick = |a: &str, b: &str| if m[a].is_null() { s(&m[b]) } else { s(&m[a]) };
    let mut products: Vec<String> = vec![];
    for node in c["configurations"].as_array().into_iter().flatten().flat_map(|c| c["nodes"].as_array().into_iter().flatten()) {
        for cpe in node["cpeMatch"].as_array().into_iter().flatten().filter_map(|m| m["criteria"].as_str()) {
            // cpe:2.3:a:openbsd:openssh:…: the vendor and the product.
            let parts: Vec<&str> = cpe.split(':').collect();
            if let (Some(v), Some(p)) = (parts.get(3), parts.get(4)) {
                let name = format!("{} {}", v.replace('_', " "), p.replace('_', " "));
                if !products.contains(&name) && products.len() < 200 {
                    products.push(name);
                }
            }
        }
    }
    // The configurations list every product that bundles the flaw, in no order: the one the
    // description names (OpenSSH, not the appliances shipping it) comes first.
    let text = en.as_str().unwrap_or_default().to_lowercase();
    products.sort_by_key(|p| !p.split(' ').skip(1).any(|w| w.len() > 2 && text.contains(w)));
    products.truncate(5);
    let cwes: Vec<Value> = c["weaknesses"].as_array().into_iter().flatten().flat_map(|w| w["description"].as_array().into_iter().flatten()).filter_map(|d| d["value"].as_str()).filter(|v| v.starts_with("CWE-")).map(|v| json!(v)).collect();
    Some(json!({
        "id": c["id"], "source": "nvd", "description": en, "published": c["published"], "modified": c["lastModified"], "status": c["vulnStatus"],
        "score": m["baseScore"], "severity": s(&m["baseSeverity"]), "version": m["version"], "vector": m["vectorString"],
        "attack": {"vector": s(&m["attackVector"]), "complexity": s(&m["attackComplexity"]), "privileges": s(&m["privilegesRequired"]), "interaction": s(&m["userInteraction"])},
        "impact": {"confidentiality": pick("confidentialityImpact", "vulnConfidentialityImpact"), "integrity": pick("integrityImpact", "vulnIntegrityImpact"), "availability": pick("availabilityImpact", "vulnAvailabilityImpact")},
        "cwes": cwes, "products": products,
        "exploited": c["cisaExploitAdd"].as_str().map(|added| json!({"added": added, "due": c["cisaActionDue"], "action": c["cisaRequiredAction"], "name": c["cisaVulnerabilityName"]})),
        "references": c["references"].as_array().into_iter().flatten().take(10).map(|r| json!({"url": r["url"], "tags": r["tags"]})).collect::<Vec<_>>(),
    }))
}

/// The CVE Program's record (cveawg.mitre.org), when the NVD has not analysed the flaw yet.
pub fn from_cve_org(v: &Value) -> Option<Value> {
    let cna = &v["containers"]["cna"];
    let id = v["cveMetadata"]["cveId"].as_str()?;
    let en = cna["descriptions"].as_array().into_iter().flatten().find(|d| d["lang"].as_str().is_some_and(|l| l.starts_with("en"))).map(|d| s(&d["value"])).unwrap_or(Value::Null);
    let metrics: Vec<&Value> = cna["metrics"].as_array().into_iter().flatten().chain(v["containers"]["adp"].as_array().into_iter().flatten().flat_map(|a| a["metrics"].as_array().into_iter().flatten())).collect();
    let m = metrics.iter().find_map(|m| ["cvssV4_0", "cvssV3_1", "cvssV3_0"].iter().find_map(|k| (!m[k].is_null()).then(|| m[k].clone()))).unwrap_or(Value::Null);
    let pick = |a: &str, b: &str| if m[a].is_null() { s(&m[b]) } else { s(&m[a]) };
    let products: Vec<String> = cna["affected"].as_array().into_iter().flatten().filter_map(|a| Some(format!("{} {}", a["vendor"].as_str()?, a["product"].as_str()?))).take(8).collect();
    let cwes: Vec<Value> = cna["problemTypes"].as_array().into_iter().flatten().flat_map(|p| p["descriptions"].as_array().into_iter().flatten()).filter_map(|d| d["cweId"].as_str()).map(|c| json!(c)).collect();
    Some(json!({
        "id": id, "source": "cve.org", "description": en, "published": v["cveMetadata"]["datePublished"], "modified": v["cveMetadata"]["dateUpdated"], "status": v["cveMetadata"]["state"],
        "score": m["baseScore"], "severity": s(&m["baseSeverity"]), "version": m["version"], "vector": m["vectorString"],
        "attack": {"vector": s(&m["attackVector"]), "complexity": s(&m["attackComplexity"]), "privileges": s(&m["privilegesRequired"]), "interaction": s(&m["userInteraction"])},
        "impact": {"confidentiality": pick("confidentialityImpact", "vulnConfidentialityImpact"), "integrity": pick("integrityImpact", "vulnIntegrityImpact"), "availability": pick("availabilityImpact", "vulnAvailabilityImpact")},
        "cwes": cwes, "products": products, "exploited": null,
        "references": cna["references"].as_array().into_iter().flatten().take(10).map(|r| json!({"url": r["url"], "tags": r["tags"]})).collect::<Vec<_>>(),
    }))
}

async fn fetch(app: &App, id: &str) -> anyhow::Result<Value> {
    let get = |url: String| app.http.get(url).header(reqwest::header::USER_AGENT, "nyx-monitor").timeout(Duration::from_secs(15)).send();
    if let Ok(r) = get(format!("https://services.nvd.nist.gov/rest/json/cves/2.0?cveId={id}")).await {
        if let Some(v) = r.json::<Value>().await.ok().as_ref().and_then(from_nvd) {
            // A record the NVD has not scored yet: the CNA's may have a score.
            if !v["score"].is_null() {
                return Ok(v);
            }
        }
    }
    let r = get(format!("https://cveawg.mitre.org/api/cve/{id}")).await?.error_for_status()?;
    r.json::<Value>().await.ok().as_ref().and_then(from_cve_org).ok_or_else(|| anyhow::anyhow!("{id} is not known yet"))
}

async fn one(_: Session, State(app): State<Arc<App>>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let id = id.to_uppercase();
    if !valid(&id) {
        return Err(ApiError::bad_request("not a CVE id"));
    }
    let now = Timestamp::now().as_second();
    if let Some((_, v)) = CACHE.lock().unwrap().as_ref().and_then(|c| c.get(&id)).filter(|(at, v)| !v.is_null() && now - at < TTL_S) {
        return Ok(Json(v.clone()));
    }
    let v = fetch(&app, &id).await.map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    keep(id, now, v.clone());
    Ok(Json(v))
}

/// Null for a CVE that could not be read, so the background lookup waits before asking again.
fn keep(id: String, now: i64, v: Value) {
    let mut cache = CACHE.lock().unwrap();
    let c = cache.get_or_insert_with(HashMap::new);
    if c.len() >= CACHE_MAX {
        c.clear();
    }
    c.insert(id, (now, v));
}

/// The CVEs of pending updates whose severity is not known yet, or is a day old.
fn wanted(app: &App, now: i64) -> Option<String> {
    let st = app.lock();
    if !st.maintenance.cve_lookup {
        return None;
    }
    let cache = CACHE.lock().unwrap();
    let mut ids = st.hosts.values().filter_map(|h| h.live.as_ref()).flat_map(|l| l.updates.iter().flat_map(|p| p.cves.iter()));
    ids.find(|id| valid(id) && cache.as_ref().and_then(|c| c.get(*id)).is_none_or(|(at, v)| now - at >= if v.is_null() { RETRY_S } else { TTL_S })).cloned()
}

/// One CVE per call: run every 7 s, it stays under the NVD's 5 requests in 30 s without a key.
pub async fn fill(app: &App) -> anyhow::Result<()> {
    let now = Timestamp::now().as_second();
    let Some(id) = wanted(app, now) else { return Ok(()) };
    let v = fetch(app, &id).await.unwrap_or(Value::Null);
    keep(id, now, v);
    Ok(())
}

/// The severity and score of every CVE read so far: `{"CVE-…": {"severity", "score"}}`.
async fn severities(_: Session) -> Json<Value> {
    let cache = CACHE.lock().unwrap();
    let all = cache.iter().flatten().filter(|(_, (_, v))| !v["severity"].is_null()).map(|(id, (_, v))| (id.clone(), json!({"severity": v["severity"], "score": v["score"]})));
    Json(Value::Object(all.collect()))
}

pub fn router(app: Arc<App>) -> Router {
    Router::new().route("/api/cves", get(severities)).route("/api/cve/{id}", get(one)).with_state(app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_cve_ids_go_out() {
        assert!(valid("CVE-2024-6387") && valid("CVE-2021-1234567"));
        for bad in ["CVE-24-6387", "CVE-2024-12", "CVE-2024-6387/../x", "cve-2024-6387", "CVE-2024-6387-1", "GHSA-xxxx"] {
            assert!(!valid(bad), "{bad}");
        }
    }

    #[test]
    fn reads_the_nvd_record() {
        let v = json!({"vulnerabilities": [{"cve": {
            "id": "CVE-2024-6387", "published": "2024-07-01T13:15:01", "vulnStatus": "Modified",
            "descriptions": [{"lang": "es", "value": "x"}, {"lang": "en", "value": "A race condition in sshd."}],
            "metrics": {"cvssMetricV31": [{"type": "Secondary", "cvssData": {"version": "3.1", "baseScore": 8.1, "baseSeverity": "HIGH", "attackVector": "NETWORK", "attackComplexity": "HIGH", "privilegesRequired": "NONE", "userInteraction": "NONE", "confidentialityImpact": "HIGH", "integrityImpact": "HIGH", "availabilityImpact": "HIGH"}}]},
            "weaknesses": [{"description": [{"lang": "en", "value": "CWE-364"}, {"lang": "en", "value": "NVD-CWE-noinfo"}]}],
            "configurations": [{"nodes": [{"cpeMatch": [{"criteria": "cpe:2.3:a:openbsd:openssh:*:*"}, {"criteria": "cpe:2.3:a:openbsd:openssh:9.7:*"}]}]}],
            "cisaExploitAdd": "2024-07-10", "references": [{"url": "https://openssh.com", "tags": ["Vendor Advisory"]}]
        }}]});
        let r = from_nvd(&v).unwrap();
        assert_eq!((r["description"].as_str(), r["score"].as_f64(), r["severity"].as_str()), (Some("A race condition in sshd."), Some(8.1), Some("HIGH")));
        assert_eq!(r["attack"]["vector"], "NETWORK");
        assert_eq!(r["products"], json!(["openbsd openssh"]));
        let mut many = v.clone();
        many["vulnerabilities"][0]["cve"]["configurations"][0]["nodes"][0]["cpeMatch"] = json!([{"criteria": "cpe:2.3:o:sonicwall:sma_6200:*"}, {"criteria": "cpe:2.3:a:openbsd:openssh:*"}]);
        many["vulnerabilities"][0]["cve"]["descriptions"][1]["value"] = json!("A race condition in OpenSSH's server.");
        assert_eq!(from_nvd(&many).unwrap()["products"][0], "openbsd openssh", "the product the description names first");
        assert_eq!(r["cwes"], json!(["CWE-364"]));
        assert_eq!(r["exploited"]["added"], "2024-07-10");
        assert!(from_nvd(&json!({"vulnerabilities": []})).is_none());
    }

    #[test]
    fn reads_the_cve_org_record() {
        let v = json!({"cveMetadata": {"cveId": "CVE-2026-1", "datePublished": "2026-01-01"}, "containers": {"cna": {
            "descriptions": [{"lang": "en-US", "value": "Overflow."}], "affected": [{"vendor": "acme", "product": "widget"}],
            "metrics": [{"cvssV3_1": {"baseScore": 9.8, "baseSeverity": "CRITICAL", "attackVector": "NETWORK"}}],
            "problemTypes": [{"descriptions": [{"cweId": "CWE-787"}]}]
        }}});
        let r = from_cve_org(&v).unwrap();
        assert_eq!((r["score"].as_f64(), r["products"][0].as_str(), r["cwes"][0].as_str()), (Some(9.8), Some("acme widget"), Some("CWE-787")));
    }
}
