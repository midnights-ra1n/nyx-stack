package main

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestReportsMoveToTheStandInAndBack(t *testing.T) {
	var f failover
	start := time.Now()
	at := func(s int) time.Time { return start.Add(time.Duration(s) * time.Second) }
	never, always, down := func() bool { return false }, func() bool { return true }, errors.New("down")

	eq(t, f.done(at(0), 0, 1, down), false, "one failure may be a restart")
	eq(t, f.done(at(45), 0, 1, down), false)
	eq(t, f.target(at(60), 1, never), 0)
	eq(t, f.done(at(60), 0, 1, down), true, "a minute: sent again at once, to the stand-in")
	eq(t, f.target(at(60), 1, never), 1)
	eq(t, f.done(at(60), 1, 1, nil), false)
	eq(t, f.target(at(75), 1, always), 1, "not asked before a minute")
	eq(t, f.target(at(121), 1, never), 1, "still out of reach")
	eq(t, f.target(at(150), 1, always), 1)
	eq(t, f.target(at(182), 1, always), 0)
	eq(t, f.done(at(182), 0, 1, down), true, "it answered, then failed: back to the stand-in")
	eq(t, f.target(at(183), 1, never), 1)
	eq(t, f.target(at(250), 1, always), 0)
	eq(t, f.done(at(250), 0, 1, nil), false)
	eq(t, f, failover{})
}

func TestAStandInThatRefusesSendsTheAgentBack(t *testing.T) {
	now, never, down := time.Now(), func() bool { return false }, errors.New("503")
	f := failover{at: 1, since: now.Add(-time.Hour), retry: now.Add(time.Minute)}
	eq(t, f.done(now, 1, 2, down), false)
	eq(t, f.target(now, 2, never), 2, "the next stand-in")
	eq(t, f.done(now, 2, 2, down), false)
	eq(t, f.target(now, 2, never), 0, "then the monitor itself")
	eq(t, f.done(now, 0, 2, down), true, "which had its minute long ago")
	f = failover{at: 2}
	eq(t, f.target(now, 1, never), 0, "a shorter list")
	f = failover{}
	eq(t, f.done(now, 0, 0, down), false)
	eq(t, f.done(now.Add(time.Hour), 0, 0, down), false, "nowhere to go")
}

func TestStandInsAreKeptInTheFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "agent.conf")
	none := func(string) string { return "" }
	c, err := parseConfig(path, "NYX_URL=https://vps\nNYX_TOKEN=t\nNYX_KEY=k\nNYX_RELAY_KEY="+strings.Repeat("ab", 32)+"\n", none)
	eq(t, len(c.backups), 0, err)
	c.learn([]string{"http://192.168.1.10:8081/", "http://192.168.1.10:8081"}, Config.save)
	again, err := parseConfig(path, readFile(path), none)
	eq(t, again.backups, []string{"http://192.168.1.10:8081"}, err)
	eq(t, []string{again.monitor(1).url, again.monitor(1).relayKey, again.monitor(0).url}, []string{"http://192.168.1.10:8081", "", "https://vps"})
	eq(t, again.url, "https://vps", "only a copy points at the stand-in")
	c.learn([]string{"http://x\nNYX_KEY=stolen"}, Config.save)
	eq(t, c.backups, again.backups, "a bad list changes nothing")
	c.learn([]string{}, Config.save)
	eq(t, strings.Contains(readFile(path), "BACKUP"), false)
}
