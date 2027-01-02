package main

import (
	"errors"
	"fmt"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

const defaultPath = "/etc/nyx/agent.conf"

// Config is a `KEY=VALUE` file, overridable by `NYX_*` environment variables so that the
// same binary works from systemd, Ansible and Docker.
type Config struct {
	path, url, token, key, kind string
	ctAutoinstall               bool
	// Servers that resolve the monitor's name; empty means the system's.
	dns []netip.Addr
	// Where to serve Prometheus metrics, off when unset, and the bearer token asked of
	// scrapers, required off loopback.
	metricsListen netip.AddrPort
	metricsToken  string
	// Seals every call for a monitor behind the Cloudflare relay; empty when direct.
	relayKey string
	// Addresses of the monitors that stand in for this one, see failover.go.
	backups []string
	// Set on a copy of the settings that points at one of them.
	standIn bool
}

func loadConfig(path string) (Config, error) {
	file, err := os.ReadFile(path) // the environment may hold everything
	if os.IsPermission(err) {
		return Config{}, wrap(err, "the agent may not read its settings, `sudo nyx-agent setup` solves it")
	}
	if onHaos() {
		return parseConfig(path, string(file), haEnv(readFile(haOptions), os.Getenv))
	}
	return parseConfig(path, string(file), os.Getenv)
}

func parseConfig(path, file string, env func(string) string) (Config, error) {
	get := func(k string) string {
		if v := env(k); v != "" {
			return v
		}
		for l := range strings.Lines(file) {
			if n, v, ok := strings.Cut(strings.TrimSpace(l), "="); ok && n == k {
				return v
			}
		}
		return ""
	}
	c := Config{path: path, url: strings.TrimRight(get("NYX_URL"), "/"), token: get("NYX_TOKEN"), key: get("NYX_KEY"), kind: get("NYX_KIND"),
		ctAutoinstall: get("NYX_CT_AUTOINSTALL") == "1" || get("NYX_CT_AUTOINSTALL") == "true", metricsToken: get("NYX_METRICS_TOKEN"), relayKey: get("NYX_RELAY_KEY")}
	for _, need := range [][2]string{{"NYX_URL", c.url}, {"NYX_TOKEN", c.token}, {"NYX_KEY", c.key}} {
		if need[1] == "" {
			return c, fmt.Errorf("%s missing in %s and environment", need[0], path)
		}
	}
	if c.kind == "" {
		c.kind = kindVM
	}
	var err error
	if c.dns, err = parseDNS(get("NYX_DNS")); err != nil {
		return c, err
	}
	if c.backups, err = parseBackups(get("NYX_BACKUP_URLS")); err != nil {
		return c, err
	}
	if v := get("NYX_METRICS_LISTEN"); v != "" {
		if c.metricsListen, err = netip.ParseAddrPort(v); err != nil {
			return c, fmt.Errorf("NYX_METRICS_LISTEN %q is not an address:port", v)
		}
		if !c.metricsListen.Addr().IsLoopback() && len(c.metricsToken) < 16 {
			return c, errors.New("NYX_METRICS_TOKEN of 16 characters or more is required when NYX_METRICS_LISTEN is not a loopback address")
		}
	}
	return c, c.check()
}

func (c Config) check() error {
	if !kindOK(c.kind) {
		return fmt.Errorf("unknown deployment type %q", c.kind)
	}
	if c.relayKey != "" && relayCipher(c.relayKey) == nil {
		return errors.New("the relay key must be 64 hexadecimal characters")
	}
	// A line break would add settings of its own to the file.
	if strings.ContainsAny(c.url+c.token+c.key+c.metricsToken+strings.Join(c.dnsNames(), "")+strings.Join(c.backups, ""), "\r\n") {
		return errors.New("a setting holds a line break")
	}
	return nil
}

func configFromFlags(path string, flag func(string) string, ctAutoinstall bool) (Config, error) {
	for _, n := range []string{"--url", "--token", "--key", "--kind"} {
		if flag(n) == "" {
			return Config{}, fmt.Errorf("%s is required", n)
		}
	}
	dns, err := parseDNS(flag("--dns"))
	if err != nil {
		return Config{}, err
	}
	c := Config{path: path, url: strings.TrimRight(flag("--url"), "/"), token: flag("--token"), key: flag("--key"), kind: flag("--kind"), ctAutoinstall: ctAutoinstall, dns: dns, relayKey: flag("--relay-key")}
	return c, c.check()
}

// save replaces the file atomically. It holds the agent's key: for root, and for the agent to
// read once it has a user of its own.
func (c Config) save() error {
	if onHaos() {
		return haSave(c)
	}
	if err := os.MkdirAll(filepath.Dir(c.path), 0o755); err != nil {
		return err
	}
	auto := 0
	if c.ctAutoinstall {
		auto = 1
	}
	body := fmt.Sprintf("NYX_URL=%s\nNYX_TOKEN=%s\nNYX_KEY=%s\nNYX_KIND=%s\nNYX_CT_AUTOINSTALL=%d\nNYX_DNS=%s\n", c.url, c.token, c.key, c.kind, auto, strings.Join(c.dnsNames(), ","))
	// Only when set, so that a file without them stays as the user wrote it.
	if c.relayKey != "" {
		body += "NYX_RELAY_KEY=" + c.relayKey + "\n"
	}
	if len(c.backups) > 0 {
		body += "NYX_BACKUP_URLS=" + strings.Join(c.backups, ",") + "\n"
	}
	if c.metricsListen.IsValid() {
		body += fmt.Sprintf("NYX_METRICS_LISTEN=%s\nNYX_METRICS_TOKEN=%s\n", c.metricsListen, c.metricsToken)
	}
	if _, gid, err := agentUser(); err == nil && os.Geteuid() == 0 {
		return replaceFile(c.path, []byte(body), 0o640, gid)
	}
	return replaceFile(c.path, []byte(body), 0o600, -1)
}

// replaceFile writes next to path, then renames: a crash leaves the old file or the new one.
// A `gid` of -1 leaves the group as it comes.
func replaceFile(path string, data []byte, mode os.FileMode, gid int) error {
	tmp := path + ".new"
	os.Remove(tmp) // a leftover would keep its own mode
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	err = errors.Join(err, f.Chown(-1, gid), f.Chmod(mode), f.Sync(), f.Close())
	if err == nil {
		err = os.Rename(tmp, path)
	}
	if err != nil {
		os.Remove(tmp)
	}
	return err
}

func (c Config) dnsNames() []string {
	out := []string{}
	for _, ip := range c.dns {
		out = append(out, ip.String())
	}
	return out
}

// parseDNS reads `1.1.1.1,1.0.0.1`, commas or spaces.
func parseDNS(s string) ([]netip.Addr, error) {
	var out []netip.Addr
	for _, v := range strings.FieldsFunc(s, func(r rune) bool { return r == ',' || r == ' ' }) {
		ip, err := netip.ParseAddr(v)
		// A zone may hold anything, a line break included.
		if err != nil || ip.Zone() != "" {
			return nil, fmt.Errorf("%q is not an IP address", v)
		}
		out = append(out, ip)
	}
	return slices.Clip(out), nil
}
