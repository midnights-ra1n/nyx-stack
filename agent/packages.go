package main

import (
	"cmp"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
)

// apt and dnf: pending updates and their CVEs, upgrades, cleaning, pending restart.

const (
	// Changelogs read for their CVEs at most per check: each is a download from the distribution.
	maxChangelogs = 40
	// Share of the bar for downloads, the rest is for installing.
	downloadPct = 25
)

// dnfRestart is what dnf's `needs-restarting -r` named at the last check: too slow to run for
// each report. The agent starts again with the system, so a restart empties it.
var dnfRestart struct {
	sync.Mutex
	names []string
}

// checkPackages is what "check for updates" learns, whatever the system updates with.
func checkPackages() (*checked, error) {
	c := &checked{}
	switch {
	case truenasVersion() != "":
		c.Updates = truenasUpdate()
	case onHaos():
		if c.Updates = haUpdates(); c.Updates == nil {
			return nil, errText("the Supervisor of Home Assistant did not answer")
		}
	default:
		if c.Updates = checkUpdates(); c.Updates == nil {
			return nil, errText("no supported package manager")
		}
		if installed("dnf") && !installed("apt-get") {
			c.Restart = dnfNeedsRestarting()
		}
	}
	return c, nil
}

// checkUpdates refreshes the index, then lists pending updates; nil without apt or dnf.
func checkUpdates() []PackageUpdate {
	if installed("apt-get") {
		if _, err := output(nil, "apt-get", "update", "-qq"); err != nil {
			logf("apt-get update: %v", err) // the list still holds what earlier refreshes found
		}
		text, err := output(nil, "apt", "list", "--upgradable")
		if err != nil {
			return nil
		}
		l := parseApt(text)
		aptCves(l, aptInstalled(text))
		return list(l)
	}
	if installed("dnf") {
		// Exit code 100 just means "updates available".
		text, _ := output(nil, "dnf", "-q", "check-update")
		l := parseDnf(text)
		info, _ := output(nil, "dnf", "-q", "updateinfo", "list", "--with-cve")
		addDnfCves(l, info)
		return list(l)
	}
	return nil
}

func parseApt(text string) (out []PackageUpdate) {
	for l := range strings.Lines(text) {
		f := strings.Fields(l)
		if !strings.Contains(l, "[upgradable from") || len(f) < 2 {
			continue
		}
		if name, suite, ok := strings.Cut(f[0], "/"); ok {
			out = append(out, PackageUpdate{Name: name, Version: f[1], Security: strings.Contains(suite, "security")})
		}
	}
	return out
}

// aptInstalled is the installed version of each upgradable package.
func aptInstalled(text string) map[string]string {
	out := map[string]string{}
	for l := range strings.Lines(text) {
		if _, from, ok := strings.Cut(l, "[upgradable from: "); ok {
			name, _, _ := strings.Cut(l, "/")
			out[name] = strings.TrimSpace(strings.TrimRight(strings.TrimSpace(from), "]"))
		}
	}
	return out
}

// aptCves reads the CVEs of the security updates in their changelogs: one download per source
// package, as `libssl3` and `openssl` share one.
func aptCves(updates []PackageUpdate, installed map[string]string) {
	type found struct {
		cves     []string
		severity string
	}
	bySource := map[string]found{}
	for i := range updates {
		p := &updates[i]
		if !p.Security {
			continue
		}
		source := aptSource(p.Name)
		f, ok := bySource[source]
		if !ok {
			if len(bySource) == maxChangelogs {
				continue
			}
			text, _ := output(nil, "timeout", "30", "apt-get", "changelog", p.Name)
			f.cves, f.severity = changelogSince(text, installed[p.Name])
			bySource[source] = f
		}
		p.Cves, p.Severity = f.cves, f.severity
	}
}

// aptSource is the source package a binary package comes from: its own name when apt names none.
func aptSource(pkg string) string {
	out, _ := output(nil, "apt-cache", "show", "--no-all-versions", pkg)
	for l := range strings.Lines(out) {
		if v, ok := strings.CutPrefix(l, "Source: "); ok && strings.TrimSpace(v) != "" {
			return strings.Fields(v)[0]
		}
	}
	return pkg
}

var (
	cveID   = regexp.MustCompile(`CVE-\d{4}-\d{4,}`)
	urgency = regexp.MustCompile(`urgency=([A-Za-z]+)`)
	inParen = regexp.MustCompile(`\(([^)]*)\) `)
)

var severities = []string{"", "low", "medium", "high", "critical"}

func rank(severity string) int { return max(slices.Index(severities, severity), 0) }

// changelogSince gives the CVEs named by the entries newer than `installed`, and the highest
// urgency among them. Without the installed version in sight, only the newest entry counts, so
// a long history never reads as pending.
func changelogSince(text, installed string) ([]string, string) {
	// A binary rebuild (`1.2-3+b1`) has the changelog of its source version.
	installed, _, _ = strings.Cut(installed, "+b")
	type entry struct {
		rank int
		cves []string
	}
	var entries []entry
	reached := false
	for l := range strings.Lines(text) {
		v, u := inParen.FindStringSubmatch(l), urgency.FindStringSubmatch(l)
		if !strings.HasPrefix(l, " ") && v != nil && u != nil {
			if installed != "" && v[1] == installed {
				reached = true
				break
			}
			level := strings.ToLower(u[1])
			if level == "emergency" {
				level = "critical"
			}
			entries = append(entries, entry{rank: rank(level)})
		} else if n := len(entries); n > 0 {
			entries[n-1].cves = append(entries[n-1].cves, cveID.FindAllString(l, -1)...)
		}
	}
	if !reached {
		entries = entries[:min(len(entries), 1)]
	}
	top := 0
	var cves []string
	for _, e := range entries {
		top = max(top, e.rank)
		cves = append(cves, e.cves...)
	}
	slices.Sort(cves)
	return slices.Compact(cves), severities[top]
}

func parseDnf(text string) (out []PackageUpdate) {
	for l := range strings.Lines(text) {
		if strings.HasPrefix(l, "Obsoleting") {
			break
		}
		f := strings.Fields(l)
		if len(f) != 3 {
			continue
		}
		if dot := strings.LastIndex(f[0], "."); dot > 0 {
			out = append(out, PackageUpdate{Name: f[0][:dot], Version: f[1], Security: strings.Contains(f[2], "security")})
		}
	}
	return out
}

var nevra = regexp.MustCompile(`^(.+)-[^-]+-[^-]+\.(x86_64|noarch|aarch64|i686|ppc64le|s390x|armv7hl)$`)

// addDnfCves reads dnf's advisories, one line per CVE and package: `CVE-2024-6387
// Important/Sec. openssh-8.7p1-38.el9.x86_64`, in whatever column order this dnf prints them.
func addDnfCves(updates []PackageUpdate, info string) {
	levels := map[string]string{"critical": "critical", "important": "high", "moderate": "medium", "low": "low"}
	for l := range strings.Lines(info) {
		cve, name, severity := cveID.FindString(l), "", ""
		for _, w := range strings.Fields(l) {
			if m := nevra.FindStringSubmatch(w); m != nil && name == "" {
				name = m[1]
			}
			word, _, _ := strings.Cut(w, "/")
			severity = cmp.Or(severity, levels[strings.ToLower(word)])
		}
		i := slices.IndexFunc(updates, func(p PackageUpdate) bool { return p.Name == name })
		if cve == "" || i < 0 {
			continue
		}
		p := &updates[i]
		if at, known := slices.BinarySearch(p.Cves, cve); !known {
			p.Cves = slices.Insert(p.Cves, at, cve)
		}
		p.Security = true
		if rank(severity) > rank(p.Severity) {
			p.Severity = severity
		}
	}
}

// dnfNeedsRestarting is what must restart with the system (`* kernel`, `* glibc`).
func dnfNeedsRestarting() (names []string) {
	out, err := output(nil, "dnf", "-q", "needs-restarting", "-r")
	if err == nil { // exit code 1: a restart is needed
		return nil
	}
	for l := range strings.Lines(out) {
		if n, ok := strings.CutPrefix(strings.TrimSpace(l), "* "); ok {
			names = append(names, strings.TrimSpace(n))
		}
	}
	return names
}

// upgrade updates every package, then checks again so that the monitor shows what is left: also
// after a failure, as part of it may have gone through.
func upgrade(tell func(*Progress)) (*checked, string, error) {
	tell(&Progress{Step: "Refreshing the package list"})
	checkUpdates() // the daily check can be a day old
	var out string
	var err error
	switch {
	case installed("apt-get"):
		// Plain `upgrade` would hold back new kernels, and Proxmox only supports `dist-upgrade`.
		how := []string{"--with-new-pkgs", "upgrade"}
		if exists("/usr/bin/pveversion") {
			how = []string{"dist-upgrade"}
		}
		out, err = stream(tell, []string{"DEBIAN_FRONTEND=noninteractive"}, aptProgress, "apt-get", append([]string{"-y", "-o", "Dpkg::Options::=--force-confold", "-o", "APT::Status-Fd=1"}, how...)...)
	case installed("dnf"):
		out, err = stream(tell, nil, dnfProgress, "dnf", "-y", "upgrade")
	default:
		return nil, "", errText("no supported package manager")
	}
	left, _ := checkPackages()
	return left, out, err
}

// clean removes unneeded packages, which frees `/boot` of old kernels, then the download cache.
// apt never removes the running kernel; dnf caps kernels with `installonly_limit`.
func clean(tell func(*Progress)) (string, error) {
	tell(&Progress{Step: "Removing unneeded packages"})
	switch {
	case installed("apt-get"):
		env := []string{"DEBIAN_FRONTEND=noninteractive"}
		out, err := stream(tell, env, aptProgress, "apt-get", "-y", "-o", "APT::Status-Fd=1", "autoremove", "--purge")
		if err != nil {
			return "", err
		}
		more, err := shEnv(env, "apt-get", "clean")
		return out + more, err
	case installed("dnf"):
		out, err := stream(tell, nil, dnfProgress, "dnf", "-y", "autoremove")
		if err != nil {
			return "", err
		}
		more, err := sh("dnf", "clean", "all")
		return out + more, err
	}
	return "", errText("no supported package manager")
}

// isAptStatus is a line of `APT::Status-Fd`, which the output of the command must not show.
func isAptStatus(l string) bool {
	return strings.HasPrefix(l, "dlstatus:") || strings.HasPrefix(l, "pmstatus:")
}

func overall(download bool, pct float64) uint8 {
	if download {
		return uint8(pct * downloadPct / 100)
	}
	return uint8(downloadPct + pct*(100-downloadPct)/100)
}

// aptProgress reads `pmstatus:libc6:amd64:12.5:Unpacking libc6:amd64`: names and steps can hold
// colons.
func aptProgress(l string) *Progress {
	if !isAptStatus(l) {
		return nil
	}
	parts := strings.Split(l, ":")
	for i := 2; i < len(parts); i++ {
		if pct, err := strconv.ParseFloat(parts[i], 64); err == nil && pct >= 0 && pct <= 100 {
			return &Progress{overall(strings.HasPrefix(l, "dl"), pct), strings.Join(parts[i+1:], ":")}
		}
	}
	return nil
}

var dnfCount = regexp.MustCompile(`(?:^|\s)[(\[]?(\d+)/(\d+)[)\]]?:?(?:\s|$)`)

// dnfProgress reads `(3/12): name.rpm` while downloading, then `Upgrading : name 3/12` or, with
// dnf5, `[3/12] Upgrading name`.
func dnfProgress(l string) *Progress {
	m := dnfCount.FindStringSubmatch(l)
	if m == nil {
		return nil
	}
	n, of := number(m[1]), number(m[2])
	if of == 0 || n > of {
		return nil
	}
	return &Progress{overall(strings.HasPrefix(l, "("), float64(n)/float64(of)*100), strings.TrimSpace(l)}
}

// rebootRequired tells whether a restart is needed, and what for. `/run/reboot-required` only
// exists with Ubuntu or unattended-upgrades, so the kernels are compared too.
func rebootRequired(running string) (bool, []string) {
	var why, kernels []string
	for l := range strings.Lines(readFile("/run/reboot-required.pkgs")) {
		if l = strings.TrimSpace(l); l != "" {
			why = append(why, l)
		}
	}
	dnfRestart.Lock()
	why = append(why, dnfRestart.names...)
	dnfRestart.Unlock()
	entries, _ := os.ReadDir("/lib/modules")
	for _, e := range entries {
		kernels = append(kernels, e.Name())
	}
	if newerKernel(running, kernels) {
		why = append(why, "kernel")
	}
	slices.Sort(why)
	why = slices.Compact(why)
	return len(why) > 0 || exists("/run/reboot-required"), why
}

var digits = regexp.MustCompile(`\d+`)

// newerKernel: in a container the running kernel is the host's, which is not installed there.
// shortcut: a kernel kept on purpose below the newest one reads as a pending restart, upgrade by asking the boot loader.
func newerKernel(running string, installed []string) bool {
	v := func(k string) (n []uint64) {
		for _, d := range digits.FindAllString(k, -1) {
			n = append(n, number(d))
		}
		return n
	}
	return slices.Contains(installed, running) && slices.ContainsFunc(installed, func(k string) bool { return slices.Compare(v(k), v(running)) > 0 })
}

// --- package sources: apt's `sources.list` and `sources.list.d`, dnf's `yum.repos.d` ---

// scanRepos gives every source file this host has, in a stable order.
func scanRepos() []RepoFile {
	paths := []string{"/etc/apt/sources.list"}
	// Debian's cloud images keep their mirrors apart, in lists the sources point to.
	for _, dir := range []string{"/etc/apt/sources.list.d", "/etc/apt/mirrors", "/etc/yum.repos.d"} {
		names, _ := filepath.Glob(dir + "/*") // sorted
		paths = append(paths, names...)
	}
	out := []RepoFile{}
	for _, p := range paths {
		b, err := os.ReadFile(p)
		if f := (RepoFile{p, string(b)}); err == nil && f.check() == nil {
			out = append(out, f)
		}
	}
	return out
}

// writeRepos writes the files (an empty one is deleted) and refreshes the index. When the
// refresh fails, every file is put back, so a typo never leaves the host unable to update.
func writeRepos(files []RepoFile) (string, error) {
	var before []RepoFile
	for _, f := range files {
		if err := f.check(); err != nil {
			return "", wrap(err, "%s", f.Path)
		}
		old, err := os.ReadFile(f.Path)
		if err != nil && !os.IsNotExist(err) {
			return "", err // what cannot be read cannot be put back
		}
		before = append(before, RepoFile{f.Path, string(old)})
	}
	err := putAll(files)
	var out string
	if err == nil {
		if out, err = refreshIndex(); err == nil {
			return strconv.Itoa(len(files)) + " source file(s) saved\n" + out, nil
		}
	}
	if undo := putAll(before); undo != nil {
		return "", errText("the old sources could not be put back, check the host: %v\n%w", undo, err)
	}
	return "", wrap(err, "the sources are back as they were")
}

func putAll(files []RepoFile) error {
	for _, f := range files {
		if err := putRepo(f); err != nil {
			return err
		}
	}
	return nil
}

func putRepo(f RepoFile) error {
	if f.Content == "" {
		if err := os.Remove(f.Path); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(f.Path), 0o755); err != nil {
		return err
	}
	return os.WriteFile(f.Path, []byte(f.Content), 0o644)
}

// refreshIndex: apt-get exits 0 when a source cannot be fetched, so its `Err:` and `E:` lines
// count too.
func refreshIndex() (string, error) {
	switch {
	case exists("/usr/bin/apt-get"):
		out, err := shEnv([]string{"LC_ALL=C"}, "apt-get", "update", "-q")
		if err == nil && aptFailed.MatchString(out) {
			err = errText("apt-get update could not use these sources:\n%s", aptErrors(out))
		}
		return out, err
	case exists("/usr/bin/dnf"):
		return sh("dnf", "-q", "makecache")
	}
	return "", errText("no apt-get or dnf on this host")
}

var (
	aptFailed  = regexp.MustCompile(`(?m)^(Err|E):`)
	aptTrouble = regexp.MustCompile(`(?m)^(Err:|E:|W:|  ).*$`)
)

func aptErrors(out string) string { return strings.Join(aptTrouble.FindAllString(out, -1), "\n") }
