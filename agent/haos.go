package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// Home Assistant OS: nothing installs on its read-only system, so the agent runs there as an
// app (add-on), in a container. What that container cannot see, it asks the Supervisor: the
// name and version of the system, the apps and what they use, the updates on offer, and Home
// Assistant's own log. CPU, memory, network and disks come from `/proc`, as anywhere.

const (
	haOptions = "/data/options.json"
	// What the apps use, where each answer costs the Supervisor a second of Docker's time.
	haStatsPeriod = 5 * time.Minute
	// Log lines older than this when the agent starts are left where they are.
	haLogBacklog = time.Hour
)

// haSupervisor is where the Supervisor answers; a variable for the tests.
var haSupervisor = "http://supervisor"

var haHTTP = &http.Client{Timeout: 30 * time.Second}

// onHaos tells whether the Supervisor of Home Assistant started this agent.
func onHaos() bool { return os.Getenv("SUPERVISOR_TOKEN") != "" }

func haCall(method, path, accept string, body any) ([]byte, error) {
	var in io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		in = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, haSupervisor+path, in)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+os.Getenv("SUPERVISOR_TOKEN"))
	req.Header.Set("Accept", accept)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := haHTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	out, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err == nil && res.StatusCode >= 300 {
		err = fmt.Errorf("the Supervisor answered %d: %s", res.StatusCode, tail(strings.TrimSpace(string(out))))
	}
	return out, err
}

// haGet reads the `data` of an answer.
func haGet(path string, into any) bool {
	b, err := haCall("GET", path, "application/json", nil)
	var r struct{ Data json.RawMessage }
	return err == nil && decode(string(b), &r) && decode(string(r.Data), into)
}

// --- settings ---

type haSettings struct {
	URL      string `json:"url"`
	Token    string `json:"token"`
	Key      string `json:"key"`
	Kind     string `json:"kind"`
	DNS      string `json:"dns,omitempty"`
	RelayKey string `json:"relay_key,omitempty"`
	Backups  string `json:"backup_urls,omitempty"`
}

// haEnv gives the app's settings under the names of the environment, which comes first.
func haEnv(options string, env func(string) string) func(string) string {
	var o haSettings
	decode(options, &o)
	named := map[string]string{"NYX_URL": o.URL, "NYX_TOKEN": o.Token, "NYX_KEY": o.Key, "NYX_KIND": o.Kind, "NYX_DNS": o.DNS, "NYX_RELAY_KEY": o.RelayKey, "NYX_BACKUP_URLS": o.Backups}
	return func(k string) string {
		if v := env(k); v != "" {
			return v
		}
		return strings.TrimSpace(named[k])
	}
}

// haSave keeps a change made from the monitor in the app's own settings: a file of the
// container would be lost with its next update.
func haSave(c Config) error {
	_, err := haCall("POST", "/addons/self/options", "application/json", map[string]any{"options": haSettings{c.url, c.token, c.key, c.kind, strings.Join(c.dnsNames(), ","), c.relayKey, strings.Join(c.backups, ",")}})
	return err
}

// haRestart starts the program again in place: the Supervisor leaves an app that ends stopped.
func haRestart() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	return syscall.Exec(exe, os.Args, os.Environ())
}

// --- what is running ---

type haInfo struct {
	Hostname string `json:"hostname"`
	OS       string `json:"operating_system"`
}

type haApp struct {
	Slug    string `json:"slug"`
	Name    string `json:"name"`
	State   string `json:"state"`
	Version string `json:"version"`
	Latest  string `json:"version_latest"`
	Update  bool   `json:"update_available"`
}

type haStats struct {
	CPU   float32 `json:"cpu_percent"`
	Used  uint64  `json:"memory_usage"`
	Limit uint64  `json:"memory_limit"`
}

// haos is what the collector keeps of the Supervisor between two reports.
type haos struct {
	info       haInfo
	infoEvery  every
	stats      map[string]haStats
	statsEvery every
	log, live  haLog
}

func newHaos() *haos {
	from := time.Now().Add(-haLogBacklog)
	return &haos{infoEvery: every{period: rarePeriod}, statsEvery: every{period: haStatsPeriod}, log: haLog{last: from}, live: haLog{last: from}}
}

// describe puts the system in place of the container's, whose image is Alpine.
func (h *haos) describe(r *Report) {
	if h.infoEvery.due() {
		var i haInfo
		if haGet("/info", &i) {
			h.info = i
		}
	}
	if h.info.Hostname != "" {
		r.Hostname = h.info.Hostname
	}
	r.OS = "Home Assistant"
	if h.info.OS != "" {
		r.OS = h.info.OS
	}
	r.Disks = haDisks(readFile("/proc/mounts"))
}

// haDisks is the data partition, which holds the apps, the database and the backups. The
// container sees it under each of the folders it is given, all of them the same one.
func haDisks(text string) []Disk {
	for l := range strings.Lines(text) {
		if f := strings.Fields(l); len(f) > 2 && f[1] == "/data" {
			if d, err := statfs("/data"); err == nil && d.Total > 0 {
				d.Mount, d.Fs, d.Device = "/mnt/data", f[2], f[0]
				return []Disk{d}
			}
		}
	}
	return []Disk{}
}

// haPath is where the Supervisor answers about a container of the list.
func haPath(slug string) string {
	switch slug {
	case "homeassistant":
		return "/core"
	case "supervisor":
		return "/supervisor"
	}
	return "/addons/" + url.PathEscape(slug)
}

// containers are Home Assistant, the Supervisor and the apps; nil when it does not answer.
func (h *haos) containers() []Container {
	var apps struct {
		Addons []haApp `json:"addons"`
	}
	var core, supervisor haApp
	if !haGet("/addons", &apps) || !haGet("/core/info", &core) || !haGet("/supervisor/info", &supervisor) {
		return nil
	}
	core.Slug, core.Name = "homeassistant", "Home Assistant"
	supervisor.Slug, supervisor.Name, supervisor.State = "supervisor", "Supervisor", "started"
	// The Supervisor does not say whether the core runs: that it gives its figures does.
	core.State = "stopped"
	l := append([]haApp{core, supervisor}, apps.Addons...)
	if h.statsEvery.due() {
		h.stats = haAllStats(l)
	}
	if _, ok := h.stats[core.Slug]; ok {
		l[0].State = "started"
	}
	return haContainers(l, h.stats)
}

func haAllStats(l []haApp) map[string]haStats {
	out := map[string]haStats{}
	var mu sync.Mutex
	var wg sync.WaitGroup
	slots := make(chan struct{}, 4) // each holds a worker of a small machine
	for _, a := range l {
		if a.State != "started" && a.Slug != "homeassistant" {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			slots <- struct{}{}
			defer func() { <-slots }()
			var s haStats
			if haGet(haPath(a.Slug)+"/stats", &s) {
				mu.Lock()
				out[a.Slug] = s
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	return out
}

func haContainers(l []haApp, stats map[string]haStats) []Container {
	out := make([]Container, 0, len(l))
	for _, a := range l {
		c := Container{Name: a.Slug, Image: strings.TrimSpace(a.Name + " " + a.Version), State: "exited", Status: "Exited (0)", ID: a.Slug}
		switch a.State {
		case "started", "startup":
			s := stats[a.Slug]
			c.State, c.Status, c.CPUPct, c.MemUsed, c.MemLimit = "running", "Up", s.CPU, s.Used, s.Limit
		case "error":
			// In Docker's words, which is how the monitor knows a container that failed.
			c.Status = "Exited (1)"
		}
		out = append(out, c)
	}
	return out
}

// haContainer starts, stops or restarts an app or Home Assistant, or reads its last lines.
func haContainer(op, slug string) (string, error) {
	if !containerName.MatchString(slug) {
		return "", errText("invalid container name")
	}
	switch op {
	case "logs":
		b, err := haCall("GET", haPath(slug)+"/logs", "text/plain", nil)
		return ansi.ReplaceAllString(string(b), ""), err
	case "start", "stop", "restart":
		if slug == "supervisor" && op != "restart" {
			return "", errText("the Supervisor runs Home Assistant and can only be restarted")
		}
		_, err := haCall("POST", haPath(slug)+"/"+op, "application/json", nil)
		return op + " done", err
	}
	return "", errText("unknown operation")
}

// --- updates ---

// haUpdates are those the Supervisor offers: the system, Home Assistant, itself and the apps.
// Nil when it does not answer.
func haUpdates() []PackageUpdate {
	l := make([]haApp, 3)
	for i, s := range [][2]string{{"/os/info", "Home Assistant OS"}, {"/core/info", "Home Assistant"}, {"/supervisor/info", "Supervisor"}} {
		if !haGet(s[0], &l[i]) {
			return nil
		}
		l[i].Name = s[1]
	}
	var apps struct {
		Addons []haApp `json:"addons"`
	}
	if !haGet("/addons", &apps) {
		return nil
	}
	return haOffered(append(l, apps.Addons...))
}

func haOffered(l []haApp) []PackageUpdate {
	out := []PackageUpdate{}
	for _, a := range l {
		if a.Update && a.Latest != "" {
			out = append(out, PackageUpdate{Name: a.Name, Version: a.Latest})
		}
	}
	return out
}

// --- logs ---

var (
	ansi = regexp.MustCompile("\x1b\\[[0-9;]*m")
	// `2026-12-30 12:00:00.123 WARNING (MainThread) [homeassistant.components.mqtt] Lost`
	haLine  = regexp.MustCompile(`^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}) (DEBUG|INFO|WARNING|ERROR|CRITICAL) \([^)]*\) \[([^\]]+)\] (.*)$`)
	haLevel = map[string]int{"CRITICAL": 2, "ERROR": 3, "WARNING": 4, "INFO": 6, "DEBUG": 7}
)

// haLog reads Home Assistant's log, from the line after the last one given.
type haLog struct{ last time.Time }

func (h *haLog) read(priority int) []string {
	b, err := haCall("GET", "/core/logs", "text/plain", nil)
	if err != nil {
		return nil
	}
	return h.parse(string(b), priority)
}

// parse keeps the lines up to this priority, as the journal's. A trace has no date of its own:
// the line before it, which says what failed, is enough.
func (h *haLog) parse(text string, priority int) (out []string) {
	last := h.last
	for l := range strings.Lines(ansi.ReplaceAllString(text, "")) {
		m := haLine.FindStringSubmatch(strings.TrimRight(l, "\r\n"))
		if m == nil {
			continue
		}
		at, err := time.ParseInLocation("2006-01-02 15:04:05.000", m[1], time.Local)
		if err != nil || !at.After(h.last) {
			continue
		}
		if at.After(last) {
			last = at
		}
		if level := haLevel[m[2]]; level <= priority {
			line := []rune(strconv.FormatInt(at.Unix(), 10) + " <" + strconv.Itoa(level) + "> " + m[3] + ": " + strings.Join(strings.Fields(m[4]), " "))
			out = append(out, string(line[:min(len(line), maxLogLine)]))
		}
	}
	h.last = last
	return out
}
