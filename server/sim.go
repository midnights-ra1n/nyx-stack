package main

import (
	"fmt"
	"maps"
	"net/netip"
	"slices"
	"strings"
)

// The simulator: the machines of the IPAM laid out as a network, and a ping between two of them,
// hop by hop. Pure logic over records, no I/O.

const maxHops = 32

type hop struct {
	Device string `json:"device"`
	// The address the device sends from, empty when it has none to use.
	IP     string `json:"ip"`
	Detail string `json:"detail"`
	Level  string `json:"level"`
}

type trace struct {
	// `reached`, `conflict` (reached, but two machines answer), `exit` (left the recorded
	// network), `unreachable` or `loop`.
	Status  string `json:"status"`
	Summary string `json:"summary"`
	Hops    []hop  `json:"hops"`
	to      int    // the machine that answered, -1 when none did
}

type network struct {
	machines []machine
	subnets  []subnet
	routes   []row
}

func newNetwork(subnets, addresses, routes []row) *network {
	return &network{machines(addresses), subnetsOf(subnets, nil), routes}
}

func (n *network) ips(i int) []netip.Addr {
	var out []netip.Addr
	for _, r := range n.machines[i].rows {
		if ip, ok := parseIP(str(r, "address")); ok {
			out = append(out, ip)
		}
	}
	return slices.Compact(out)
}

// segment is the subnet ip is plugged into, nil outside all of them.
func (n *network) segment(ip netip.Addr) *subnet { return holding(n.subnets, ip) }

func gatewayOf(s *subnet) (netip.Addr, bool) {
	if s == nil {
		return netip.Addr{}, false
	}
	return parseIP(str(s.row, "gateway"))
}

// owners are the machines answering at ip, and whether their rows say it is shared on purpose.
func (n *network) owners(ip netip.Addr) (found []int, shared bool) {
	shared = true
	for i, m := range n.machines {
		here := false
		for _, r := range m.rows {
			if a, ok := parseIP(str(r, "address")); ok && a == ip {
				here = true
				shared = shared && r["shared"] == true
			}
		}
		if here {
			found = append(found, i)
		}
	}
	return found, shared
}

func (n *network) find(what string) int {
	what = strings.TrimSpace(what)
	if ip, ok := parseIP(what); ok {
		if found, _ := n.owners(ip); len(found) > 0 {
			return found[0]
		}
		return -1
	}
	return slices.IndexFunc(n.machines, func(m machine) bool {
		return strings.EqualFold(m.name, what) || slices.ContainsFunc(m.rows, func(r row) bool {
			return strings.EqualFold(str(r, "device"), what) || strings.EqualFold(str(r, "hostname"), what)
		})
	})
}

// isRouter: a leg in two segments, or the gateway of one.
func (n *network) isRouter(i int) bool {
	ips, segs := n.ips(i), map[*subnet]bool{}
	for _, ip := range ips {
		if s := n.segment(ip); s != nil {
			segs[s] = true
			if gw, ok := gatewayOf(s); ok && slices.Contains(ips, gw) {
				return true
			}
		}
	}
	return len(segs) > 1
}

// topology gives the segments with their machines, the routers joining them, and the strays.
func (n *network) topology() row {
	inside := map[*subnet][]row{}
	routers, outside := []row{}, []row{}
	for i, m := range n.machines {
		ips, list, conflict := n.ips(i), []string{}, false
		var first *subnet
		for _, ip := range ips {
			list = append(list, ip.String())
			if o, shared := n.owners(ip); len(o) > 1 && !shared {
				conflict = true
			}
			if first == nil {
				first = n.segment(ip)
			}
		}
		out := row{"name": m.name, "ips": list, "conflict": conflict}
		switch {
		case n.isRouter(i):
			legs := []row{}
			for _, ip := range ips {
				if s := n.segment(ip); s != nil {
					legs = append(legs, row{"segment": str(s.row, "id"), "ip": ip})
					inside[s] = append(inside[s], nil...) // a segment with only routers still shows
				}
			}
			out["links"] = legs
			routers = append(routers, out)
		case first != nil:
			inside[first] = append(inside[first], out)
		default:
			outside = append(outside, out)
		}
	}
	segments := []row{}
	for _, s := range slices.SortedFunc(maps.Keys(inside), func(a, b *subnet) int { return comparePrefix(a.net, b.net) }) {
		gateway, known := any(nil), false
		if gw, ok := gatewayOf(s); ok {
			o, _ := n.owners(gw)
			gateway, known = gw, len(o) > 0
		}
		hosts := inside[s]
		if hosts == nil {
			hosts = []row{}
		}
		segments = append(segments, row{"id": s.row["id"], "name": s.row["name"], "cidr": s.net.String(), "vlan": s.row["vlan"],
			"gateway": gateway, "gateway_known": known, "hosts": hosts})
	}
	return row{"segments": segments, "routers": routers, "outside": outside}
}

// sourceIP is the address a machine sends from to reach dest: one on the same segment, else one
// whose segment has a gateway, else its first.
func (n *network) sourceIP(i int, dest netip.Addr) (netip.Addr, bool) {
	ips := n.ips(i)
	if len(ips) == 0 {
		return netip.Addr{}, false
	}
	to := n.segment(dest)
	k := slices.IndexFunc(ips, func(ip netip.Addr) bool { return to != nil && n.segment(ip) == to })
	if k < 0 {
		k = slices.IndexFunc(ips, func(ip netip.Addr) bool { _, ok := gatewayOf(n.segment(ip)); return ok })
	}
	return ips[max(k, 0)], true
}

// route is the recorded route a machine takes: the longest prefix, then the lowest metric.
func (n *network) route(i int, dest netip.Addr) (via netip.Addr, net netip.Prefix, ok bool) {
	m, metric := n.machines[i], 0.0
	for _, r := range n.routes {
		d := str(r, "device")
		if !strings.EqualFold(m.name, d) && !slices.ContainsFunc(m.rows, func(a row) bool { return strings.EqualFold(str(a, "device"), d) }) {
			continue
		}
		to, err := netip.ParsePrefix(str(r, "destination"))
		h, good := parseIP(str(r, "next_hop"))
		if err != nil || !good || !to.Contains(dest) {
			continue
		}
		cost, _ := r["metric"].(float64)
		if !ok || to.Bits() > net.Bits() || to.Bits() == net.Bits() && cost <= metric {
			via, net, metric, ok = h, to, cost, true
		}
	}
	return via, net, ok
}

// trace goes one way, from a machine to an address.
func (n *network) trace(at int, dest netip.Addr) trace {
	hops, seen, conflict := []hop{}, map[int]bool{}, false
	to := n.segment(dest)
	end := func(status string, to int, format string, a ...any) trace {
		return trace{status, fmt.Sprintf(format, a...), hops, to}
	}
	for {
		name := n.machines[at].name
		add := func(ip, level, format string, a ...any) {
			hops = append(hops, hop{name, ip, fmt.Sprintf(format, a...), level})
		}
		if seen[at] {
			add("", "crit", "already visited")
			return end("loop", -1, "Routing loop at %s", name)
		}
		seen[at] = true
		if len(hops) >= maxHops {
			return end("unreachable", -1, "Gave up after %d hops", maxHops)
		}
		mine := n.ips(at)
		if slices.Contains(mine, dest) {
			if conflict {
				add(dest.String(), "warn", "destination")
				return end("conflict", at, "%s answers from more than one machine: the packet may reach the wrong one", dest)
			}
			add(dest.String(), "ok", "destination")
			if len(hops) == 2 {
				return end("reached", at, "%s reached directly", dest)
			}
			return end("reached", at, "%s reached in %d hops", dest, len(hops)-1)
		}
		from, ok := n.sourceIP(at, dest)
		if !ok {
			add("", "crit", "no recorded address")
			return end("unreachable", -1, "%s has no recorded address", name)
		}
		// Same segment: ask who has the address. Else a recorded route, else the gateway.
		var next netip.Addr
		if to != nil && slices.ContainsFunc(mine, func(ip netip.Addr) bool { return n.segment(ip) == to }) {
			add(from.String(), "ok", "%s is on %s, connected", dest, to.net)
			next = dest
		} else if via, net, ok := n.route(at, dest); ok {
			add(from.String(), "ok", "route %s via %s", net, via)
			next = via
		} else if gw, ok := gatewayOf(n.segment(from)); ok {
			if slices.Contains(mine, gw) {
				add(from.String(), "info", "no route beyond")
				return end("exit", -1, "%s leaves the recorded network through %s", dest, name)
			}
			add(from.String(), "ok", "default gateway %s", gw)
			next = gw
		} else {
			add(from.String(), "crit", "no route and no gateway")
			return end("unreachable", -1, "%s has no route to %s", name, dest)
		}
		owners, shared := n.owners(next)
		if len(owners) == 0 {
			if next == dest {
				return end("unreachable", -1, "Nothing answers at %s: no machine is recorded there", dest)
			}
			return end("unreachable", -1, "Gateway %s is not recorded: add it to the addresses of your router", next)
		}
		if len(owners) > 1 && !shared {
			conflict = true
			var names []string
			for _, o := range owners {
				names = append(names, n.machines[o].name)
			}
			last := &hops[len(hops)-1]
			last.Level = "warn"
			last.Detail += fmt.Sprintf(" · %s answers from %s", next, strings.Join(names, ", "))
		}
		at = owners[0]
	}
}

// ping is the request, then the reply from the machine that answered.
func (n *network) ping(from, to string) row {
	fail := func(format string, a ...any) row {
		return row{"status": "unreachable", "summary": fmt.Sprintf(format, a...), "request": row{"hops": []hop{}}, "reply": nil}
	}
	src := n.find(from)
	if src < 0 {
		return fail("Unknown device or address %s", strings.TrimSpace(from))
	}
	dest, ok := parseIP(strings.TrimSpace(to))
	if !ok {
		d := n.find(to)
		if d < 0 {
			return fail("Unknown device or address %s", strings.TrimSpace(to))
		}
		ips := n.ips(d)
		if len(ips) == 0 {
			return fail("%s has no recorded address", n.machines[d].name)
		}
		mine := n.ips(src)
		near := slices.IndexFunc(ips, func(ip netip.Addr) bool {
			s := n.segment(ip)
			return s != nil && slices.ContainsFunc(mine, func(m netip.Addr) bool { return n.segment(m) == s })
		})
		dest = ips[max(near, 0)]
	}
	if s := n.segment(dest); s != nil && edge(s.net, dest) {
		return fail("%s is the network or broadcast address of %s", dest, str(s.row, "name"))
	}
	request := n.trace(src, dest)
	status, summary, reply := request.Status, request.Summary, any(nil)
	if ip, ok := n.sourceIP(src, dest); ok && request.to >= 0 && request.to != src {
		back := n.trace(request.to, ip)
		reply = back
		if back.Status != "reached" && back.Status != "conflict" {
			status, summary = back.Status, "No reply: "+back.Summary
		}
	}
	return row{"status": status, "summary": summary, "destination": dest, "request": request, "reply": reply}
}
