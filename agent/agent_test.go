package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/godbus/dbus/v5"
	"github.com/gorilla/websocket"
)

func eq(t *testing.T, got, want any, about ...any) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Errorf("%v\n got: %#v\nwant: %#v", about, got, want)
	}
}

func js(v any) string { b, _ := json.Marshal(v); return string(b) }

// --- protocol ---

// full is a report with every field set. Its JSON is read by the monitor's side too, see
// `the_report_of_the_go_agent_reads_back` in crates/nyx-proto: run with UPDATE=1 to write it again.
func full() *Report {
	return &Report{
		AgentVersion: "1", Hostname: "h", OS: "Linux (Debian GNU/Linux 13)", Kernel: "6", Arch: "x86_64", IP: "10.0.0.2", Kind: kindProxmox, CtAutoinstall: true, DNS: []string{"1.1.1.1"},
		UptimeS: 1, CPUPct: 12.5, MemUsed: 1, MemTotal: 2, SwapUsed: 1, SwapTotal: 2, NetRxBps: 1, NetTxBps: 2, Disks: []Disk{{"/", 1, 2, "ext4", "/dev/sda1", 3, 4}}, TempC: ptr(float32(48)),
		Containers: []Container{{"web", "nginx", "running", "Up", "0123456789ab", 1.5, 1, 2, "sha256:a"}},
		Smart:      []SmartDisk{{"/dev/sda", "m", Warn, ptr(uint8(15)), ptr(int32(30)), ptr(uint64(1)), "r", "SSD", "s", ptr(uint64(2)), 3, ptr(uint64(4)), ptr(uint64(5))}},
		Updates:    []PackageUpdate{{"openssl", "3", true, []string{"CVE-2024-5535"}, "high"}, {Name: "curl", Version: "8"}},
		Guests:     []Guest{{Vmid: 101, Name: "ct", Kind: "lxc", Status: "running", Node: "pve", IP: "10.0.0.3", CPUPct: 2, RxBps: 1, TxBps: 2}},
		Logs:       []string{"1 <3> a: b"}, Results: []CommandResult{{"c1", true, "done"}}, Progress: &Progress{12, "step"}, RebootRequired: true, RebootFor: []string{"kernel"},
		VPN: []VpnLink{{"wg0", "WireGuard", "10.8.0.2", true, 1, 2}}, Firewall: &Firewall{Backend: "ufw", Active: true, DefaultIn: "drop", Rules: []FwRule{{Action: "allow", Port: "22"}}, Listening: []Listener{{"tcp", 22, "*", "sshd", false}}},
		Repos: []RepoFile{{"/etc/apt/sources.list", "deb"}}, Services: []Service{{Name: "ssh", Active: "active", Sub: "running", Since: 5, Pid: 1, Mem: 2, CPUPct: 0.5, Restarts: 1, Kind: "notify"}},
		Pools: []Pool{{Name: "tank", Kind: "zfs", State: "DEGRADED", Health: Crit, FragPct: ptr(uint8(7))}}, Ups: []Ups{{Name: "u", Status: "OL", ChargePct: ptr(float32(97)), RuntimeS: ptr(uint64(60))}}, Gpus: []Gpu{{Name: "g", PowerW: ptr(float32(30))}},
		Load: [3]float32{1, 0.5, 0.25}, CPUs: 4, IowaitPct: 1.5, StealPct: 2.5, BatteryPct: ptr(float32(80)), CPUModel: "N100", Sensors: []Sensor{{"nvme Composite", 41.5}}, TCP: [2]uint64{12, 3}, Nics: []Nic{{"eth0", 1, 2}}, DiskIO: []DiskIO{{"sda", 1, 2, 3}},
		Zfs: &Zfs{1, 2, 3, 4, []Dataset{{"tank", "filesystem", 1, 2, 3, 1.5, 0, "/mnt/tank"}}}, TrueNas: &TrueNas{"25.04", []NasAlert{{"WARNING", "k", "t"}}, []NasTask{{"replication", "r", true, "ERROR", 5, "e"}}},
		Fans: []Fan{{"nct6775 CPU", 900}}, Sudo: &SudoInfo{"04ab", []string{"update_system"}},
	}
}

func TestReportContract(t *testing.T) {
	for file, r := range map[string]*Report{"report.json": full(), "report-empty.json": {Firewall: &Firewall{}, Zfs: &Zfs{}, TrueNas: &TrueNas{}, Containers: []Container{}}} {
		got, err := r.encode()
		if err != nil {
			t.Fatal(err)
		}
		path := filepath.Join("testdata", file)
		if os.Getenv("UPDATE") != "" {
			os.WriteFile(path, got, 0o644)
		}
		want, _ := os.ReadFile(path)
		eq(t, string(got), string(want), file)
	}
}

func TestSignaturesMatchTheMonitor(t *testing.T) {
	// The same vector as in crates/nyx-proto.
	s := sign("key", 1700000000, []byte(`{"a":1}`))
	if !verify("key", 1700000000, []byte(`{"a":1}`), s) || verify("key", 1700000001, []byte(`{"a":1}`), s) || verify("kez", 1700000000, []byte(`{"a":1}`), s) {
		t.Error(s)
	}
	eq(t, s, "7dc68f1fe9aa8c63d99279b53d79e882f2f55678c9409f6ab90045362e15848d")
}

func TestSealing(t *testing.T) {
	k := relayCipher(strings.Repeat("ab", 32))
	head := reqHead{"POST", "/x", [][2]string{{"a", "b"}}, 5}
	box := seal(k, nil, pack(head, []byte("body")))
	text, ok := unseal(k, nil, box)
	var got reqHead
	body, ok2 := unpack(text, &got)
	if !ok || !ok2 || string(body) != "body" || !reflect.DeepEqual(got, head) {
		t.Error(ok, ok2, got)
	}
	if _, ok := unseal(k, []byte("other"), box); ok {
		t.Error("opened with the wrong context")
	}
	for _, bad := range [][]byte{nil, {0, 0, 0}, {255, 255, 255, 255, 1}} {
		if _, ok := unpack(bad, &got); ok {
			t.Error("unpacked", bad)
		}
	}
	eq(t, relayCipher("abcd"), nil)
}

func TestCommandsFromTheMonitor(t *testing.T) {
	var r Reply
	text := `{"interval_s":15,"commands":[{"id":"1","action":{"type":"set_kind","kind":"proxmox","ct_autoinstall":true}},{"id":"2","action":{"type":"from_the_future","files":3}},
		{"id":"3","action":{"type":"set_kind","kind":"mainframe"}},{"id":"4","action":{"type":"firewall","op":"add","rule":{"action":"allow","port":"22","proto":"tcp"}}},{"id":"5","action":{"type":"check_updates"}}]}`
	if err := json.Unmarshal([]byte(text), &r); err != nil {
		t.Fatal(err)
	}
	var types []string
	for _, c := range r.Commands {
		types = append(types, c.Action.Type)
	}
	eq(t, types, []string{"set_kind", "unsupported", "unsupported", "firewall", "check_updates"})
	eq(t, r.Commands[3].Action.Rule, FwRule{Action: "allow", Port: "22", Proto: "tcp"})
}

func TestWhatACommandMayHold(t *testing.T) {
	for path, ok := range map[string]bool{"/etc/apt/sources.list": true, "/etc/apt/sources.list.d/pve.sources": true, "/etc/apt/mirrors/debian.list": true, "/etc/yum.repos.d/epel.repo": true,
		"/etc/apt/sources.list.d/../../passwd.list": false, "/etc/shadow": false, "/etc/apt/sources.list.d/.hidden.list": false, "/etc/apt/sources.list.d/a.conf": false, "/etc/apt/sources.list\n": false} {
		eq(t, (RepoFile{Path: path}).check() == nil, ok, path)
	}
	add := func(r FwRule) bool { return FirewallChange{"add", r}.check() == nil }
	for _, r := range []FwRule{{Action: "allow", Port: "22"}, {Action: "deny", Source: "10.0.0.0/8"}, {Action: "reject", Port: "8000:8100", Proto: "tcp", Comment: "my app"}, {Action: "allow", Port: "80", Chain: dockerChain}, {Action: "deny", Source: "fd00::1"}} {
		eq(t, add(r), true, r)
	}
	for _, r := range []FwRule{{Action: "allow"}, {Action: "log", Port: "22"}, {Action: "allow", Port: "0"}, {Action: "allow", Port: "022"}, {Action: "allow", Port: "70000"}, {Action: "allow", Port: "9:8", Proto: "tcp"}, {Action: "allow", Port: "8:9"}, {Action: "allow", Port: "22 -j DROP"},
		{Action: "allow", Source: "evil.example"}, {Action: "allow", Source: "10.0.0.0/33"}, {Action: "allow", Port: "22", Comment: "a;b"}, {Action: "allow", Port: "22", Comment: "a\n"}, {Action: "allow", Port: "22", Chain: "INPUT"}, {Action: "allow", Port: "22", Raw: "x"}} {
		eq(t, add(r), false, r)
	}
	eq(t, unitName.MatchString(`dev-disk-by\x2duuid`) && unitName.MatchString("getty@tty1"), true)
	for _, bad := range []string{"-H", "a b", "", "a/b", "a;b"} {
		eq(t, unitName.MatchString(bad) || containerName.MatchString(bad) || word.MatchString(bad) && bad != "-H", false, bad)
	}
	eq(t, ociImage.MatchString("ghcr.io/x/y:1.2@sha256:ab") && !ociImage.MatchString("--x") && !ociImage.MatchString("a b"), true)
}

func TestTailKeepsTheEndOnCharacterBoundaries(t *testing.T) {
	eq(t, len([]rune(tail(strings.Repeat("é", 4005)))), 4000)
}

// --- configuration ---

func TestConfig(t *testing.T) {
	none := func(string) string { return "" }
	path := filepath.Join(t.TempDir(), "nyx", "agent.conf")
	c, err := parseConfig(path, "NYX_URL=https://m/\nNYX_TOKEN=a=b\nNYX_KEY=k\nNYX_KIND=proxmox\nNYX_CT_AUTOINSTALL=1\nNYX_DNS=1.1.1.1, 2606:4700::1111\n", none)
	if err != nil {
		t.Fatal(err)
	}
	eq(t, []any{c.url, c.token, c.kind, c.ctAutoinstall, len(c.dns)}, []any{"https://m", "a=b", "proxmox", true, 2})
	if err := c.save(); err != nil {
		t.Fatal(err)
	}
	fi, _ := os.Stat(path)
	eq(t, fi.Mode().Perm(), os.FileMode(0o600), "it holds the agent key")
	b, _ := os.ReadFile(path)
	again, err := parseConfig(path, string(b), none)
	eq(t, again, c, err)
	fromEnv, _ := parseConfig(path, string(b), func(k string) string { return map[string]string{"NYX_KIND": "vm"}[k] })
	eq(t, fromEnv.kind, "vm", "the environment wins")
	base := "NYX_URL=u\nNYX_TOKEN=t\nNYX_KEY=k\n"
	for _, bad := range []string{"", base + "NYX_KIND=toaster\n", base + "NYX_DNS=dns.example\n", base + "NYX_RELAY_KEY=abc\n", base + "NYX_METRICS_LISTEN=0.0.0.0:9100\n", base + "NYX_METRICS_LISTEN=nope\n"} {
		if _, err := parseConfig(path, bad, none); err == nil {
			t.Error("accepted", bad)
		}
	}
	if _, err := parseConfig(path, base+"NYX_METRICS_LISTEN=127.0.0.1:9100\n", none); err != nil {
		t.Error("loopback needs no token", err)
	}
}

// --- transport ---

// monitor answers like `crates/nyx-srv/src/relay.rs`, over the socket when `ws` and over HTTPS.
type monitor struct {
	*httptest.Server
	ws     atomic.Bool
	drop   atomic.Bool
	mu     sync.Mutex
	paths  []string
	opened atomic.Int32
}

func newMonitor(t *testing.T, relayKey string) *monitor {
	m := &monitor{}
	serve := func(kind byte, payload []byte) []byte {
		key := relayCipher(relayKey)
		text := payload
		if kind == sealed {
			text, _ = unseal(key, nil, payload)
		}
		var h reqHead
		body, _ := unpack(text, &h)
		m.mu.Lock()
		m.paths = append(m.paths, h.P)
		m.mu.Unlock()
		status := 200
		sig, ts := "", uint64(0)
		for _, kv := range h.H {
			if kv[0] == "x-nyx-sig" {
				sig = kv[1]
			} else if kv[0] == "x-nyx-ts" {
				ts = number(kv[1])
			}
		}
		if !verify("k", ts, body, sig) {
			status = 401
		}
		out := pack(resHead{S: status, H: [][2]string{}}, []byte(`{"interval_s":15,"resync":true,"commands":[],"live":true}`))
		if kind == sealed {
			return seal(key, payload[:nonceLen], out)
		}
		return out
	}
	mux := http.NewServeMux()
	up := func(w http.ResponseWriter, r *http.Request) {
		if !m.ws.Load() {
			http.Error(w, "no", 404)
			return
		}
		c, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
		if err != nil {
			return
		}
		m.opened.Add(1)
		defer c.Close()
		for {
			_, f, err := c.ReadMessage()
			if err != nil || m.drop.Swap(false) {
				return
			}
			c.WriteMessage(websocket.BinaryMessage, slices.Concat(f[:5], serve(f[4], f[5:])))
		}
	}
	mux.HandleFunc("GET /agent/v1/ws", up)
	mux.HandleFunc("GET /_relay/ws", up)
	mux.HandleFunc("POST /agent/v1/{name}", func(w http.ResponseWriter, r *http.Request) {
		b := make([]byte, r.ContentLength)
		r.Body.Read(b)
		if !verify("k", number(r.Header.Get("x-nyx-ts")), b, r.Header.Get("x-nyx-sig")) {
			http.Error(w, "bad signature", 401)
			return
		}
		m.mu.Lock()
		m.paths = append(m.paths, "https "+r.URL.Path)
		m.mu.Unlock()
		w.Write([]byte(`{"interval_s":15,"resync":true}`))
	})
	m.Server = httptest.NewServer(mux)
	t.Cleanup(m.Close)
	return m
}

func TestReportsGoOverOneSocket(t *testing.T) {
	for _, relay := range []string{"", strings.Repeat("ab", 32)} {
		m := newMonitor(t, relay)
		m.ws.Store(true)
		cfg := &Config{url: m.URL, token: "t", key: "k", relayKey: relay}
		l := newLink(nil)
		for range 2 {
			if r, err := l.report(cfg, full()); err != nil || !r.Resync {
				t.Fatal(err, r)
			}
		}
		m.drop.Store(true) // the other end goes away: one more try, on a new socket
		if live, err := l.logs(cfg, nil); err != nil || !live {
			t.Fatal(err)
		}
		eq(t, m.paths, []string{"/agent/v1/report", "/agent/v1/report", "/agent/v1/logs"})
		eq(t, m.opened.Load(), int32(2))
		if _, err := l.report(&Config{url: m.URL, token: "t", key: "wrong", relayKey: relay}, full()); err == nil || !strings.Contains(err.Error(), "401") {
			t.Error("a refusal is an error", err)
		}
	}
}

func TestHTTPSWhereTheSocketIsRefused(t *testing.T) {
	m := newMonitor(t, "")
	l := newLink(nil)
	cfg := &Config{url: m.URL, token: "t", key: "k"}
	if _, err := l.report(cfg, full()); err != nil {
		t.Fatal(err)
	}
	eq(t, m.paths, []string{"https /agent/v1/report"})
	eq(t, l.httpsOnly(), true)
	m.Close()
	l = newLink(nil)
	if _, err := l.report(cfg, full()); err == nil {
		t.Error("nobody there")
	}
	eq(t, l.httpsOnly(), false, "out of reach is not refused")
	if !l.nextTry.After(time.Now()) || l.backoff != 2*firstBackoff {
		t.Error("no growing pause", l.backoff)
	}
}

func TestWaitEndsOnTimeOrWhenWoken(t *testing.T) {
	l := newLink(nil)
	l.httpsUntil = time.Now().Add(time.Hour)
	start := time.Now()
	l.wait(&Config{}, start.Add(30*time.Millisecond), nil)
	wake := make(chan struct{}, 1)
	wake <- struct{}{}
	l.wait(&Config{}, start.Add(time.Hour), wake)
	if d := time.Since(start); d < 30*time.Millisecond || d > 5*time.Second {
		t.Error(d)
	}
}

func TestAnAnswerInClearIsNotTakenFromTheRelay(t *testing.T) {
	k := relayCipher(strings.Repeat("ab", 32))
	req := seal(k, nil, []byte("x"))
	if _, _, err := answer(k, req, plain, pack(resHead{S: 200}, []byte("forged"))); err == nil {
		t.Error("forged answer accepted")
	}
	if _, _, err := answer(k, req, sealed, seal(k, []byte("another nonce"), pack(resHead{S: 200}, nil))); err == nil {
		t.Error("swapped answer accepted")
	}
	if _, _, err := answer(nil, nil, sealed, req); err == nil {
		t.Error("sealed without a key")
	}
}

// --- collector ---

func TestProcFiles(t *testing.T) {
	used, total := dfSpace(100, 30, 25, 4096)
	eq(t, [2]uint64{used, total}, [2]uint64{70 * 4096, 95 * 4096}, "like df")
	eq(t, arcShrinkable("name type data\nc_min 4 1000\nsize 4 5000\nc 4 8000\n"), uint64(4000))
	eq(t, arcShrinkable("size 4 500\nc_min 4 1000\n"), uint64(0))
	// user nice system idle iowait irq softirq steal guest guest_nice
	c, _ := parseCPU("cpu  100 5 50 1000 20 3 2 400 30 0\ncpu0 1\n")
	eq(t, c, cpuTimes{160, 1020, 20, 400}, "steal is not use")
	iowait, steal := cpuTimes{210, 1060, 30, 410}.lost(c)
	eq(t, []float32{iowait, steal}, []float32{10, 10})
	dir := t.TempDir()
	for name, files := range map[string][3]string{"BAT0": {"Battery", "", "40"}, "BAT1": {"Battery", "System", "60"}, "hid-mouse": {"Battery", "Device", "5"}, "AC": {"Mains", "", ""}} {
		os.Mkdir(filepath.Join(dir, name), 0o755)
		for i, f := range []string{"type", "scope", "capacity"} {
			os.WriteFile(filepath.Join(dir, name, f), []byte(files[i]+"\n"), 0o644)
		}
	}
	eq(t, *battery(dir), float32(50), "the mouse does not count")
	eq(t, battery(t.TempDir()), (*float32)(nil))
	sys := t.TempDir()
	for f, v := range map[string]string{"hwmon0/name": "coretemp", "hwmon0/temp1_input": "52000", "hwmon0/temp1_label": "Package id 0", "hwmon0/temp2_input": "61000", "hwmon0/temp2_label": "Core 0",
		"hwmon1/name": "nvme", "hwmon1/temp1_input": "40850", "hwmon2/name": "nvme", "hwmon2/temp1_input": "39000", "hwmon3/name": "broken", "hwmon3/temp1_input": "250000"} {
		p := filepath.Join(sys, "class/hwmon", f)
		os.MkdirAll(filepath.Dir(p), 0o755)
		os.WriteFile(p, []byte(v+"\n"), 0o644)
	}
	top, all := temperatures(sys)
	eq(t, *top, float32(61), "a core counts for the hottest")
	eq(t, all, []Sensor{{"coretemp Package id 0", 52}, {"nvme", 40.85}, {"nvme #2", 39}})
	eq(t, cpuModel("processor : 0\nmodel name\t: Intel(R)  N100\n", ""), "Intel(R) N100")
	eq(t, cpuModel("processor : 0\n", "Raspberry Pi 5\x00"), "Raspberry Pi 5")
	eq(t, tcpCounts("sockets: used 300\nTCP: inuse 12 orphan 0 tw 3 alloc 20 mem 2\nUDP: inuse 9\n", "TCP6: inuse 5\nUDP6: inuse 3\n"), [2]uint64{17, 3})
	eq(t, cpuTimes{busy: 260, idle: 1320}.since(c), float32(25))
	eq(t, meminfo("MemTotal:  100 kB\nMemFree: 10 kB\nMemAvailable:   60 kB\nSwapTotal: 8 kB\nSwapFree: 6 kB\n"), memory{40 * 1024, 100 * 1024, 2048, 8192})
	two, ok := quotaCores("200000 100000")
	_, none := quotaCores("max 100000")
	eq(t, []any{two, ok, none}, []any{2.0, true, false})
	eq(t, osName("PRETTY_NAME=\"x\"\nNAME=\"Debian GNU/Linux\"\nVERSION_ID=\"13\"\n"), "Linux (Debian GNU/Linux 13)")
	eq(t, osName("NAME=Arch\n"), "Linux (Arch)")
	eq(t, netDev("Inter-| Receive\n face |bytes\n  eth0: 100 1 0 0 0 0 0 0 200 2 0 0 0 0 0 0\n"), map[string]traffic{"eth0": {100, 200}})
	m := mounts("/dev/sda1 / ext4 rw 0 0\n/dev/sda1 /bind ext4 rw 0 0\ntmpfs /tmp tmpfs rw 0 0\nnas:/x /mnt nfs4 rw 0 0\n/dev/sdb /srv/my\\040data btrfs rw 0 0\n/dev/sdc /run/media/u ext4 rw 0 0\n/dev/sdd /run/x ext4 rw 0 0\n")
	eq(t, m, []mount{{"/dev/sda1", "/", "ext4"}, {"/dev/sdb", "/srv/my data", "btrfs"}, {"/dev/sdc", "/run/media/u", "ext4"}})
}

func TestDiskRatesComeFromWholeDisks(t *testing.T) {
	for d, whole := range map[string]bool{"sda": true, "sda1": false, "nvme0n1": true, "nvme0n1p2": false, "dm-0": false, "loop3": false, "zd16": false, "mmcblk0": true, "mmcblk0p1": false, "vdb": true} {
		eq(t, wholeDisk.MatchString(d), whole, d)
	}
	before := diskstats("   8       0 sda 10 0 100 0 20 0 200 0 0 1000 0\n   8       1 sda1 1 0 1 0 1 0 1 0 0 1 0\n")
	now := diskstats("   8       0 sda 10 0 300 0 20 0 1200 0 0 1500 0\n")
	eq(t, diskRates(before, now, 10), []DiskIO{{"sda", 20 * 512, 100 * 512, 5}})
}

func TestInterfaces(t *testing.T) {
	for n, virtual := range map[string]bool{"eth0": false, "enp3s0": false, "vmbr0": false, "veth12ab": true, "docker0": true, "lo": true} {
		eq(t, virtualNic.MatchString(n), virtual, n)
	}
	for n, kind := range map[string]string{"tailscale0": "Tailscale", "wt0": "NetBird", "wg0": "WireGuard", "wg-home": "WireGuard", "tun1": "OpenVPN", "ztabcd12": "ZeroTier", "ipsec0": "IPsec", "xfrm1": "IPsec",
		"eth0": "", "wlan0": "", "wlp2s0": "", "vmbr0": "", "tunl0": "", "wtf0": ""} {
		eq(t, vpnKind(n, nil), kind, n)
	}
	eq(t, vpnKind("renamed", []netip.Addr{netip.MustParseAddr("100.100.1.2")}), "Mesh VPN")
}

func TestTheMachineDecidesItsKindUnlessItCannotTell(t *testing.T) {
	for virt, kind := range map[string]string{"lxc": kindLXC, "kvm": kindVM, "vmware": kindVM, "none": kindPhysical, "docker": "", "": ""} {
		eq(t, kindOfVirt(virt), kind, virt)
	}
	for _, c := range [][3]string{{kindVM, kindLXC, kindLXC}, {kindPhysical, kindVM, kindVM}, {kindPhysical, "", kindPhysical}, {kindVPS, kindVM, kindVPS}, {kindProxmox, kindVM, kindProxmox}, {kindVM, kindProxmox, kindProxmox}} {
		eq(t, effectiveKind(c[0], c[1]), c[2], c)
	}
}

func TestOnlyWhatChangedIsSent(t *testing.T) {
	var last []Ups
	eq(t, changed(&last, []Ups{}) != nil, true, "none is news the first time")
	eq(t, changed(&last, []Ups{}) == nil, true)
	eq(t, changed(&last, nil) == nil, true)
	eq(t, len(changed(&last, []Ups{{Name: "a", ChargePct: ptr(float32(1))}})), 1)
	eq(t, changed(&last, []Ups{{Name: "a", ChargePct: ptr(float32(1))}}) == nil, true, "compared by value")
}

func TestAFailedReportKeepsItsLogsAndResults(t *testing.T) {
	c := newCollector(newRoot(""))
	c.logs, c.results = []string{"new"}, []CommandResult{{ID: "2"}}
	c.slow.due()
	c.restore(&Report{Logs: slices.Repeat([]string{"old"}, maxLogBacklog), Results: []CommandResult{{ID: "1"}}, Ups: []Ups{}})
	eq(t, []any{len(c.logs), c.logs[maxLogBacklog-1], c.results[0].ID, c.slow.due()}, []any{maxLogBacklog, "new", "1", true})
}

func TestJournalEntriesBecomeOneShortLine(t *testing.T) {
	eq(t, logLine(`{"__REALTIME_TIMESTAMP":"1793000000123456","PRIORITY":"3","SYSLOG_IDENTIFIER":"sshd","MESSAGE":"bad  key\n  from 10.0.0.2"}`), "1793000000 <3> sshd: bad key from 10.0.0.2")
	eq(t, logLine(`{"__REALTIME_TIMESTAMP":"1793000000000000","_SYSTEMD_UNIT":"nginx.service","MESSAGE":[104,105,255]}`), "1793000000 <4> nginx: hi\ufffd")
	eq(t, len([]rune(logLine(`{"__REALTIME_TIMESTAMP":"1000000","MESSAGE":"`+strings.Repeat("x", 900)+`"}`))), maxLogLine)
	eq(t, logLine("")+logLine(`{"__REALTIME_TIMESTAMP":"1000000","MESSAGE":null}`), "")
}

// --- services ---

type fakeBus struct {
	list  []unit
	props map[string]any
	calls int
}

func (b *fakeBus) units() ([]unit, error) { return slices.Clone(b.list), nil }
func (b *fakeBus) get(path dbus.ObjectPath, iface, property string) any {
	b.calls++
	return b.props[string(path)+" "+property]
}

func TestServicesAskSystemdOnlyForWhatChanged(t *testing.T) {
	root := t.TempDir()
	cgroup := func(cpu string) {
		os.MkdirAll(root+"/system.slice/a.service", 0o755)
		os.WriteFile(root+"/system.slice/a.service/cpu.stat", []byte("usage_usec "+cpu+"\n"), 0o644)
		os.WriteFile(root+"/system.slice/a.service/memory.current", []byte("4096\n"), 0o644)
	}
	os.WriteFile(root+"/cgroup.controllers", nil, 0o644)
	cgroup("1000000")
	b := &fakeBus{list: []unit{{Name: "b.service", Load: "loaded", Active: "inactive", Sub: "dead", Path: "/b"}, {Name: "a.service", Load: "loaded", Active: "active", Sub: "running", Path: "/a"}, {Name: "x.timer", Load: "loaded"}, {Name: "gone.service", Load: "not-found"}},
		props: map[string]any{"/a ControlGroup": "/system.slice/a.service", "/a MainPID": uint32(7), "/a ActiveEnterTimestampMonotonic": uint64(5_000_000), "/a UnitFileState": "enabled", "/a NRestarts": uint32(2)}}
	s := newServices()
	s.scan = 2 // away from the scan that reads the details of these two again
	l := s.update(b, 1000, root)
	eq(t, len(l), 2)
	eq(t, l[0], Service{Name: "a", Active: "active", Sub: "running", Enabled: "enabled", Since: 1005, Pid: 7, Mem: 4096, Restarts: 2})
	b.calls = 0
	s.seen["a.service"].at = time.Now().Add(-10 * time.Second)
	cgroup("3000000")
	l2 := s.update(b, 1000, root)
	eq(t, b.calls, 0, "nothing changed: systemd is not asked again")
	if l2[0].CPUPct < 19 || l2[0].CPUPct > 21 {
		t.Error("2 s of CPU in 10 s is 20 %, got", l2[0].CPUPct)
	}
	eq(t, sameStates(l, l2), true)
	b.list[1].Active, b.list[1].Sub = "failed", "failed"
	os.RemoveAll(root + "/system.slice")
	l3 := s.update(b, 1000, root)
	eq(t, []any{b.calls > 0, l3[0].Active, l3[0].Mem, sameStates(l2, l3)}, []any{true, "failed", uint64(0), false})
}

func TestARestartedServiceIsReadAgain(t *testing.T) {
	root := t.TempDir()
	os.WriteFile(root+"/cgroup.controllers", nil, 0o644)
	os.Mkdir(root+"/a", 0o755)
	b := &fakeBus{list: []unit{{Name: "a.service", Load: "loaded", Active: "active", Sub: "running", Path: "/a"}}, props: map[string]any{"/a ControlGroup": "/a", "/a MainPID": uint32(7)}}
	s := newServices()
	s.scan = 2
	s.update(b, 0, root)
	os.Rename(root+"/a", root+"/old") // the inode of the old one stays taken
	os.Mkdir(root+"/a", 0o755)
	b.props["/a MainPID"] = uint32(8)
	eq(t, s.update(b, 0, root)[0].Pid, uint32(8))
}

// --- docker ---

func TestContainers(t *testing.T) {
	var l []dockerContainer
	decode(`[{"Id":"0123456789abcdef","Names":["/web"],"Image":"nginx","ImageID":"sha256:1","State":"running","Status":"Up 2 hours","Ports":[{"IP":"0.0.0.0","PrivatePort":80,"PublicPort":8080,"Type":"tcp"}]},{"Id":"short","Names":null}]`, &l)
	eq(t, []any{l[0].name(), l[0].short(), l[0].ImageID, l[0].Ports[0].PublicPort, l[1].name(), l[1].short()}, []any{"web", "0123456789ab", "sha256:1", uint16(8080), "", "short"})
	d := []string{"nginx@sha256:a", "ghcr.io/x/nginx@sha256:b"}
	eq(t, []string{digestOf("nginx:1.27", d), digestOf("ghcr.io/x/nginx", d), digestOf("localhost:5000/nginx", d)}, []string{"sha256:a", "sha256:b", ""})
	var s dockerStats
	decode(`{"cpu_stats":{"cpu_usage":{"total_usage":500}},"memory_stats":{"usage":1000,"limit":8000,"stats":{"inactive_file":300}}}`, &s)
	eq(t, []uint64{s.CPU.Usage.Total, s.Memory.Usage, s.Memory.Limit, s.Memory.Stats.Inactive}, []uint64{500, 1000, 8000, 300})
	eq(t, unframe([]byte("\x01\x00\x00\x00\x00\x00\x00\x03a\nb\x02\x00\x00\x00\x00\x00\x00\x02c\n")), "a\nbc\n")
	eq(t, unframe([]byte("plain tty output")), "plain tty output")
	eq(t, unframe([]byte("\x01\x00\x00\x00\xff\xff\xff\xffcut")), "cut")
}

// --- metrics ---

func TestMetricsOnlyForTheTokenHolder(t *testing.T) {
	var latest atomic.Pointer[string]
	latest.Store(ptr("nyx_host_up 1\n"))
	get := func(token, path, auth string) (int, string) {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", path, nil)
		r.Header.Set("Authorization", auth)
		metricsHandler(token, &latest).ServeHTTP(w, r)
		return w.Code, w.Body.String()
	}
	for _, c := range []struct {
		token, path, auth string
		want              int
	}{{"s3cret", "/metrics", "Bearer s3cret", 200}, {"s3cret", "/metrics", "Bearer wrong", 401}, {"s3cret", "/metrics", "", 401}, {"s3cret", "/", "Bearer s3cret", 404}, {"", "/metrics", "", 200}} {
		code, body := get(c.token, c.path, c.auth)
		eq(t, code, c.want, c)
		eq(t, body == "nyx_host_up 1\n", c.want == 200, c)
	}
}

func TestMetricsText(t *testing.T) {
	r := full()
	r.Hostname, r.Disks = `pve "1"`, append(r.Disks, Disk{Mount: "/srv", Used: 5, Total: 10})
	text := renderMetrics(r)
	for _, want := range []string{"nyx_host_cpu_usage_percent{host=\"pve \\\"1\\\"\"} 12.5\n", `nyx_disk_usage_percent{host="pve \"1\"",mount="/srv",fs="",device=""} 50`, "nyx_smart_health{", "nyx_smart_life_left_percent{", "nyx_container_running{", "nyx_zfs_arc_hit_ratio{",
		`nyx_truenas_task_status{host="pve \"1\"",task="r",type="replication"} 2`, `nyx_truenas_alerts{host="pve \"1\"",level="warning"} 1`, "nyx_pool_fragmentation_percent{", "nyx_disk_busy_percent{"} {
		if !strings.Contains(text, want) {
			t.Error("missing", want)
		}
	}
	eq(t, strings.Count(text, "# TYPE nyx_disk_used_bytes gauge"), 1)
}

// --- commands ---

func TestStreamKeepsTheOutputAndShowsEachStepOnce(t *testing.T) {
	a := &agent{collector: newCollector(newRoot(""))}
	tell := func(p *Progress) { a.collector.progress = p }
	var pcts []uint8
	parse := func(l string) *Progress {
		p := aptProgress(l)
		if p != nil {
			pcts = append(pcts, p.Pct)
		}
		return p
	}
	out, err := stream(tell, nil, parse, "sh", "-c", "echo hello; echo pmstatus:a:0:One; echo pmstatus:b:100:Two; echo oops >&2")
	eq(t, out, "hello\noops\n", err)
	eq(t, pcts, []uint8{25, 100})
	eq(t, a.collector.progress, &Progress{100, "Two"})
	if _, err := stream(tell, nil, parse, "sh", "-c", "echo broken >&2; exit 3"); err == nil || !strings.Contains(err.Error(), "broken") {
		t.Error(err)
	}
	a.finish("1", "ok", nil)
	eq(t, []any{a.collector.progress == nil, a.collector.results}, []any{true, []CommandResult{{"1", true, "ok"}}})
}

func TestAProgramThatHangsIsStopped(t *testing.T) {
	start := time.Now()
	if _, err := within(1, "sleep", "30"); err == nil || time.Since(start) > 10*time.Second {
		t.Error(err, time.Since(start))
	}
}

func TestTheInstallerIsTheOneTheMonitorServes(t *testing.T) {
	b, err := os.ReadFile("../packaging/install.sh")
	if err != nil || string(b) != string(installSh) {
		t.Error("agent/install.sh differs: run `make agent`", err)
	}
	for _, name := range []string{agentName, helperName} {
		want, err := os.ReadFile("../packaging/systemd/" + name + ".service")
		got, _ := units.ReadFile("units/" + name + ".service")
		if err != nil || string(got) != string(want) {
			t.Error("agent/units differs: run `make agent`", name, err)
		}
	}
}

func TestAReplacedFileIsWholeAndKeepsNoLeftover(t *testing.T) {
	p := filepath.Join(t.TempDir(), "f")
	os.WriteFile(p+".new", []byte("leftover"), 0o666)
	if err := replaceFile(p, []byte("x"), 0o600, -1); err != nil {
		t.Fatal(err)
	}
	fi, _ := os.Stat(p)
	eq(t, []any{fi.Mode().Perm(), exists(p + ".new")}, []any{os.FileMode(0o600), false})
}

// An unsigned answer over plain HTTP may come from anyone on the network.
func TestCommandsNeedTheMonitorsSignature(t *testing.T) {
	eq(t, sign("key", 5, []byte("sig\n{}")), "e11aeec74524777abb9bfa5f173a898cf1a11530cec2042159f947895e26ec75") // as in crates/nyx-proto
	body := []byte(`{"interval_s":15,"commands":[{"id":"1","action":{"type":"check_updates"}}]}`)
	for _, c := range []struct {
		name, key string
		commands  int
		refused   bool
	}{{"signed", "k", 1, false}, {"unsigned", "", 0, false}, {"forged", "other", 0, true}} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != "POST" {
				http.Error(w, "no socket", 404)
				return
			}
			if c.key != "" {
				w.Header().Set("x-nyx-reply-sig", sign(c.key, number(r.Header.Get("x-nyx-ts")), slices.Concat([]byte(r.Header.Get("x-nyx-sig")+"\n"), body)))
			}
			w.Write(body)
		}))
		r, err := newLink(nil).report(&Config{url: srv.URL, token: "t", key: "k"}, full())
		if len(r.Commands) != c.commands || (err != nil) != c.refused {
			t.Error(c.name, r, err)
		}
		srv.Close()
	}
}

// Over HTTPS too: whoever owns the address of a former stand-in has a certificate for it.
func TestAStandInSignsOrIsNotHeard(t *testing.T) {
	body := []byte(`{"interval_s":15,"backups":["https://other"],"commands":[{"id":"1","action":{"type":"check_updates"}}]}`)
	signs := ""
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" {
			http.Error(w, "no socket", 404)
			return
		}
		if signs != "" {
			w.Header().Set("x-nyx-reply-sig", sign(signs, number(r.Header.Get("x-nyx-ts")), slices.Concat([]byte(r.Header.Get("x-nyx-sig")+"\n"), body)))
		}
		w.Write(body)
	}))
	defer srv.Close()
	ask := func(c *Config) (Reply, error) {
		l := newLink(nil)
		l.http.Transport = srv.Client().Transport
		return l.report(c, full())
	}
	primary := Config{url: srv.URL, token: "t", key: "k", backups: []string{srv.URL}}
	r, err := ask(&primary)
	eq(t, []int{len(r.Commands), len(r.Backups)}, []int{1, 0}, err)
	if _, err = ask(primary.monitor(1)); err == nil || !strings.Contains(err.Error(), "did not sign") {
		t.Error("an unsigned stand-in was heard", err)
	}
	signs = "k"
	r, err = ask(primary.monitor(1))
	eq(t, []int{len(r.Commands), len(r.Backups)}, []int{1, 1}, err)

	a := &agent{root: newRoot(""), collector: newCollector(newRoot(""))}
	a.handle(Reply{Backups: []string{}}, &primary, *primary.monitor(1), nil)
	eq(t, primary.backups, []string{srv.URL}, "a stand-in does not make the agent forget it")
}

func TestAnOldAgentIsNotTakenAgain(t *testing.T) {
	cfg := Config{token: "t", key: "k"}
	age := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		at, sum := uint64(time.Now().Unix()-int64(age)), sha256Hex([]byte("agent"))
		w.Header().Set("x-nyx-sha256", sum)
		w.Header().Set("x-nyx-ts", strconv.FormatUint(at, 10))
		w.Header().Set("x-nyx-sig", sign(cfg.key, at, []byte(sum)))
		w.Write([]byte("agent"))
	}))
	defer srv.Close()
	cfg.url = srv.URL
	if b, err := newLink(nil).agentBinary(&cfg, agentFile()); err != nil || string(b) != "agent" {
		t.Fatal(string(b), err)
	}
	age = 3600
	if _, err := newLink(nil).agentBinary(&cfg, agentFile()); err == nil {
		t.Fatal("a signature of an hour ago was accepted")
	}
}
