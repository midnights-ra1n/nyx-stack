package main

import (
	"os/exec"
	"strings"
	"testing"
	"time"
)

// On a real Linux, as in CI: the collector against the kernel and systemd themselves.

func TestTheRealMachine(t *testing.T) {
	c := newCollector(newRoot(""))
	cfg := &Config{kind: kindVM}
	c.report(cfg)
	time.Sleep(1100 * time.Millisecond)
	r := c.report(cfg)
	if r.Hostname == "" || r.Kernel == "" || r.UptimeS == 0 || r.MemTotal == 0 || r.MemUsed == 0 || r.MemUsed > r.MemTotal || r.CPUs == 0 || len(r.Disks) == 0 || !strings.HasPrefix(r.OS, "Linux (") {
		t.Errorf("a figure is missing: %s", js(r))
	}
	if r.CPUPct < 0 || r.CPUPct > 100 {
		t.Error("cpu", r.CPUPct)
	}
	for _, d := range r.Disks {
		if d.Used > d.Total {
			t.Error("disk", d)
		}
	}
}

func TestTheRealSystemd(t *testing.T) {
	if !exists("/run/systemd/system") {
		t.Skip("no systemd here")
	}
	s := newServices()
	l := s.read(bootTime())
	if len(l) < 5 {
		t.Fatal("services:", js(l))
	}
	running := 0
	for _, x := range l {
		if x.Sub != "running" {
			continue
		}
		running++
		if x.Pid == 0 || x.Mem == 0 || x.Since < int64(bootTime()) || x.Path == "" && x.Kind == "" {
			t.Errorf("incomplete: %+v", x)
		}
		out, _ := exec.Command("systemctl", "show", "-p", "MainPID", "--value", x.Name+".service").Output()
		if got := number(strings.TrimSpace(string(out))); got != uint64(x.Pid) {
			t.Logf("%s: pid %d, systemctl says %d", x.Name, x.Pid, got) // it may have restarted
		}
	}
	if running == 0 {
		t.Error("nothing runs?")
	}
	start := time.Now()
	s.read(bootTime())
	t.Logf("%d services, %d running, read again in %s", len(l), running, time.Since(start))
}

// BenchmarkServices is the cost of one minute's reading; `systemctl show`, which it replaced,
// makes systemd itself work for about as long as it runs.
func BenchmarkServices(b *testing.B) {
	if !exists("/run/systemd/system") {
		b.Skip("no systemd here")
	}
	s := newServices()
	s.read(0)
	for b.Loop() {
		s.read(0)
	}
}
