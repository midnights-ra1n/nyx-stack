package main

import (
	"fmt"
	"maps"
	"math/big"
	"net/netip"
	"slices"
	"strconv"
	"strings"
)

// IP address management: pure logic over records, no I/O.

const fromMonitoring = "From monitoring"

type conflict struct {
	Severity string `json:"severity"`
	Message  string `json:"message"`
	// `address` for one address held by several machines, which the interface offers to fix;
	// `missing` for one the inventory gives and the IPAM lacks.
	Kind    string `json:"kind,omitempty"`
	Address string `json:"address,omitempty"`
	// The address rows involved.
	IDs []string `json:"ids,omitempty"`
	// The inventory record that gives Address.
	Device string `json:"device,omitempty"`
}

func crit(format string, a ...any) conflict {
	return conflict{Severity: "crit", Message: fmt.Sprintf(format, a...)}
}
func warn(format string, a ...any) conflict {
	return conflict{Severity: "warn", Message: fmt.Sprintf(format, a...)}
}

func parseIP(s string) (netip.Addr, bool) {
	ip, err := netip.ParseAddr(s)
	return ip, err == nil && ip.Zone() == ""
}

func parseNet(s string) (netip.Prefix, bool) {
	n, err := netip.ParsePrefix(s)
	return n.Masked(), err == nil
}

// sameItem tells whether two address rows are of one machine: the same name, hostname or MAC. A
// host renamed in the monitor keeps its hostname, so its old and new rows are still one.
func sameItem(a, b row) bool {
	for _, x := range []string{str(a, "device"), str(a, "hostname")} {
		for _, y := range []string{str(b, "device"), str(b, "hostname")} {
			if x != "" && strings.EqualFold(x, y) {
				return true
			}
		}
	}
	return str(a, "mac") != "" && strings.EqualFold(str(a, "mac"), str(b, "mac"))
}

// machine is one machine and its address rows.
type machine struct {
	name string
	rows []row
}

// machines joins the rows of each machine, named after the first row typed by hand, else the
// first with a name, else its address.
func machines(rows []row) []machine {
	// shortcut: compares every pair of rows; fine for a few thousand addresses, index by name past that.
	up := make([]int, len(rows))
	for i := range up {
		up[i] = i
	}
	root := func(i int) int {
		for up[i] != i {
			up[i] = up[up[i]]
			i = up[i]
		}
		return i
	}
	for i := range rows {
		for j := i + 1; j < len(rows); j++ {
			if sameItem(rows[i], rows[j]) {
				up[root(j)] = root(i)
			}
		}
	}
	at := map[int]int{}
	var out []machine
	for i, r := range rows {
		g, ok := at[root(i)]
		if !ok {
			g = len(out)
			at[root(i)] = g
			out = append(out, machine{})
		}
		out[g].rows = append(out[g].rows, r)
	}
	for i := range out {
		m := &out[i]
		m.name = str(m.rows[0], "address")
		named := func(r row) bool { return str(r, "device") != "" }
		k := slices.IndexFunc(m.rows, func(r row) bool { return named(r) && str(r, "note") != fromMonitoring })
		if k < 0 {
			k = slices.IndexFunc(m.rows, named)
		}
		if k >= 0 {
			m.name = str(m.rows[k], "device")
		}
	}
	return out
}

// rivals are the machines at one address that make it a conflict: none when they are one
// machine, or when every row there is marked shared (VRRP, CARP, anycast).
func rivals(rows []row) []machine {
	var shared, own []row
	for _, r := range rows {
		if r["shared"] == true {
			shared = append(shared, r)
		} else {
			own = append(own, r)
		}
	}
	found := machines(own)
	if len(found) == 1 && slices.ContainsFunc(shared, func(r row) bool {
		return !slices.ContainsFunc(found[0].rows, func(m row) bool { return sameItem(m, r) })
	}) {
		found = append(found, machines(shared)...)
	}
	if len(found) < 2 {
		return nil
	}
	return found
}

func hostBits(n netip.Prefix) int { return n.Addr().BitLen() - n.Bits() }

// capacity counts the usable addresses of a network.
func capacity(n netip.Prefix) *big.Int {
	total := new(big.Int).Lsh(big.NewInt(1), uint(hostBits(n)))
	if hostBits(n) == 128 { // as the server in Rust counts it
		return total.Sub(total, big.NewInt(1))
	}
	if n.Addr().Is4() && hostBits(n) >= 2 { // network and broadcast
		total.Sub(total, big.NewInt(2))
	}
	return total
}

func lastAddr(n netip.Prefix) netip.Addr {
	b := n.Masked().Addr().AsSlice()
	for i := n.Bits(); i < len(b)*8; i++ {
		b[i/8] |= 0x80 >> (i % 8)
	}
	a, _ := netip.AddrFromSlice(b)
	return a
}

// hosts are the first and last addresses a machine can have.
func hosts(n netip.Prefix) (first, last netip.Addr) {
	first, last = n.Masked().Addr(), lastAddr(n)
	if n.Addr().Is4() && hostBits(n) >= 2 {
		first, last = first.Next(), last.Prev()
	}
	return first, last
}

// edge tells whether ip is the network or the broadcast address of n.
func edge(n netip.Prefix, ip netip.Addr) bool {
	return n.Addr().Is4() && hostBits(n) >= 2 && (ip == n.Addr() || ip == lastAddr(n))
}

func pct(used int, cap *big.Int) float64 {
	c, _ := new(big.Float).SetInt(cap).Float64()
	return float64(used) * 100 / max(c, 1)
}

type subnet struct {
	row row
	net netip.Prefix
}

func subnetsOf(rows []row, bad func(row)) []subnet {
	var out []subnet
	for _, r := range rows {
		if n, ok := parseNet(str(r, "cidr")); ok {
			out = append(out, subnet{r, n})
		} else if bad != nil {
			bad(r)
		}
	}
	return out
}

// narrowest is the most specific subnet that fits, nil when none does.
func narrowest(nets []subnet, fits func(subnet) bool) *subnet {
	var best *subnet
	for i := range nets {
		if fits(nets[i]) && (best == nil || nets[i].net.Bits() >= best.net.Bits()) {
			best = &nets[i]
		}
	}
	return best
}

func holding(nets []subnet, ip netip.Addr) *subnet {
	return narrowest(nets, func(s subnet) bool { return s.net.Contains(ip) })
}

// parentOf is the smallest other subnet of the same VRF around s.
func parentOf(nets []subnet, s subnet) *subnet {
	return narrowest(nets, func(o subnet) bool {
		return o.row["id"] != s.row["id"] && str(o.row, "vrf") == str(s.row, "vrf") && o.net.Bits() < s.net.Bits() && o.net.Contains(s.net.Addr())
	})
}

func comparePrefix(a, b netip.Prefix) int {
	if c := a.Addr().Compare(b.Addr()); c != 0 {
		return c
	}
	return a.Bits() - b.Bits()
}

// ipamReport gives the usage of each subnet, in tree order, and all that is wrong with the plan.
// Nesting is a plan, not a conflict: only the same prefix twice in one VRF is.
func ipamReport(subnets, addresses []row) row {
	conflicts := []conflict{}
	add := func(c conflict) { conflicts = append(conflicts, c) }
	nets := subnetsOf(subnets, func(r row) { add(crit("%s: invalid CIDR %s", str(r, "name"), str(r, "cidr"))) })
	slices.SortStableFunc(nets, func(a, b subnet) int {
		if c := strings.Compare(str(a.row, "vrf"), str(b.row, "vrf")); c != 0 {
			return c
		}
		return comparePrefix(a.net, b.net)
	})
	for i, a := range nets {
		for _, b := range nets[i+1:] {
			if a.net == b.net && str(a.row, "vrf") == str(b.row, "vrf") {
				add(crit("Subnets %s and %s are both %s", str(a.row, "name"), str(b.row, "name"), a.net))
			}
		}
		if gw := str(a.row, "gateway"); gw != "" {
			if ip, ok := parseIP(gw); !ok || !a.net.Contains(ip) {
				add(warn("%s: gateway %s is outside %s", str(a.row, "name"), gw, a.net))
			}
		}
	}

	byIP := map[netip.Addr][]row{}
	byMAC := map[string]map[netip.Addr]bool{}
	for _, r := range addresses {
		ip, ok := parseIP(str(r, "address"))
		if !ok {
			add(crit("Invalid address %s on %s", str(r, "address"), str(r, "device")))
			continue
		}
		byIP[ip] = append(byIP[ip], r)
		if m := strings.ToLower(str(r, "mac")); m != "" {
			if byMAC[m] == nil {
				byMAC[m] = map[netip.Addr]bool{}
			}
			byMAC[m][ip] = true
		}
	}
	ips := slices.SortedFunc(maps.Keys(byIP), netip.Addr.Compare)
	for _, ip := range ips {
		if found := rivals(byIP[ip]); found != nil {
			var names, ids []string
			for _, m := range found {
				names = append(names, m.name)
			}
			for _, r := range byIP[ip] {
				ids = append(ids, str(r, "id"))
			}
			slices.Sort(names)
			c := crit("%s is assigned to %s", ip, strings.Join(names, ", "))
			c.Kind, c.Address, c.IDs = "address", ip.String(), ids
			add(c)
		}
		if in := holding(nets, ip); in == nil {
			if len(nets) > 0 {
				add(warn("%s is outside every subnet", ip))
			}
		} else if edge(in.net, ip) {
			add(crit("%s is the network or broadcast address of %s", ip, str(in.row, "name")))
		}
	}
	for _, s := range nets {
		name, start, end := str(s.row, "name"), str(s.row, "dhcp_start"), str(s.row, "dhcp_end")
		if start == "" && end == "" {
			continue
		}
		a, okA := parseIP(start)
		b, okB := parseIP(end)
		if !okA || !okB {
			add(warn("%s: the DHCP pool %s – %s is not a range of addresses", name, start, end))
			continue
		}
		if !s.net.Contains(a) || !s.net.Contains(b) || b.Less(a) {
			add(warn("%s: the DHCP pool %s – %s does not fit in %s", name, a, b, s.net))
			continue
		}
		for _, ip := range ips {
			if ip.Less(a) || b.Less(ip) {
				continue
			}
			for _, r := range byIP[ip] {
				// Leases seen by a scan or the monitor are the pool at work, not a fixed address.
				if st := str(r, "state"); st != "DHCP" && st != "Offline" && str(r, "note") != fromMonitoring {
					device := str(r, "device")
					if device == "" {
						device = "?"
					}
					add(warn("%s of %s is a fixed address inside the DHCP pool of %s", ip, device, name))
				}
			}
		}
	}
	for _, mac := range slices.Sorted(maps.Keys(byMAC)) {
		if len(byMAC[mac]) < 2 {
			continue
		}
		var l []string
		for ip := range byMAC[mac] {
			l = append(l, ip.String())
		}
		slices.Sort(l)
		add(warn("MAC %s appears on %s", mac, strings.Join(l, ", ")))
	}

	out := []row{}
	for _, s := range nets {
		used := 0
		for _, ip := range ips {
			if s.net.Contains(ip) {
				used++
			}
		}
		size := capacity(s.net)
		full := pct(used, size)
		if limit, _ := s.row["threshold"].(float64); limit > 0 && full >= limit {
			add(warn("%s is %.0f %% full, above its %s %% threshold", str(s.row, "name"), full, strconv.FormatFloat(limit, 'f', -1, 64)))
		}
		depth, parent := 0, any(nil)
		for up := parentOf(nets, s); up != nil; up = parentOf(nets, *up) {
			if depth == 0 {
				parent = up.row["id"]
			}
			depth++
		}
		r := pick(s.row, "id", "name", "vlan", "gateway", "section", "vrf", "location", "description", "threshold")
		maps.Copy(r, row{"cidr": s.net.String(), "parent": parent, "depth": depth, "used": used, "capacity": size.String(), "pct": full})
		out = append(out, r)
	}
	return row{"subnets": out, "conflicts": conflicts}
}

// inventoryChecks compares the inventory and the IPAM: addresses the IPAM lacks, and machines
// the inventory does not know. Hints, not conflicts.
func inventoryChecks(addresses, hardware, virtual []row) []conflict {
	known := map[netip.Addr]bool{}
	for _, a := range addresses {
		if ip, ok := parseIP(str(a, "address")); ok {
			known[ip] = true
		}
	}
	out := []conflict{}
	names := map[string]bool{}
	for _, from := range []struct {
		rows  []row
		field string
	}{{hardware, "mgmt_ip"}, {virtual, "ip"}} {
		for _, r := range from.rows {
			names[strings.ToLower(str(r, "name"))], names[strings.ToLower(str(r, "hostname"))] = true, true
			if ip, ok := parseIP(strings.TrimSpace(str(r, from.field))); ok && !known[ip] {
				out = append(out, conflict{Severity: "info", Kind: "missing", Address: ip.String(), Device: str(r, "name"), Message: fmt.Sprintf("%s of %s is not in the IPAM", ip, str(r, "name"))})
			}
		}
	}
	for _, a := range addresses {
		device := str(a, "device")
		// Nor is every phone with a lease a machine to keep an inventory of.
		if key := strings.ToLower(device); str(a, "note") != fromMonitoring && str(a, "state") != "DHCP" && key != "" && !names[key] {
			names[key] = true // said once
			out = append(out, conflict{Severity: "info", Message: fmt.Sprintf("%s (%s) is in the IPAM, not in the inventory", device, str(a, "address"))})
		}
	}
	return out
}

// Most free ranges listed for one subnet.
const maxRanges = 256

func number(a netip.Addr) *big.Int { return new(big.Int).SetBytes(a.AsSlice()) }

func masks(n netip.Prefix) (mask, wildcard netip.Addr) {
	all := make([]byte, n.Addr().BitLen()/8)
	mask, _ = netip.AddrFromSlice(all)
	wildcard = lastAddr(netip.PrefixFrom(mask, n.Bits()))
	for i, b := range wildcard.AsSlice() {
		all[i] = ^b
	}
	mask, _ = netip.AddrFromSlice(all)
	return mask, wildcard
}

// subnetDetail gives all there is on one subnet: the calculator's figures, its addresses, its
// direct children, and the free ranges between the addresses. Nil for an invalid CIDR.
func subnetDetail(of row, subnets, addresses []row) row {
	net, ok := parseNet(str(of, "cidr"))
	if !ok {
		return nil
	}
	nets := subnetsOf(subnets, nil)
	children := []row{}
	for _, s := range nets {
		if p := parentOf(nets, s); p != nil && p.row["id"] == of["id"] {
			children = append(children, s.row)
		}
	}
	type held struct {
		ip  netip.Addr
		row row
	}
	var inside []held
	for _, r := range addresses {
		if ip, ok := parseIP(str(r, "address")); ok && net.Contains(ip) {
			inside = append(inside, held{ip, r})
		}
	}
	slices.SortStableFunc(inside, func(a, b held) int { return a.ip.Compare(b.ip) })
	rows, taken := []row{}, []netip.Addr{}
	for _, h := range inside {
		rows, taken = append(rows, h.row), append(taken, h.ip)
	}
	if gw, ok := parseIP(str(of, "gateway")); ok && net.Contains(gw) {
		taken = append(taken, gw)
	}
	slices.SortFunc(taken, netip.Addr.Compare)

	first, last := hosts(net)
	free := []row{}
	// The range from at to end, unless another address is in it or the list is long enough.
	add := func(at, end netip.Addr) {
		if at.IsValid() && !end.Less(at) && len(free) < maxRanges {
			size := new(big.Int).Sub(number(end), number(at))
			free = append(free, row{"start": at, "end": end, "size": size.Add(size, big.NewInt(1)).String()})
		}
	}
	at := first
	for _, t := range slices.Compact(taken) {
		if t.Less(first) || last.Less(t) {
			continue
		}
		if at.Less(t) {
			add(at, t.Prev())
		}
		at = t.Next()
	}
	add(at, last)

	mask, wildcard := masks(net)
	broadcast, total := any(nil), "a lot"
	if net.Addr().Is4() {
		broadcast = lastAddr(net)
	}
	if hostBits(net) < 128 {
		total = new(big.Int).Lsh(big.NewInt(1), uint(hostBits(net))).String()
	}
	return row{"subnet": of, "addresses": rows, "children": children, "free": free,
		"calc": row{"network": net.Addr(), "prefix": net.Bits(), "netmask": mask, "wildcard": wildcard, "broadcast": broadcast,
			"first": first, "last": last, "total": total, "usable": capacity(net).String()}}
}

// scanTargets are the addresses a scan pings: IPv4 only, as an IPv6 subnet has too many.
func scanTargets(s row) ([]netip.Addr, error) {
	net, ok := parseNet(str(s, "cidr"))
	switch {
	case !ok:
		return nil, badRequest("invalid CIDR")
	case !net.Addr().Is4():
		return nil, badRequest("only IPv4 subnets can be scanned")
	case net.Bits() < 22:
		return nil, badRequest("scan subnets of /22 or smaller")
	}
	var out []netip.Addr
	for ip, last := hosts(net); ip.IsValid() && !last.Less(ip); ip = ip.Next() {
		out = append(out, ip)
	}
	return out, nil
}

// nextFree is the first free address of a subnet, nil when there is none in its first 65536.
func nextFree(s row, addresses []row) any {
	net, ok := parseNet(str(s, "cidr"))
	if !ok {
		return nil
	}
	taken := map[netip.Addr]bool{}
	for _, r := range addresses {
		if ip, ok := parseIP(str(r, "address")); ok {
			taken[ip] = true
		}
	}
	if gw, ok := parseIP(str(s, "gateway")); ok {
		taken[gw] = true
	}
	ip, last := hosts(net)
	for range 65536 {
		if !ip.IsValid() || last.Less(ip) {
			break
		}
		if !taken[ip] {
			return ip
		}
		ip = ip.Next()
	}
	return nil
}
