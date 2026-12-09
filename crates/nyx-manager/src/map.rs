//! Network map: built from the inventory, and its exporters.

use serde_json::{json, Value};

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}

fn xml(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn quoted(text: &str) -> String {
    text.replace('\\', "\\\\").replace('"', "\\\"")
}

/// Map devices for the inventory, as `(name, type, address, runs on)`. Docker services, passive
/// gear and devices on a shelf (spare or retired) stay off the map: they are on no network.
pub fn from_inventory(hardware: &[Value], virtual_assets: &[Value]) -> Vec<(String, &'static str, String, String)> {
    let kind = |c: &str| match c {
        "Server" => "server",
        "Switch" => "switch",
        "Router" => "router",
        "Firewall" => "firewall",
        "NAS" => "nas",
        "Access point" => "ap",
        _ => "other",
    };
    let wired = |h: &&Value| !["Patch panel", "PDU"].contains(&s(h, "category")) && !["Spare", "Retired"].contains(&s(h, "status"));
    let hw = hardware.iter().filter(wired).map(|h| (s(h, "name").to_string(), kind(s(h, "category")), s(h, "mgmt_ip").to_string(), String::new()));
    let guests = virtual_assets.iter().filter(|a| s(a, "type") != "docker").map(|a| {
        (s(a, "name").to_string(), if s(a, "type") == "container" { "lxc" } else { "vm" }, s(a, "ip").to_string(), s(a, "parent").to_string())
    });
    hw.chain(guests).filter(|d| !d.0.is_empty()).collect()
}

/// VPN links are kept on their own page, and join the map through the device names.
pub fn with_vpn(nodes: &[Value], links: &[Value], vpn: &[Value]) -> Vec<Value> {
    let id_of = |name: &str| nodes.iter().find(|n| !name.is_empty() && s(n, "name") == name).map(|n| n["id"].clone());
    let drawn = vpn.iter().filter_map(|v| {
        let (a, b) = (id_of(s(v, "side_a"))?, id_of(s(v, "side_b"))?);
        Some(json!({"id": v["id"], "source": a, "target": b, "label": s(v, "name"), "kind": "vpn"}))
    });
    links.iter().cloned().chain(drawn).collect()
}

/// Cables between network ports of the hardware inventory, drawn when both devices are on the map under the same name.
/// One line per pair of devices, even with several cables, unless a hand-drawn link already joins them.
pub fn with_cables(nodes: &[Value], links: Vec<Value>, ports: &[Value], hardware: &[Value]) -> Vec<Value> {
    let node_of = |device: &str| {
        let name = s(hardware.iter().find(|h| s(h, "id") == device)?, "name");
        nodes.iter().find(|n| !name.is_empty() && s(n, "name") == name).map(|n| s(n, "id").to_string())
    };
    let mut out = links;
    for p in ports {
        let Some(q) = ports.iter().find(|q| !s(p, "peer").is_empty() && s(q, "id") == s(p, "peer")) else { continue };
        let (Some(a), Some(b)) = (node_of(s(p, "device")), node_of(s(q, "device"))) else { continue };
        let joined = |l: &Value| (s(l, "source"), s(l, "target")) == (&a, &b) || (s(l, "source"), s(l, "target")) == (&b, &a);
        if a != b && !out.iter().any(joined) {
            out.push(json!({"id": p["id"], "source": a, "target": b, "label": format!("{} – {}", s(p, "name"), s(q, "name")), "kind": "cable"}));
        }
    }
    out
}

fn is_vpn(l: &Value) -> bool {
    l["kind"] == "vpn"
}

/// The size of a card, as the manager's map draws it.
const W: f64 = 176.0;
const H: f64 = 52.0;
/// One row of cards and the gap below it.
const ROW: f64 = H + 14.0;
/// The colours zones can take on the map, as the exports draw them.
fn zone_color(z: &Value) -> &'static str {
    match s(z, "color") {
        "green" => "#4cc38a",
        "yellow" => "#e5b94e",
        "red" => "#e5534b",
        "orange" => "#f08a4b",
        "grey" => "#8b98a8",
        _ => "#5b9bf0",
    }
}

fn zone_box(z: &Value) -> (f64, f64, f64, f64) {
    let n = |k: &str| z[k].as_f64().unwrap_or(0.0);
    (n("x"), n("y"), n("w").max(40.0), n("h").max(40.0))
}

/// Where each node is drawn: as saved, but a card that would land on another goes down a row
/// at a time, as on the map, so that none hides another.
fn placed(nodes: &[Value]) -> Vec<(f64, f64)> {
    let xy = |n: &Value| (n["x"].as_f64().unwrap_or(0.0), n["y"].as_f64().unwrap_or(0.0));
    let mut order: Vec<usize> = (0..nodes.len()).collect();
    order.sort_by(|&a, &b| { let (pa, pb) = (xy(&nodes[a]), xy(&nodes[b])); pa.1.total_cmp(&pb.1).then(pa.0.total_cmp(&pb.0)) });
    let mut at = vec![(0.0, 0.0); nodes.len()];
    let mut taken: Vec<(f64, f64)> = vec![];
    for i in order {
        let mut p = xy(&nodes[i]);
        while taken.iter().any(|q| (q.0 - p.0).abs() < W && (q.1 - p.1).abs() < H + 4.0) {
            p.1 += ROW;
        }
        taken.push(p);
        at[i] = p;
    }
    at
}

/// A link between two cards, as the map draws it: an arc over the row between neighbours,
/// else an S from the bottom of the upper card to the top of the lower one. With its middle.
fn curve((ax, ay): (f64, f64), (bx, by): (f64, f64)) -> (String, f64, f64) {
    let (x1, x2) = (ax + W / 2.0, bx + W / 2.0);
    if (ay - by).abs() < H {
        let lift = (24.0 + (x2 - x1).abs() * 0.12).min(64.0);
        let top = ay.min(by) - lift;
        return (format!("M{x1} {ay}C{x1} {top} {x2} {top} {x2} {by}"), (x1 + x2) / 2.0, top + lift * 0.25);
    }
    let ((sx, sy), (ex, ey)) = if ay < by { ((x1, ay + H), (x2, by)) } else { ((x2, by + H), (x1, ay)) };
    let mid = (sy + ey) / 2.0;
    (format!("M{sx} {sy}C{sx} {mid} {ex} {mid} {ex} {ey}"), (sx + ex) / 2.0, mid)
}

/// The Ubuntu font the interface uses, from the files built into the manager, as CSS rules:
/// the SVG then shows the same letters anywhere, offline. Empty when the build has none.
fn embedded_font() -> String {
    use base64::Engine;
    let mut css = String::new();
    for weight in ["400", "500"] {
        let prefix = format!("assets/ubuntu-latin-{weight}-normal");
        let Some(name) = crate::Ui::iter().find(|f| f.starts_with(&prefix) && f.ends_with(".woff2")) else { continue };
        let Some(file) = crate::Ui::get(&name) else { continue };
        let data = base64::engine::general_purpose::STANDARD.encode(file.data);
        css += &format!("@font-face{{font-family:Ubuntu;font-weight:{weight};src:url(data:font/woff2;base64,{data}) format(\"woff2\")}}");
    }
    css
}

pub fn svg(nodes: &[Value], links: &[Value], zones: &[Value]) -> String {
    const PAD: f64 = 48.0;
    let at = placed(nodes);
    let pos = |id: &str| nodes.iter().position(|n| s(n, "id") == id).map(|i| at[i]);
    let corners = zones.iter().flat_map(|z| { let (x, y, w, h) = zone_box(z); [(x, y), (x + w - W, y + h - H)] });
    let all: Vec<(f64, f64)> = at.iter().copied().chain(corners).collect();
    let (left, top) = all.iter().fold((0.0_f64, 0.0_f64), |(l, t), p| (l.min(p.0), t.min(p.1)));
    let right = all.iter().map(|p| p.0).fold(0.0, f64::max) + W;
    let bottom = all.iter().map(|p| p.1).fold(0.0, f64::max) + H;
    // More room on top: the arcs between neighbours of the first row rise up to 64 above it.
    let (x0, y0, w, h) = (left - PAD, top - PAD - 40.0, right - left + 2.0 * PAD, bottom - top + 2.0 * PAD + 40.0);
    let mut out = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="{x0} {y0} {w} {h}" font-family="Ubuntu, system-ui, sans-serif"><style>{}</style><rect x="{x0}" y="{y0}" width="{w}" height="{h}" fill="#141a22"/>"##,
        embedded_font()
    );
    for z in zones {
        let ((x, y, w, h), c) = (zone_box(z), zone_color(z));
        out += &format!(r##"<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="14" fill="{c}" fill-opacity="0.06" stroke="{c}" stroke-opacity="0.55" stroke-dasharray="6 4"/><text x="{}" y="{}" font-size="13" font-weight="500" fill="{c}">{}</text>"##,
            x + 14.0, y - 8.0, xml(s(z, "name")));
    }
    for l in links {
        let (Some(a), Some(b)) = (pos(s(l, "source")), pos(s(l, "target"))) else { continue };
        let (d, mx, my) = curve(a, b);
        let (color, dash) = if is_vpn(l) { ("#f08a4b", r#" stroke-dasharray="6 5""#) } else if l["kind"] == "cable" { ("#8b98a8", "") } else { ("#5b6b7e", "") };
        out += &format!(r##"<path d="{d}" fill="none" stroke="{color}" stroke-width="1.5" stroke-linecap="round"{dash}/>"##);
        if !s(l, "label").is_empty() {
            out += &format!(r##"<text x="{mx}" y="{}" font-size="11" fill="#bcc6d2" text-anchor="middle" stroke="#141a22" stroke-width="4" paint-order="stroke">{}</text>"##, my - 6.0, xml(s(l, "label")));
        }
    }
    for (n, &(x, y)) in nodes.iter().zip(&at) {
        let (name, ip) = (xml(s(n, "name")), xml(s(n, "ip")));
        let name_y = if ip.is_empty() { y + H / 2.0 + 5.0 } else { y + 22.0 };
        out += &format!(r##"<rect x="{x}" y="{y}" width="{W}" height="{H}" rx="10" fill="#1b232d" stroke="#2f3b4a"/><text x="{}" y="{name_y}" font-size="14" font-weight="500" fill="#edf1f6">{name}</text>"##, x + 14.0);
        if !ip.is_empty() {
            out += &format!(r##"<text x="{}" y="{}" font-size="11" font-family="ui-monospace, monospace" fill="#9aa6b5">{ip}</text>"##, x + 14.0, y + 39.0);
        }
    }
    out + "</svg>"
}

pub fn dot(nodes: &[Value], links: &[Value]) -> String {
    let mut out = String::from("graph network {\n  node [shape=box];\n");
    for n in nodes {
        out += &format!("  \"{}\" [label=\"{}\\n{}\"];\n", quoted(s(n, "id")), quoted(s(n, "name")), quoted(s(n, "ip")));
    }
    for l in links {
        let style = if is_vpn(l) { ", style=dashed" } else { "" };
        out += &format!("  \"{}\" -- \"{}\" [label=\"{}\"{style}];\n", quoted(s(l, "source")), quoted(s(l, "target")), quoted(s(l, "label")));
    }
    out + "}\n"
}

pub fn mermaid(nodes: &[Value], links: &[Value]) -> String {
    let safe = |t: &str| t.replace('"', "#quot;");
    let mut out = String::from("graph TD\n");
    for n in nodes {
        out += &format!("  n{}[\"{}<br/>{}\"]\n", s(n, "id"), safe(s(n, "name")), safe(s(n, "ip")));
    }
    for l in links {
        let label = s(l, "label");
        let line = if is_vpn(l) { "-.-" } else { "---" };
        let edge = if label.is_empty() { line.to_string() } else { format!("{line}|\"{}\"|", safe(label)) };
        out += &format!("  n{} {edge} n{}\n", s(l, "source"), s(l, "target"));
    }
    out
}

/// draw.io / diagrams.net uncompressed format.
pub fn drawio(nodes: &[Value], links: &[Value], zones: &[Value]) -> String {
    let mut out = String::from(r#"<mxfile><diagram name="Nyx network"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>"#);
    // Zones first, so that they sit behind the devices.
    for z in zones {
        let ((x, y, w, h), c) = (zone_box(z), zone_color(z));
        out += &format!(r#"<mxCell id="zone-{}" value="{}" style="rounded=1;dashed=1;fillColor={c};opacity=15;strokeColor={c};verticalAlign=top;align=left;spacingLeft=10;" vertex="1" parent="1"><mxGeometry x="{x}" y="{y}" width="{w}" height="{h}" as="geometry"/></mxCell>"#,
            xml(s(z, "id")), xml(s(z, "name")));
    }
    for n in nodes {
        let label = xml(&format!("{}\n{}", s(n, "name"), s(n, "ip"))).replace('\n', "&#10;");
        out += &format!(r#"<mxCell id="{}" value="{label}" style="rounded=1;whiteSpace=wrap;html=0;" vertex="1" parent="1"><mxGeometry x="{}" y="{}" width="{W}" height="{H}" as="geometry"/></mxCell>"#,
            xml(s(n, "id")), n["x"].as_f64().unwrap_or(0.0), n["y"].as_f64().unwrap_or(0.0));
    }
    for l in links {
        let style = if is_vpn(l) { "dashed=1;" } else { "" };
        out += &format!(r#"<mxCell id="{}" value="{}" style="{style}" edge="1" parent="1" source="{}" target="{}"><mxGeometry relative="1" as="geometry"/></mxCell>"#,
            xml(s(l, "id")), xml(s(l, "label")), xml(s(l, "source")), xml(s(l, "target")));
    }
    out + "</root></mxGraphModel></diagram></mxfile>"
}

/// `(body, content type, file extension)`.
pub fn export(format: &str, nodes: &[Value], links: &[Value], zones: &[Value]) -> Option<(String, &'static str, &'static str)> {
    Some(match format {
        "svg" => (svg(nodes, links, zones), "image/svg+xml", "svg"),
        "dot" => (dot(nodes, links), "text/vnd.graphviz", "dot"),
        "mermaid" => (mermaid(nodes, links), "text/plain; charset=utf-8", "mmd"),
        "drawio" => (drawio(nodes, links, zones), "application/xml", "drawio"),
        "json" => (json!({"nodes": nodes, "links": links, "zones": zones}).to_string(), "application/json", "json"),
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data() -> (Vec<Value>, Vec<Value>) {
        (
            vec![json!({"id": "a", "name": "r<1>", "ip": "10.0.0.1", "x": 0, "y": 0}), json!({"id": "b", "name": "sw \"core\"", "ip": "", "x": 200, "y": 100})],
            vec![json!({"id": "l", "source": "a", "target": "b", "label": "1 & 2"}), json!({"id": "m", "source": "a", "target": "gone", "label": ""})],
        )
    }

    #[test]
    fn the_inventory_becomes_devices_and_guests() {
        let hw = [
            json!({"name": "pve", "category": "Server", "mgmt_ip": "10.0.0.2", "status": "In service"}),
            json!({"name": "ups", "category": "UPS"}),
            json!({"name": ""}),
            json!({"name": "panel", "category": "Patch panel"}),
            json!({"name": "old", "category": "Server", "status": "Retired"}),
        ];
        let va = [json!({"name": "web", "type": "vm", "ip": "10.0.0.20", "parent": "pve"}), json!({"name": "dns", "type": "container", "parent": "pve"}), json!({"name": "redis", "type": "docker", "parent": "web"})];
        let d = from_inventory(&hw, &va);
        let got: Vec<_> = d.iter().map(|(n, k, ip, p)| (n.as_str(), *k, ip.as_str(), p.as_str())).collect();
        assert_eq!(got, [("pve", "server", "10.0.0.2", ""), ("ups", "other", "", ""), ("web", "vm", "10.0.0.20", "pve"), ("dns", "lxc", "", "pve")]);
    }

    #[test]
    fn zones_are_drawn_behind_the_devices() {
        let (n, l) = data();
        let z = [json!({"id": "z1", "name": "DMZ <edge>", "color": "red", "x": 0, "y": 0, "w": 400, "h": 300})];
        let s = svg(&n, &l, &z);
        assert!(s.contains("DMZ &lt;edge&gt;") && s.contains("#e5534b"));
        assert!(s.find("DMZ").unwrap() < s.find("<line").unwrap_or(usize::MAX));
        let d = drawio(&n, &l, &z);
        assert!(d.find("zone-z1").unwrap() < d.find(r#"<mxCell id="a""#).unwrap());
        assert!(export("json", &n, &l, &z).unwrap().0.contains("\"zones\""));
    }

    #[test]
    fn every_format_exports_and_unknown_is_refused() {
        let (n, l) = data();
        for f in ["svg", "dot", "mermaid", "drawio", "json"] {
            assert!(!export(f, &n, &l, &[]).unwrap().0.is_empty());
        }
        assert!(export("pdf", &n, &l, &[]).is_none());
    }

    #[test]
    fn labels_cannot_break_out_of_their_format() {
        let (n, l) = data();
        let s = svg(&n, &l, &[]);
        assert!(s.contains("r&lt;1&gt;") && s.contains("1 &amp; 2") && !s.contains("r<1>"));
        assert!(drawio(&n, &l, &[]).contains("sw &quot;core&quot;"));
        assert!(dot(&n, &l).contains(r#"sw \"core\""#));
        assert!(mermaid(&n, &l).contains("sw #quot;core#quot;"));
    }

    #[test]
    fn vpn_links_join_by_device_name_and_are_dashed() {
        let n = [json!({"id": "a", "name": "paris", "x": 0, "y": 0}), json!({"id": "b", "name": "lyon", "x": 200, "y": 0})];
        let vpn = [json!({"id": "v", "name": "tunnel", "side_a": "paris", "side_b": "lyon"}), json!({"id": "w", "name": "mesh", "side_a": "paris", "side_b": ""})];
        let l = with_vpn(&n, &[], &vpn);
        assert_eq!(l.len(), 1, "a tunnel with one known end cannot be drawn");
        assert_eq!((l[0]["source"].as_str(), l[0]["target"].as_str()), (Some("a"), Some("b")));
        assert!(svg(&n, &l, &[]).contains("stroke-dasharray") && dot(&n, &l).contains("style=dashed"));
        assert!(mermaid(&n, &l).contains("-.-|") && drawio(&n, &l, &[]).contains("dashed=1"));
    }

    #[test]
    fn cables_join_devices_once_and_skip_unmapped_ones() {
        let n = [json!({"id": "a", "name": "sw1"}), json!({"id": "b", "name": "pve"})];
        let hw = [json!({"id": "h1", "name": "sw1"}), json!({"id": "h2", "name": "pve"}), json!({"id": "h3", "name": "nas"})];
        let ports = [
            json!({"id": "p1", "device": "h1", "name": "1", "peer": "p2"}),
            json!({"id": "p2", "device": "h2", "name": "eno1", "peer": ""}),
            json!({"id": "p3", "device": "h1", "name": "2", "peer": "p4"}),
            json!({"id": "p4", "device": "h2", "name": "eno2", "peer": ""}),
            json!({"id": "p5", "device": "h1", "name": "3", "peer": "p6"}),
            json!({"id": "p6", "device": "h3", "name": "eth0", "peer": ""}),
        ];
        let l = with_cables(&n, vec![], &ports, &hw);
        assert_eq!(l.len(), 1, "two cables between the same devices make one line, nas is not on the map: {l:?}");
        assert_eq!((l[0]["source"].as_str(), l[0]["label"].as_str()), (Some("a"), Some("1 – eno1")));
        let drawn = [json!({"id": "x", "source": "b", "target": "a", "label": ""})];
        assert_eq!(with_cables(&n, drawn.to_vec(), &ports, &hw).len(), 1, "a hand-drawn link wins");
    }

    #[test]
    fn svg_skips_links_to_deleted_nodes() {
        let (n, l) = data();
        assert_eq!(svg(&n, &l, &[]).matches("<path").count(), 1);
    }

    #[test]
    fn cards_that_overlap_are_drawn_apart() {
        let n = [json!({"id": "a", "x": 0, "y": 0}), json!({"id": "b", "x": 20, "y": 10}), json!({"id": "c", "x": 400, "y": 0})];
        assert_eq!(placed(&n), vec![(0.0, 0.0), (20.0, 10.0 + ROW), (400.0, 0.0)]);
    }

    #[test]
    fn the_font_goes_in_when_the_interface_is_built() {
        let built = crate::Ui::iter().any(|f| f.ends_with(".woff2"));
        assert_eq!(embedded_font().contains("font/woff2;base64,"), built);
    }
}
