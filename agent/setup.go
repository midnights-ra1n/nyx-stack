package main

import (
	"cmp"
	"embed"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// What root prepares on a host so that the agent needs no right: its user, its two services and
// who may read its settings. Run by the installer and the package, and by an agent of before,
// which ran as root, the first time this version starts in its place.

const (
	agentName  = "nyx-agent"
	helperName = "nyx-agent-helper"
	etcUnits   = "/etc/systemd/system/"
	pkgUnits   = "/usr/lib/systemd/system/"
	dropIn     = etcUnits + agentName + ".service.d/50-nyx-sandbox.conf"
	// The version that last tried to move this host since it started.
	movedFile = "/run/nyx-agent-moved"
	// Tells the units written here from those of an admin.
	unitMark = "# Written by `nyx-agent setup`: put your changes in `systemctl edit`, not here.\n"
)

// Copies of packaging/systemd, as Go embeds nothing from outside its module. A test compares them.
//
//go:embed units
var units embed.FS

func helperInstalled() bool {
	return exists(pkgUnits+helperName+".service") || exists(etcUnits+helperName+".service")
}

// setup prepares the host. `moving` is for an agent that ran as root until now: should the new
// way fail, it goes on as before rather than leave the host without an agent.
func setup(config string, moving bool) error {
	err := prepare(config)
	// Before the services are there, the one of before is as it was.
	if err == nil || !moving || !unitIsNew() {
		return err
	}
	keep := writeDropIn(asRoot)
	sh("systemctl", "restart", agentName)
	return errors.Join(wrap(err, "the agent still runs as root, run `nyx-agent setup` once this is solved"), keep)
}

// prepare leaves the services for last: whatever fails before them changes nothing of how the
// agent runs.
func prepare(config string) error {
	if os.Geteuid() != 0 {
		return errText("run this as root")
	}
	if !exists("/run/systemd/system") {
		return errText("this needs systemd: elsewhere, `nyx-agent run` does it all alone")
	}
	gid, err := makeUser()
	if err != nil {
		return err
	}
	if truenasVersion() != "" && filepath.Dir(config) != filepath.Dir(defaultPath) {
		if err := truenasHook(config); err != nil {
			return err
		}
	}
	key, err := newGate(config).describe()
	if err != nil {
		return err
	}
	configured := exists(config)
	if configured {
		if err := openSettings(config, gid); err != nil {
			return err
		}
	}
	if err := writeUnits(config); err != nil {
		return err
	}
	if _, err := sh("systemctl", "enable", helperName, agentName); err != nil {
		return err
	}
	if !configured {
		fmt.Println("no settings yet: run `nyx-agent configure`, then `systemctl start nyx-agent`")
		return nil
	}
	if _, err := sh("systemctl", "restart", helperName); err != nil {
		return err
	}
	if err := startAgent(); err != nil {
		return err
	}
	fmt.Println("nyx-agent runs as its own user. Key that sudo passwords are sealed for:", fingerprint(key.Key))
	return nil
}

// setupOnce moves an agent of before, which systemd starts as root, to its two services. In a
// unit of its own, as it restarts this one. The service of before can come back after the move, as
// with the installer of an older version: what tells is that service, not whether a helper is there.
// Once for each start of the host and version, as a service root keeps for itself would loop.
func setupOnce(config string) {
	if os.Geteuid() != 0 || os.Getenv("INVOCATION_ID") == "" || onHaos() || !exists("/run/systemd/system") || unitIsNew() || readFile(movedFile) == version {
		return
	}
	err := replaceFile(movedFile, []byte(version), 0o600, -1)
	if err != nil {
		logf("still running as root: %v", err)
		return
	}
	exe, err := os.Executable()
	if err == nil {
		_, err = sh("systemd-run", "--collect", "--no-block", "--unit=nyx-agent-setup", exe, "setup", "--moving", "--config", config)
	}
	if err != nil {
		logf("still running as root, `nyx-agent setup` could not start: %v", err)
		return
	}
	logf("moving to a user without rights: see `journalctl -u nyx-agent-setup`")
}

// unitIsNew tells whether the service in force is one that gives the agent its own user.
func unitIsNew() bool {
	for _, dir := range []string{etcUnits, pkgUnits} {
		if text := readFile(dir + agentName + ".service"); text != "" {
			return strings.Contains(text, "\nUser="+agentName+"\n")
		}
	}
	return false
}

// makeUser makes the user of the agent, and gives its group.
func makeUser() (gid int, err error) {
	if _, _, err := agentUser(); err != nil {
		if _, err := sh("useradd", "--system", "--user-group", "--no-create-home", "--home-dir", "/nonexistent", "--shell", "/usr/sbin/nologin", agentName); err != nil {
			return 0, err
		}
	}
	// It reads the journal. Not in the unit: a group that is missing would stop it from starting.
	if _, err := sh("getent", "group", "systemd-journal"); err == nil {
		if _, err := sh("usermod", "-aG", "systemd-journal", agentName); err != nil {
			return 0, err
		}
	}
	_, gid, err = agentUser()
	return gid, err
}

// writeUnits brings the services to this version. Those of a package are its own: what was
// written here before it came then goes.
func writeUnits(config string) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	packaged, changed := exists(pkgUnits+helperName+".service"), false
	for _, name := range []string{helperName, agentName} {
		path := etcUnits + name + ".service"
		old := readFile(path)
		switch want := unitFor(name, exe, config); {
		case packaged && strings.HasPrefix(old, strings.TrimSpace(unitMark)):
			err, changed = os.Remove(path), true
		case !packaged && old != strings.TrimSpace(want):
			err, changed = replaceFile(path, []byte(want), 0o644, -1), true
		}
		if err != nil {
			return err
		}
	}
	if changed {
		_, err = sh("systemctl", "daemon-reload")
	}
	return err
}

// unitFor is the unit of the package, for where this agent and its settings are.
func unitFor(name, exe, config string) string {
	b, _ := units.ReadFile("units/" + name + ".service") // embedded: always there
	flag := ""
	if config != defaultPath {
		flag = " --config " + config
	}
	var out strings.Builder
	out.WriteString(unitMark)
	for l := range strings.Lines(string(b)) {
		if rest, ok := strings.CutPrefix(l, "ExecStart=/usr/bin/nyx-agent"); ok {
			l = "ExecStart=" + exe + strings.TrimSuffix(rest, "\n") + flag + "\n"
		}
		out.WriteString(strings.ReplaceAll(l, "ConditionPathExists="+defaultPath, "ConditionPathExists="+config))
	}
	return out.String()
}

// openSettings lets the agent read its settings, and only read them.
func openSettings(config string, gid int) error {
	dir := filepath.Dir(config)
	fi, err := os.Stat(dir)
	if err != nil {
		return err
	}
	if fi.Mode().Perm()&1 == 0 {
		if err := os.Chmod(dir, fi.Mode().Perm()|1); err != nil {
			return err
		}
	}
	return errors.Join(os.Chown(config, 0, gid), os.Chmod(config, 0o640))
}

// Each step takes a part of the sandbox away: an LXC container without nesting cannot mount
// what systemd needs for it. The user without rights, the system call filter and the rest stay.
var sandboxes = []string{
	"",
	"ProtectSystem=no\nProtectHome=no\nPrivateTmp=no\nProtectProc=default\nProtectKernelTunables=no\nProtectKernelModules=no\nProtectKernelLogs=no\nProtectControlGroups=no\nProtectClock=no\nProtectHostname=no\nDevicePolicy=auto\nDeviceAllow=\n",
}

// asRoot is the way back to an agent that runs as root: with what root may do, which the service
// takes away.
var asRoot = sandboxes[1] + "User=root\nGroup=root\nCapabilityBoundingSet=~\n"

// startAgent starts the service and sees it stay up, with the tightest sandbox that works here.
func startAgent() error {
	status := ""
	for _, s := range sandboxes {
		if err := writeDropIn(s); err != nil {
			return err
		}
		sh("systemctl", "reset-failed", agentName)
		sh("systemctl", "restart", agentName)
		time.Sleep(4 * time.Second)
		out, _ := sh("systemctl", "show", "-p", "SubState", "-p", "ExecMainStatus", agentName)
		if strings.Contains(out, "SubState=running") {
			return nil
		}
		status = strings.TrimSpace(after(strings.FieldsFunc(out, func(r rune) bool { return r == '=' || r == '\n' }), "ExecMainStatus"))
		// 200 and up is systemd that could not prepare the process; below, the agent's own word.
		if number(status) < 200 {
			break
		}
	}
	return errText("nyx-agent does not stay up (status %s): see `journalctl -u nyx-agent`", cmp.Or(status, "unknown"))
}

// writeDropIn loosens the service by these settings, or not at all.
func writeDropIn(settings string) error {
	err := removeFile(dropIn)
	if settings != "" {
		err = errors.Join(os.MkdirAll(filepath.Dir(dropIn), 0o755), replaceFile(dropIn, []byte("# Written by `nyx-agent setup`: this system refused the service as it is.\n[Service]\n"+settings), 0o644, -1))
	}
	if err == nil {
		_, err = sh("systemctl", "daemon-reload")
	}
	return err
}

// --- TrueNAS ---

const hookName = "Nyx agent"

// truenasHook: an upgrade of TrueNAS brings a new system without the services, so a Post Init
// script puts them back at each boot.
func truenasHook(config string) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(defaultPath), 0o755); err != nil {
		return err
	}
	if err := errors.Join(removeFile(defaultPath), os.Symlink(config, defaultPath)); err != nil {
		return err
	}
	script := filepath.Join(filepath.Dir(config), "start.sh")
	// Renamed into place: this may run from the very script. Moving, as at boot an agent that runs
	// as root beats none.
	if err := replaceFile(script, []byte("#!/bin/sh\nexec '"+exe+"' setup --moving --config '"+config+"'\n"), 0o755, -1); err != nil {
		return err
	}
	if l, ok := truenasHooks(); ok && len(l) == 0 {
		_, err = sh("midclt", "call", "initshutdownscript.create", fmt.Sprintf(`{"type": "SCRIPT", "script": %q, "when": "POSTINIT", "enabled": true, "comment": %q}`, script, hookName))
	}
	return err
}

func truenasHooks() (ids []int64, ok bool) {
	out, _ := within(30, "midclt", "call", "initshutdownscript.query", fmt.Sprintf(`[["comment", "=", %q]]`, hookName))
	var l []struct{ ID int64 }
	ok = decode(out, &l)
	for _, s := range l {
		ids = append(ids, s.ID)
	}
	return ids, ok
}

// --- removal ---

// Run in each container, where the binary is in one of two places.
const removeInCt = `for b in /usr/local/bin/nyx-agent /usr/bin/nyx-agent; do [ -x "$b" ] && exec "$b" uninstall; done; true`

// uninstall removes everything the installer or the package put on the host.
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
	sh("systemctl", "disable", "--now", agentName)
	sh("systemctl", "disable", "--now", helperName)
	if err := removeConfig(config); err != nil {
		return err
	}
	for _, left := range []string{fwSnapshot, gateMemory, movedFile} {
		if err := removeFile(left); err != nil {
			return err
		}
	}
	os.RemoveAll(helperDir)
	os.Remove("/var/lib/nyx-agent")      // only when no container was being made again
	os.Remove(filepath.Dir(defaultPath)) // only when no server uses it
	// On TrueNAS the agent, its settings and its start script share one folder of a data pool.
	dir := filepath.Dir(exe)
	units := cmp.Or(removeFile(etcUnits+agentName+".service"), removeFile(etcUnits+helperName+".service"), removeFile(dropIn))
	switch {
	case truenasVersion() != "" && exists(dir+"/start.sh"):
		if l, _ := truenasHooks(); len(l) > 0 {
			for _, id := range l {
				sh("midclt", "call", "initshutdownscript.delete", fmt.Sprint(id))
			}
		}
		if err := cmp.Or(units, removeFile(defaultPath), os.RemoveAll(dir)); err != nil {
			return err
		}
		os.Remove(filepath.Dir(defaultPath))
	case dir == "/usr/bin":
		tool := []string{"dpkg", "--purge", agentName}
		if !installed("dpkg") {
			tool = []string{"rpm", "-e", agentName}
		}
		if _, err := sh(tool[0], tool[1:]...); err != nil {
			return err
		}
	default:
		if err := cmp.Or(units, removeFile(exe)); err != nil {
			return err
		}
	}
	os.Remove(filepath.Dir(dropIn)) // only when nobody else put anything there
	sh("systemctl", "daemon-reload")
	if _, _, err := agentUser(); err == nil {
		sh("userdel", agentName)
	}
	fmt.Println("nyx-agent removed. To also forget the host, delete it in the monitor.")
	return nil
}

func removeFile(path string) error {
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

// removeConfig takes the settings and what the helper keeps next to them. `/etc/nyx` is shared
// with the servers on a host that runs both, so it only goes if empty.
func removeConfig(path string) error {
	dir := filepath.Dir(path)
	if err := cmp.Or(removeFile(path), removeFile(filepath.Join(dir, sudoKey)), removeFile(filepath.Join(dir, allowFile))); err != nil {
		return err
	}
	os.Remove(dir)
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
