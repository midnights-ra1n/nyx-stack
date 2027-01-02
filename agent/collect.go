package main

import (
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"time"
)

// Gathers host metrics. Slow-changing data is read on its own schedule and sent only when it
// changed, which keeps both CPU use and reports small.

const (
	runDir        = "/run/nyx-agent"
	journalCursor = runDir + "/journal.cursor"
	liveCursor    = runDir + "/live.cursor"
	maxLogBacklog = 200
	maxLogLine    = 500
	slowPeriod    = time.Minute
	rarePeriod    = 5 * time.Minute
	// For those who watch containers: short enough for a missed report not to show one as down.
	watchedGuests = 30 * time.Second
	smartPeriod   = 30 * time.Minute
)

type collector struct {
	root     *root
	cpuModel string
	results  []CommandResult
	progress *Progress
	logs     []string

	slow, rare, smartEvery, guestsEvery, firewallEvery, reposEvery, servicesEvery every

	// What the machine is, empty where it cannot say.
	detected string
	// The TrueNAS version, read once; empty elsewhere.
	truenas string
	// Nil anywhere but in an app of Home Assistant OS.
	haos *haos

	// Counters at the last report, and when.
	at     time.Time
	net    map[string]traffic
	disks  map[string][3]uint64
	cpu    cpuTimes
	cgroup uint64 // us, in a container

	services services
	intel    intelCards

	// Slow data as last sent; nil means "must be sent again".
	sent         Report
	updates      []PackageUpdate
	updatesDirty bool
}

func newCollector(root *root) *collector {
	c := &collector{
		root:     root,
		cpuModel: cpuModel(readFile("/proc/cpuinfo"), readFile("/proc/device-tree/model")),
		slow:     every{period: slowPeriod}, rare: every{period: rarePeriod}, smartEvery: every{period: smartPeriod}, guestsEvery: every{period: rarePeriod},
		firewallEvery: every{period: rarePeriod}, reposEvery: every{period: rarePeriod}, servicesEvery: every{period: rarePeriod},
		detected: detectKind(), truenas: truenasVersion(), services: newServices(),
	}
	if onHaos() {
		c.haos = newHaos()
	}
	return c
}

func (c *collector) containers(memTotal uint64) []Container {
	if c.haos != nil {
		return c.haos.containers()
	}
	return scan[[]Container](c.root, "containers", memTotal)
}

// allDisks asks the helper only where some are out of this user's reach.
func (c *collector) allDisks() []Disk {
	l, hidden := disks()
	if hidden {
		if all := scan[[]Disk](c.root, "disks", 0); all != nil {
			return all
		}
	}
	return l
}

// readServices asks systemd, which answers anyone through D-Bus. A minimal system has no D-Bus:
// only root can then reach systemd.
func (c *collector) readServices() []Service {
	if l := c.services.read(bootTime()); l != nil || !exists("/run/systemd/system") {
		return l
	}
	return scan[[]Service](c.root, "services", 0)
}

func (c *collector) setUpdates(l []PackageUpdate) { c.updates, c.updatesDirty = l, true }

// resync forgets what the monitor has seen: everything goes out on the next report.
func (c *collector) resync() {
	c.sent = Report{}
	c.updatesDirty = c.updates != nil
	for _, e := range []*every{&c.slow, &c.rare, &c.smartEvery, &c.guestsEvery, &c.firewallEvery, &c.reposEvery, &c.servicesEvery} {
		e.reset()
	}
}

// restore: the report never reached the monitor. Keep logs and results, send the rest again.
func (c *collector) restore(r *Report) {
	c.logs = append(r.Logs, c.logs...)
	c.logs = c.logs[max(len(c.logs)-maxLogBacklog, 0):]
	c.results = append(r.Results, c.results...)
	if r.Containers != nil || r.Services != nil || r.Guests != nil || r.Smart != nil || r.Updates != nil || r.Firewall != nil || r.Repos != nil || r.Pools != nil || r.Ups != nil || r.Gpus != nil || r.Zfs != nil || r.TrueNas != nil || r.Sudo != nil {
		c.resync()
	}
}

// changed gives `now` when it differs from the last value sent, else nil. A nil `now` is
// "could not read it", which changes nothing.
func changed[T any](last *T, now T) T {
	var none T
	if reflect.ValueOf(now).IsNil() || (!reflect.ValueOf(*last).IsNil() && reflect.DeepEqual(*last, now)) {
		return none
	}
	*last = now
	return now
}

func (c *collector) report(cfg *Config) *Report {
	now := time.Now()
	secs := max(now.Sub(c.at).Seconds(), 1)
	kind := effectiveKind(cfg.kind, c.detected)
	inCt := c.detected == kindLXC
	mem := meminfo(readFile("/proc/meminfo"))
	nets := netDev(readFile("/proc/net/dev"))
	net := readNetwork(c.net, nets, secs)
	r := &Report{
		AgentVersion: version, Hostname: hostname(), OS: osName(readFile("/etc/os-release")), Kernel: readFile("/proc/sys/kernel/osrelease"), Arch: arch(),
		IP: net.ip, Kind: kind, CtAutoinstall: cfg.ctAutoinstall, DNS: cfg.dnsNames(), UptimeS: uptime(),
		MemUsed: sub(mem.used, arcShrinkable(readFile("/proc/spl/kstat/zfs/arcstats"))), MemTotal: mem.total, SwapUsed: mem.swapUsed, SwapTotal: mem.swapTotal,
		NetRxBps: net.rx, NetTxBps: net.tx, Nics: net.nics, VPN: net.vpn, Disks: c.allDisks(), Load: loadAverage(), CPUs: uint32(max(cores(), 1)),
		Logs: c.logs, Results: c.results, Progress: c.progress,
	}
	r.CPUPct, r.IowaitPct, r.StealPct = c.cpuPct(inCt, secs)
	r.TCP = tcpCounts(readFile("/proc/net/sockstat"), readFile("/proc/net/sockstat6"))
	c.logs, c.results = nil, nil
	if c.truenas != "" {
		r.OS = "TrueNAS " + c.truenas // it keeps Debian's os-release: its own name tells more
	}
	if c.haos != nil {
		c.haos.describe(r)
	}
	if inCt {
		if used, total, ok := cgroupMemory(mem.total); ok {
			r.MemUsed, r.MemTotal = used, total
		}
	} else {
		// A container sees the sensors and the disks of its host, which reports them itself.
		r.TempC, r.Sensors = temperatures("/sys")
		r.Fans = fans("/sys")
		r.CPUModel = c.cpuModel
		r.BatteryPct = battery("/sys/class/power_supply")
		stats := diskstats(readFile("/proc/diskstats"))
		r.DiskIO = diskRates(c.disks, stats, secs)
		c.disks = stats
	}
	c.at, c.net = now, nets
	r.RebootRequired, r.RebootFor = rebootRequired(r.Kernel)

	if c.slow.due() {
		r.Containers = changed(&c.sent.Containers, c.containers(mem.total))
		r.Sudo = changed(&c.sent.Sudo, scan[*SudoInfo](c.root, "sudo", 0))
		// A state change goes out at once; CPU and memory alone every 5 minutes.
		if l := c.readServices(); l != nil && (c.servicesEvery.due() || !sameStates(c.sent.Services, l)) {
			c.sent.Services, r.Services = l, l
		}
		r.Ups = changed(&c.sent.Ups, upses())
		if !inCt {
			r.Gpus = changed(&c.sent.Gpus, c.intel.all())
		}
		if c.haos != nil {
			r.Logs = append(r.Logs, c.haos.log.read(4)...)
		} else {
			r.Logs = append(r.Logs, journal("warning", "100", journalCursor)...)
		}
	}
	c.guestsEvery.period = rarePeriod
	if cfg.ctAutoinstall {
		c.guestsEvery.period = watchedGuests
	}
	if c.guestsEvery.due() {
		// An empty list tells the monitor when this host stopped being a Proxmox server.
		l := []Guest{}
		if kind == kindProxmox {
			l = scan[[]Guest](c.root, "guests", 0)
		}
		r.Guests = changed(&c.sent.Guests, l)
	}
	if hasPhysicalDisks(kind) && c.smartEvery.due() {
		r.Smart = changed(&c.sent.Smart, scan[[]SmartDisk](c.root, "smart", 0))
	}
	if !inCt && c.rare.due() {
		r.Pools = changed(&c.sent.Pools, pools())
		r.Zfs = changed(&c.sent.Zfs, zfsStats())
		if c.truenas != "" {
			r.TrueNas = changed(&c.sent.TrueNas, scan[*TrueNas](c.root, "truenas", 0))
		}
	}
	if c.firewallEvery.due() {
		r.Firewall = changed(&c.sent.Firewall, scan[*Firewall](c.root, "firewall", 0))
	}
	if c.reposEvery.due() {
		r.Repos = changed(&c.sent.Repos, scanRepos())
	}
	if c.updatesDirty {
		c.updatesDirty, r.Updates = false, c.updates
	}
	return r
}

// metrics is the text of the optional local endpoint: this report plus the slow readings it may
// not carry, as last measured.
func (c *collector) metrics(r *Report) string {
	m, s := *r, c.sent
	m.Containers, m.Smart, m.Pools, m.Ups, m.Gpus, m.Zfs, m.TrueNas = s.Containers, s.Smart, s.Pools, s.Ups, s.Gpus, s.Zfs, s.TrueNas
	return renderMetrics(&m)
}

// cpuPct is the busy share since the last report, 0 on the first, then what `lost` tells. `/proc/stat` in a container is
// the host's: its own cgroup says what it used, as a share of the cores it may use, like Proxmox
// shows it.
func (c *collector) cpuPct(inCt bool, secs float64) (busy, iowait, steal float32) {
	if used, ok := field(readFile("/sys/fs/cgroup/cpu.stat"), "usage_usec"); inCt && ok {
		before := c.cgroup
		c.cgroup = used
		if before == 0 {
			return 0, 0, 0
		}
		return float32(min(float64(sub(used, before))/1e6/secs/cores()*100, 100)), 0, 0
	}
	now, ok := parseCPU(readFile("/proc/stat"))
	if !ok {
		return 0, 0, 0
	}
	before := c.cpu
	c.cpu = now
	if before == (cpuTimes{}) {
		return 0, 0, 0
	}
	iowait, steal = now.lost(before)
	return now.since(before), iowait, steal
}

// detectKind is what the machine is, according to systemd. Empty where it cannot say, as in the
// Docker image, which has no systemd and watches the host it runs on. A Proxmox node is told by
// its tools, so that adding a host needs no type picked.
func detectKind() string {
	out, _ := within(10, "systemd-detect-virt") // exits 1 on bare metal
	kind := kindOfVirt(strings.TrimSpace(out))
	if kind != "" && kind != kindLXC && exists("/usr/bin/pveversion") {
		return kindProxmox
	}
	return kind
}

func kindOfVirt(virt string) string {
	switch virt {
	case "", "docker", "podman", "rkt", "wsl", "proot", "pouch", "openvz", "systemd-nspawn":
		return ""
	case "none":
		return kindPhysical
	case "lxc", "lxc-libvirt":
		return kindLXC
	}
	return kindVM // kvm, qemu, vmware, microsoft, xen and the like
}

// effectiveKind: a container, a VM and a physical machine can be told apart by looking, which
// beats what was picked at install. Proxmox is a role and a VPS a rental, usually a VM but
// sometimes a container: nothing on the machine says so, and the pick stands.
func effectiveKind(picked, detected string) string {
	if picked == kindProxmox || picked == kindVPS || detected == "" {
		return picked
	}
	return detected
}

// --- logs ---

// journal gives the new entries since the last call. The cursor sits in tmpfs, so the agent adds
// no disk writes of its own.
// shortcut: journald only, add a syslog file tailer if non-systemd hosts matter.
func journal(priority, limit, cursor string) (lines []string) {
	out, _ := within(30, "journalctl", "-p", priority, "-o", "json", "--output-fields=PRIORITY,MESSAGE,SYSLOG_IDENTIFIER,_SYSTEMD_UNIT", "-q", "--no-pager", "-n", limit, "--cursor-file="+cursor)
	for l := range strings.Lines(out) {
		if s := logLine(l); s != "" {
			lines = append(lines, s)
		}
	}
	return lines
}

// logLine is one journal entry as `<epoch seconds> <<priority>> <service>: <message>`, on one
// line; empty for what cannot be read.
func logLine(entry string) string {
	var e struct {
		At       string `json:"__REALTIME_TIMESTAMP"`
		Priority string `json:"PRIORITY"`
		Name     string `json:"SYSLOG_IDENTIFIER"`
		Unit     string `json:"_SYSTEMD_UNIT"`
		Message  any    `json:"MESSAGE"`
	}
	if json.Unmarshal([]byte(entry), &e) != nil || len(e.At) < 7 {
		return ""
	}
	var message string
	switch m := e.Message.(type) {
	case string:
		message = m
	case []any: // journald stores a message that is not valid UTF-8 as an array of bytes
		b := make([]byte, 0, len(m))
		for _, v := range m {
			n, _ := v.(float64)
			b = append(b, byte(n))
		}
		message = strings.ToValidUTF8(string(b), "\ufffd")
	default:
		return ""
	}
	if e.Priority == "" {
		e.Priority = "4"
	}
	name := e.Name
	if name == "" {
		name = strings.TrimSuffix(e.Unit, ".service")
	}
	if name == "" {
		name = "system"
	}
	line := []rune(e.At[:len(e.At)-6] + " <" + e.Priority + "> " + name + ": " + strings.Join(strings.Fields(message), " "))
	return string(line[:min(len(line), maxLogLine)])
}

// liveLines is everything from info up since the last call, for someone watching this host.
func (c *collector) liveLines() []string {
	if c.haos != nil {
		return c.haos.live.read(6)
	}
	return journal("info", "200", liveCursor)
}

// forgetLiveLogs makes the next live view start from the latest lines, not from where this one
// stopped.
func forgetLiveLogs() { os.Remove(liveCursor) }
