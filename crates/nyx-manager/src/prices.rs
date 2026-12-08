//! Electricity prices kept up to date from the open data of the CRE, the French energy
//! regulator: the regulated tariffs (TRVE, "tarif Bleu") taxes included, per option and
//! subscribed power. Off unless asked for in the costs settings; prices typed by hand stay
//! as they are until then, and can be typed again after turning it off.

use crate::App;
use axum::{extract::State, routing::post, Json, Router};
use nyx_srv::{auth::Session, ApiError, ApiResult};
use serde_json::{json, Map, Value};
use std::sync::Arc;

const BASE_URL: &str = "https://www.cre.fr/fileadmin/Documents/Open_data/Marches_de_detail/";

/// The setting keys each column fills, per option. Prices are the `_TTC` ones, as bills show them.
const TEMPO: [(&str, &str); 6] = [
    ("blue_hp", "PART_VARIABLE_HPBleu_TTC"), ("blue_hc", "PART_VARIABLE_HCBleu_TTC"),
    ("white_hp", "PART_VARIABLE_HPBlanc_TTC"), ("white_hc", "PART_VARIABLE_HCBlanc_TTC"),
    ("red_hp", "PART_VARIABLE_HPRouge_TTC"), ("red_hc", "PART_VARIABLE_HCRouge_TTC"),
];
const BASE: [(&str, &str); 1] = [("price_kwh", "PART_VARIABLE_TTC")];

/// `DD/MM/YYYY` as `YYYY-MM-DD`, which sorts.
fn iso(d: &str) -> String {
    let p: Vec<&str> = d.trim().split('/').collect();
    if p.len() == 3 { format!("{}-{}-{}", p[2], p[1], p[0]) } else { String::new() }
}

/// The prices in force for `kva`, read from one of the CRE's CSV files (`;` separated,
/// decimal commas): the row with no end date and the latest start. `None` when the file
/// has no such row or misses a column.
pub fn current(csv: &str, kva: u32, columns: &[(&str, &str)]) -> Option<(String, Map<String, Value>)> {
    let mut lines = csv.lines().map(|l| l.trim_start_matches('\u{feff}'));
    let head: Vec<&str> = lines.next()?.split(';').map(str::trim).collect();
    let col = |name: &str| head.iter().position(|h| *h == name);
    let (start, end, power) = (col("DATE_DEBUT")?, col("DATE_FIN")?, col("P_SOUSCRITE")?);
    let wanted: Vec<(&str, usize)> = columns.iter().map(|(key, name)| col(name).map(|i| (*key, i))).collect::<Option<_>>()?;
    let row = lines
        .map(|l| l.split(';').map(str::trim).collect::<Vec<_>>())
        .filter(|r| r.len() > power && r.get(end).is_some_and(|e| e.is_empty()) && r[power].parse::<u32>().ok() == Some(kva))
        .max_by_key(|r| iso(r[start]))?;
    let mut out = Map::new();
    for (key, i) in wanted {
        let v: f64 = row.get(i)?.replace(',', ".").parse().ok()?;
        out.insert(key.into(), json!((v * 10000.0).round() / 10000.0));
    }
    Some((iso(row[start]), out))
}

/// Fetches the file of the option in use and writes its prices into the costs settings,
/// only when they changed, so a daily check costs no write.
pub async fn refresh(app: &App) -> anyhow::Result<Value> {
    let mut cfg = app.core.pb.setting("costs").await?.unwrap_or_else(|| json!({}));
    if cfg["cre_auto"] != json!(true) {
        return Ok(cfg);
    }
    let kva = cfg["kva"].as_u64().or_else(|| cfg["kva"].as_str().and_then(|s| s.parse().ok())).unwrap_or(6) as u32;
    let tempo = cfg["tempo"] == json!(true);
    let (file, columns): (&str, &[(&str, &str)]) = if tempo { ("Option_Tempo.csv", &TEMPO) } else { ("Option_Base.csv", &BASE) };
    // The CRE's server refuses requests that name no client.
    let csv = app.http.get(format!("{BASE_URL}{file}")).header(reqwest::header::USER_AGENT, "nyx-manager").send().await?.error_for_status()?.text().await?;
    let Some((since, prices)) = current(&csv, kva, columns) else {
        anyhow::bail!("the CRE lists no {} price for {kva} kVA", if tempo { "Tempo" } else { "Base" });
    };
    let before = cfg.clone();
    for (k, v) in prices {
        cfg[k] = v;
    }
    cfg["cre_since"] = json!(since);
    if cfg != before {
        app.core.pb.set_setting("costs", &cfg).await?;
    }
    Ok(cfg)
}

pub async fn run(app: &App) -> anyhow::Result<()> {
    refresh(app).await.map(drop)
}

async fn now(_: Session, State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    refresh(&app).await.map(Json).map_err(|e| ApiError::bad_request(format!("{e:#}")))
}

pub fn router(app: Arc<App>) -> Router {
    Router::new().route("/api/costs/cre", post(now)).with_state(app)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEMPO_CSV: &str = "DATE_DEBUT;DATE_FIN;P_SOUSCRITE;PART_FIXE_HT;PART_FIXE_TTC;PART_VARIABLE_HCBleu_HT;PART_VARIABLE_HCBleu_TTC;PART_VARIABLE_HPBleu_HT;PART_VARIABLE_HPBleu_TTC;PART_VARIABLE_HCBlanc_HT;PART_VARIABLE_HCBlanc_TTC;PART_VARIABLE_HPBlanc_HT;PART_VARIABLE_HPBlanc_TTC;PART_VARIABLE_HCRouge_HT;PART_VARIABLE_HCRouge_TTC;PART_VARIABLE_HPRouge_HT;PART_VARIABLE_HPRouge_TTC\r\n\
01/08/2016;31/07/2017;9;92,04;116,24;0,0575;0,1075;0,0744;0,1278;0,0846;0,1400;0,1074;0,1674;0,1480;0,2161;0,4026;0,5216\r\n\
01/02/2026;;9;1;1;0;0,1;0;0,1;0;0,1;0;0,1;0;0,1;0;0,1\r\n\
01/08/2026;;9;272,76;369,48;0,0824;0,1356;0,1072;0,1654;0,0974;0,1536;0,1295;0,1921;0,1040;0,1615;0,5773;0,7295\r\n\
01/08/2026;;12;1;1;0;0,2;0;0,2;0;0,2;0;0,2;0;0,2;0;0,2\r\n";

    #[test]
    fn reads_the_prices_in_force_for_the_power() {
        let (since, p) = current(TEMPO_CSV, 9, &TEMPO).unwrap();
        assert_eq!(since, "2026-08-01");
        assert_eq!((p["blue_hc"].as_f64(), p["blue_hp"].as_f64(), p["red_hp"].as_f64()), (Some(0.1356), Some(0.1654), Some(0.7295)));
        assert!(current(TEMPO_CSV, 36, &TEMPO).is_none());
        assert!(current(TEMPO_CSV, 9, &BASE).is_none(), "a file without the option's columns gives nothing");
        let base = "DATE_DEBUT;DATE_FIN;P_SOUSCRITE;PART_FIXE_HT;PART_FIXE_TTC;PART_VARIABLE_HT;PART_VARIABLE_TTC\n01/08/2026;;6;1;1;0,1348;0,1985\n";
        assert_eq!(current(base, 6, &BASE).unwrap().1["price_kwh"].as_f64(), Some(0.1985));
    }
}
