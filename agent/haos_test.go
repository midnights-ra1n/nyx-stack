package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// supervisor answers as Home Assistant's, and keeps what it was told.
func supervisor(t *testing.T, answers map[string]string) *[]string {
	t.Helper()
	var told []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer sup" {
			http.Error(w, "no", 401)
			return
		}
		if r.Method == "POST" {
			b, _ := io.ReadAll(r.Body)
			told = append(told, strings.TrimSpace(r.URL.Path+" "+string(b)))
		}
		a, ok := answers[r.URL.Path]
		if !ok && r.Method != "POST" {
			http.Error(w, "unknown", 404)
			return
		}
		io.WriteString(w, a)
	}))
	before := haSupervisor
	haSupervisor = srv.URL
	t.Setenv("SUPERVISOR_TOKEN", "sup")
	t.Cleanup(func() { srv.Close(); haSupervisor = before })
	return &told
}

func TestTheAppsSettingsAreTheAgents(t *testing.T) {
	env := haEnv(`{"url":"https://m/ ","token":"t","key":"k","kind":"physical","dns":"1.1.1.1"}`, func(k string) string { return map[string]string{"NYX_KEY": "other"}[k] })
	c, err := parseConfig("x", "", env)
	eq(t, []any{c.url, c.token, c.key, c.kind, c.dnsNames()}, []any{"https://m", "t", "other", "physical", []string{"1.1.1.1"}}, err)
	told := supervisor(t, nil)
	if err := c.save(); err != nil {
		t.Fatal(err)
	}
	eq(t, *told, []string{`/addons/self/options {"options":{"url":"https://m","token":"t","key":"other","kind":"physical","dns":"1.1.1.1"}}`})
}

func TestTheSupervisorTellsWhatRuns(t *testing.T) {
	supervisor(t, map[string]string{
		"/addons":                      `{"result":"ok","data":{"addons":[{"slug":"core_mosquitto","name":"Mosquitto broker","state":"started","version":"6.5","version_latest":"6.6","update_available":true},{"slug":"a_z2m","name":"Zigbee2MQTT","state":"error","version":"2"},{"slug":"core_ssh","name":"SSH","state":"stopped","version":"1"}]}}`,
		"/core/info":                   `{"data":{"version":"2026.12.1","version_latest":"2026.12.1","update_available":false}}`,
		"/supervisor/info":             `{"data":{"version":"2026.12","version_latest":"2026.12","update_available":false}}`,
		"/os/info":                     `{"data":{"version":"14.0","version_latest":"14.1","update_available":true}}`,
		"/core/stats":                  `{"data":{"cpu_percent":3.5,"memory_usage":500,"memory_limit":4000}}`,
		"/supervisor/stats":            `{"data":{"cpu_percent":0.5,"memory_usage":50,"memory_limit":4000}}`,
		"/addons/core_mosquitto/stats": `{"data":{"cpu_percent":0.1,"memory_usage":5,"memory_limit":4000}}`,
	})
	eq(t, newHaos().containers(), []Container{
		{Name: "homeassistant", Image: "Home Assistant 2026.12.1", State: "running", Status: "Up", ID: "homeassistant", CPUPct: 3.5, MemUsed: 500, MemLimit: 4000},
		{Name: "supervisor", Image: "Supervisor 2026.12", State: "running", Status: "Up", ID: "supervisor", CPUPct: 0.5, MemUsed: 50, MemLimit: 4000},
		{Name: "core_mosquitto", Image: "Mosquitto broker 6.5", State: "running", Status: "Up", ID: "core_mosquitto", CPUPct: 0.1, MemUsed: 5, MemLimit: 4000},
		{Name: "a_z2m", Image: "Zigbee2MQTT 2", State: "exited", Status: "Exited (1)", ID: "a_z2m"},
		{Name: "core_ssh", Image: "SSH 1", State: "exited", Status: "Exited (0)", ID: "core_ssh"},
	})
	eq(t, haUpdates(), []PackageUpdate{{Name: "Home Assistant OS", Version: "14.1"}, {Name: "Mosquitto broker", Version: "6.6"}})
}

func TestASilentSupervisorChangesNothing(t *testing.T) {
	supervisor(t, nil)
	h := newHaos()
	eq(t, []any{h.containers() == nil, haUpdates() == nil, h.log.read(4) == nil}, []any{true, true, true})
	r := &Report{Hostname: "container"}
	h.describe(r)
	eq(t, []any{r.Hostname, r.OS}, []any{"container", "Home Assistant"})
}

func TestAppsAreDrivenThroughTheSupervisor(t *testing.T) {
	told := supervisor(t, map[string]string{"/core/logs": "\x1b[32mhello\x1b[0m\n"})
	out, err := haContainer("logs", "homeassistant")
	eq(t, out, "hello\n", err)
	for _, c := range [][2]string{{"restart", "homeassistant"}, {"stop", "core_ssh"}} {
		if _, err := haContainer(c[0], c[1]); err != nil {
			t.Error(err)
		}
	}
	eq(t, *told, []string{"/core/restart", "/addons/core_ssh/stop"})
	for _, c := range [][2]string{{"stop", "supervisor"}, {"start", "../host/reboot"}, {"remove", "core_ssh"}} {
		if _, err := haContainer(c[0], c[1]); err == nil {
			t.Error("accepted", c)
		}
	}
}

func TestHomeAssistantsLogGivesEachLineOnce(t *testing.T) {
	day := time.Date(2026, 12, 30, 0, 0, 0, 0, time.Local)
	h := haLog{last: day}
	text := "2026-12-29 23:00:00.000 ERROR (MainThread) [old] before\n\x1b[33m2026-12-30 12:00:00.100 WARNING (MainThread) [homeassistant.components.mqtt] Lost   it\x1b[0m\nTraceback:\n  File x\n2026-12-30 12:00:00.200 INFO (SyncWorker_1) [homeassistant.core] fine\n"
	want := time.Date(2026, 12, 30, 12, 0, 0, 0, time.Local).Unix()
	eq(t, h.parse(text, 4), []string{js(want) + " <4> homeassistant.components.mqtt: Lost it"})
	eq(t, h.parse(text, 7) == nil, true, "already given")
	eq(t, len(h.parse(text+"2026-12-30 12:00:01.000 ERROR (MainThread) [x] new\n", 4)), 1)
}
