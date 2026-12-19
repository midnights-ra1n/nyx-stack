package main

import (
	"context"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
)

// The manager's own routes: addresses, the network map, the overview and its settings.

var (
	managerSettings = []string{"link", "nextcloud", "proxmox", "nextdns", "updates", "reminders", "dashboard", "costs"}
	// Those that already change something here. The others would be saved and do nothing.
	portedSettings = []string{"nextcloud", "reminders", "dashboard", "costs"}
	linkPages      = []string{"overview", "tempo", "pipelines", "hosts", "power", "power_days", "power_hours", "traffic"}
	linkRange      = regexp.MustCompile(`^[A-Za-z0-9]{1,6}$`)
)

// Tasks and calendar events share the `tasks` collection; a task is anything but an event.
const (
	isTask           = "kind != 'event'"
	openTask         = isTask + " && done = false"
	openIntervention = "status != 'done' && status != 'cancelled'"
)

type plan struct{ subnets, addresses, routes []row }

func (s *Server) plan(ctx context.Context) (p plan, err error) {
	err = s.lists(ctx, []wanted{{&p.subnets, "subnets", "name"}, {&p.addresses, "ip_addresses", ""}, {&p.routes, "routes", ""}})
	return p, err
}

type wanted struct {
	into       *[]row
	coll, sort string
}

// lists reads whole collections.
func (s *Server) lists(ctx context.Context, all []wanted) error {
	for _, w := range all {
		rows, err := s.db.list(ctx, w.coll, "", w.sort)
		if err != nil {
			return err
		}
		*w.into = rows
	}
	return nil
}

// subnet finds the one a request names, with the whole plan.
func (s *Server) subnet(r *http.Request) (row, plan, error) {
	p, err := s.plan(r.Context())
	if err != nil {
		return nil, p, err
	}
	i := slices.IndexFunc(p.subnets, func(n row) bool { return n["id"] == r.PathValue("id") })
	if i < 0 {
		return nil, p, errNotFound
	}
	return p.subnets[i], p, nil
}

func (s *Server) managerRoutes() {
	s.route(signedIn, "GET /api/overview", s.overview)
	s.route(signedIn, "GET /api/ipam/report", func(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
		var hardware, virtual []row
		p, err := s.plan(r.Context())
		if err == nil {
			err = s.lists(r.Context(), []wanted{{&hardware, "hardware", "name"}, {&virtual, "virtual_assets", "name"}})
		}
		if err != nil {
			return nil, err
		}
		out := ipamReport(p.subnets, p.addresses)
		out["checks"] = inventoryChecks(p.addresses, hardware, virtual)
		return out, nil
	})
	s.route(signedIn, "GET /api/ipam/next/{id}", func(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
		n, p, err := s.subnet(r)
		if err != nil {
			return nil, err
		}
		return row{"address": nextFree(n, p.addresses)}, nil
	})
	s.route(signedIn, "GET /api/ipam/subnet/{id}", s.subnetPage)
	s.route(signedIn, "POST /api/ipam/scan/{id}", s.scan)
	s.route(signedIn, "GET /api/ipam/calc", func(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
		d := subnetDetail(row{"cidr": strings.TrimSpace(r.URL.Query().Get("cidr"))}, nil, nil)
		if d == nil {
			return nil, badRequest("not a prefix: write it like 192.168.1.0/24")
		}
		return d["calc"], nil
	})
	s.route(signedIn, "GET /api/ipam/topology", func(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
		p, err := s.plan(r.Context())
		if err != nil {
			return nil, err
		}
		return newNetwork(p.subnets, p.addresses, p.routes).topology(), nil
	})
	s.route(signedIn, "POST /api/ipam/simulate", func(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
		var b struct{ From, Destination string }
		if err := body(r, &b); err != nil {
			return nil, err
		}
		p, err := s.plan(r.Context())
		if err != nil {
			return nil, err
		}
		return newNetwork(p.subnets, p.addresses, p.routes).ping(b.From, b.Destination), nil
	})
	s.route(signedIn, "GET /api/monitor/{what}", func(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
		if !slices.Contains(linkPages, r.PathValue("what")) {
			return nil, errNotFound
		}
		return s.fromLink(r.Context(), r.PathValue("what"))
	})
	s.route(signedIn, "GET /api/monitor/power_series/{range}", func(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
		if !linkRange.MatchString(r.PathValue("range")) {
			return nil, badRequest("unknown range")
		}
		return s.fromLink(r.Context(), "power_series/"+r.PathValue("range"))
	})
	s.route(signedIn, "GET /api/map/export/{format}", s.mapExport)
	s.route(signedIn, "POST /api/map/import", s.mapImport)
	s.route(signedIn, "GET /api/tasks", func(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
		return s.db.list(r.Context(), "tasks", isTask, "done,due")
	})
	s.route(signedIn, "GET /api/events", func(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
		return s.db.list(r.Context(), "tasks", "kind = 'event'", "due")
	})
	s.route(person, "GET /api/settings/{key}", func(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
		if !slices.Contains(managerSettings, r.PathValue("key")) {
			return nil, errNotFound
		}
		v, err := s.db.setting(r.Context(), r.PathValue("key"))
		if v == nil {
			v = row{}
		}
		return v, err
	})
	s.route(person, "PUT /api/settings/{key}", func(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
		key := r.PathValue("key")
		if !slices.Contains(managerSettings, key) {
			return nil, errNotFound
		}
		if !slices.Contains(portedSettings, key) {
			return nil, errNotPorted
		}
		var v any
		if err := body(r, &v); err != nil {
			return nil, err
		}
		return nil, s.db.setSetting(r.Context(), key, v)
	})
}

func (s *Server) subnetPage(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
	n, p, err := s.subnet(r)
	if err != nil {
		return nil, err
	}
	d := subnetDetail(n, p.subnets, p.addresses)
	if d == nil {
		return nil, badRequest("invalid CIDR")
	}
	// Addresses other records give inside the subnet, that the IPAM does not list yet.
	net, _ := parseNet(str(n, "cidr"))
	known := map[string]bool{}
	for _, a := range p.addresses {
		known[str(a, "address")] = true
	}
	seen := []row{}
	for _, coll := range []string{"virtual_assets", "map_nodes"} {
		rows, err := s.db.list(r.Context(), coll, "ip != ''", "")
		if err != nil {
			return nil, err
		}
		for _, o := range rows {
			if ip, ok := parseIP(str(o, "ip")); ok && net.Contains(ip) && !known[str(o, "ip")] {
				known[str(o, "ip")] = true
				seen = append(seen, row{"address": o["ip"], "device": o["name"], "from": coll})
			}
		}
	}
	d["seen"] = seen
	return d, nil
}

// scan pings each address of a small subnet once. Those recorded get their `last_seen`; the
// others are returned for the user to add.
func (s *Server) scan(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
	n, p, err := s.subnet(r)
	if err != nil {
		return nil, err
	}
	targets, err := scanTargets(n)
	if err != nil {
		return nil, err
	}
	alive, err := pingAll(targets, 1500*time.Millisecond)
	if err != nil {
		return nil, badRequest(fmt.Sprintf("ICMP socket unavailable (%v), see the deployment docs", err))
	}
	now := pbDate(time.Now())
	for _, a := range p.addresses {
		if ip, ok := parseIP(str(a, "address")); ok && slices.Contains(alive, ip) {
			if _, err := s.db.update(r.Context(), "ip_addresses", str(a, "id"), row{"last_seen": now}); err != nil {
				return nil, err
			}
		}
	}
	if alive == nil {
		alive = targets[:0]
	}
	return row{"alive": alive, "at": now}, nil
}

func (s *Server) drawMap(ctx context.Context, format string) (text, kind, ext string, err error) {
	var nodes, links, vpn, ports, hardware, zones []row
	if err = s.lists(ctx, []wanted{{&nodes, "map_nodes", ""}, {&links, "map_links", ""}, {&vpn, "vpn_links", ""}, {&ports, "ports", ""}, {&hardware, "hardware", ""}, {&zones, "map_zones", ""}}); err != nil {
		return "", "", "", err
	}
	text, kind, ext = exportMap(format, nodes, withCables(nodes, withVPN(nodes, links, vpn), ports, hardware), zones)
	return text, kind, ext, nil
}

func (s *Server) mapExport(w http.ResponseWriter, r *http.Request, _ *call) (any, error) {
	text, kind, ext, err := s.drawMap(r.Context(), r.PathValue("format"))
	if err != nil {
		return nil, err
	}
	if ext == "" {
		return nil, errNotFound
	}
	w.Header().Set("content-type", kind)
	w.Header().Set("content-disposition", `attachment; filename="nyx-network.`+ext+`"`)
	w.Write([]byte(text))
	return handled, nil
}

// mapImport adds the inventory's devices and guests to the map, and links guests to what they
// run on.
func (s *Server) mapImport(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
	ctx := r.Context()
	var hardware, virtual, nodes, links []row
	if err := s.lists(ctx, []wanted{{&hardware, "hardware", "name"}, {&virtual, "virtual_assets", "name"}, {&nodes, "map_nodes", ""}, {&links, "map_links", ""}}); err != nil {
		return nil, err
	}
	devices, added := mapDevices(hardware, virtual), 0
	for i, d := range devices {
		if nodeNamed(nodes, d.name) != "" {
			continue
		}
		n, err := s.db.create(ctx, "map_nodes", row{"name": d.name, "ip": d.ip, "type": d.kind, "x": 20 + i%5*180, "y": 20 + i/5*120})
		if err != nil {
			return nil, err
		}
		nodes = append(nodes, n)
		added++
	}
	for _, d := range devices {
		a, b := nodeNamed(nodes, d.name), nodeNamed(nodes, d.parent)
		if a == "" || b == "" || slices.ContainsFunc(links, func(l row) bool { return l["source"] == a && l["target"] == b }) {
			continue
		}
		l, err := s.db.create(ctx, "map_links", row{"source": a, "target": b})
		if err != nil {
			return nil, err
		}
		links = append(links, l)
	}
	return row{"added": added}, nil
}

// leadDays reads a number of days of the `reminders` setting. A blank field keeps the default.
func (s *Server) leadDays(ctx context.Context, key string, otherwise int) (int, error) {
	v, err := s.db.setting(ctx, "reminders")
	c, _ := v.(row)
	if n := int(num(c, key)); n > 0 {
		otherwise = n
	}
	return otherwise, err
}

func (s *Server) overview(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
	ctx := r.Context()
	p, err := s.plan(ctx)
	if err != nil {
		return nil, err
	}
	hardware, err := s.db.list(ctx, "hardware", "", "")
	if err != nil {
		return nil, err
	}
	warranty, err := s.leadDays(ctx, "warranty_days", 60)
	if err != nil {
		return nil, err
	}
	l, err := s.link(ctx)
	if err != nil {
		return nil, err
	}
	report := ipamReport(p.subnets, p.addresses)
	out := row{"subnets": report["subnets"], "conflicts": report["conflicts"], "addresses": len(p.addresses), "hardware": len(hardware), "linked": l != nil}

	day := func(n int) string { return quote(pbDate(time.Now().AddDate(0, 0, n))) }
	for key, q := range map[string][3]string{ // collection, filter, sort
		"tasks":       {"tasks", openTask + " && due != '' && due <= " + day(7), "due"},
		"deployments": {"deployments", "", "-created"},
		"warranty":    {"hardware", "warranty_until != '' && warranty_until <= " + day(warranty), ""},
	} {
		got, err := s.db.page(ctx, q[0], url.Values{"filter": {q[1]}, "sort": {q[2]}, "perPage": {"6"}})
		if err != nil {
			return nil, err
		}
		out[key] = got.Items
	}
	for key, q := range map[string][2]string{
		"vlans": {"vlans", ""}, "virtual": {"virtual_assets", ""}, "running_deploys": {"deployments", "status = 'running'"},
		"open_tasks": {"tasks", openTask}, "open_interventions": {"interventions", openIntervention},
	} {
		got, err := s.db.page(ctx, q[0], url.Values{"filter": {q[1]}, "perPage": {"1"}})
		if err != nil {
			return nil, err
		}
		out[key] = got.TotalItems
	}

	type count struct{ total, active int }
	by := map[string]count{}
	for _, h := range hardware {
		name := str(h, "category")
		if name == "" {
			name = "Other"
		}
		c := by[name]
		c.total++
		if st := str(h, "status"); st == "" || st == "In service" {
			c.active++
		}
		by[name] = c
	}
	categories := []row{}
	for _, name := range slices.Sorted(maps.Keys(by)) {
		categories = append(categories, row{"name": name, "total": by[name].total, "in_service": by[name].active})
	}
	out["categories"] = categories
	return out, nil
}
