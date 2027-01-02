package main

import (
	"cmp"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"
)

// What the kernel tells in `/proc` and `/sys`: no program to start, no disk to wake.

func readFile(path string) string {
	b, _ := os.ReadFile(path)
	return strings.TrimSpace(string(b))
}

func readNumber(path string) (uint64, bool) {
	n, err := strconv.ParseUint(readFile(path), 10, 64)
	return n, err == nil
}

func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func number(s string) uint64 {
	n, _ := strconv.ParseUint(s, 10, 64)
	return n
}

func sub(a, b uint64) uint64 {
	if a < b {
		return 0
	}
	return a - b
}

// field is the value after `name` on its own line, as in `cpu.stat` or `memory.stat`.
func field(text, name string) (uint64, bool) {
	for l := range strings.Lines(text) {
		if v, ok := strings.CutPrefix(l, name+" "); ok {
			n, err := strconv.ParseUint(strings.TrimSpace(v), 10, 64)
			return n, err == nil
		}
	}
	return 0, false
}

func arch() string {
	return map[string]string{"amd64": "x86_64", "arm64": "aarch64"}[runtime.GOARCH]
}

func hostname() string {
	h, _ := os.Hostname()
	return h
}

// osName is `Linux (Debian GNU/Linux 13)`, the form the interface knows distributions by.
func osName(osRelease string) string {
	get := func(key string) string {
		for l := range strings.Lines(osRelease) {
			if v, ok := strings.CutPrefix(strings.TrimSpace(l), key+"="); ok {
				return strings.Trim(v, `"'`)
			}
		}
		return ""
	}
	name := strings.TrimSpace(get("NAME") + " " + get("VERSION_ID"))
	if name == "" {
		return "Linux"
	}
	return "Linux (" + name + ")"
}

func uptime() uint64 {
	s, _, _ := strings.Cut(readFile("/proc/uptime"), ".")
	return number(s)
}

func bootTime() uint64 {
	t, _ := field(readFile("/proc/stat"), "btime")
	return t
}

func loadAverage() (l [3]float32) {
	for i, f := range strings.Fields(readFile("/proc/loadavg")) {
		if i < 3 {
			v, _ := strconv.ParseFloat(f, 32)
			l[i] = float32(v)
		}
	}
	return l
}

type memory struct{ used, total, swapUsed, swapTotal uint64 }

// meminfo counts as used what is not available, like `free`.
func meminfo(text string) memory {
	get := func(name string) uint64 {
		for l := range strings.Lines(text) {
			if v, ok := strings.CutPrefix(l, name+":"); ok {
				return number(strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(v), "kB"))) * 1024
			}
		}
		return 0
	}
	total, available := get("MemTotal"), get("MemAvailable")
	if available == 0 { // before Linux 3.14
		available = get("MemFree") + get("Buffers") + get("Cached") + get("SReclaimable")
	}
	return memory{sub(total, available), total, sub(get("SwapTotal"), get("SwapFree")), get("SwapTotal")}
}

// arcShrinkable is what the ZFS ARC would give back under pressure: the kernel counts it as
// used, though it is a cache like the page cache. Proxmox hosts on ZFS read far fuller than
// they are without it.
func arcShrinkable(arcstats string) uint64 {
	return sub(arcStat(arcstats, "size"), arcStat(arcstats, "c_min"))
}

// arcStat reads `name type data` lines.
func arcStat(text, name string) uint64 {
	for l := range strings.Lines(text) {
		if f := strings.Fields(l); len(f) == 3 && f[0] == name {
			return number(f[2])
		}
	}
	return 0
}

// cgroupMemory is, in a container, its cgroup's memory without the file cache it can drop, as
// Proxmox and `docker stats` count it, out of its limit. False without cgroup v2.
func cgroupMemory(hostTotal uint64) (used, total uint64, ok bool) {
	current, ok := readNumber("/sys/fs/cgroup/memory.current")
	if !ok {
		return 0, 0, false
	}
	total = hostTotal
	if limit, ok := readNumber("/sys/fs/cgroup/memory.max"); ok {
		total = min(limit, hostTotal)
	}
	inactive, _ := field(readFile("/sys/fs/cgroup/memory.stat"), "inactive_file")
	return min(sub(current, inactive), total), total, true
}

type cpuTimes struct{ busy, idle, iowait, steal uint64 }

// parseCPU reads the `cpu` line of `/proc/stat`: user (guests included), nice, system, irq and
// softirq are busy; idle and iowait are idle. Steal is neither: it is the hypervisor's use.
func parseCPU(stat string) (t cpuTimes, ok bool) {
	line, _, _ := strings.Cut(stat, "\n")
	f := strings.Fields(line)
	if len(f) < 8 || f[0] != "cpu" {
		return t, false
	}
	var stolen uint64 // absent from the oldest kernels
	if len(f) > 8 {
		stolen = number(f[8])
	}
	return cpuTimes{number(f[1]) + number(f[2]) + number(f[3]) + number(f[6]) + number(f[7]), number(f[4]) + number(f[5]), number(f[5]), stolen}, true
}

func (t cpuTimes) since(before cpuTimes) float32 {
	busy, idle := sub(t.busy, before.busy), sub(t.idle, before.idle)
	if busy+idle == 0 {
		return 0
	}
	return float32(float64(busy) * 100 / float64(busy+idle))
}

// lost is the share of all CPU time spent waiting for disks, and taken by the hypervisor.
func (t cpuTimes) lost(before cpuTimes) (iowait, steal float32) {
	stolen := sub(t.steal, before.steal)
	all := sub(t.busy, before.busy) + sub(t.idle, before.idle) + stolen
	if all == 0 {
		return 0, 0
	}
	return float32(float64(sub(t.iowait, before.iowait)) * 100 / float64(all)), float32(float64(stolen) * 100 / float64(all))
}

// quotaCores reads `cpu.max`: `200000 100000` is two cores; `max` is no limit.
func quotaCores(cpuMax string) (float64, bool) {
	q, p, _ := strings.Cut(cpuMax, " ")
	quota, err := strconv.ParseFloat(q, 64)
	period, err2 := strconv.ParseFloat(p, 64)
	return quota / period, err == nil && err2 == nil && quota > 0 && period > 0
}

// cores the machine, or the container, may use.
func cores() float64 {
	n := float64(runtime.NumCPU())
	if q, ok := quotaCores(readFile("/sys/fs/cgroup/cpu.max")); ok {
		return min(q, n)
	}
	return n
}

// --- disks ---

var wholeDisk = regexp.MustCompile(`^((sd|vd|xvd|hd)[a-z]+|nvme\d+n\d+|mmcblk\d+)$`)

// diskstats gives the sectors read, sectors written and ms busy of each whole disk: partitions,
// device-mapper, loop devices and ZFS volumes would count twice.
func diskstats(text string) map[string][3]uint64 {
	out := map[string][3]uint64{}
	for l := range strings.Lines(text) {
		if f := strings.Fields(l); len(f) > 12 && wholeDisk.MatchString(f[2]) {
			out[f[2]] = [3]uint64{number(f[5]), number(f[9]), number(f[12])}
		}
	}
	return out
}

func diskRates(before, now map[string][3]uint64, secs float64) []DiskIO {
	var out []DiskIO
	for name, n := range now {
		b, ok := before[name]
		if !ok || secs <= 0 {
			continue
		}
		per := func(i int) uint64 { return uint64(float64(sub(n[i], b[i])) / secs) }
		out = append(out, DiskIO{name, per(0) * 512, per(1) * 512, float32(min(float64(sub(n[2], b[2]))/(secs*10), 100))})
	}
	slices.SortFunc(out, func(a, b DiskIO) int { return strings.Compare(a.Device, b.Device) })
	return out
}

// Not storage of this machine, or, for the network ones, able to hang for ever when their
// server is gone.
var skippedFS = strings.Fields("rootfs sysfs proc devtmpfs tmpfs ramfs nsfs cgroup cgroup2 pstore squashfs overlay rpc_pipefs iso9660 devpts hugetlbfs mqueue cifs smb3 nfs nfs4 autofs")

type mount struct{ device, path, fs string }

func mounts(text string) []mount {
	unescape := strings.NewReplacer(`\134`, `\`, `\040`, " ", `\011`, "\t", `\012`, "\n")
	var out []mount
	seen := map[string]bool{}
	for l := range strings.Lines(text) {
		f := strings.Fields(l)
		if len(f) < 3 || slices.Contains(skippedFS, f[2]) || seen[f[0]] { // bind mounts repeat a device
			continue
		}
		path := unescape.Replace(f[1])
		if strings.HasPrefix(path, "/sys") || strings.HasPrefix(path, "/proc") || (strings.HasPrefix(path, "/run") && !strings.HasPrefix(path, "/run/media")) {
			continue
		}
		seen[f[0]] = true
		out = append(out, mount{f[0], path, f[2]})
	}
	return out
}

// disks also tells whether some were out of reach, mounted under a folder this user may not enter.
func disks() (out []Disk, hidden bool) {
	out = []Disk{}
	for _, m := range mounts(readFile("/proc/mounts")) {
		d, err := statfs(m.path)
		hidden = hidden || os.IsPermission(err)
		if err == nil && d.Total > 0 {
			d.Mount, d.Fs, d.Device = m.path, m.fs, m.device
			out = append(out, d)
		}
	}
	return out, hidden
}

// dfSpace counts like `df`: the blocks reserved for root are neither used nor usable, so an
// empty disk reads 0 % and a full one 100 %.
func dfSpace(blocks, free, avail, size uint64) (used, total uint64) {
	used = sub(blocks, free) * size
	return used, used + avail*size
}

// --- battery ---

// battery is what is left in the machine's own, as a laptop has: the average of several. Those
// of a mouse or a headset say `Device`.
func battery(dir string) *float32 {
	var sum, n float32
	supplies, _ := filepath.Glob(dir + "/*")
	for _, p := range supplies {
		if readFile(p+"/type") != "Battery" || readFile(p+"/scope") == "Device" {
			continue
		}
		if v, ok := readNumber(p + "/capacity"); ok {
			sum, n = sum+float32(min(v, 100)), n+1
		}
	}
	if n == 0 {
		return nil
	}
	sum /= n
	return &sum
}

// --- temperature ---

// maxSensors a report carries: a server with more of them is read by its hottest one anyway.
const maxSensors = 20

// coreLabel is one core among many: the package they sit in says enough.
var coreLabel = regexp.MustCompile(`^Core \d+$`)

// temperatures reads every hwmon sensor, or the thermal zones where there are none, as on many
// ARM boards: the hottest, and each with its chip and its label.
func temperatures(sys string) (hottest *float32, all []Sensor) {
	seen := map[string]int{}
	read := func(files []string, name func(string) string) {
		for _, f := range files {
			// Reading the sensor of a sleeping graphics card would wake it.
			if readFile(filepath.Join(filepath.Dir(f), "device/power/runtime_status")) == "suspended" {
				continue
			}
			v, err := strconv.ParseInt(readFile(f), 10, 64)
			// Above 200 °C is an unplugged sensor.
			c := float32(v) / 1000
			if err != nil || c <= 0 || c >= 200 {
				continue
			}
			if hottest == nil || c > *hottest {
				hottest = &c
			}
			n := name(f)
			if n == "" || len(all) == maxSensors {
				continue
			}
			if seen[n]++; seen[n] > 1 {
				n += " #" + strconv.Itoa(seen[n])
			}
			all = append(all, Sensor{n, c})
		}
	}
	files, _ := filepath.Glob(sys + "/class/hwmon/hwmon*/temp*_input")
	read(files, func(f string) string {
		label := readFile(strings.TrimSuffix(f, "_input") + "_label")
		if coreLabel.MatchString(label) {
			return ""
		}
		return strings.TrimSpace(readFile(filepath.Dir(f)+"/name") + " " + label)
	})
	if hottest == nil {
		zones, _ := filepath.Glob(sys + "/class/thermal/thermal_zone*/temp")
		read(zones, func(f string) string { return readFile(filepath.Dir(f) + "/type") })
	}
	return hottest, all
}

// --- fans ---

// fans reads the speed of each, 0 for one that stands still. From Beszel's agent (agent/fans.go,
// MIT, see THIRD-PARTY.md), which also found that some drivers, such as applesmc, keep them one
// folder deeper.
func fans(sys string) (out []Fan) {
	chips, _ := filepath.Glob(sys + "/class/hwmon/hwmon*")
	for _, chip := range chips {
		// Reading the fan of a sleeping graphics card would wake it, and can hang until it has.
		if readFile(chip+"/device/power/runtime_status") == "suspended" {
			continue
		}
		dir := chip
		files, _ := filepath.Glob(dir + "/fan*_input")
		if len(files) == 0 {
			dir = chip + "/device"
			files, _ = filepath.Glob(dir + "/fan*_input")
		}
		name := cmp.Or(readFile(dir+"/name"), readFile(chip+"/name"), filepath.Base(chip))
		for _, f := range files {
			base := strings.TrimSuffix(f, "_input")
			if rpm, ok := readNumber(f); ok && len(out) < maxSensors {
				out = append(out, Fan{name + " " + cmp.Or(readFile(base+"_label"), filepath.Base(base)), uint32(min(rpm, 1<<20))})
			}
		}
	}
	return out
}

// --- processor and connections ---

// cpuModel is the processor's name, or the board's on ARM, where the kernel gives no other.
func cpuModel(cpuinfo, board string) string {
	for l := range strings.Lines(cpuinfo) {
		if k, v, ok := strings.Cut(l, ":"); ok && strings.TrimSpace(k) == "model name" {
			return strings.Join(strings.Fields(v), " ")
		}
	}
	return strings.Trim(board, "\x00 ")
}

// tcpCounts adds up `/proc/net/sockstat` and `sockstat6`: connections in use, listening ones
// included, and those closing, which the first file counts for both.
func tcpCounts(v4, v6 string) (n [2]uint64) {
	for l := range strings.Lines(v4 + "\n" + v6) {
		f := strings.Fields(l)
		if len(f) == 0 || !strings.HasPrefix(f[0], "TCP") || strings.HasPrefix(f[0], "TCP_") {
			continue
		}
		for i := 1; i+1 < len(f); i += 2 {
			switch f[i] {
			case "inuse":
				n[0] += number(f[i+1])
			case "tw":
				n[1] += number(f[i+1])
			}
		}
	}
	return n
}

// --- network ---

type traffic struct{ rx, tx uint64 }

// netDev reads `/proc/net/dev`: bytes received and sent since boot by each interface.
func netDev(text string) map[string]traffic {
	out := map[string]traffic{}
	for l := range strings.Lines(text) {
		name, counters, ok := strings.Cut(l, ":")
		if f := strings.Fields(counters); ok && len(f) >= 9 {
			out[strings.TrimSpace(name)] = traffic{number(f[0]), number(f[8])}
		}
	}
	return out
}

var (
	virtualNic = regexp.MustCompile(`^(lo|docker|veth|br-|virbr|tap|fwbr|fwpr|fwln|utun|awdl|llw|bridge|anpi|gif|stf)`)
	// Tunnels, told apart by their usual interface names. Digits matter: `wlan0` starts like
	// none of these, and `tunl0` is the kernel's idle IPIP device.
	tunnels = []struct {
		name *regexp.Regexp
		kind string
	}{
		{regexp.MustCompile(`^tailscale`), "Tailscale"},
		{regexp.MustCompile(`^wt\d`), "NetBird"},
		{regexp.MustCompile(`^wg`), "WireGuard"},
		{regexp.MustCompile(`^tun\d`), "OpenVPN"},
		{regexp.MustCompile(`^zt`), "ZeroTier"},
		{regexp.MustCompile(`^(ipsec\d|vti\d|xfrm)`), "IPsec"},
	}
)

// vpnKind is empty for what is no tunnel. A renamed interface still gives itself away by its
// address.
func vpnKind(name string, ips []netip.Addr) string {
	for _, t := range tunnels {
		if t.name.MatchString(name) {
			return t.kind
		}
	}
	if slices.ContainsFunc(ips, meshRange.Contains) {
		return "Mesh VPN"
	}
	return ""
}

type network struct {
	rx, tx uint64
	nics   []Nic
	vpn    []VpnLink
	ip     string
}

// readNetwork sorts the interfaces: those of the LAN make the totals, the tunnels ride on them
// and would count their traffic twice.
func readNetwork(before, now map[string]traffic, secs float64) network {
	var n network
	ifaces, _ := net.Interfaces()
	for _, i := range ifaces {
		// Asking for addresses costs a kernel dump: not for each container's end of a cable.
		if virtualNic.MatchString(i.Name) {
			continue
		}
		var ips []netip.Addr
		addrs, _ := i.Addrs()
		for _, a := range addrs {
			if p, err := netip.ParsePrefix(a.String()); err == nil && !p.Addr().IsLoopback() {
				ips = append(ips, p.Addr().Unmap())
			}
		}
		slices.SortStableFunc(ips, func(a, b netip.Addr) int { return a.BitLen() - b.BitLen() }) // IPv4 first
		var rx, tx uint64
		if b, ok := before[i.Name]; ok {
			rx = uint64(float64(sub(now[i.Name].rx, b.rx)) / secs)
			tx = uint64(float64(sub(now[i.Name].tx, b.tx)) / secs)
		}
		if kind := vpnKind(i.Name, ips); kind != "" {
			l := VpnLink{Iface: i.Name, Kind: kind, RxBps: rx, TxBps: tx}
			if len(ips) > 0 {
				l.IP, l.Up = ips[0].String(), true
			}
			n.vpn = append(n.vpn, l)
			continue
		}
		n.rx, n.tx = n.rx+rx, n.tx+tx
		n.nics = append(n.nics, Nic{i.Name, rx, tx})
		if n.ip == "" && len(ips) > 0 && ips[0].Is4() && !ips[0].IsUnspecified() {
			n.ip = ips[0].String()
		}
	}
	slices.SortFunc(n.nics, func(a, b Nic) int { return strings.Compare(a.Name, b.Name) })
	slices.SortFunc(n.vpn, func(a, b VpnLink) int { return strings.Compare(a.Iface, b.Iface) })
	return n
}

// every runs something at most once per period; the zero `at` makes it due.
type every struct {
	period time.Duration
	at     time.Time
}

func (e *every) due() bool {
	if !e.at.IsZero() && time.Since(e.at) < e.period {
		return false
	}
	e.at = time.Now()
	return true
}

func (e *every) reset() { e.at = time.Time{} }
