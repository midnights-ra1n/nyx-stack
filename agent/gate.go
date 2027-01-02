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
	"maps"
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
	// Where `seen` is kept: whoever controls the agent can have this process start again, which
	// must neither give five more guesses nor let a box serve twice.
	memory string
	seen   *seen
}

// seen is what was tried: when each box was opened, by its point, and when wrong passwords came.
type seen struct {
	Used  map[string]int64 `json:"used"`
	Wrong []int64          `json:"wrong"`
}

// Not in the folder of the socket, which is made anew at each start.
const gateMemory = "/run/nyx-agent-gate.json"

func newGate(config string) *gate {
	return &gate{off: !exists("/run/systemd/system"), dir: filepath.Dir(config), check: checkSudo, started: time.Now(), memory: gateMemory}
}

// recall reads what was tried before this start, and forgets what no longer counts.
func (g *gate) recall(now time.Time) error {
	if g.seen == nil {
		g.seen = &seen{}
		b, err := os.ReadFile(g.memory)
		if err == nil {
			err = json.Unmarshal(b, g.seen)
		}
		if err != nil && !os.IsNotExist(err) {
			g.seen = nil
			return wrap(err, "sudo: %s cannot be read, remove it", g.memory)
		}
		if g.seen.Used == nil {
			g.seen.Used = map[string]int64{}
		}
	}
	g.seen.Wrong = slices.DeleteFunc(g.seen.Wrong, func(t int64) bool { return now.Sub(time.Unix(t, 0)) > wrongAge })
	maps.DeleteFunc(g.seen.Used, func(_ string, t int64) bool { return now.Sub(time.Unix(t, 0)) > 2*boxAge })
	return nil
}

// makeKey leaves the key that is there, if any: two may start at once, as while an agent moves from
// root to its own user, and the first one in place is the key of both.
func makeKey(path string) error {
	k, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), sudoKey+".*") // mode 0600
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.WriteString(hex.EncodeToString(k.Bytes()) + "\n")
	if err = errors.Join(err, tmp.Sync(), tmp.Close()); err != nil {
		return err
	}
	if err := os.Link(tmp.Name(), path); err != nil && !os.IsExist(err) {
		return err
	}
	return nil
}

func (g *gate) remember() error {
	b, err := json.Marshal(g.seen)
	if err != nil {
		return err
	}
	return replaceFile(g.memory, b, 0o600, -1)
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
		if err := makeKey(path); err != nil {
			return err
		}
		b, err = os.ReadFile(path)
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
	if err := g.recall(now); err != nil {
		return act, err
	}
	if len(g.seen.Wrong) >= maxWrong {
		return act, errText("sudo: too many wrong passwords, try again in %d minutes", int(time.Until(time.Unix(g.seen.Wrong[0], 0).Add(wrongAge)).Minutes())+1)
	}
	if err := g.load(); err != nil {
		return act, err
	}
	c, id, err := openBox(g.key, box)
	if err != nil {
		return act, err
	}
	sent := time.Unix(c.At, 0)
	switch _, seen := g.seen.Used[id]; {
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
	// Counted as wrong until it proves right: a check that is cut short still counts.
	g.seen.Used[id] = now.Unix()
	g.seen.Wrong = append(g.seen.Wrong, now.Unix())
	if err := g.remember(); err != nil {
		return act, wrap(err, "sudo: no password can be checked")
	}
	if err := g.check(c.User, c.Password); err != nil {
		// Not the name given: people type their password there by mistake, and the agent reads the log.
		logf("sudo: %s refused: %v", act.Type, err)
		return act, wrap(err, "sudo")
	}
	g.seen.Wrong = g.seen.Wrong[:len(g.seen.Wrong)-1]
	if err := g.remember(); err != nil {
		logf("sudo: %v", err)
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
	return c, hex.EncodeToString(b[:pointLen]), nil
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
