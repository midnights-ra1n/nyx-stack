package main

import (
	"net/netip"
	"strings"
	"testing"
	"time"
)

func net4(name, cidr, gw string) row { return row{"id": name, "name": name, "cidr": cidr, "gateway": gw} }
func addr(ip, device string) row     { return row{"id": ip + device, "address": ip, "device": device} }

func messages(r row) string {
	var out []string
	for _, c := range r["conflicts"].([]conflict) {
		out = append(out, c.Message)
	}
	return strings.Join(out, "\n")
}

func TestReportFindsEveryConflict(t *testing.T) {
	dup, other := addr("10.0.0.5", "x"), addr("10.0.0.6", "y")
	dup["mac"], other["mac"] = "AA:BB", "aa:bb"
	got := messages(ipamReport([]row{net4("a", "10.0.0.0/24", "10.1.0.1"), net4("b", "10.0.0.0/24", ""), net4("bad", "nope", "")},
		[]row{dup, addr("10.0.0.5", "y"), other, addr("10.0.0.0", "z"), addr("172.16.0.1", "z"), addr("oops", "z")}))
	for _, want := range []string{"bad: invalid CIDR nope", "Subnets a and b are both 10.0.0.0/24", "gateway 10.1.0.1 is outside", "10.0.0.5 is assigned to x, y", "10.0.0.0 is the network or broadcast", "172.16.0.1 is outside every subnet", "Invalid address oops", "MAC aa:bb appears on 10.0.0.5, 10.0.0.6"} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in\n%s", want, got)
		}
	}
}

func TestOneMachineOrASharedAddressIsNoConflict(t *testing.T) {
	renamed, old := addr("10.0.0.5", "Forge"), addr("10.0.0.5", "gitea")
	renamed["hostname"] = "gitea"
	r1, r2 := addr("10.0.0.1", "r1"), addr("10.0.0.1", "r2")
	r1["shared"], r2["shared"] = true, true
	if got := messages(ipamReport(nil, []row{renamed, old, r1, r2})); got != "" {
		t.Error(got)
	}
	if got := messages(ipamReport(nil, []row{r1, r2, addr("10.0.0.1", "pc")})); got != "10.0.0.1 is assigned to pc, r1, r2" {
		t.Error(got)
	}
}

func TestSubnetsFormATree(t *testing.T) {
	twin := net4("twin", "10.0.0.0/16", "")
	twin["vrf"] = "lab"
	r := ipamReport([]row{net4("child", "10.0.1.0/24", ""), net4("site", "10.0.0.0/16", ""), net4("rack", "10.0.1.0/26", ""), twin}, []row{addr("10.0.1.255", "x")})
	if got := messages(r); got != "10.0.1.255 is the network or broadcast address of child" {
		t.Error(got)
	}
	want := []struct {
		name   string
		depth  int
		parent any
	}{{"site", 0, nil}, {"child", 1, "site"}, {"rack", 2, "child"}, {"twin", 0, nil}}
	for i, s := range r["subnets"].([]row) {
		if s["name"] != want[i].name || s["depth"] != want[i].depth || s["parent"] != want[i].parent {
			t.Error(s, want[i])
		}
	}
}

func TestSubnetSizes(t *testing.T) {
	for cidr, want := range map[string]string{"10.0.0.0/24": "254", "10.0.0.0/31": "2", "10.0.0.1/32": "1", "2001:db8::/32": "79228162514264337593543950336", "::/0": "340282366920938463463374607431768211455"} {
		n, _ := parseNet(cidr)
		if got := capacity(n).String(); got != want {
			t.Error(cidr, got)
		}
		if subnetDetail(row{"cidr": cidr}, nil, nil) == nil {
			t.Error(cidr, "no detail")
		}
	}
	lan := net4("lan", "192.168.1.0/28", "192.168.1.1")
	d := subnetDetail(lan, []row{lan, net4("dhcp", "192.168.1.8/29", "")}, []row{addr("192.168.1.5", "a"), addr("10.0.0.1", "b")})
	free := d["free"].([]row)
	if len(free) != 2 || free[0]["start"].(netip.Addr).String() != "192.168.1.2" || free[0]["size"] != "3" || free[1]["end"].(netip.Addr).String() != "192.168.1.14" || len(d["children"].([]row)) != 1 {
		t.Error(d)
	}
	if c := d["calc"].(row); c["netmask"].(netip.Addr).String() != "255.255.255.240" || c["wildcard"].(netip.Addr).String() != "0.0.0.15" {
		t.Error(c)
	}
}

func TestScanAndNextFree(t *testing.T) {
	if l, err := scanTargets(net4("", "192.168.1.0/24", "")); err != nil || len(l) != 254 {
		t.Error(len(l), err)
	}
	for _, cidr := range []string{"10.0.0.0/16", "2001:db8::/120", "nope"} {
		if _, err := scanTargets(net4("", cidr, "")); err == nil {
			t.Error("scanned", cidr)
		}
	}
	small := net4("", "192.168.1.0/30", "192.168.1.1")
	if ip := nextFree(small, nil); ip != netip.MustParseAddr("192.168.1.2") {
		t.Error(ip)
	}
	if ip := nextFree(small, []row{addr("192.168.1.2", "a")}); ip != nil {
		t.Error("a full subnet gave", ip)
	}
}

func TestPingAll(t *testing.T) {
	home := netip.MustParseAddr("127.0.0.1")
	alive, err := pingAll([]netip.Addr{home, netip.MustParseAddr("192.0.2.1")}, 300*time.Millisecond)
	if err != nil {
		t.Skip("no ICMP here: ", err)
	}
	if len(alive) != 1 || alive[0] != home {
		t.Error(alive)
	}
}

func TestSimulator(t *testing.T) {
	subs := []row{net4("servers", "10.0.10.0/24", "10.0.10.1"), net4("lab", "10.0.20.0/24", "10.0.20.1")}
	addrs := []row{addr("10.0.10.1", "fw"), addr("10.0.20.1", "fw"), addr("10.0.10.20", "nextcloud"), addr("10.0.20.30", "k3s")}
	path := func(r any) string {
		var out []string
		for _, h := range r.(trace).Hops {
			out = append(out, h.Device)
		}
		return strings.Join(out, " ")
	}
	n := newNetwork(subs, addrs, nil)
	if p := n.ping("nextcloud", "K3S"); p["status"] != "reached" || path(p["request"]) != "nextcloud fw k3s" || path(p["reply"]) != "k3s fw nextcloud" {
		t.Error(p)
	}
	for to, want := range map[string]string{"10.0.10.99": "Nothing answers at", "10.0.10.255": "network or broadcast", "8.8.8.8": "leaves the recorded network", "nobody": "Unknown device"} {
		if p := n.ping("nextcloud", to); !strings.Contains(str(p, "summary"), want) {
			t.Error(to, p)
		}
	}
	p := newNetwork(subs, append(addrs, addr("10.0.20.30", "printer")), nil).ping("nextcloud", "10.0.20.30")
	if p["status"] != "conflict" {
		t.Error(p)
	}
	// Routes win over the gateway: the longest prefix, then the lowest metric. And may loop.
	to := func(device, dest, hop string, metric float64) row {
		return row{"device": device, "destination": dest, "next_hop": hop, "metric": metric}
	}
	lab := newNetwork(nil, []row{addr("10.0.0.1", "a"), addr("10.0.0.2", "b"), addr("10.0.0.3", "c"), addr("8.8.8.8", "dns")},
		[]row{to("a", "0.0.0.0/0", "10.0.0.2", 1), to("a", "8.8.8.0/24", "10.0.0.2", 5), to("a", "8.8.8.0/24", "10.0.0.3", 1), to("c", "8.8.8.8/32", "8.8.8.8", 1), to("b", "0.0.0.0/0", "10.0.0.1", 1)})
	if got := path(lab.trace(lab.find("a"), netip.MustParseAddr("8.8.8.8"))); got != "a c dns" {
		t.Error(got)
	}
	if got := lab.trace(lab.find("a"), netip.MustParseAddr("9.9.9.9")); got.Status != "loop" {
		t.Error(got)
	}
}

func TestMapTextCannotBreakOut(t *testing.T) {
	nodes := []row{{"id": "a", "name": `r<1> "core"`, "ip": "10.0.0.1"}, {"id": "b", "name": "sw", "x": 20.0, "y": 10.0}}
	links := []row{{"id": "l", "source": "a", "target": "b", "label": "1 & 2"}, {"id": "m", "source": "a", "target": "gone"}}
	for format, want := range map[string]string{"svg": "r&lt;1&gt; &quot;core&quot;", "drawio": "r&lt;1&gt; &quot;core&quot;", "dot": `r<1> \"core\"`, "mermaid": "r<1> #quot;core#quot;", "json": `r<1> \"core\"`} {
		text, _, _ := exportMap(format, nodes, links, nil)
		if !strings.Contains(text, want) {
			t.Error(format, text)
		}
		if format == "svg" && strings.Count(text, "<path") != 1 {
			t.Error("a link to a deleted node is drawn")
		}
	}
	if _, _, ext := exportMap("pdf", nodes, links, nil); ext != "" {
		t.Error(ext)
	}
	if at := placed(nodes); at[1].y != 10+cardRow {
		t.Error("cards overlap", at)
	}
}

func TestAnOlderMonitorIsToldFromAnError(t *testing.T) {
	if !lacksRoute(200, []byte("\n<!doctype html>")) || !lacksRoute(404, nil) || lacksRoute(200, []byte("[]")) || lacksRoute(502, []byte("<html>")) {
		t.Fail()
	}
}
