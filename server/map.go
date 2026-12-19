package main

import (
	"bytes"
	"cmp"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io/fs"
	"math"
	"slices"
	"strconv"
	"strings"
)

// The network map: built from the inventory, and its exports.

type device struct{ name, kind, ip, parent string }

// mapDevices are those the inventory puts on the map. Docker services, passive gear and devices
// on a shelf (spare or retired) stay off it: they are on no network.
func mapDevices(hardware, virtual []row) []device {
	kinds := map[string]string{"Server": "server", "Switch": "switch", "Router": "router", "Firewall": "firewall", "NAS": "nas", "Access point": "ap"}
	var out []device
	for _, h := range hardware {
		c, st := str(h, "category"), str(h, "status")
		if c == "Patch panel" || c == "PDU" || st == "Spare" || st == "Retired" {
			continue
		}
		kind := kinds[c]
		if kind == "" {
			kind = "other"
		}
		out = append(out, device{str(h, "name"), kind, str(h, "mgmt_ip"), ""})
	}
	for _, a := range virtual {
		kind := "vm"
		switch str(a, "type") {
		case "docker":
			continue
		case "container":
			kind = "lxc"
		}
		out = append(out, device{str(a, "name"), kind, str(a, "ip"), str(a, "parent")})
	}
	return slices.DeleteFunc(out, func(d device) bool { return d.name == "" })
}

func nodeNamed(nodes []row, name string) string {
	for _, n := range nodes {
		if name != "" && str(n, "name") == name {
			return str(n, "id")
		}
	}
	return ""
}

// withVPN adds the VPN links, kept on their own page, through the names of the devices.
func withVPN(nodes, links, vpn []row) []row {
	links = slices.Clone(links)
	for _, v := range vpn {
		a, b := nodeNamed(nodes, str(v, "side_a")), nodeNamed(nodes, str(v, "side_b"))
		if a != "" && b != "" {
			links = append(links, row{"id": v["id"], "source": a, "target": b, "label": str(v, "name"), "kind": "vpn"})
		}
	}
	return links
}

// withCables adds the cables between ports of the inventory: one line per pair of devices on the
// map, unless a link already joins them.
func withCables(nodes, links, ports, hardware []row) []row {
	node, port := map[string]string{}, map[string]row{}
	for _, h := range hardware {
		node[str(h, "id")] = nodeNamed(nodes, str(h, "name"))
	}
	for _, p := range ports {
		port[str(p, "id")] = p
	}
	links = slices.Clone(links)
	for _, p := range ports {
		q := port[str(p, "peer")]
		a, b := node[str(p, "device")], node[str(q, "device")]
		if q == nil || a == "" || b == "" || a == b || slices.ContainsFunc(links, func(l row) bool {
			s, t := str(l, "source"), str(l, "target")
			return s == a && t == b || s == b && t == a
		}) {
			continue
		}
		links = append(links, row{"id": p["id"], "source": a, "target": b, "label": str(p, "name") + " – " + str(q, "name"), "kind": "cable"})
	}
	return links
}

func num(r row, k string) float64 { n, _ := r[k].(float64); return n }

// f writes a number as short as it can be.
func f(v float64) string { return strconv.FormatFloat(v, 'f', -1, 64) }

var (
	xml     = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;").Replace
	dotText = strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace
)

const (
	// The size of a card, as the manager's map draws it, and a row of cards with the gap below.
	cardW, cardH = 176.0, 52.0
	cardRow      = cardH + 14
)

func zoneColor(z row) string {
	if c := map[string]string{"green": "#4cc38a", "yellow": "#e5b94e", "red": "#e5534b", "orange": "#f08a4b", "grey": "#8b98a8"}[str(z, "color")]; c != "" {
		return c
	}
	return "#5b9bf0"
}

func zoneBox(z row) (x, y, w, h float64) {
	return num(z, "x"), num(z, "y"), max(num(z, "w"), 40), max(num(z, "h"), 40)
}

type point struct{ x, y float64 }

// placed is where each node is drawn: as saved, but a card that would land on another goes down
// a row at a time, as on the map, so that none hides another.
func placed(nodes []row) []point {
	order, at := make([]int, len(nodes)), make([]point, len(nodes))
	for i, n := range nodes {
		order[i], at[i] = i, point{num(n, "x"), num(n, "y")}
	}
	slices.SortStableFunc(order, func(a, b int) int {
		return cmp.Or(cmp.Compare(at[a].y, at[b].y), cmp.Compare(at[a].x, at[b].x))
	})
	var taken []point
	for _, i := range order {
		for slices.ContainsFunc(taken, func(q point) bool { return math.Abs(q.x-at[i].x) < cardW && math.Abs(q.y-at[i].y) < cardH+4 }) {
			at[i].y += cardRow
		}
		taken = append(taken, at[i])
	}
	return at
}

// curve is a link between two cards, with its middle: an arc over the row between neighbours,
// else an S from the bottom of the upper card to the top of the lower one.
func curve(a, b point) (string, point) {
	x1, x2 := a.x+cardW/2, b.x+cardW/2
	if math.Abs(a.y-b.y) < cardH {
		// float64() keeps arm64 from fusing the two operations, which rounds another way.
		lift := min(24+float64(math.Abs(x2-x1)*0.12), 64)
		top := min(a.y, b.y) - lift
		return fmt.Sprintf("M%s %sC%s %s %s %s %s %s", f(x1), f(a.y), f(x1), f(top), f(x2), f(top), f(x2), f(b.y)), point{(x1 + x2) / 2, top + float64(lift*0.25)}
	}
	from, to := point{x1, a.y + cardH}, point{x2, b.y}
	if a.y >= b.y {
		from, to = point{x2, b.y + cardH}, point{x1, a.y}
	}
	mid := (from.y + to.y) / 2
	return fmt.Sprintf("M%s %sC%s %s %s %s %s %s", f(from.x), f(from.y), f(from.x), f(mid), f(to.x), f(mid), f(to.x), f(to.y)), point{(from.x + to.x) / 2, mid}
}

// embeddedFont is the interface's Ubuntu font as CSS rules: the SVG then shows the same letters
// anywhere, offline. Empty when the interface is not built.
func embeddedFont() string {
	var css strings.Builder
	for _, weight := range []string{"400", "500"} {
		files, _ := fs.Glob(uiFiles, "ui/manager/assets/ubuntu-latin-"+weight+"-normal*.woff2")
		if len(files) == 0 {
			continue
		}
		data, err := uiFiles.ReadFile(files[0])
		if err != nil {
			continue
		}
		fmt.Fprintf(&css, `@font-face{font-family:Ubuntu;font-weight:%s;src:url(data:font/woff2;base64,%s) format("woff2")}`, weight, base64.StdEncoding.EncodeToString(data))
	}
	return css.String()
}

func mapSVG(nodes, links, zones []row) string {
	const pad = 48.0
	at := placed(nodes)
	pos := map[string]point{}
	for i, n := range nodes {
		pos[str(n, "id")] = at[i]
	}
	all := slices.Clone(at)
	for _, z := range zones {
		x, y, w, h := zoneBox(z)
		all = append(all, point{x, y}, point{x + w - cardW, y + h - cardH})
	}
	var left, top, right, bottom float64
	for _, p := range all {
		left, top, right, bottom = min(left, p.x), min(top, p.y), max(right, p.x), max(bottom, p.y)
	}
	// More room on top: the arcs between neighbours of the first row rise up to 64 above it.
	x0, y0, w, h := f(left-pad), f(top-pad-40), f(right+cardW-left+2*pad), f(bottom+cardH-top+2*pad+40)
	var out strings.Builder
	fmt.Fprintf(&out, `<svg xmlns="http://www.w3.org/2000/svg" width="%s" height="%s" viewBox="%s %s %s %s" font-family="Ubuntu, system-ui, sans-serif"><style>%s</style><rect x="%s" y="%s" width="%s" height="%s" fill="#141a22"/>`,
		w, h, x0, y0, w, h, embeddedFont(), x0, y0, w, h)
	for _, z := range zones {
		x, y, w, h := zoneBox(z)
		c := zoneColor(z)
		fmt.Fprintf(&out, `<rect x="%s" y="%s" width="%s" height="%s" rx="14" fill="%s" fill-opacity="0.06" stroke="%s" stroke-opacity="0.55" stroke-dasharray="6 4"/><text x="%s" y="%s" font-size="13" font-weight="500" fill="%s">%s</text>`,
			f(x), f(y), f(w), f(h), c, c, f(x+14), f(y-8), c, xml(str(z, "name")))
	}
	for _, l := range links {
		a, okA := pos[str(l, "source")]
		b, okB := pos[str(l, "target")]
		if !okA || !okB {
			continue
		}
		d, mid := curve(a, b)
		color, dash := "#5b6b7e", ""
		switch l["kind"] {
		case "vpn":
			color, dash = "#f08a4b", ` stroke-dasharray="6 5"`
		case "cable":
			color = "#8b98a8"
		}
		fmt.Fprintf(&out, `<path d="%s" fill="none" stroke="%s" stroke-width="1.5" stroke-linecap="round"%s/>`, d, color, dash)
		if label := str(l, "label"); label != "" {
			fmt.Fprintf(&out, `<text x="%s" y="%s" font-size="11" fill="#bcc6d2" text-anchor="middle" stroke="#141a22" stroke-width="4" paint-order="stroke">%s</text>`, f(mid.x), f(mid.y-6), xml(label))
		}
	}
	for i, n := range nodes {
		x, y, ip := at[i].x, at[i].y, str(n, "ip")
		nameY := y + 22
		if ip == "" {
			nameY = y + cardH/2 + 5
		}
		fmt.Fprintf(&out, `<rect x="%s" y="%s" width="%s" height="%s" rx="10" fill="#1b232d" stroke="#2f3b4a"/><text x="%s" y="%s" font-size="14" font-weight="500" fill="#edf1f6">%s</text>`,
			f(x), f(y), f(cardW), f(cardH), f(x+14), f(nameY), xml(str(n, "name")))
		if ip != "" {
			fmt.Fprintf(&out, `<text x="%s" y="%s" font-size="11" font-family="ui-monospace, monospace" fill="#9aa6b5">%s</text>`, f(x+14), f(y+39), xml(ip))
		}
	}
	return out.String() + "</svg>"
}

func mapDot(nodes, links []row) string {
	var out strings.Builder
	out.WriteString("graph network {\n  node [shape=box];\n")
	for _, n := range nodes {
		fmt.Fprintf(&out, "  \"%s\" [label=\"%s\\n%s\"];\n", dotText(str(n, "id")), dotText(str(n, "name")), dotText(str(n, "ip")))
	}
	for _, l := range links {
		style := ""
		if l["kind"] == "vpn" {
			style = ", style=dashed"
		}
		fmt.Fprintf(&out, "  \"%s\" -- \"%s\" [label=\"%s\"%s];\n", dotText(str(l, "source")), dotText(str(l, "target")), dotText(str(l, "label")), style)
	}
	return out.String() + "}\n"
}

func mapMermaid(nodes, links []row) string {
	safe := func(t string) string { return strings.ReplaceAll(t, `"`, "#quot;") }
	var out strings.Builder
	out.WriteString("graph TD\n")
	for _, n := range nodes {
		fmt.Fprintf(&out, "  n%s[\"%s<br/>%s\"]\n", str(n, "id"), safe(str(n, "name")), safe(str(n, "ip")))
	}
	for _, l := range links {
		edge := "---"
		if l["kind"] == "vpn" {
			edge = "-.-"
		}
		if label := str(l, "label"); label != "" {
			edge += `|"` + safe(label) + `"|`
		}
		fmt.Fprintf(&out, "  n%s %s n%s\n", str(l, "source"), edge, str(l, "target"))
	}
	return out.String()
}

// mapDrawio is the uncompressed format of draw.io.
func mapDrawio(nodes, links, zones []row) string {
	var out strings.Builder
	out.WriteString(`<mxfile><diagram name="Nyx network"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>`)
	// Zones first, so that they sit behind the devices.
	for _, z := range zones {
		x, y, w, h := zoneBox(z)
		c := zoneColor(z)
		fmt.Fprintf(&out, `<mxCell id="zone-%s" value="%s" style="rounded=1;dashed=1;fillColor=%s;opacity=15;strokeColor=%s;verticalAlign=top;align=left;spacingLeft=10;" vertex="1" parent="1"><mxGeometry x="%s" y="%s" width="%s" height="%s" as="geometry"/></mxCell>`,
			xml(str(z, "id")), xml(str(z, "name")), c, c, f(x), f(y), f(w), f(h))
	}
	for _, n := range nodes {
		label := strings.ReplaceAll(xml(str(n, "name")+"\n"+str(n, "ip")), "\n", "&#10;")
		fmt.Fprintf(&out, `<mxCell id="%s" value="%s" style="rounded=1;whiteSpace=wrap;html=0;" vertex="1" parent="1"><mxGeometry x="%s" y="%s" width="%s" height="%s" as="geometry"/></mxCell>`,
			xml(str(n, "id")), label, f(num(n, "x")), f(num(n, "y")), f(cardW), f(cardH))
	}
	for _, l := range links {
		style := ""
		if l["kind"] == "vpn" {
			style = "dashed=1;"
		}
		fmt.Fprintf(&out, `<mxCell id="%s" value="%s" style="%s" edge="1" parent="1" source="%s" target="%s"><mxGeometry relative="1" as="geometry"/></mxCell>`,
			xml(str(l, "id")), xml(str(l, "label")), style, xml(str(l, "source")), xml(str(l, "target")))
	}
	return out.String() + "</root></mxGraphModel></diagram></mxfile>"
}

// exportMap gives the text, its type and its file extension; no extension for an unknown format.
func exportMap(format string, nodes, links, zones []row) (text, kind, ext string) {
	switch format {
	case "svg":
		return mapSVG(nodes, links, zones), "image/svg+xml", "svg"
	case "dot":
		return mapDot(nodes, links), "text/vnd.graphviz", "dot"
	case "mermaid":
		return mapMermaid(nodes, links), "text/plain; charset=utf-8", "mmd"
	case "drawio":
		return mapDrawio(nodes, links, zones), "application/xml", "drawio"
	case "json":
		var b bytes.Buffer
		e := json.NewEncoder(&b)
		e.SetEscapeHTML(false)
		e.Encode(row{"nodes": nodes, "links": links, "zones": zones}) // records: they came from JSON
		return strings.TrimSpace(b.String()), "application/json", "json"
	}
	return "", "", ""
}
