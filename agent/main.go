// nyx-agent: one goroutine collects and reports, one runs slow commands. No listening port
// unless metrics are asked for, and nothing written to disk in normal operation: the journald
// cursors live in the `/run` tmpfs. What needs root is asked of a second process, see helper.go.
package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// version is set by the build, from the workspace's Cargo.toml.
var version = "dev"

const (
	usage    = "usage: nyx-agent [run] [--config PATH] | version | setup | uninstall | sudo-key | allow ACTION | deny ACTION | set-kind vm|lxc|physical|proxmox|vps [--ct-autoinstall] | configure --url URL --token T --key K --kind vm|lxc|physical|proxmox|vps [--ct-autoinstall] [--dns IP,IP] [--relay-key HEX] [--config PATH]"
	tailStep = 2 * time.Second
)

func main() {
	if err := cli(os.Args[1:]); err != nil {
		logf("Error: %v", err)
		os.Exit(1)
	}
}

func cli(args []string) error {
	value := func(name string) string { return after(args, name) }
	path := value("--config")
	if path == "" {
		path = defaultPath
	}
	// On TrueNAS the settings are a link to a data pool, where the key and the list of what is
	// allowed are too.
	if real, err := filepath.EvalSymlinks(path); err == nil {
		path = real
	}
	auto := slices.Contains(args, "--ct-autoinstall")
	command := "run"
	if len(args) > 0 && args[0] != "--config" {
		command = args[0]
	}
	switch command {
	case "version", "--version":
		fmt.Println(version)
		return nil
	case "configure":
		cfg, err := configFromFlags(path, value, auto)
		if err == nil {
			err = cfg.save()
		}
		if err == nil {
			fmt.Println("wrote", cfg.path)
		}
		return err
	case "uninstall":
		return uninstall(path)
	case "setup":
		return setup(path, slices.Contains(args, "--moving"))
	case "helper":
		return serveHelper(path)
	case "sudo-key":
		k, err := newGate(path).describe()
		if err == nil && k == nil {
			err = errText("no password is ever asked here")
		}
		if err == nil {
			fmt.Println(fingerprint(k.Key))
		}
		return err
	case "allow", "deny":
		// The helper reads the list for each command: nothing to restart.
		return setFree(path, append(args, "")[1], command == "allow")
	case "set-kind":
		// The type from the host itself; the next report tells the monitor, which files the host there.
		cfg, err := loadConfig(path)
		if err != nil {
			return err
		}
		cfg.kind = append(args, "")[1]
		// Kept unless asked: turning it off removes the containers from Nyx, with their history.
		cfg.ctAutoinstall = cfg.kind == kindProxmox && (cfg.ctAutoinstall || auto)
		if err := cfg.check(); err != nil {
			return err
		}
		if err := cfg.save(); err != nil {
			return err
		}
		note := ""
		if _, err := sh("systemctl", "try-restart", "nyx-agent"); err != nil {
			note = ": restart nyx-agent to apply it"
		}
		fmt.Println("type set to " + cfg.kind + note)
		return nil
	case "run":
		cfg, err := loadConfig(path)
		if errors.Is(err, os.ErrPermission) {
			if _, err2 := newRoot(path).call(request{Op: "readable"}, nil, caller{}, scanLimit, nil); err2 == nil {
				cfg, err = loadConfig(path)
			}
		}
		if err != nil {
			return err
		}
		return run(cfg)
	}
	return errText("%s", usage)
}

type agent struct {
	link *link
	root *root
	// Guards what follows, which the command goroutine changes between two reports.
	mu        sync.Mutex
	collector *collector
	restart   bool
	// A command ended: its result need not wait for the next report.
	wake chan struct{}
}

// tell changes what the next report will say.
func (a *agent) tell(f func(*collector)) {
	a.mu.Lock()
	defer a.mu.Unlock()
	f(a.collector)
}

// job is a command with the settings of the monitor that sent it: its own copy, as the loop of
// run changes them.
type job struct {
	from Config
	Command
}

func run(cfg Config) error {
	setupOnce(cfg.path)
	root := newRoot(cfg.path)
	a := &agent{link: newLink(cfg.dns), root: root, collector: newCollector(root), wake: make(chan struct{}, 1)}
	jobs := make(chan job, 1000)
	go func() {
		for j := range jobs {
			a.run(j.from, j.Command)
			select {
			case a.wake <- struct{}{}:
			default:
			}
		}
	}()
	var latest atomic.Pointer[string]
	if cfg.metricsListen.IsValid() {
		if err := serveMetrics(cfg, &latest); err != nil {
			return err
		}
	}
	interval := 15 * time.Second
	var route failover
	last := 0
	for {
		to := route.target(time.Now(), len(cfg.backups), func() bool { return answers(&cfg) })
		monitor := cfg.monitor(to)
		if to != last {
			logf("reporting to %s from now on", monitor.url)
			a.link.reset()
			a.tell((*collector).resync) // it knows nothing of what the other one was sent
			last = to
		}
		var report *Report
		var restart bool
		a.tell(func(c *collector) {
			report, restart = c.report(&cfg), a.restart
			if cfg.metricsListen.IsValid() {
				latest.Store(ptr(c.metrics(report)))
			}
		})
		reply, err := a.link.report(monitor, report)
		again := route.done(time.Now(), to, len(cfg.backups), err)
		if err != nil {
			logf("report failed: %v", err)
			a.tell(func(c *collector) { c.restore(report) })
			if again {
				continue
			}
		} else {
			if restart && onHaos() {
				return haRestart()
			}
			if restart {
				return nil // systemd brings the new binary up
			}
			a.handle(reply, &cfg, *monitor, jobs)
			interval = time.Duration(min(max(reply.IntervalS, 5), 300)) * time.Second
		}
		next := time.Now().Add(interval)
		if err == nil && reply.LiveLogs {
			a.tailLogs(monitor, next)
		} else {
			forgetLiveLogs()
		}
		a.link.wait(monitor, next, a.wake)
	}
}

// tailLogs sends new journal lines every step until the next report is due, or nobody is
// watching.
func (a *agent) tailLogs(cfg *Config, until time.Time) {
	for time.Now().Before(until) {
		live, err := a.link.logs(cfg, a.collector.liveLines())
		if err != nil {
			logf("live logs failed: %v", err)
		}
		if err != nil || !live {
			return
		}
		time.Sleep(min(tailStep, time.Until(until)))
	}
}

// handle carries out what the loop owns, the configuration, and hands the rest over. `from` is
// the monitor that answered: the one of cfg, or a stand-in.
func (a *agent) handle(reply Reply, cfg *Config, from Config, jobs chan<- job) {
	if reply.Resync {
		a.tell((*collector).resync)
	}
	// Only the monitor names its stand-ins: one that became a monitor of its own has none, and the
	// agent would forget the way to it.
	if reply.Backups != nil && !from.standIn {
		cfg.learn(reply.Backups, a.root.save)
	}
	for _, c := range reply.Commands {
		act := c.Action
		switch act.Type {
		case "set_kind":
			cfg.kind, cfg.ctAutoinstall = act.Kind, act.CtAutoinstall
			err := a.root.save(*cfg)
			if err != nil {
				err = wrap(err, "applied, not persisted")
			}
			a.tell((*collector).resync)
			a.finish(c.ID, "kind set to "+act.Kind, err)
		case "set_dns":
			out, err := setDNS(cfg, act.Servers, a.root.save)
			a.finish(c.ID, out, err)
			if err == nil {
				// The restart gives every connection the new servers.
				a.tell(func(*collector) { a.restart = true })
			}
		case "power_off":
			// Here too: the battery does not wait for an upgrade to end.
			out, err := a.root.call(request{Op: "command", Action: &act, Sudo: c.Sudo}, nil, caller{}, scanLimit, nil)
			a.finish(c.ID, out, err)
		default:
			select {
			case jobs <- job{from, c}:
			default:
				a.finish(c.ID, "", errText("too many commands are waiting on this host"))
			}
		}
	}
}

// setDNS keeps the servers only if the monitor answers through them.
func setDNS(cfg *Config, servers []string, save func(Config) error) (string, error) {
	next := *cfg
	var err error
	if next.dns, err = parseDNS(strings.Join(servers, ",")); err != nil {
		return "", err
	}
	if !monitorReachable(&next) {
		return "", errText("the monitor was out of reach through these servers, nothing changed")
	}
	if err := save(next); err != nil {
		return "", wrap(err, "not saved")
	}
	names := strings.Join(next.dnsNames(), ", ")
	if names == "" {
		names = "the system's"
	}
	return "DNS set to " + names, nil
}
