package main

import (
	"context"
	"math"
	"os"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/godbus/dbus/v5"
)

// Loaded systemd services, every minute. Reading them over D-Bus rather than with `systemctl`
// comes from Beszel's agent (agent/systemd.go, MIT, see THIRD-PARTY.md), and so does the
// list by pattern.
//
// What costs is not the agent's side but systemd's: it answers every property of every unit
// from its only thread. So each minute asks it one thing, the list of units with their
// states. The details of a unit are read when it appears, changes or restarts, and again
// every half hour for what changes without a trace, such as `systemctl enable`. CPU and
// memory come from the kernel's cgroup files, which systemd itself would read.

const (
	// Beyond this many, the rest is left out: a page of thousands helps nobody.
	maxServices = 400
	// Scans it takes to read every unit's details again, a few at a time.
	refreshScans = 30
	cgroupRoot   = "/sys/fs/cgroup"
)

// unit is one line of systemd's ListUnits answer.
type unit struct {
	Name, Description, Load, Active, Sub, Following string
	Path                                            dbus.ObjectPath
	JobID                                           uint32
	JobType                                         string
	JobPath                                         dbus.ObjectPath
}

type watched struct {
	Service
	cgroup string
	// A cgroup is made again when its service restarts, under another inode.
	inode uint64
	cpu   uint64 // ns
	at    time.Time
}

type services struct {
	seen map[string]*watched
	scan int
	// Without cgroup v2, the figures come from systemd, seldom.
	oldFigures every
}

func newServices() services {
	return services{seen: map[string]*watched{}, oldFigures: every{period: 5 * time.Minute}}
}

// bus is what the scan asks of systemd, so that tests can answer in its place.
type bus interface {
	units() ([]unit, error)
	get(path dbus.ObjectPath, iface, property string) any
}

// read gives nil without systemd, so that the monitor keeps what it had rather than an empty
// list.
func (s *services) read(boot uint64) []Service {
	b, err := dialSystemd()
	if err != nil {
		return nil
	}
	defer b.conn.Close()
	return s.update(b, boot, cgroupRoot)
}

func (s *services) update(b bus, boot uint64, root string) []Service {
	units, err := b.units()
	if err != nil {
		return nil
	}
	units = slices.DeleteFunc(units, func(u unit) bool {
		return u.Load != "loaded" || !strings.HasSuffix(u.Name, ".service") || !unitName.MatchString(u.Name)
	})
	slices.SortFunc(units, func(a, b unit) int { return strings.Compare(a.Name, b.Name) })
	units = units[:min(len(units), maxServices)]

	s.scan++
	v2 := exists(root + "/cgroup.controllers")
	fromBus := !v2 && s.oldFigures.due()
	now := map[string]*watched{}
	out := make([]Service, 0, len(units))
	for i, u := range units {
		w := s.seen[u.Name]
		inode := uint64(0)
		if w != nil && w.cgroup != "" {
			inode = inodeOf(root + w.cgroup)
		}
		if w == nil || w.Active != u.Active || w.Sub != u.Sub || w.Description != u.Description || w.inode != inode || (i+s.scan)%refreshScans == 0 {
			w = details(b, u, boot, root, w)
		}
		if v2 {
			w.figures(root)
		} else if fromBus && u.Active == "active" {
			w.use(uint64Of(b.get(u.Path, "Service", "CPUUsageNSec")), uint64Of(b.get(u.Path, "Service", "MemoryCurrent")))
		}
		now[u.Name] = w
		out = append(out, w.Service)
	}
	s.seen = now
	return out
}

func details(b bus, u unit, boot uint64, root string, before *watched) *watched {
	text := func(iface, p string) string { v, _ := b.get(u.Path, iface, p).(string); return v }
	w := &watched{Service: Service{
		Name: strings.TrimSuffix(u.Name, ".service"), Description: u.Description, Active: u.Active, Sub: u.Sub,
		Enabled: text("Unit", "UnitFileState"), Path: text("Unit", "FragmentPath"), Kind: text("Service", "Type"), Result: text("Service", "Result"),
		Pid: uint32(uint64Of(b.get(u.Path, "Service", "MainPID"))), Restarts: uint32(uint64Of(b.get(u.Path, "Service", "NRestarts"))),
	}, cgroup: text("Service", "ControlGroup")}
	since := "StateChangeTimestampMonotonic"
	if u.Active == "active" {
		since = "ActiveEnterTimestampMonotonic"
	}
	// Monotonic microseconds since boot, the same on every systemd version.
	if us := uint64Of(b.get(u.Path, "Unit", since)); us > 0 {
		w.Since = int64(boot + us/1_000_000)
	}
	if w.cgroup != "" {
		w.inode = inodeOf(root + w.cgroup)
	}
	// The same run of the service: its figures go on.
	if before != nil && before.Active == w.Active && before.inode == w.inode && before.Pid == w.Pid {
		w.cpu, w.at, w.CPUPct, w.Mem = before.cpu, before.at, before.CPUPct, before.Mem
	}
	return w
}

// figures reads the cgroup of the service: none while it is stopped.
func (w *watched) figures(root string) {
	if w.cgroup == "" || w.inode == 0 {
		w.Mem, w.CPUPct, w.at = 0, 0, time.Time{}
		return
	}
	us, ok := field(readFile(root+w.cgroup+"/cpu.stat"), "usage_usec")
	mem, _ := readNumber(root + w.cgroup + "/memory.current")
	if !ok {
		us = 0
	}
	w.use(us*1000, mem)
}

// use takes a reading of the counters: a share of one core since the previous one, none on
// the first or when the counter went back, as after a restart.
func (w *watched) use(cpu, mem uint64) {
	now := time.Now()
	w.CPUPct = 0
	if secs := now.Sub(w.at).Seconds(); !w.at.IsZero() && secs > 0 && cpu >= w.cpu {
		w.CPUPct = float32(float64(cpu-w.cpu) / 1e9 / secs * 100)
	}
	w.cpu, w.Mem, w.at = cpu, mem, now
}

// uint64Of reads any number of systemd, where the largest one means "not set".
func uint64Of(v any) uint64 {
	switch n := v.(type) {
	case uint64:
		if n != math.MaxUint64 {
			return n
		}
	case uint32:
		return uint64(n)
	}
	return 0
}

func inodeOf(path string) uint64 {
	fi, err := os.Stat(path)
	if err != nil {
		return 0
	}
	if st, ok := fi.Sys().(*syscall.Stat_t); ok {
		return uint64(st.Ino)
	}
	return 0
}

// sameStates tells whether two readings differ in their figures at most, CPU and memory, which
// move all the time: a change of state goes out at once, new figures every few minutes.
func sameStates(a, b []Service) bool {
	return slices.EqualFunc(a, b, func(x, y Service) bool {
		x.CPUPct, x.Mem, y.CPUPct, y.Mem = 0, 0, 0, 0
		return reflect.DeepEqual(x, y)
	})
}

// --- the real bus ---

type systemd struct {
	conn *dbus.Conn
	ctx  context.Context
}

// dialSystemd goes straight to systemd as root, without dbus-daemon in between. The connection
// closes after each scan: systemd sends every change of every unit to the ones left open.
func dialSystemd() (systemd, error) {
	if !exists("/run/systemd/system") {
		return systemd{}, os.ErrNotExist
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	uid := []dbus.Auth{dbus.AuthExternal(strconv.Itoa(os.Getuid()))}
	conn, err := dbus.Dial("unix:path=/run/systemd/private", dbus.WithContext(ctx))
	if err == nil {
		if err = conn.Auth(uid); err != nil {
			conn.Close()
		}
	}
	if err != nil {
		if conn, err = dbus.ConnectSystemBus(dbus.WithContext(ctx)); err != nil {
			cancel()
			return systemd{}, err
		}
	}
	context.AfterFunc(conn.Context(), cancel)
	return systemd{conn, ctx}, nil
}

func (s systemd) call(path dbus.ObjectPath, method string, args ...any) *dbus.Call {
	return s.conn.Object("org.freedesktop.systemd1", path).CallWithContext(s.ctx, method, 0, args...)
}

func (s systemd) units() (out []unit, err error) {
	const manager = "org.freedesktop.systemd1.Manager."
	if err = s.call("/org/freedesktop/systemd1", manager+"ListUnitsByPatterns", []string{"loaded"}, []string{"*.service"}).Store(&out); err != nil {
		out = nil
		err = s.call("/org/freedesktop/systemd1", manager+"ListUnits").Store(&out) // before systemd 230
	}
	return out, err
}

func (s systemd) get(path dbus.ObjectPath, iface, property string) any {
	var v dbus.Variant
	if s.call(path, "org.freedesktop.DBus.Properties.Get", "org.freedesktop.systemd1."+iface, property).Store(&v) != nil {
		return nil
	}
	return v.Value()
}

// --- commands ---

var serviceOp = regexp.MustCompile(`^(start|stop|restart)$`)

// changeService starts, stops or restarts a service.
func changeService(op, name string) (string, error) {
	if !unitName.MatchString(name) || !serviceOp.MatchString(op) {
		return "", errText("invalid service name or operation")
	}
	// Stopping the agent from the monitor would leave nothing to start it again.
	if (name == agentName || name == helperName) && op == "stop" {
		return "", errText("the agent cannot stop itself from here")
	}
	if _, err := sh("systemctl", op, "--", name+".service"); err != nil {
		return "", err
	}
	return op + " done", nil
}

// readService gives the logs, the status or the unit file of a service, as any user who may
// read the journal can.
func readService(op, name string) (string, error) {
	unit := name + ".service"
	if !unitName.MatchString(name) {
		return "", errText("invalid service name")
	}
	switch op {
	case "logs":
		return sh("journalctl", "-u", unit, "-n", "300", "--no-pager", "-o", "short-iso")
	case "status":
		// Exits 3 for a stopped unit: still an answer worth showing.
		out, _ := output(nil, "systemctl", "status", "--no-pager", "--full", "-n", "0", "--", unit)
		return out, nil
	case "cat":
		return sh("systemctl", "cat", "--no-pager", "--", unit)
	}
	return "", errText("unknown operation")
}
