package main

import (
	"cmp"
	"crypto/ecdsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

// The agent's program runs as root too, so replacing it takes more than the word of the monitor,
// or of an agent someone broke into: the signature of a Nyx release, and never an older one,
// whose flaws are known.

// releaseKey is the public half of the key that signs every release, see docs/security.md.
var releaseKey = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAENC7LZSlEK6hw+P4YV0+TEgu4VNTZ+PWKCIEQhEpZDPi8aEByZ9uiv8xxeeJQcRvAgoYh3k8fsY5BXbrldrI0yQ=="

// checkRelease: `sums` is a SHA256SUMS that names this program, and `signature` the release
// key's over it.
func checkRelease(program, sums, signature []byte) error {
	der, err := base64.StdEncoding.DecodeString(releaseKey)
	if err != nil {
		return err
	}
	k, err := x509.ParsePKIXPublicKey(der)
	if err != nil {
		return err
	}
	digest := sha256.Sum256(sums)
	if key, ok := k.(*ecdsa.PublicKey); !ok || !ecdsa.VerifyASN1(key, digest[:], signature) {
		return errText("not signed by the Nyx release key")
	}
	want := sha256Hex(program)
	for l := range strings.Lines(string(sums)) {
		if f := strings.Fields(l); len(f) == 2 && strings.TrimPrefix(f[1], "*") == agentFile() && f[0] == want {
			return nil
		}
	}
	return errText("not the agent of this release")
}

func agentFile() string { return "nyx-agent-linux-" + arch() }

// compareVersions orders `1.6.0-beta.2` before `1.6.0`, as the releases are.
func compareVersions(a, b string) int {
	split := func(v string) (n [3]uint64, pre string) {
		v, pre, _ = strings.Cut(strings.TrimPrefix(v, "v"), "-")
		for i, p := range strings.SplitN(v, ".", 3) {
			n[i] = number(p)
		}
		return n, pre
	}
	x, px := split(a)
	y, py := split(b)
	for i := range x {
		if c := cmp.Compare(x[i], y[i]); c != 0 {
			return c
		}
	}
	switch {
	case px == py:
		return 0
	case px == "":
		return 1
	case py == "":
		return -1
	}
	p, q := strings.Split(px, "."), strings.Split(py, ".")
	for i := range min(len(p), len(q)) {
		m, err := strconv.Atoi(p[i])
		n, err2 := strconv.Atoi(q[i])
		if c := cmp.Compare(m, n); err == nil && err2 == nil && c != 0 {
			return c
		}
		if c := cmp.Compare(p[i], q[i]); (err != nil || err2 != nil) && c != 0 {
			return c
		}
	}
	return cmp.Compare(len(p), len(q))
}

// replace puts a new agent in place of this one.
func (h *helper) replace(parts [3]int, files []byte) (string, error) {
	program, files := files[:parts[0]], files[parts[0]:]
	sums, signature := files[:parts[1]], files[parts[1]:]
	trusted := h.gate.off || slices.Contains(h.gate.free(), unsignedAgent)
	if !trusted {
		if err := checkRelease(program, sums, signature); err != nil {
			return "", wrap(err, "the new agent is refused, the current one stays. For a monitor you built yourself: `sudo nyx-agent allow %s` on the host", unsignedAgent)
		}
	}
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	if exe, err = filepath.EvalSymlinks(exe); err != nil {
		return "", err
	}
	// Run once before it takes over: a program for another processor, or cut short, would leave
	// the host without an agent.
	trial := exe + ".trial"
	defer os.Remove(trial)
	if err := replaceFile(trial, program, 0o755, -1); err != nil {
		return "", err
	}
	says, err := within(20, trial, "version")
	if err != nil {
		return "", wrap(err, "the new agent does not start on this host, the current one stays")
	}
	if next := strings.TrimSpace(says); !trusted && compareVersions(next, version) < 0 {
		return "", errText("%s is older than this agent (%s), which stays: run the install command on the host to go back", next, version)
	}
	if err := os.Rename(trial, exe); err != nil { // atomic, a running program can be replaced on Linux
		return "", err
	}
	return "agent binary replaced, restarting", nil
}
