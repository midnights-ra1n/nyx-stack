package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"regexp"
	"strconv"
	"strings"
)

// Wire types shared with the monitor, whose side is `crates/nyx-proto/src/lib.rs`: read the
// meaning of each field there. Two rules keep both ends in agreement, checked on each side
// against `testdata/report.json`:
//   - a list the monitor requires is never nil, as `null` is not a list for it;
//   - `omitzero` marks what is sent only when it changed: nil is "nothing new", and an empty
//     list is "there is none any more".

const (
	kindVM       = "vm"
	kindPhysical = "physical"
	kindProxmox  = "proxmox"
	kindVPS      = "vps"
	kindLXC      = "lxc"
)

func kindOK(k string) bool {
	switch k {
	case kindVM, kindPhysical, kindProxmox, kindVPS, kindLXC:
		return true
	}
	return false
}

// SMART is mandatory on bare metal and meaningless inside a VM or a container.
func hasPhysicalDisks(kind string) bool { return kind == kindPhysical || kind == kindProxmox }

type Health int

const (
	Ok Health = iota
	Warn
	Crit
)

func (h Health) MarshalText() ([]byte, error) {
	return []byte([...]string{"ok", "warn", "crit"}[h]), nil
}

type Report struct {
	AgentVersion   string          `json:"agent_version"`
	Hostname       string          `json:"hostname"`
	OS             string          `json:"os"`
	Kernel         string          `json:"kernel"`
	Arch           string          `json:"arch"`
	IP             string          `json:"ip"`
	Kind           string          `json:"kind"`
	CtAutoinstall  bool            `json:"ct_autoinstall"`
	DNS            []string        `json:"dns"`
	UptimeS        uint64          `json:"uptime_s"`
	CPUPct         float32         `json:"cpu_pct"`
	MemUsed        uint64          `json:"mem_used"`
	MemTotal       uint64          `json:"mem_total"`
	SwapUsed       uint64          `json:"swap_used"`
	SwapTotal      uint64          `json:"swap_total"`
	NetRxBps       uint64          `json:"net_rx_bps"`
	NetTxBps       uint64          `json:"net_tx_bps"`
	Disks          []Disk          `json:"disks"`
	TempC          *float32        `json:"temp_c"`
	Containers     []Container     `json:"containers,omitzero"`
	Smart          []SmartDisk     `json:"smart,omitzero"`
	Updates        []PackageUpdate `json:"updates,omitzero"`
	Guests         []Guest         `json:"guests,omitzero"`
	Logs           []string        `json:"logs"`
	Results        []CommandResult `json:"results"`
	Progress       *Progress       `json:"progress"`
	RebootRequired bool            `json:"reboot_required"`
	RebootFor      []string        `json:"reboot_for,omitempty"`
	VPN            []VpnLink       `json:"vpn"`
	Firewall       *Firewall       `json:"firewall,omitempty"`
	Repos          []RepoFile      `json:"repos,omitzero"`
	Services       []Service       `json:"services,omitzero"`
	Pools          []Pool          `json:"pools,omitzero"`
	Ups            []Ups           `json:"ups,omitzero"`
	Gpus           []Gpu           `json:"gpus,omitzero"`
	Load           [3]float32      `json:"load"`
	CPUs           uint32          `json:"cpus"`
	IowaitPct      float32         `json:"iowait_pct,omitempty"`
	StealPct       float32         `json:"steal_pct,omitempty"`
	BatteryPct     *float32        `json:"battery_pct,omitempty"`
	CPUModel       string          `json:"cpu_model,omitempty"`
	Sensors        []Sensor        `json:"sensors,omitempty"`
	TCP            [2]uint64       `json:"tcp,omitzero"`
	Nics           []Nic           `json:"nics,omitempty"`
	DiskIO         []DiskIO        `json:"disk_io,omitempty"`
	Zfs            *Zfs            `json:"zfs,omitempty"`
	TrueNas        *TrueNas        `json:"truenas,omitempty"`
	Fans           []Fan           `json:"fans,omitempty"`
	Sudo           *SudoInfo       `json:"sudo,omitempty"`
}

type Fan struct {
	Name string `json:"name"`
	RPM  uint32 `json:"rpm"`
}

type Nic struct {
	Name  string `json:"name"`
	RxBps uint64 `json:"rx_bps"`
	TxBps uint64 `json:"tx_bps"`
}

type Sensor struct {
	Name  string  `json:"name"`
	TempC float32 `json:"temp_c"`
}

type DiskIO struct {
	Device   string  `json:"device"`
	ReadBps  uint64  `json:"read_bps"`
	WriteBps uint64  `json:"write_bps"`
	BusyPct  float32 `json:"busy_pct"`
}

type Zfs struct {
	ArcSize   uint64    `json:"arc_size"`
	ArcMax    uint64    `json:"arc_max"`
	ArcHits   uint64    `json:"arc_hits"`
	ArcMisses uint64    `json:"arc_misses"`
	Datasets  []Dataset `json:"datasets"`
}

type Dataset struct {
	Name          string  `json:"name"`
	Kind          string  `json:"kind"`
	Used          uint64  `json:"used"`
	Avail         uint64  `json:"avail"`
	Refer         uint64  `json:"refer"`
	CompressRatio float32 `json:"compress_ratio"`
	Quota         uint64  `json:"quota"`
	Mount         string  `json:"mount"`
}

type TrueNas struct {
	Version string     `json:"version"`
	Alerts  []NasAlert `json:"alerts"`
	Tasks   []NasTask  `json:"tasks"`
}

type NasAlert struct {
	Level string `json:"level"`
	Klass string `json:"klass"`
	Text  string `json:"text"`
}

type NasTask struct {
	Kind    string `json:"kind"`
	Name    string `json:"name"`
	Enabled bool   `json:"enabled"`
	State   string `json:"state"`
	LastRun int64  `json:"last_run"`
	Error   string `json:"error"`
}

type Pool struct {
	Name      string `json:"name"`
	Kind      string `json:"kind"`
	State     string `json:"state"`
	Health    Health `json:"health"`
	Reason    string `json:"reason"`
	Activity  string `json:"activity"`
	Size      uint64 `json:"size"`
	Allocated uint64 `json:"allocated"`
	FragPct   *uint8 `json:"frag_pct"`
	Errors    uint64 `json:"errors"`
}

type Ups struct {
	Name      string   `json:"name"`
	Model     string   `json:"model"`
	Status    string   `json:"status"`
	ChargePct *float32 `json:"charge_pct"`
	RuntimeS  *uint64  `json:"runtime_s"`
	LoadPct   *float32 `json:"load_pct"`
}

type Gpu struct {
	Name     string   `json:"name"`
	LoadPct  *float32 `json:"load_pct"`
	MemUsed  uint64   `json:"mem_used"`
	MemTotal uint64   `json:"mem_total"`
	TempC    *float32 `json:"temp_c"`
	PowerW   *float32 `json:"power_w"`
}

type Service struct {
	Name        string  `json:"name"`
	Description string  `json:"description"`
	Active      string  `json:"active"`
	Sub         string  `json:"sub"`
	Enabled     string  `json:"enabled"`
	Since       int64   `json:"since"`
	Pid         uint32  `json:"pid"`
	Mem         uint64  `json:"mem"`
	CPUPct      float32 `json:"cpu_pct"`
	Restarts    uint32  `json:"restarts"`
	Kind        string  `json:"kind"`
	Result      string  `json:"result"`
	Path        string  `json:"path"`
}

type RepoFile struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}

type Firewall struct {
	Backend     string     `json:"backend"`
	Active      bool       `json:"active"`
	DefaultIn   string     `json:"default_in"`
	Rules       []FwRule   `json:"rules"`
	Listening   []Listener `json:"listening"`
	Raw         string     `json:"raw"`
	Docker      bool       `json:"docker"`
	SavedBy     string     `json:"saved_by"`
	Unsaved     bool       `json:"unsaved"`
	Installable string     `json:"installable"`
}

type FwRule struct {
	Action  string `json:"action"`
	Proto   string `json:"proto"`
	Port    string `json:"port"`
	Source  string `json:"source"`
	Iface   string `json:"iface"`
	Family  string `json:"family"`
	Comment string `json:"comment"`
	Chain   string `json:"chain"`
	Raw     string `json:"raw"`
}

type Listener struct {
	Proto   string `json:"proto"`
	Port    uint16 `json:"port"`
	Addr    string `json:"addr"`
	Process string `json:"process"`
	Docker  bool   `json:"docker"`
}

type FirewallChange struct {
	Op   string `json:"op"`
	Rule FwRule `json:"rule"`
}

type VpnLink struct {
	Iface string `json:"iface"`
	Kind  string `json:"kind"`
	IP    string `json:"ip"`
	Up    bool   `json:"up"`
	RxBps uint64 `json:"rx_bps"`
	TxBps uint64 `json:"tx_bps"`
}

type Progress struct {
	Pct  uint8  `json:"pct"`
	Step string `json:"step"`
}

type Disk struct {
	Mount       string `json:"mount"`
	Used        uint64 `json:"used"`
	Total       uint64 `json:"total"`
	Fs          string `json:"fs"`
	Device      string `json:"device"`
	InodesUsed  uint64 `json:"inodes_used,omitempty"`
	InodesTotal uint64 `json:"inodes_total,omitempty"`
}

type Container struct {
	Name     string  `json:"name"`
	Image    string  `json:"image"`
	State    string  `json:"state"`
	Status   string  `json:"status"`
	ID       string  `json:"id"`
	CPUPct   float32 `json:"cpu_pct"`
	MemUsed  uint64  `json:"mem_used"`
	MemLimit uint64  `json:"mem_limit"`
	Digest   string  `json:"digest"`
}

type SmartDisk struct {
	Device       string  `json:"device"`
	Model        string  `json:"model"`
	Health       Health  `json:"health"`
	LifeLeftPct  *uint8  `json:"life_left_pct"`
	TempC        *int32  `json:"temp_c"`
	PowerOnHours *uint64 `json:"power_on_hours"`
	Reason       string  `json:"reason"`
	Kind         string  `json:"kind"`
	Serial       string  `json:"serial"`
	Capacity     *uint64 `json:"capacity"`
	BadSectors   uint64  `json:"bad_sectors"`
	PowerCycles  *uint64 `json:"power_cycles"`
	WrittenBytes *uint64 `json:"written_bytes"`
}

type PackageUpdate struct {
	Name     string   `json:"name"`
	Version  string   `json:"version"`
	Security bool     `json:"security"`
	Cves     []string `json:"cves,omitempty"`
	Severity string   `json:"severity,omitempty"`
}

type Guest struct {
	Vmid      uint32  `json:"vmid"`
	Name      string  `json:"name"`
	Kind      string  `json:"kind"`
	Status    string  `json:"status"`
	Node      string  `json:"node"`
	Oci       bool    `json:"oci"`
	OS        string  `json:"os"`
	IP        string  `json:"ip"`
	UptimeS   uint64  `json:"uptime_s"`
	CPUPct    float32 `json:"cpu_pct"`
	MemUsed   uint64  `json:"mem_used"`
	MemTotal  uint64  `json:"mem_total"`
	DiskUsed  uint64  `json:"disk_used"`
	DiskTotal uint64  `json:"disk_total"`
	RxBps     uint64  `json:"rx_bps"`
	TxBps     uint64  `json:"tx_bps"`
	// Bytes since the guest started, which the two rates above come from.
	netIn, netOut uint64
}

type Reply struct {
	IntervalS uint64    `json:"interval_s"`
	Resync    bool      `json:"resync"`
	Commands  []Command `json:"commands"`
	LiveLogs  bool      `json:"live_logs"`
	// The monitors that stand in for this one. Nil says nothing of them, as from a stand-in.
	Backups []string `json:"backups"`
}

type Command struct {
	ID     string `json:"id"`
	Action Action `json:"action"`
	// A name and password sealed by the browser for the helper of this host, see gate.go.
	Sudo string `json:"sudo"`
}

// Action holds the fields of every command; Type says which ones count. A type this agent
// does not know runs as "unsupported", so that a newer monitor never stops the reports.
type Action struct {
	Type          string     `json:"type"`
	Kind          string     `json:"kind"`
	CtAutoinstall bool       `json:"ct_autoinstall"`
	Servers       []string   `json:"servers"`
	Rule          FwRule     `json:"rule"`
	Files         []RepoFile `json:"files"`
	Vmid          uint32     `json:"vmid"`
	Token         string     `json:"token"`
	Key           string     `json:"key"`
	Image         string     `json:"image"`
	Op            string     `json:"op"`
	Name          string     `json:"name"`
}

func (a *Action) UnmarshalJSON(b []byte) error {
	type plain Action
	var p plain
	if json.Unmarshal(b, &p) != nil || (p.Type == "set_kind" && !kindOK(p.Kind)) {
		p = plain{Type: "unsupported"}
	}
	*a = Action(p)
	return nil
}

type CommandResult struct {
	ID     string `json:"id"`
	OK     bool   `json:"ok"`
	Output string `json:"output"`
}

// encode turns a report into JSON, with the lists the monitor requires never null.
func (r *Report) encode() ([]byte, error) {
	c := *r
	c.DNS, c.Disks, c.Logs, c.Results, c.VPN = list(c.DNS), list(c.Disks), list(c.Logs), list(c.Results), list(c.VPN)
	if c.Kind == "" {
		c.Kind = kindVM
	}
	if c.Firewall != nil {
		fw := *c.Firewall
		fw.Rules, fw.Listening = list(fw.Rules), list(fw.Listening)
		c.Firewall = &fw
	}
	if c.Zfs != nil {
		z := *c.Zfs
		z.Datasets = list(z.Datasets)
		c.Zfs = &z
	}
	if c.TrueNas != nil {
		t := *c.TrueNas
		t.Alerts, t.Tasks = list(t.Alerts), list(t.Tasks)
		c.TrueNas = &t
	}
	var b bytes.Buffer
	e := json.NewEncoder(&b)
	e.SetEscapeHTML(false)
	err := e.Encode(&c)
	return b.Bytes(), err
}

// list is l, or an empty list for nil.
func list[T any](l []T) []T {
	if l == nil {
		return []T{}
	}
	return l
}

func ptr[T any](v T) *T { return &v }

// --- what a command may hold: everything ends up as arguments of a root command ---

var (
	// Names systemd gives units: escaped ones keep their backslashes, and none starts with a
	// dash, which `systemctl` would read as an option.
	unitName      = regexp.MustCompile(`^[A-Za-z0-9_.@:\\][A-Za-z0-9_.@:\\-]{0,255}$`)
	containerName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]*$`)
	ociImage      = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,254}$`)
	word          = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	repoPath      = regexp.MustCompile(`^/etc/(apt/sources\.list|apt/sources\.list\.d/[A-Za-z0-9_-][A-Za-z0-9._-]*\.(list|sources)|apt/mirrors/[A-Za-z0-9_-][A-Za-z0-9._-]*\.list|yum\.repos\.d/[A-Za-z0-9_-][A-Za-z0-9._-]*\.repo)$`)
	fwComment     = regexp.MustCompile(`^[A-Za-z0-9 ._-]{0,64}$`)
)

// check allows only package source files, so that a command cannot write anywhere else as root.
func (f RepoFile) check() error {
	if !repoPath.MatchString(f.Path) {
		return errors.New("a source file is /etc/apt/sources.list, a .list or .sources file in /etc/apt/sources.list.d, a .list file in /etc/apt/mirrors, or a .repo file in /etc/yum.repos.d")
	}
	if len(f.Content) > 64*1024 || strings.Contains(f.Content, "\x00") {
		return errors.New("a source file holds at most 64 KiB of text")
	}
	return nil
}

func (c FirewallChange) check() error {
	r := c.Rule
	switch c.Op {
	case "delete":
		if r.Raw == "" || strings.ContainsAny(r.Raw, "\n\x00") {
			return errors.New("rule not found")
		}
		return nil
	case "save", "persist":
		return nil
	case "add":
	default:
		return errors.New("unknown operation")
	}
	switch {
	case r.Iface != "" || r.Raw != "" || (r.Chain != "" && r.Chain != dockerChain):
		return errors.New("a new rule takes an action, a protocol, a port and a source, for the host or for Docker")
	case r.Action != "allow" && r.Action != "deny" && r.Action != "reject":
		return errors.New("action must be allow, deny or reject")
	case r.Proto != "" && r.Proto != "tcp" && r.Proto != "udp":
		return errors.New("protocol must be tcp or udp")
	case r.Port != "" && !portOK(r.Port):
		return errors.New("port must be a number from 1 to 65535, or a range such as 8000:8100")
	case strings.Contains(r.Port, ":") && r.Proto == "":
		return errors.New("a port range needs a protocol")
	case r.Port == "" && r.Source == "":
		return errors.New("give a port, a source or both")
	case r.Source != "" && !netOK(r.Source):
		return errors.New("source must be an IP address, a network such as 192.168.1.0/24, or anywhere")
	case !fwComment.MatchString(r.Comment):
		return errors.New("comment: letters, digits, spaces, - _ and . only")
	}
	return nil
}

func portOK(p string) bool {
	n := func(s string) int {
		v, err := strconv.ParseUint(s, 10, 16)
		if err != nil || s[0] == '0' {
			return 0
		}
		return int(v)
	}
	if a, b, ok := strings.Cut(p, ":"); ok {
		return n(a) > 0 && n(a) < n(b)
	}
	return n(p) > 0
}

func netOK(s string) bool {
	ip, _, _ := strings.Cut(s, "/")
	a, err := netip.ParseAddr(ip)
	if err != nil || a.Zone() != "" {
		return false
	}
	if ip == s {
		return true
	}
	_, err = netip.ParsePrefix(s)
	return err == nil
}

// 100.64.0.0/10 (RFC 6598), where Tailscale and NetBird take their addresses. Nothing outside
// the mesh can reach them, so they never describe where a host is.
var meshRange = netip.MustParsePrefix("100.64.0.0/10")

// tail keeps the end of a command's output, on a character boundary.
func tail(s string) string {
	const outputTail = 4000
	if r := []rune(s); len(r) > outputTail {
		return string(r[len(r)-outputTail:])
	}
	return s
}

func wrap(err error, format string, a ...any) error {
	return fmt.Errorf("%s: %w", fmt.Sprintf(format, a...), err)
}
