package main

import (
	"context"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// What changes the system takes the name and the password of someone who may use sudo here. The
// browser seals both, with the action they are for, for the key of this host: the monitor and
// the unprivileged agent carry a box neither can open, change, nor use twice. Nothing of it is
// written anywhere.

const (
	// A box waits for the next report, and for the command before it.
	boxAge = 15 * time.Minute
	// Wrong passwords before the gate closes, and for how long they count.
	maxWrong  = 5
	wrongAge  = 15 * time.Minute
	boxInfo   = "nyx sudo v1"
	pointLen  = 65 // an uncompressed P-256 point
	sudoKey   = "agent-sudo.key"
	allowFile = "agent-allow"
	// Not an action: takes the agents of a monitor built by hand, which no release key signed.
	unsignedAgent = "unsigned_agent"
)

var (
	// What may ask for a password, in the order it is listed.
	gated = []string{"update_system", "clean_system", "firewall", "repos", "service", "update_oci", "container", "power_off", "install_in_ct"}
	// Without one unless root says otherwise: none of them gives a way to become root. A UPS that
	// runs out waits for nobody, and a new container gets this very program.
	freeByDefault = []string{"container", "power_off", "install_in_ct"}
	// Names as sudo and PAM take them, domain included, never read as an option.
	userName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.@+\\-]{0,127}\$?$`)
)

// SudoInfo tells the browser what to ask a password for, and the key to seal it with.
type SudoInfo struct {
	Key  string   `json:"key"`
	Asks []string `json:"asks"`
}

// credentials is what a box holds.
type credentials struct {
	User     string `json:"user"`
	Password string `json:"password"`
	// Epoch seconds, by the clock of the browser.
	At     int64  `json:"at"`
	Action Action `json:"action"`
}

type gate struct {
	// In a container of its own, where there is no sudo and nobody to ask.
	off bool
	// Where the key and the list of what is free are, next to the settings.
	dir string
	// Checks a name and a password, replaced in the tests.
	check func(user, password string) error

	mu      sync.Mutex
	key     *ecdh.PrivateKey
	started time.Time
	// The boxes opened, so that none serves twice, and when wrong passwords came.
	used  map[string]time.Time
	wrong []time.Time
}

func newGate(config string) *gate {
	return &gate{off: !exists("/run/systemd/system"), dir: filepath.Dir(config), check: checkSudo, started: time.Now(), used: map[string]time.Time{}}
}

// describe is nil where no password is ever asked.
func (g *gate) describe() (*SudoInfo, error) {
	if g.off {
		return nil, nil
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if err := g.load(); err != nil {
		return nil, err
	}
	free := g.free()
	return &SudoInfo{hex.EncodeToString(g.key.PublicKey().Bytes()), slices.DeleteFunc(slices.Clone(gated), func(a string) bool { return slices.Contains(free, a) })}, nil
}

// load reads the key, or makes it the first time.
func (g *gate) load() error {
	if g.key != nil {
		return nil
	}
	path := filepath.Join(g.dir, sudoKey)
	b, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		k, err := ecdh.P256().GenerateKey(rand.Reader)
		if err != nil {
			return err
		}
		g.key = k
		return replaceFile(path, []byte(hex.EncodeToString(k.Bytes())+"\n"), 0o600, -1)
	}
	if err != nil {
		return err
	}
	raw, err := hex.DecodeString(strings.TrimSpace(string(b)))
	if err == nil {
		g.key, err = ecdh.P256().NewPrivateKey(raw)
	}
	if err != nil {
		return wrap(err, "%s holds no key", path)
	}
	return nil
}

// free is what root lets through without a password.
func (g *gate) free() []string {
	b, err := os.ReadFile(filepath.Join(g.dir, allowFile))
	if err != nil {
		return freeByDefault
	}
	return strings.Fields(string(b))
}

// pass gives the action to carry out: the one in the box when it takes a password, so that what
// runs is what the person saw, whatever came along with it.
func (g *gate) pass(act Action, box string) (Action, error) {
	if g.off || !slices.Contains(gated, act.Type) || slices.Contains(g.free(), act.Type) {
		return act, nil
	}
	if box == "" {
		return act, errText("sudo: this takes the name and password of someone who may use sudo on this host. Without one: `sudo nyx-agent allow %s` on the host", act.Type)
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	now := time.Now()
	g.wrong = slices.DeleteFunc(g.wrong, func(t time.Time) bool { return now.Sub(t) > wrongAge })
	for k, at := range g.used {
		if now.Sub(at) > 2*boxAge {
			delete(g.used, k)
		}
	}
	if len(g.wrong) >= maxWrong {
		return act, errText("sudo: too many wrong passwords, try again in %d minutes", int(time.Until(g.wrong[0].Add(wrongAge)).Minutes())+1)
	}
	if err := g.load(); err != nil {
		return act, err
	}
	c, id, err := openBox(g.key, box)
	if err != nil {
		return act, err
	}
	sent := time.Unix(c.At, 0)
	switch _, seen := g.used[id]; {
	case seen:
		return act, errText("sudo: this password was sent once already, type it again")
	case now.Sub(sent).Abs() > boxAge:
		return act, errText("sudo: the password was typed too long ago, or the clocks of this host and of your browser differ")
	case sent.Before(g.started.Truncate(time.Second)):
		// What was used before this start is not known any more.
		return act, errText("sudo: the agent has just restarted, type the password again")
	case c.Action.Type != act.Type:
		return act, errText("sudo: this password was typed for something else")
	}
	g.used[id] = now
	if err := g.check(c.User, c.Password); err != nil {
		g.wrong = append(g.wrong, now)
		logf("sudo: %s refused to %q: %v", act.Type, c.User, err)
		return act, wrap(err, "sudo")
	}
	logf("sudo: %s approved by %s", act.Type, c.User)
	return c.Action, nil
}

// boxKey is the key of one box, from the secret both ends share and both public keys.
func boxKey(secret, sender, host []byte) []byte {
	k, _ := hkdf.Key(sha256.New, secret, nil, boxInfo+string(sender)+string(host), 32) // 32 bytes is a length it takes
	return k
}

// openBox reads `sender's point || nonce || AES-256-GCM`, in base64, as web/src/monitor/sudo.ts
// writes it, and names the box by its point: a new one is drawn for each.
func openBox(key *ecdh.PrivateKey, box string) (c credentials, id string, err error) {
	unreadable := errText("sudo: the password was not sealed for this host. Was the agent installed again? Trust its new key in Nyx")
	b, err := base64.StdEncoding.DecodeString(box)
	if err != nil || len(b) < pointLen {
		return c, "", unreadable
	}
	sender, err := ecdh.P256().NewPublicKey(b[:pointLen])
	if err != nil {
		return c, "", unreadable
	}
	secret, err := key.ECDH(sender)
	if err != nil {
		return c, "", unreadable
	}
	text, ok := unseal(relayCipher(hex.EncodeToString(boxKey(secret, b[:pointLen], key.PublicKey().Bytes()))), nil, b[pointLen:])
	if !ok || json.Unmarshal(text, &c) != nil {
		return c, "", unreadable
	}
	return c, string(b[:pointLen]), nil
}

// fingerprint is what a person compares: the start of the SHA-256 of a public key.
func fingerprint(publicHex string) string {
	b, _ := hex.DecodeString(publicHex)
	s := sha256Hex(b)[:32]
	var groups []string
	for i := 0; i < len(s); i += 4 {
		groups = append(groups, s[i:i+4])
	}
	return strings.Join(groups, " ")
}

// checkSudo has the system itself judge: `su`, started without rights, asks PAM for the
// password, with its delays and lockouts; then sudo says whether this person may run the agent
// as root. Not `sudo -S` alone, which takes any password from someone with NOPASSWD.
func checkSudo(name, password string) error {
	if !userName.MatchString(name) || password == "" || strings.ContainsAny(password, "\n\x00") {
		return errText("wrong user name or password")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	uid, gid := 65534, 65534
	if u, g, err := agentUser(); err == nil {
		uid, gid = u, g
	}
	c := exec.CommandContext(ctx, "su", "-c", "true", "--", name)
	c.Env = []string{"PATH=" + os.Getenv("PATH"), "LC_ALL=C"}
	c.Dir = "/"
	c.Stdin = strings.NewReader(password + "\n")
	c.WaitDelay = 5 * time.Second
	c.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if os.Geteuid() == 0 {
		c.SysProcAttr.Credential = &syscall.Credential{Uid: uint32(uid), Gid: uint32(gid)}
	}
	if err := c.Run(); err != nil {
		var failed *exec.ExitError
		if !errors.As(err, &failed) {
			return wrap(err, "the password could not be checked")
		}
		return errText("wrong user name or password, or an account that may not log in")
	}
	if name == "root" {
		return nil
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	if _, err := sh("sudo", "-n", "-l", "-U", name, exe); err != nil {
		return errText("%s may not use sudo for this on this host", name)
	}
	return nil
}

// setFree changes what goes through without a password, from the host itself.
func setFree(config, what string, allow bool) error {
	if !slices.Contains(append(slices.Clone(gated), unsignedAgent), what) {
		return errText("name one of: %s, %s", strings.Join(gated, ", "), unsignedAgent)
	}
	g := newGate(config)
	l := slices.DeleteFunc(slices.Clone(g.free()), func(s string) bool { return s == what })
	if allow {
		l = append(l, what)
	}
	return replaceFile(filepath.Join(g.dir, allowFile), []byte(strings.Join(l, "\n")+"\n"), 0o644, -1)
}

// agentUser is the user the unprivileged part runs as.
func agentUser() (uid, gid int, err error) {
	u, err := user.Lookup(agentName)
	if err != nil {
		return 0, 0, err
	}
	uid, err = strconv.Atoi(u.Uid)
	gid, err2 := strconv.Atoi(u.Gid)
	return uid, gid, errors.Join(err, err2)
}
