package main

import (
	"bufio"
	"cmp"
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Pools of disks, UPSes and graphics cards. Read from `/proc`, `/sys` and the local UPS daemons
// wherever possible: a program only starts where the kernel says there is one to ask.

const (
	degraded = "degraded, a disk failed or went missing"
	unusable = "stopped, its data cannot be reached"
)

func pools() []Pool {
	out := []Pool{}
	if exists("/proc/spl/kstat/zfs") {
		if status, err := within(30, "zpool", "status"); err == nil {
			l := zpools(status)
			sizes, _ := within(30, "zpool", "list", "-Hp", "-o", "name,size,alloc,frag")
			zpoolSizes(l, sizes)
			out = append(out, l...)
		}
	}
	return append(append(out, mdstat(readFile("/proc/mdstat"))...), btrfs()...)
}

func zpools(status string) []Pool {
	var out []Pool
	for line := range strings.Lines(status) {
		line = strings.TrimRight(line, "\n")
		// A row of the device table: `NAME STATE READ WRITE CKSUM`, counts maybe as `1.2K`.
		if f := strings.Fields(line); len(out) > 0 && len(f) >= 5 && line[0] == '\t' && f[0] != "NAME" {
			r, ok1 := zcount(f[2])
			w, ok2 := zcount(f[3])
			c, ok3 := zcount(f[4])
			if p := &out[len(out)-1]; ok1 && ok2 && ok3 {
				p.Errors = max(p.Errors, r+w+c)
			}
		}
		// The table of disks below holds colons too, but never one of these words before it.
		key, value, ok := strings.Cut(strings.TrimSpace(line), ": ")
		if !ok {
			continue
		}
		if key == "pool" {
			out = append(out, Pool{Name: strings.TrimSpace(value), Kind: "zfs"})
			continue
		}
		if len(out) == 0 {
			continue
		}
		p := &out[len(out)-1]
		switch {
		case key == "state":
			p.State = value
			if value == "DEGRADED" {
				p.Health, p.Reason = Crit, degraded
			} else if value != "ONLINE" {
				p.Health, p.Reason = Crit, unusable
			}
		case key == "scan":
			p.Activity = value
		case key == "errors" && value != "No known data errors" && p.Health == Ok:
			p.Health, p.Reason = Crit, "some of its data is damaged"
		// Only printed when something needs attention. An upgrade on offer is no trouble.
		case key == "status" && p.Health == Ok && strings.Contains(value, "experienced an"):
			p.Health, p.Reason = Warn, "a disk made errors"
		}
	}
	return out
}

// zcount reads `12`, `1.2K` or `3M`, as `zpool status` prints its error counts.
func zcount(v string) (uint64, bool) {
	n := strings.TrimRight(v, "KMG")
	f, err := strconv.ParseFloat(n, 64)
	return uint64(f*map[string]float64{"": 1, "K": 1e3, "M": 1e6, "G": 1e9}[v[len(n):]] + 0.5), err == nil && f >= 0
}

func zpoolSizes(l []Pool, sizes string) {
	for line := range strings.Lines(sizes) {
		f := strings.Split(strings.TrimSpace(line), "\t")
		for i := range l {
			if p := &l[i]; len(f) == 4 && p.Name == f[0] {
				p.Size, p.Allocated = number(f[1]), number(f[2])
				if n, err := strconv.ParseUint(strings.TrimSuffix(f[3], "%"), 10, 8); err == nil {
					p.FragPct = ptr(uint8(n))
				}
			}
		}
	}
}

// Most datasets sent: beyond, the biggest are kept. A Proxmox host has one per container disk.
const maxDatasets = 300

// zfsStats is the ARC and the datasets, nil without ZFS.
func zfsStats() *Zfs {
	arc := readFile("/proc/spl/kstat/zfs/arcstats")
	if arc == "" {
		return nil
	}
	z := &Zfs{ArcSize: arcStat(arc, "size"), ArcMax: arcStat(arc, "c_max"), ArcHits: arcStat(arc, "hits"), ArcMisses: arcStat(arc, "misses")}
	text, _ := within(30, "zfs", "list", "-Hp", "-t", "filesystem,volume", "-o", "name,type,used,avail,refer,compressratio,quota,mountpoint")
	z.Datasets = datasets(text)
	return z
}

func datasets(text string) []Dataset {
	out := []Dataset{}
	for l := range strings.Lines(text) {
		f := strings.Split(strings.TrimRight(l, "\n"), "\t")
		if len(f) < 8 {
			continue
		}
		ratio, err := strconv.ParseFloat(strings.TrimSuffix(f[5], "x"), 32)
		if err != nil {
			ratio = 1
		}
		d := Dataset{Name: f[0], Kind: f[1], Used: number(f[2]), Avail: number(f[3]), Refer: number(f[4]), CompressRatio: float32(ratio), Quota: number(f[6])}
		if strings.HasPrefix(f[7], "/") {
			d.Mount = f[7]
		}
		out = append(out, d)
	}
	if len(out) > maxDatasets {
		slices.SortFunc(out, func(a, b Dataset) int { return cmp.Compare(b.Used, a.Used) })
		out = out[:maxDatasets]
		slices.SortFunc(out, func(a, b Dataset) int { return cmp.Compare(a.Name, b.Name) })
	}
	return out
}

var (
	mdArray    = regexp.MustCompile(`^(md\S*) : (.*)$`)
	mdLevel    = regexp.MustCompile(`\b(raid\w*|linear)\b`)
	mdDisks    = regexp.MustCompile(`\[(\d+)/(\d+)\]`)
	mdActivity = regexp.MustCompile(`(recovery|resync|reshape|check) =\s*\S+`)
)

func mdstat(text string) []Pool {
	var out []Pool
	for line := range strings.Lines(text) {
		line = strings.TrimRight(line, "\n")
		if m := mdArray.FindStringSubmatch(line); m != nil {
			p := Pool{Name: m[1], Kind: "raid", State: mdLevel.FindString(m[2])}
			if !strings.HasPrefix(m[2], "active") {
				p.State, p.Health, p.Reason = "inactive", Crit, unusable
			} else if strings.Contains(m[2], "(F)") {
				p.Health, p.Reason = Warn, "a disk failed, a spare took over"
			}
			out = append(out, p)
			continue
		}
		if len(out) == 0 || !strings.HasPrefix(line, " ") {
			continue
		}
		p := &out[len(out)-1]
		if m := mdDisks.FindStringSubmatch(line); m != nil { // disks wanted, disks working
			p.State += " " + m[0]
			if number(m[2]) < number(m[1]) {
				p.Health, p.Reason = Crit, degraded
			}
		}
		if a := mdActivity.FindString(line); a != "" {
			p.Activity = strings.Join(strings.Fields(a), " ")
			if p.Health == Crit && strings.HasPrefix(a, "recovery") {
				p.Health, p.Reason = Warn, "rebuilding after a disk was lost"
			}
		}
	}
	return out
}

// btrfs comes from sysfs, which tells what `btrfs device stats` does, without the tool. The
// error counters need Linux 5.14.
func btrfs() []Pool {
	var out []Pool
	dirs, _ := filepath.Glob("/sys/fs/btrfs/*/devinfo")
	if len(dirs) == 0 {
		return nil
	}
	mounts := readFile("/proc/mounts")
	for _, info := range dirs {
		mount := btrfsMount(mounts, func(dev string) bool {
			// A volume is mounted as `/dev/mapper/name`, a link to the `dm-0` sysfs knows.
			if real, err := filepath.EvalSymlinks(dev); err == nil {
				dev = real
			}
			return exists(filepath.Join(filepath.Dir(info), "devices", filepath.Base(dev)))
		})
		if mount == "" {
			continue
		}
		devices, _ := filepath.Glob(info + "/*")
		missing, errors := false, uint64(0)
		for _, d := range devices {
			missing = missing || readFile(d+"/missing") == "1"
			errors += btrfsErrors(readFile(d + "/error_stats"))
		}
		out = append(out, btrfsPool(mount, len(devices), missing, errors))
	}
	return out
}

func btrfsMount(text string, member func(string) bool) string {
	for l := range strings.Lines(text) {
		if f := strings.Fields(l); len(f) > 2 && f[2] == "btrfs" && member(f[0]) {
			return strings.ReplaceAll(f[1], `\040`, " ")
		}
	}
	return ""
}

func btrfsErrors(stats string) (n uint64) {
	for l := range strings.Lines(stats) {
		if f := strings.Fields(l); len(f) > 1 {
			n += number(f[1])
		}
	}
	return n
}

func btrfsPool(name string, devices int, missing bool, errors uint64) Pool {
	p := Pool{Name: name, Kind: "btrfs", State: fmt.Sprintf("%d disks", devices), Errors: errors}
	if missing {
		p.Health, p.Reason = Crit, degraded
	} else if errors > 0 {
		p.Health, p.Reason = Warn, "a disk made errors"
	}
	return p
}

// --- graphics cards ---

// shortcut: NVIDIA and AMD only, Intel needs intel_gpu_top as root: add it if asked for.
func gpus() []Gpu {
	out := []Gpu{}
	if exists("/proc/driver/nvidia/gpus") {
		text, _ := within(15, "nvidia-smi", "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw", "--format=csv,noheader,nounits")
		for l := range strings.Lines(text) {
			if g, ok := nvidia(l); ok {
				out = append(out, g)
			}
		}
	}
	files, _ := filepath.Glob("/sys/class/drm/*/device/gpu_busy_percent")
	var cards []string
	for _, f := range files {
		// `card0` and its `renderD128` are two names of one device.
		if real, err := filepath.EvalSymlinks(filepath.Dir(f)); err == nil {
			cards = append(cards, real)
		}
	}
	slices.Sort(cards)
	for _, dir := range slices.Compact(cards) {
		out = append(out, amd(dir))
	}
	return out
}

// float is nil for what a card or a UPS does not tell, such as `[N/A]`.
func float(v string, scale float32) *float32 {
	f, err := strconv.ParseFloat(strings.TrimSpace(v), 32)
	if err != nil || f != f || f > 1e30 || f < -1e30 { // neither NaN nor infinite: JSON has none
		return nil
	}
	return ptr(float32(f) * scale)
}

// nvidia reads `NVIDIA GeForce RTX 3060, 12, 1024, 12288, 45, 30.15`.
func nvidia(line string) (Gpu, bool) {
	f := strings.Split(line, ",")
	if len(f) != 6 {
		return Gpu{}, false
	}
	mib := func(v string) uint64 { return number(strings.TrimSpace(v)) << 20 }
	return Gpu{Name: strings.TrimSpace(f[0]), LoadPct: float(f[1], 1), MemUsed: mib(f[2]), MemTotal: mib(f[3]), TempC: float(f[4], 1), PowerW: float(f[5], 1)}, true
}

func amd(dir string) Gpu {
	g := Gpu{Name: cmp.Or(readFile(dir+"/product_name"), "AMD GPU")}
	// Reading the figures of a sleeping card would wake it.
	if readFile(dir+"/power/runtime_status") == "suspended" {
		return g
	}
	g.LoadPct = float(readFile(dir+"/gpu_busy_percent"), 1)
	g.MemUsed, _ = readNumber(dir + "/mem_info_vram_used")
	g.MemTotal, _ = readNumber(dir + "/mem_info_vram_total")
	if s, _ := filepath.Glob(dir + "/hwmon/*"); len(s) > 0 {
		g.TempC = float(readFile(s[0]+"/temp1_input"), 1e-3)
		g.PowerW = float(readFile(s[0]+"/power1_average"), 1e-6)
	}
	return g
}

// --- UPSes ---
//
// Those of the NUT server and of the apcupsd daemon of this host: no program to start, and
// nothing to wait for where there is none.

const (
	// More lines than any UPS has variables: a server that never ends its list is dropped.
	upsLines = 1000
	// Longer than any line of NUT, or any record of apcupsd.
	upsLine = 4096
)

func upses() []Ups {
	out := []Ups{}
	if l, err := nut("127.0.0.1:3493"); err == nil {
		out = append(out, l...)
	}
	if u, err := apcupsd("127.0.0.1:3551"); err == nil {
		out = append(out, u)
	}
	return out
}

func upsDial(addr string) (net.Conn, error) {
	conn, err := net.DialTimeout("tcp", addr, 2*time.Second)
	if err == nil {
		conn.SetDeadline(time.Now().Add(10 * time.Second))
	}
	return conn, err
}

// nut asks every UPS of a NUT server. One whose driver lost it has no status.
func nut(addr string) ([]Ups, error) {
	conn, err := upsDial(addr)
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	r := bufio.NewReaderSize(conn, upsLine)
	// ask gives the lines of a list, or the error the server answered.
	ask := func(query string) (lines []string, refused string, err error) {
		if _, err = fmt.Fprintf(conn, "LIST %s\n", query); err != nil {
			return
		}
		for range upsLines {
			b, err := r.ReadSlice('\n')
			l := strings.TrimSpace(string(b))
			if e, ok := strings.CutPrefix(l, "ERR "); ok {
				return nil, e, nil
			}
			if err != nil {
				return nil, "", err
			}
			if strings.HasPrefix(l, "END LIST") {
				return lines, "", nil
			}
			lines = append(lines, l)
		}
		return nil, "", errText("this is no NUT server")
	}
	names, refused, err := ask("UPS")
	if err != nil || refused != "" {
		return nil, cmp.Or(err, errText("NUT answered %s", refused))
	}
	var out []Ups
	for _, l := range names {
		f := strings.Fields(l)
		if len(f) < 2 || f[0] != "UPS" {
			continue
		}
		vars, refused, err := ask("VAR " + f[1])
		if err != nil {
			return nil, err
		}
		if refused != "" && refused != "DATA-STALE" && refused != "DRIVER-NOT-CONNECTED" {
			return nil, errText("NUT answered %s", refused)
		}
		out = append(out, nutUps(f[1], vars))
	}
	return out, nil
}

// nutUps reads lines such as `VAR eaton battery.charge "100"`.
func nutUps(name string, lines []string) Ups {
	v := map[string]string{}
	for _, l := range lines {
		if f := strings.SplitN(l, " ", 4); len(f) == 4 && f[0] == "VAR" {
			v[f[2]] = strings.Trim(f[3], `"`)
		}
	}
	u := Ups{Name: name, Model: strings.TrimSpace(cmp.Or(v["ups.model"], v["device.model"])), Status: v["ups.status"], ChargePct: float(v["battery.charge"], 1), LoadPct: float(v["ups.load"], 1)}
	if s := float(v["battery.runtime"], 1); s != nil {
		u.RuntimeS = ptr(uint64(max(*s, 0)))
	}
	return u
}

// apcupsd asks an apcupsd daemon through its network server.
func apcupsd(addr string) (Ups, error) {
	conn, err := upsDial(addr)
	if err != nil {
		return Ups{}, err
	}
	defer conn.Close()
	// Both ways, a record is its length on two bytes then its text; an empty one ends the answer.
	if _, err := conn.Write([]byte("\x00\x06status")); err != nil {
		return Ups{}, err
	}
	var text strings.Builder
	for range upsLines {
		var n [2]byte
		if _, err := io.ReadFull(conn, n[:]); err != nil {
			return Ups{}, err
		}
		size := binary.BigEndian.Uint16(n[:])
		if size == 0 {
			return apcUps(text.String()), nil
		}
		if size > upsLine {
			break
		}
		record := make([]byte, size)
		if _, err := io.ReadFull(conn, record); err != nil {
			return Ups{}, err
		}
		text.Write(append(record, '\n'))
	}
	return Ups{}, errText("this is no apcupsd server")
}

// apcUps reads lines such as `BCHARGE  : 100.0 Percent`, with the status put in the words of NUT.
func apcUps(text string) Ups {
	v := map[string]string{}
	for l := range strings.Lines(text) {
		if k, val, ok := strings.Cut(l, ":"); ok {
			v[strings.TrimSpace(k)] = strings.TrimSpace(val)
		}
	}
	num := func(key string, scale float32) *float32 {
		n, _, _ := strings.Cut(v[key], " ")
		return float(n, scale)
	}
	u := Ups{Name: cmp.Or(v["UPSNAME"], "apc"), Model: v["MODEL"], ChargePct: num("BCHARGE", 1), LoadPct: num("LOADPCT", 1)}
	if s := num("TIMELEFT", 60); s != nil {
		u.RuntimeS = ptr(uint64(max(*s, 0)))
	}
	flags := strings.Fields(v["STATUS"])
	// COMMLOST: the daemon runs but its cable does not answer, what follows is old.
	if !slices.Contains(flags, "COMMLOST") {
		var s []string
		for _, f := range [][2]string{{"ONLINE", "OL"}, {"ONBATT", "OB"}, {"LOWBATT", "LB"}, {"REPLACEBATT", "RB"}, {"OVERLOAD", "OVER"}} {
			if slices.Contains(flags, f[0]) {
				s = append(s, f[1])
			}
		}
		u.Status = strings.Join(s, " ")
	}
	return u
}

// --- removal ---

const unitFile = "/etc/systemd/system/nyx-agent.service"

// Run in each container, where the binary is in one of two places.
const removeInCt = `for b in /usr/local/bin/nyx-agent /usr/bin/nyx-agent; do [ -x "$b" ] && exec "$b" uninstall; done; true`

// uninstall removes everything the installer or the package put on the host. The service is
// stopped last: if this ever runs from the service itself, stopping it first would end the
// process with the removal half done.
func uninstall(config string) error {
	if os.Geteuid() != 0 {
		return errText("run this as root")
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	// Earlier versions installed the agent in containers. A stopped one keeps its agent, as
	// `pct exec` cannot reach it.
	list, _ := output(nil, "pct", "list")
	for _, vmid := range runningCts(list) {
		sh("pct", "exec", vmid, "--", "sh", "-c", removeInCt)
	}
	sh("systemctl", "disable", "nyx-agent")
	if err := removeConfig(config); err != nil {
		return err
	}
	// On TrueNAS the agent, its settings and its start script share one folder of a data pool.
	dir := filepath.Dir(exe)
	switch {
	case truenasVersion() != "" && exists(dir+"/start.sh"):
		removeTruenasHook()
		if err := removeFile(unitFile); err != nil {
			return err
		}
		if err := os.RemoveAll(dir); err != nil {
			return err
		}
	case dir == "/usr/bin":
		tool := []string{"dpkg", "--purge", "nyx-agent"}
		if !installed("dpkg") {
			tool = []string{"rpm", "-e", "nyx-agent"}
		}
		if _, err := sh(tool[0], tool[1:]...); err != nil {
			return err
		}
	default:
		if err := cmp.Or(removeFile(unitFile), removeFile(exe)); err != nil {
			return err
		}
	}
	sh("systemctl", "daemon-reload")
	fmt.Println("nyx-agent removed. To also forget the host, delete it in the monitor.")
	sh("systemctl", "stop", "nyx-agent")
	return nil
}

func removeFile(path string) error {
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

// removeConfig: `/etc/nyx` is shared with the servers on a host that runs both, so it only goes
// if empty.
func removeConfig(path string) error {
	if err := removeFile(path); err != nil {
		return err
	}
	os.Remove(filepath.Dir(path))
	return nil
}

// runningCts are the IDs of the running containers in the output of `pct list`.
func runningCts(list string) (ids []string) {
	for l := range strings.Lines(list) {
		if f := strings.Fields(l); len(f) > 1 && f[1] == "running" {
			ids = append(ids, f[0])
		}
	}
	return ids
}

// removeTruenasHook deletes the Post Init script that puts the service back after each upgrade.
func removeTruenasHook() {
	out, _ := within(30, "midclt", "call", "initshutdownscript.query", `[["comment", "=", "Nyx agent"]]`)
	var l []struct{ ID int64 }
	decode(out, &l)
	for _, s := range l {
		sh("midclt", "call", "initshutdownscript.delete", fmt.Sprint(s.ID))
	}
}
