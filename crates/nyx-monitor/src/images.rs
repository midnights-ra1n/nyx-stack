//! Newer versions of the container images in use, asked of their registries when the
//! `image_updates` setting allows it. Only the digest behind a tag is read, with HEAD requests,
//! which registries do not count as pulls. Private images, which need an account, are left alone.

use crate::state::App;
use anyhow::Context;
use jiff::{Timestamp, ZonedDateTime};
use nyx_proto::Container;
use nyx_srv::notify;
use std::collections::{HashMap, HashSet};

const ACCEPT: &str = "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json";

#[derive(Default)]
pub struct Images {
    /// Digest each tag points at now, by image as Docker names it.
    latest: HashMap<String, String>,
    /// Day of the last round that notified, and whether any round ran since the start.
    day: i64,
    ran: bool,
    /// Host and new digest already told about.
    told: HashSet<(String, String)>,
}

impl Images {
    /// Whether the registry has another image under the tag this container runs.
    pub fn outdated(&self, c: &Container) -> bool {
        !c.digest.is_empty() && self.latest.get(&c.image).is_some_and(|l| *l != c.digest)
    }

    /// Whether the image a Proxmox OCI container follows moved on since Nyx last made it from it.
    pub fn oci_outdated(&self, h: &crate::state::Host) -> bool {
        !h.oci_digest.is_empty() && self.latest.get(&h.oci_image).is_some_and(|l| *l != h.oci_digest)
    }
}

/// After the container was made again from its image: the digest it runs now. Read right
/// after the pull, so it is the one the registry gave Proxmox.
pub async fn made_again(app: &App, ct: &str) -> anyhow::Result<()> {
    let image = app.lock().hosts.get(ct).map(|h| h.oci_image.clone()).unwrap_or_default();
    let digest = latest(&app.http, &image).await?;
    {
        let mut st = app.lock();
        if let Some(h) = st.hosts.get_mut(ct) { h.oci_digest = digest.clone(); }
        st.images.latest.insert(image, digest.clone());
    }
    app.core.pb.update("hosts", ct, &serde_json::json!({"oci_digest": digest})).await?;
    Ok(())
}

/// `(registry, repository, tag)`. `None` for an image pinned by digest or known by its ID only.
fn parse(image: &str) -> Option<(String, String, String)> {
    if image.contains('@') || image.starts_with("sha256:") || image.is_empty() {
        return None;
    }
    // A colon after the last slash is a tag; one before it, a port.
    let (name, tag) = match image.rsplit_once(':') {
        Some((n, t)) if !t.contains('/') => (n, t),
        _ => (image, "latest"),
    };
    let (registry, repo) = match name.split_once('/') {
        Some((host, rest)) if host.contains(['.', ':']) || host == "localhost" => (host, rest.to_string()),
        Some(_) => ("docker.io", name.to_string()),
        None => ("docker.io", format!("library/{name}")),
    };
    let registry = if registry == "docker.io" || registry == "index.docker.io" { "registry-1.docker.io" } else { registry };
    let safe = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || "._-/:".contains(c));
    (safe(registry) && safe(&repo) && safe(tag)).then(|| (registry.to_string(), repo, tag.to_string()))
}

/// One parameter of a `WWW-Authenticate: Bearer realm="…",service="…"` header.
fn param<'a>(header: &'a str, name: &str) -> Option<&'a str> {
    header.split_once(&format!("{name}=\""))?.1.split('"').next()
}

async fn latest(http: &reqwest::Client, image: &str) -> anyhow::Result<String> {
    let (registry, repo, tag) = parse(image).context("no tag to follow")?;
    let url = format!("https://{registry}/v2/{repo}/manifests/{tag}");
    let ask = |token: Option<String>| {
        let req = http.head(&url).header("accept", ACCEPT);
        match token { Some(t) => req.bearer_auth(t), None => req }.send()
    };
    let mut res = ask(None).await?;
    if res.status() == reqwest::StatusCode::UNAUTHORIZED {
        let challenge = res.headers().get("www-authenticate").and_then(|h| h.to_str().ok()).unwrap_or_default().to_string();
        let realm = param(&challenge, "realm").filter(|r| r.starts_with("https://")).context("needs an account")?;
        let scope = format!("repository:{repo}:pull");
        let query = [("service", param(&challenge, "service").unwrap_or_default()), ("scope", scope.as_str())];
        let v: serde_json::Value = http.get(realm).query(&query).send().await?.error_for_status()?.json().await?;
        res = ask(v["token"].as_str().or(v["access_token"].as_str()).map(String::from)).await?;
    }
    let res = res.error_for_status()?;
    Ok(res.headers().get("docker-content-digest").context("no digest in the answer")?.to_str()?.to_string())
}

/// Every ten minutes; asks the registries once after a start, then once a day at the hour of
/// the update check. Only that daily round notifies.
pub async fn tick(app: &App) -> anyhow::Result<()> {
    let now = ZonedDateTime::now();
    let day = now.timestamp().as_second().div_euclid(86400);
    let (wanted, daily) = {
        let mut st = app.lock();
        if !st.maintenance.image_updates {
            st.images = Images::default();
            return Ok(());
        }
        let daily = now.hour() as u32 == st.maintenance.check_hour && st.images.day != day;
        let mut images: HashSet<String> = st.hosts.values().filter_map(|h| h.live.as_ref()).flat_map(|l| &l.containers).filter(|c| !c.digest.is_empty()).map(|c| c.image.clone()).collect();
        images.extend(st.hosts.values().filter(|h| !h.oci_digest.is_empty()).map(|h| h.oci_image.clone()));
        if images.is_empty() || (st.images.ran && !daily) {
            return Ok(());
        }
        st.images.ran = true;
        if daily {
            st.images.day = day;
        }
        (images, daily)
    };
    let mut found = HashMap::new();
    for image in wanted {
        // A private or deleted image says nothing, today or tomorrow: it stays unknown.
        if let Ok(digest) = latest(&app.http, &image).await {
            found.insert(image, digest);
        }
    }
    let mut news: Vec<(String, Vec<String>)> = vec![];
    {
        let mut guard = app.lock();
        let st = &mut *guard;
        st.images.latest = found;
        if daily {
            for h in st.hosts.values().filter(|h| !h.quiet() && h.alerting.on("updates", &st.thresholds) && h.online(Timestamp::now().as_second())) {
                let Some(live) = &h.live else { continue };
                let mut names = vec![];
                for c in &live.containers {
                    if st.images.outdated(c) && st.images.told.insert((h.id.clone(), st.images.latest[&c.image].clone())) {
                        names.push(c.name.clone());
                    }
                }
                if !names.is_empty() {
                    news.push((h.name.clone(), names));
                }
            }
            // Proxmox OCI containers report through their host, and may have no agent of their own.
            let images = &mut st.images;
            for h in st.hosts.values().filter(|h| !h.quiet() && h.alerting.on("updates", &st.thresholds)) {
                if images.oci_outdated(h) && images.told.insert((h.id.clone(), images.latest[&h.oci_image].clone())) {
                    news.push((h.name.clone(), vec![h.oci_image.clone()]));
                }
            }
        }
    }
    for (host, names) in news {
        notify::emit(&app.core, "update", "info", &format!("{host}: {} container images to update", names.len()), &names.join(", "), &host).await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_names_are_read_as_docker_does() {
        let p = |i: &str| parse(i).map(|(r, n, t)| format!("{r} {n} {t}"));
        assert_eq!(p("nginx").unwrap(), "registry-1.docker.io library/nginx latest");
        assert_eq!(p("grafana/grafana-oss:11.3.0").unwrap(), "registry-1.docker.io grafana/grafana-oss 11.3.0");
        assert_eq!(p("ghcr.io/midnights-ra1n/nyx-monitor:stable").unwrap(), "ghcr.io midnights-ra1n/nyx-monitor stable");
        assert_eq!(p("localhost:5000/app").unwrap(), "localhost:5000 app latest");
        for none in ["nginx@sha256:abc", "sha256:abc", "", "a b", "x/../?y"] {
            assert!(p(none).is_none(), "{none}");
        }
    }

    #[test]
    fn a_container_is_outdated_only_when_both_digests_are_known() {
        let mut i = Images::default();
        let c = |digest: &str| Container { image: "nginx".into(), digest: digest.into(), ..Container::default() };
        assert!(!i.outdated(&c("sha256:a")), "never asked");
        i.latest.insert("nginx".into(), "sha256:b".into());
        assert!(i.outdated(&c("sha256:a")) && !i.outdated(&c("sha256:b")) && !i.outdated(&c("")));
    }

    #[test]
    fn the_challenge_of_a_registry_is_read() {
        let h = r#"Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:library/nginx:pull""#;
        assert_eq!((param(h, "realm"), param(h, "service"), param(h, "nope")), (Some("https://auth.docker.io/token"), Some("registry.docker.io"), None));
    }
}
