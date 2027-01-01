//! When the fullest disk of each host will be full, from the straight line through its last
//! week of rollups. Read from the database a few times a day, so it survives a restart and
//! keeps no extra history in memory.

use crate::state::{epoch, App};
use nyx_srv::in_days;
use jiff::Timestamp;
use nyx_srv::{pb_date, pb_quote};

pub const EVERY_S: u64 = 6 * 3600;
const DAY_S: f64 = 86400.0;
/// Less history than this says nothing about a week.
const MIN_SPAN_DAYS: f64 = 2.0;
/// Share of the change the line must explain: backups that come and go are no trend.
const MIN_FIT: f64 = 0.7;
/// Past this, the answer is as good as "not soon".
const MAX_DAYS: f64 = 90.0;

/// Days until 100 % from `(epoch seconds, percent)` samples, when they climb steadily.
fn days_left(samples: &[(i64, f64)]) -> Option<f32> {
    let (&(first, _), &(last, now)) = (samples.first()?, samples.last()?);
    if ((last - first) as f64) < MIN_SPAN_DAYS * DAY_S {
        return None;
    }
    let n = samples.len() as f64;
    let x = |t: i64| (t - first) as f64 / DAY_S;
    let (mx, my) = (samples.iter().map(|s| x(s.0)).sum::<f64>() / n, samples.iter().map(|s| s.1).sum::<f64>() / n);
    let (mut sxx, mut sxy, mut syy) = (0.0, 0.0, 0.0);
    for &(t, y) in samples {
        let (dx, dy) = (x(t) - mx, y - my);
        (sxx, sxy, syy) = (sxx + dx * dx, sxy + dx * dy, syy + dy * dy);
    }
    let slope = sxy / sxx;
    if slope <= 0.0 || syy == 0.0 || sxy * sxy / (sxx * syy) < MIN_FIT {
        return None;
    }
    Some((100.0 - now).max(0.0) / slope).filter(|d| *d <= MAX_DAYS).map(|d| d as f32)
}

pub async fn run(app: &App) -> anyhow::Result<()> {
    let ids: Vec<String> = app.lock().hosts.values().filter(|h| h.last_seen > 0).map(|h| h.id.clone()).collect();
    let since = pb_date(Timestamp::now() - in_days(7));
    for id in ids {
        let filter = format!("t >= {} && host = {}", pb_quote(&since), pb_quote(&id));
        let mut samples = vec![];
        app.core.pb.each("rollups", &filter, "t", "t,disk", |r| samples.extend(r["disk"].as_f64().map(|d| (epoch(&r["t"]), d)))).await?;
        let days = days_left(&samples);
        if let Some(h) = app.lock().hosts.get_mut(&id) {
            h.full_days = days;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hourly(days: i64, pct: impl Fn(f64) -> f64) -> Vec<(i64, f64)> {
        (0..=days * 24).map(|h| (h * 3600, pct(h as f64 / 24.0))).collect()
    }

    #[test]
    fn a_steady_climb_tells_when_the_disk_is_full() {
        // From 60 % to 74 % in 7 days: 26 % left at 2 % a day.
        assert!((days_left(&hourly(7, |d| 60.0 + 2.0 * d)).unwrap() - 13.0).abs() < 0.01);
    }

    #[test]
    fn no_trend_no_forecast() {
        assert_eq!(days_left(&[]), None);
        assert_eq!(days_left(&hourly(7, |_| 60.0)), None, "flat");
        assert_eq!(days_left(&hourly(7, |d| 80.0 - d)), None, "emptying");
        assert_eq!(days_left(&hourly(1, |d| 60.0 + 10.0 * d)), None, "one day is too short");
        assert_eq!(days_left(&hourly(7, |d| 60.0 + (d * 6.0).sin() * 10.0 + 0.1 * d)), None, "comes and goes");
        assert_eq!(days_left(&hourly(7, |d| 10.0 + 0.1 * d)), None, "years away");
    }
}
