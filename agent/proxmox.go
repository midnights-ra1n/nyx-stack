package main

import (
	"cmp"
	"fmt"
	"math"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Proxmox guests. The host already measures its guests, so this gives their
// figures without an agent inside them.

// node is named after the short host name, whatever `/etc/hostname` holds.
func node(hostname string) string {
	n, _, _ := strings.Cut(hostname, ".")
	return n
}

type pveGuest struct {
	Vmid                                              uint32
	Name, Type, Status, Node                          string
	CPU                                               float64
	Uptime, Mem, MaxMem, Disk, MaxDisk, NetIn, NetOut uint64
}

// proxmox is what is kept of the guests from one reading to the next.
type proxmox struct {
	// Addresses of containers on DHCP, asked for now and then.
	ipsEvery every
	ips      map[uint32]string
	before   []Guest
	at       time.Time
}

// read gives the guests of this node with their traffic since the last reading.
func (p *proxmox) read(hostname string) []Guest {
	l := p.guests(hostname)
	if l == nil {
		return nil
	}
	now := time.Now()
	guestRates(l, p.before, max(now.Sub(p.at).Seconds(), 1))
	p.before, p.at = l, now
	return l
}

// guests of this node only: in a cluster, each node's agent reports its own and `pct exec` can
// only reach local containers. nil when Proxmox does not answer.
func (p *proxmox) guests(hostname string) []Guest {
	vms, err := os.ReadFile("/etc/pve/.vmlist")
	stats, err2 := os.ReadFile("/etc/pve/.rrd")
	var all []pveGuest
	if err == nil && err2 == nil {
		all = pveStatus(string(vms), string(stats))
	}
	if all == nil {
		out, err := within(60, "pvesh", "get", "/cluster/resources", "--type", "vm", "--output-format", "json")
		if err != nil || !decode(out, &all) {
			return nil
		}
	}
	l := localGuests(all, node(hostname), func(vmid uint32) string { return readFile(ctConf(vmid)) })
	if !p.ipsEvery.due() {
		for i := range l {
			l[i].IP = cmp.Or(l[i].IP, p.ips[l[i].Vmid])
		}
		return l
	}
	p.ips = map[uint32]string{}
	for i := range l {
		if g := &l[i]; g.Kind == "lxc" && g.Status == "running" && g.IP == "" {
			// The configuration only knows a static address.
			ips, _ := within(10, "lxc-info", "-n", fmt.Sprint(g.Vmid), "-iH")
			ip, _, _ := strings.Cut(ips, "\n")
			g.IP = strings.TrimSpace(ip)
			p.ips[g.Vmid] = g.IP
		}
	}
	return l
}

// pveStatus reads what `pvesh get /cluster/resources` would print from the two files Proxmox
// keeps in memory and builds it from, without the second of CPU its Perl takes to start. The
// order of the figures is the one of `extract_vm_stats` in PVE::API2Tools. nil for anything
// unexpected.
func pveStatus(vmlist, rrd string) []pveGuest {
	var vms struct {
		IDs map[string]struct{ Node, Type string } `json:"ids"`
	}
	if !decode(vmlist, &vms) || vms.IDs == nil {
		return nil
	}
	stats := map[string][]string{}
	for l := range strings.Lines(rrd) {
		key, figures, _ := strings.Cut(strings.TrimSpace(l), ":")
		// `pve2.3-vm/101` up to Proxmox 8, `pve-vm-9.0/101` since.
		if kind, id, ok := strings.Cut(key, "/"); ok && (strings.HasPrefix(kind, "pve2") && strings.HasSuffix(kind, "-vm") || strings.HasPrefix(kind, "pve-vm-")) {
			stats[id] = strings.Split(figures, ":")
		}
	}
	out := []pveGuest{}
	for id, v := range vms.IDs {
		g := pveGuest{Vmid: uint32(number(id)), Node: v.Node, Type: v.Type, Status: "unknown"}
		if f := stats[id]; len(f) >= 13 {
			n := func(i int) uint64 { return number(f[i]) } // `U` is an unknown figure
			g.Uptime, g.Name, g.Status = n(0), f[1], f[2]
			g.CPU, _ = strconv.ParseFloat(f[6], 64)
			g.MaxMem, g.Mem, g.MaxDisk, g.Disk, g.NetIn, g.NetOut = n(7), n(8), n(9), n(10), n(11), n(12)
		} else if f != nil {
			return nil
		}
		out = append(out, g)
	}
	return out
}

func ctConf(vmid uint32) string { return fmt.Sprintf("/etc/pve/lxc/%d.conf", vmid) }

func localGuests(all []pveGuest, node string, conf func(uint32) string) []Guest {
	out := []Guest{}
	for _, g := range all {
		if g.Node != node || g.Vmid == 0 {
			continue
		}
		c := ""
		if g.Type == "lxc" {
			c = settings(conf(g.Vmid))
		}
		out = append(out, Guest{
			Vmid: g.Vmid, Name: g.Name, Kind: g.Type, Status: g.Status, Node: node, Oci: noInit(c), OS: setting(c, "ostype"), IP: staticIP(c), UptimeS: g.Uptime,
			CPUPct:  float32(g.CPU * 100), // a share of the cores the guest may use
			MemUsed: g.Mem, MemTotal: g.MaxMem, DiskUsed: g.Disk, DiskTotal: g.MaxDisk, netIn: g.NetIn, netOut: g.NetOut,
		})
	}
	slices.SortFunc(out, func(a, b Guest) int { return cmp.Compare(a.Vmid, b.Vmid) })
	return out
}

// guestRates turns the byte counters of two readings into rates. A guest that restarted counts
// from zero again, and shows no traffic for one reading.
func guestRates(now, before []Guest, secs float64) {
	for i := range now {
		g := &now[i]
		for _, b := range before {
			if b.Vmid == g.Vmid && secs > 0 {
				g.RxBps = uint64(float64(sub(g.netIn, b.netIn)) / secs)
				g.TxBps = uint64(float64(sub(g.netOut, b.netOut)) / secs)
			}
		}
	}
}

// settings of a container, without those of its snapshots, which follow in `[sections]`.
func settings(conf string) string {
	var b strings.Builder
	for l := range strings.Lines(conf) {
		if strings.HasPrefix(l, "[") {
			break
		}
		b.WriteString(l)
	}
	return b.String()
}

// setting is empty when the container has none of that name.
func setting(conf, key string) string {
	for l := range strings.Lines(settings(conf)) {
		if v, ok := strings.CutPrefix(l, key+":"); ok {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func staticIP(conf string) string {
	for l := range strings.Lines(conf) {
		if !strings.HasPrefix(l, "net") {
			continue
		}
		for p := range strings.SplitSeq(strings.TrimSpace(l), ",") {
			if v, ok := strings.CutPrefix(p, "ip="); ok {
				ip, _, _ := strings.Cut(v, "/")
				if _, err := netip.ParseAddr(ip); err == nil {
					return ip
				}
			}
		}
	}
	return ""
}

// noInit: Proxmox writes `entrypoint` when an OCI image starts anything but `/sbin/init`, so the
// container has no systemd for the agent.
func noInit(conf string) bool {
	e := setting(conf, "entrypoint")
	return e != "" && e != "/sbin/init" && !strings.Contains(e, "systemd")
}

// --- application containers made from OCI images ---
//
// A new version of the image, without losing anything. Proxmox has no command for it, so the
// container is made again under its own VMID from the new image, and its settings and mount
// points carry over untouched. Its old system disk stays attached as an unused volume until the
// next update, to go back by hand; a container that does not start on the new image gets its old
// disk back.

// ociMark, in the container's notes, names the system disk the last update left behind.
const ociMark = "#nyx-previous-rootfs: "

func updateOci(node string, vmid uint32, image string) (string, error) {
	if !ociImage.MatchString(image) {
		return "", errText("invalid image reference")
	}
	id, path := fmt.Sprint(vmid), ctConf(vmid)
	b, err := os.ReadFile(path)
	if err != nil {
		return "", wrap(err, "no container %d on this node", vmid)
	}
	old := string(b)
	if err := ociCheck(old); err != nil {
		return "", err
	}
	volume, gib := rootfs(old)
	if volume == "" {
		return "", errText("no system disk in its settings")
	}
	storage, _, _ := strings.Cut(volume, ":")

	template, err := pullOci(node, image)
	if err != nil {
		return "", err
	}
	status, err := sh("pct", "status", id)
	if err != nil {
		return "", err
	}
	running := strings.Contains(status, "running")
	if running {
		if _, err := sh("pct", "shutdown", id, "--timeout", "60"); err != nil {
			if _, err := sh("pct", "stop", id); err != nil {
				return "", err
			}
		}
	}
	start := func() error {
		if !running {
			return nil
		}
		_, err := sh("pct", "start", id)
		return err
	}
	put := func(conf string) error { return os.WriteFile(path, []byte(conf), 0o640) }
	// Also on disk, should the agent stop halfway: Proxmox would have forgotten the container.
	backup := fmt.Sprintf("/var/lib/nyx-agent/ct%d.conf", vmid)
	if err := os.MkdirAll(filepath.Dir(backup), 0o700); err != nil {
		return "", err
	}
	if err := os.WriteFile(backup, b, 0o600); err != nil {
		return "", err
	}
	if err := os.Remove(path); err != nil {
		return "", err
	}
	unprivileged := "0"
	if setting(old, "unprivileged") == "1" {
		unprivileged = "1"
	}
	_, err = sh("pct", "create", id, template, "--rootfs", fmt.Sprintf("%s:%d", storage, gib), "--unprivileged", unprivileged)
	var made []byte
	if err == nil {
		made, err = os.ReadFile(path)
	}
	if err != nil {
		if undo := put(old); undo != nil {
			return "", errText("the container's settings could not be put back, they are in %s: %v\n%w", backup, undo, err)
		}
		os.Remove(backup)
		start()
		return "", wrap(err, "the container was left as it was")
	}
	if err := put(mergeConf(old, string(made), volume)); err != nil {
		return "", wrap(err, "its settings could not be written, the old ones are in %s", backup)
	}
	if err := start(); err != nil {
		if undo := put(old); undo != nil {
			return "", errText("the container's settings could not be put back, they are in %s: %v\n%w", backup, undo, err)
		}
		if disk, _, _ := strings.Cut(setting(string(made), "rootfs"), ","); disk != "" && disk != volume {
			sh("pvesm", "free", disk)
		}
		start()
		os.Remove(backup)
		return "", wrap(err, "it did not start on the new image: it runs on its old disk again")
	}
	os.Remove(backup)
	// The disk left by the update before this one: its container started since on a newer one.
	if prev := previousDisk(old); prev != "" {
		if key := unusedKey(readFile(path), prev); key != "" {
			if _, err := sh("pct", "set", id, "--delete", key); err != nil {
				return "", err
			}
		}
	}
	return "Made again from " + image + ". Settings and mount points kept; the old system disk stays as an unused volume until the next update.", nil
}

// ociCheck refuses what the update cannot carry over safely.
func ociCheck(conf string) error {
	switch {
	case strings.HasPrefix(conf, "[") || strings.Contains(conf, "\n["):
		return errText("it has snapshots, which would point at a disk it no longer uses: remove them first")
	case setting(conf, "lock") != "":
		return errText("it is locked by another task")
	case strings.HasPrefix(conf, "lxc.idmap") || strings.Contains(conf, "\nlxc.idmap"):
		return errText("it maps its own user IDs, which a new disk would not follow")
	case setting(conf, "entrypoint") == "":
		return errText("it was not made from an application image")
	}
	return nil
}

var diskSize = regexp.MustCompile(`(?:^|,)size=([\d.]+)([TGMK]?)(?:,|$)`)

// rootfs is the volume and its size in GiB, rounded up.
func rootfs(conf string) (string, uint64) {
	line := setting(conf, "rootfs")
	m := diskSize.FindStringSubmatch(line)
	if m == nil {
		return "", 0
	}
	n, err := strconv.ParseFloat(m[1], 64)
	if err != nil {
		return "", 0
	}
	volume, _, _ := strings.Cut(line, ",")
	unit := map[string]float64{"T": 1024, "G": 1, "": 1, "M": 1.0 / 1024, "K": 1.0 / (1 << 20)}[m[2]]
	return volume, max(uint64(math.Ceil(n*unit)), 1)
}

func previousDisk(conf string) string {
	for l := range strings.Lines(conf) {
		if v, ok := strings.CutPrefix(l, ociMark); ok {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func unusedKey(conf, volume string) string {
	for l := range strings.Lines(settings(conf)) {
		if k, v, ok := strings.Cut(l, ":"); ok && strings.HasPrefix(k, "unused") && strings.TrimSpace(v) == volume {
			return k
		}
	}
	return ""
}

var fromImage = regexp.MustCompile(`^(rootfs:|entrypoint:|ostype:|arch:|lxc\.init\.)`)

// mergeConf is the old settings, with what comes from the image taken from the new ones: its
// disk, what it runs and its system. The environment stays the old one, where people put their
// own values.
func mergeConf(old, new, oldDisk string) string {
	var out []string
	slot, notes, inNotes := 0, 0, true
	for l := range strings.Lines(old) {
		l = strings.TrimRight(l, "\n")
		if k, _, ok := strings.Cut(l, ":"); ok && strings.HasPrefix(k, "unused") {
			if n, err := strconv.Atoi(k[len("unused"):]); err == nil {
				slot = max(slot, n+1)
			}
		}
		if strings.HasPrefix(l, ociMark) || fromImage.MatchString(l) {
			continue
		}
		if inNotes = inNotes && strings.HasPrefix(l, "#"); inNotes {
			notes++
		}
		out = append(out, l)
	}
	out = slices.Insert(out, notes, ociMark+oldDisk)
	for l := range strings.Lines(new) {
		l = strings.TrimRight(l, "\n")
		if fromImage.MatchString(l) || (strings.HasPrefix(l, "env:") && setting(old, "env") == "") {
			out = append(out, l)
		}
	}
	return strings.Join(append(out, fmt.Sprintf("unused%d: %s", slot, oldDisk)), "\n") + "\n"
}

type template struct {
	Volid string
	Ctime int64
}

// pullOci pulls the image into the first storage that holds container templates, and names the
// template it became: the one Proxmox wrote last.
func pullOci(node, image string) (string, error) {
	base := "/nodes/" + node + "/storage"
	out, err := output(nil, "pvesh", "get", base, "--content", "vztmpl", "--enabled", "1", "--output-format", "json")
	if err != nil {
		return "", wrap(err, "pvesh")
	}
	var stores []struct{ Storage string }
	if !decode(out, &stores) || len(stores) == 0 {
		return "", errText("no storage holds container templates")
	}
	store := stores[0].Storage
	for _, s := range stores {
		if s.Storage == "local" {
			store = "local"
		}
	}
	since := time.Now().Unix() - 5
	if _, err := sh("pvesh", "create", base+"/"+store+"/oci-registry-pull", "--reference", image); err != nil {
		return "", err
	}
	if out, err = output(nil, "pvesh", "get", base+"/"+store+"/content", "--content", "vztmpl", "--output-format", "json"); err != nil {
		return "", wrap(err, "pvesh")
	}
	var l []template
	if decode(out, &l) {
		if t := newest(l, since); t != "" {
			return t, nil
		}
	}
	return "", errText("the pull left no new template")
}

func newest(l []template, since int64) string {
	var best template
	for _, t := range l {
		if t.Ctime >= since && t.Ctime >= best.Ctime {
			best = t
		}
	}
	return best.Volid
}
