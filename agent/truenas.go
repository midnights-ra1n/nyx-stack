package main

import (
	"cmp"
	"slices"
	"strings"
)

// TrueNAS SCALE: what only its middleware knows, asked through `midclt` every few minutes.
// Pools, datasets, SMART and apps come from the same tools as on any Linux host, which cost far
// less than a call to the middleware.

// truenasVersion is `25.04.2` on TrueNAS SCALE, empty elsewhere.
func truenasVersion() string {
	if !exists("/usr/bin/midclt") {
		return ""
	}
	return readFile("/etc/version")
}

func middleware(method string, into any) bool {
	out, err := within(30, "midclt", "call", method)
	return err == nil && decode(out, into)
}

// nasDate is `{"$date": ms}`, as the middleware sends dates.
type nasDate struct {
	Ms int64 `json:"$date"`
}

type nasAlert struct {
	Level     string `json:"level"`
	Klass     string `json:"klass"`
	Formatted string `json:"formatted"`
	Text      string `json:"text"`
	Dismissed bool   `json:"dismissed"`
}

type nasState struct {
	State    string  `json:"state"`
	Datetime nasDate `json:"datetime"`
	Finished nasDate `json:"time_finished"`
	Error    string  `json:"error"`
}

type nasTask struct {
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Dataset     string   `json:"dataset"`
	Schema      string   `json:"naming_schema"`
	Enabled     *bool    `json:"enabled"`
	State       nasState `json:"state"`
	Job         nasState `json:"job"`
}

// scanTruenas gives nil when the middleware does not answer, so the monitor keeps what it knew.
func scanTruenas(version string) *TrueNas {
	var alerts []nasAlert
	if !middleware("alert.list", &alerts) {
		return nil
	}
	t := &TrueNas{Version: version, Alerts: nasAlerts(alerts)}
	for _, q := range [][2]string{{"replication", "replication.query"}, {"snapshot", "pool.snapshottask.query"}, {"cloudsync", "cloudsync.query"}} {
		var tasks []nasTask
		if middleware(q[1], &tasks) {
			t.Tasks = append(t.Tasks, nasTasks(q[0], tasks)...)
		}
	}
	return t
}

func nasAlerts(l []nasAlert) (out []NasAlert) {
	for _, a := range l {
		if !a.Dismissed {
			out = append(out, NasAlert{a.Level, a.Klass, strings.Join(strings.Fields(cmp.Or(a.Formatted, a.Text)), " ")})
		}
	}
	slices.SortFunc(out, func(a, b NasAlert) int { return cmp.Or(cmp.Compare(a.Klass, b.Klass), cmp.Compare(a.Text, b.Text)) })
	return out
}

func nasTasks(kind string, l []nasTask) (out []NasTask) {
	for _, t := range l {
		name, s, at := t.Name, t.State, t.State.Datetime
		switch kind {
		case "snapshot":
			name = t.Dataset + " (" + t.Schema + ")"
		case "cloudsync":
			name, s, at = t.Description, t.Job, t.Job.Finished
		}
		out = append(out, NasTask{kind, name, t.Enabled == nil || *t.Enabled, s.State, at.Ms / 1000, s.Error})
	}
	return out
}

// truenasUpdate is a TrueNAS release on offer, as the one "package" of the appliance: its
// packages come with it.
func truenasUpdate() []PackageUpdate {
	var u struct{ Status, Version string }
	if middleware("update.check_available", &u) && u.Status == "AVAILABLE" {
		return []PackageUpdate{{Name: "TrueNAS", Version: u.Version}}
	}
	return []PackageUpdate{}
}
