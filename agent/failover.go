package main

import (
	"fmt"
	"net/url"
	"slices"
	"strings"
	"time"
)

// A monitor can have a stand-in: another one, often on the local network, that holds a copy of
// its hosts and takes over while it is out of reach. The monitor names them in its answers, and
// the agent keeps the list, as it is needed when the monitor no longer answers.

const (
	// The monitor itself has to be out of reach for this long: a restart is no reason to leave.
	failAfter = time.Minute
	// While on a stand-in, the monitor itself is asked this often whether it is back.
	retryFirst = time.Minute
	maxBackups = 4
)

// failover says which monitor the next report goes to: 0 is the one of NYX_URL, then its
// stand-ins in order.
type failover struct {
	at int
	// Since when the monitor itself fails, zero while it answers.
	since time.Time
	retry time.Time
}

// target is where the next report goes. `back` asks the monitor itself whether it answers again.
func (f *failover) target(now time.Time, backups int, back func() bool) int {
	if f.at > backups {
		f.at = 0 // the list got shorter
	}
	if f.at > 0 && !now.Before(f.retry) {
		f.retry = now.Add(retryFirst)
		if back() {
			return 0
		}
	}
	return f.at
}

// done takes in how the report to `to` went, and tells whether to send it again at once, to
// another monitor.
func (f *failover) done(now time.Time, to, backups int, err error) bool {
	switch {
	case err == nil && to == 0:
		*f = failover{}
	case err == nil:
		f.at = to
	case to == 0:
		if f.since.IsZero() {
			f.since = now
		}
		if f.at == 0 && backups > 0 && now.Sub(f.since) >= failAfter {
			f.at, f.retry = 1, now.Add(retryFirst)
		}
		return f.at > 0
	default:
		// A stand-in refuses while the monitor answers it: the next report tries that one again.
		f.at = (to + 1) % (backups + 1)
	}
	return false
}

// monitor gives the settings that reach the n-th monitor. A stand-in is called directly, never
// through the relay.
func (c Config) monitor(n int) *Config {
	if n > 0 && n <= len(c.backups) {
		c.url, c.relayKey, c.standIn = c.backups[n-1], "", true
	}
	return &c
}

// parseBackups reads the addresses of the stand-ins, commas or spaces between them.
func parseBackups(s string) ([]string, error) {
	return checkBackups(strings.FieldsFunc(s, func(r rune) bool { return r == ',' || r == ' ' }))
}

func checkBackups(l []string) ([]string, error) {
	var out []string
	for _, v := range l {
		v = strings.TrimRight(v, "/")
		u, err := url.Parse(v)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || strings.ContainsAny(v, ", \r\n") {
			return nil, fmt.Errorf("%q is not the address of a monitor", v)
		}
		if !slices.Contains(out, v) {
			out = append(out, v)
		}
	}
	return slices.Clip(out[:min(len(out), maxBackups)]), nil
}

// learn keeps the stand-ins the monitor named. Not saved, they still serve until a restart.
func (c *Config) learn(backups []string, save func(Config) error) {
	l, err := checkBackups(backups)
	if err != nil {
		logf("stand-ins refused: %v", err)
		return
	}
	if slices.Equal(l, c.backups) {
		return
	}
	c.backups = l
	logf("stand-ins of %s: %s", c.url, strings.Join(l, ", "))
	if err := save(*c); err != nil {
		logf("stand-ins not saved: %v", err)
	}
}
