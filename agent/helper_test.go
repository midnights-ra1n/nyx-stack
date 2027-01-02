package main

import (
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// box seals like the browser does. One made by web/src/monitor/sudo.ts itself is opened below.
func box(t *testing.T, hostKey string, c credentials) string {
	t.Helper()
	raw, _ := hex.DecodeString(hostKey)
	host, err := ecdh.P256().NewPublicKey(raw)
	if err != nil {
		t.Fatal(err)
	}
	k, _ := ecdh.P256().GenerateKey(rand.Reader)
	secret, _ := k.ECDH(host)
	sender := k.PublicKey().Bytes()
	text, _ := json.Marshal(c)
	sealed := seal(relayCipher(hex.EncodeToString(boxKey(secret, sender, raw))), nil, text)
	return base64.StdEncoding.EncodeToString(append(sender, sealed...))
}

func testGate(t *testing.T) (*gate, string, *[]string) {
	t.Helper()
	asked := &[]string{}
	g := newGate(filepath.Join(t.TempDir(), "agent.conf"))
	g.off = false
	g.memory = filepath.Join(g.dir, "gate.json")
	g.started = time.Now().Add(-time.Minute)
	g.check = func(user, password string) error {
		*asked = append(*asked, user)
		if password != "right" {
			return errors.New("wrong user name or password")
		}
		return nil
	}
	info, err := g.describe()
	if err != nil {
		t.Fatal(err)
	}
	return g, info.Key, asked
}

func TestWhatMattersTakesASealedPassword(t *testing.T) {
	g, key, asked := testGate(t)
	update := Action{Type: "update_system"}
	good := func(act Action) credentials { return credentials{"alice", "right", time.Now().Unix(), act} }
	refused := func(why string, act Action, box string) {
		t.Helper()
		if _, err := g.pass(act, box); err == nil || !strings.HasPrefix(err.Error(), "sudo") {
			t.Error("went through:", why, err)
		}
	}

	refused("no password", update, "")
	refused("not a box", update, "AAAA")
	_, other, _ := testGate(t)
	refused("sealed for another host", update, box(t, other, good(update)))
	refused("meant for something else", Action{Type: "repos"}, box(t, key, good(update)))
	old, early := good(update), good(update)
	old.At -= int64(boxAge.Seconds()) + 5
	early.At = g.started.Unix() - 5
	refused("too old", update, box(t, key, old))
	refused("from before the start", update, box(t, key, early))
	eq(t, len(*asked), 0, "none of these reaches the password check")

	b := box(t, key, good(update))
	if _, err := g.pass(update, b); err != nil {
		t.Error(err)
	}
	refused("the same box twice", update, b)
	eq(t, *asked, []string{"alice"})

	// A monitor someone took over may change what comes along with the box, not what is in it.
	seen := Action{Type: "firewall", Op: "add", Rule: FwRule{Action: "allow", Port: "443"}}
	act, err := g.pass(Action{Type: "firewall", Op: "add", Rule: FwRule{Action: "allow", Port: "22"}}, box(t, key, good(seen)))
	eq(t, act, seen, err)

	for _, free := range []string{"container", "power_off", "install_in_ct", "check_updates"} {
		if _, err := g.pass(Action{Type: free}, ""); err != nil {
			t.Error(free, err)
		}
	}
}

// testdata/sudo-box.json comes from the web tests, run with UPDATE=1: both ends must agree.
func TestTheBoxOfTheBrowserOpens(t *testing.T) {
	var v struct{ Key, Box string }
	if !decode(readFile("testdata/sudo-box.json"), &v) {
		t.Fatal("no vector")
	}
	raw, _ := hex.DecodeString(v.Key)
	k, err := ecdh.P256().NewPrivateKey(raw)
	if err != nil {
		t.Fatal(err)
	}
	c, _, err := openBox(k, v.Box)
	eq(t, c, credentials{"alice", "pâss wörd", 1700000000, Action{Type: "firewall", Op: "add", Rule: FwRule{Action: "allow", Proto: "tcp", Port: "443"}}}, err)
}

func TestWrongPasswordsCloseTheGate(t *testing.T) {
	g, key, asked := testGate(t)
	act := Action{Type: "update_system"}
	try := func(password string) error {
		_, err := g.pass(act, box(t, key, credentials{"alice", password, time.Now().Unix(), act}))
		return err
	}
	for range maxWrong {
		if try("guess") == nil {
			t.Fatal("a wrong password went through")
		}
	}
	if err := try("right"); err == nil || !strings.Contains(err.Error(), "too many") {
		t.Error(err)
	}
	eq(t, len(*asked), maxWrong)

	// Whoever has the agent can have the helper start again: that gives no more guesses.
	again := func() {
		g2 := newGate(filepath.Join(g.dir, "agent.conf"))
		g2.off, g2.memory, g2.check, g2.started = false, g.memory, g.check, g.started
		g = g2
	}
	again()
	if err := try("right"); err == nil || !strings.Contains(err.Error(), "too many") {
		t.Error("a restart opens the gate", err)
	}
	for i := range g.seen.Wrong {
		g.seen.Wrong[i] -= int64(wrongAge.Seconds()) + 1
	}
	b := box(t, key, credentials{"alice", "right", time.Now().Unix() + 60, act}) // a browser whose clock is ahead
	_, err := g.pass(act, b)
	eq(t, err, nil)
	eq(t, len(g.seen.Wrong), 0, "a right password is not a wrong one")
	again()
	if _, err := g.pass(act, b); err == nil || !strings.Contains(err.Error(), "sent once already") {
		t.Error("a restart lets a box serve twice", err)
	}
}

func TestTwoStartsAtOnceShareOneKey(t *testing.T) {
	config := filepath.Join(t.TempDir(), "agent.conf")
	keys := make(chan string, 8)
	for range cap(keys) {
		go func() {
			g := newGate(config)
			g.off = false
			if i, err := g.describe(); err != nil {
				keys <- err.Error()
			} else {
				keys <- i.Key
			}
		}()
	}
	first := <-keys
	for range cap(keys) - 1 {
		eq(t, <-keys, first)
	}
	left, _ := filepath.Glob(filepath.Join(filepath.Dir(config), "*"))
	eq(t, len(left), 1, left)
}

func TestASettingAddsNoOther(t *testing.T) {
	path := filepath.Join(t.TempDir(), "agent.conf")
	os.WriteFile(path, []byte("NYX_URL=https://monitor\nNYX_TOKEN=t\nNYX_KEY=k\n"), 0o600)
	h := newHelper(path)
	for _, s := range []settable{
		{Kind: kindVM, DNS: []string{"fe80::1%x\nNYX_RELAY_KEY=" + strings.Repeat("ab", 32)}},
		{Kind: kindVM, DNS: []string{"fe80::1%eth0"}},
		{Kind: kindVM, Backups: []string{"https://a\nNYX_METRICS_LISTEN=x"}},
		{Kind: "vm\nNYX_DNS=1.1.1.1"},
	} {
		if h.save(s) == nil {
			t.Errorf("%+v was saved", s)
		}
	}
	eq(t, strings.Count(readFile(path), "\n"), 2)
}

func TestRootSaysWhatIsFree(t *testing.T) {
	g, key, _ := testGate(t)
	config := filepath.Join(g.dir, "agent.conf")
	for what, allow := range map[string]bool{"update_system": true, "container": false} {
		if err := setFree(config, what, allow); err != nil {
			t.Fatal(err)
		}
	}
	info, err := g.describe()
	eq(t, info.Asks, []string{"clean_system", "firewall", "repos", "service", "update_oci", "container"}, err)
	eq(t, info.Key, key, "the key stays")
	again, err := newGate(config).describe()
	if err != nil || (again != nil && again.Key != key) {
		t.Error("another key after a restart", err)
	}
	if setFree(config, "everything", true) == nil {
		t.Error("an unknown action was allowed")
	}
	fi, err := os.Stat(filepath.Join(g.dir, sudoKey))
	eq(t, fi.Mode().Perm(), os.FileMode(0o600), err)
}

// The system judges the password: here two programs stand for `su` and `sudo`.
func TestThePasswordAndTheRightAreBothChecked(t *testing.T) {
	dir := t.TempDir()
	program := func(name, body string) { os.WriteFile(filepath.Join(dir, name), []byte("#!/bin/sh\n"+body), 0o755) }
	program("su", `read -r p; [ "$1 $2 $3" = "-c true --" ] && [ "$p" = "right" ]`)
	program("sudo", `[ "$1 $2 $3 $4" = "-n -l -U alice" ]`)
	t.Setenv("PATH", dir+":"+os.Getenv("PATH"))
	for _, c := range []struct {
		user, password string
		ok             bool
	}{{"alice", "right", true}, {"alice", "wrong", false}, {"bob", "right", false}, {"root", "right", true}, {"root", "wrong", false},
		{"-c", "right", false}, {"alice", "", false}, {"alice", "wrong\nright", false}, {"a b", "right", false}} {
		if err := checkSudo(c.user, c.password); (err == nil) != c.ok {
			t.Error(c, err)
		}
	}
}

func TestTheHelperAnswersOverItsSocket(t *testing.T) {
	dir := t.TempDir()
	config := filepath.Join(dir, "agent.conf")
	os.WriteFile(config, []byte("NYX_URL=https://monitor\nNYX_TOKEN=t\nNYX_KEY=k\nNYX_KIND=vm\n"), 0o600)
	h := newHelper(config)
	h.gate.off = false
	h.gate.memory = filepath.Join(dir, "gate.json")
	h.gate.check = func(string, string) error { return nil }
	l, err := net.Listen("unix", filepath.Join(dir, "sock"))
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	go h.serve(l, func() {})
	p := &root{sock: l.Addr().String(), failed: map[string]string{}}

	info := scan[*SudoInfo](p, "sudo", 0)
	if info == nil || !slices.Contains(info.Asks, "firewall") {
		t.Fatal(info)
	}
	c, _ := loadConfig(config)
	c.kind, c.url = kindVPS, "https://elsewhere"
	c.backups = []string{"http://192.168.1.10:8081"}
	eq(t, p.save(c), nil)
	saved, err := loadConfig(config)
	eq(t, []any{saved.kind, saved.url, saved.backups}, []any{kindVPS, "https://monitor", c.backups}, "where it reports is not the agent's to change", err)

	act := Action{Type: "service", Op: "stop", Name: agentName}
	command := func(act Action, box string) error {
		_, err := p.call(request{Op: "command", Action: &act, Sudo: box}, nil, caller{}, time.Minute, nil)
		return err
	}
	if err := command(act, ""); err == nil || !strings.HasPrefix(err.Error(), "sudo: ") {
		t.Error("no password asked", err)
	}
	h.gate.started = time.Now().Add(-time.Minute)
	if err := command(act, box(t, info.Key, credentials{"alice", "x", time.Now().Unix(), act})); err == nil || !strings.Contains(err.Error(), "cannot stop itself") {
		t.Error(err)
	}
	if err := command(Action{Type: "from_the_future"}, ""); err == nil || !strings.Contains(err.Error(), "older than the monitor") {
		t.Error(err)
	}
	for _, r := range []request{{Op: "exec"}, {Op: "save"}, {Op: "command"}} {
		if _, err := p.call(r, nil, caller{}, time.Minute, nil); err == nil {
			t.Error("taken:", r.Op)
		}
	}

	// A program the release key did not sign never takes the place of this one.
	fake := []byte("#!/bin/sh\necho 99.0.0\n")
	_, err = p.call(request{Op: "replace", Parts: [3]int{len(fake), 2, 2}}, slices.Concat(fake, []byte("xxxx")), caller{}, time.Minute, nil)
	if err == nil || !strings.Contains(err.Error(), "not signed") {
		t.Error(err)
	}
	// Whatever a broken caller sends, the next one is served.
	for _, junk := range []string{"", "\n", "{}\n", "not json\n", `{"op":"replace","parts":[-1,0,0]}` + "\n", `{"op":"replace","parts":[9223372036854775807,1,1]}` + "\n"} {
		conn, err := net.Dial("unix", p.sock)
		if err != nil {
			t.Fatal(err)
		}
		conn.Write([]byte(junk))
		conn.Close()
	}
	if scan[*SudoInfo](p, "sudo", 0) == nil {
		t.Error("the helper is gone")
	}
}

func TestTheHelperAsksWhetherTheMonitorAnswers(t *testing.T) {
	here, there := net.Pipe()
	h := newHelper(filepath.Join(t.TempDir(), "agent.conf"))
	go func() { h.answer(there); there.Close() }()
	here.SetDeadline(time.Now().Add(10 * time.Second))
	here.Write([]byte(`{"op":"nothing"}` + "\n"))
	var end reply
	if err := json.NewDecoder(here).Decode(&end); err != nil || !end.Done || end.Error == "" {
		t.Error(end, err)
	}

	l, err := net.Listen("unix", filepath.Join(t.TempDir(), "s"))
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	said := make(chan string, 1)
	go func() {
		conn, _ := l.Accept()
		defer conn.Close()
		buf := make([]byte, 4096)
		conn.Read(buf)
		conn.Write([]byte(`{"progress":{"pct":40,"step":"half"}}` + "\n" + `{"reachable":true}` + "\n"))
		n, _ := conn.Read(buf)
		said <- string(buf[:n])
		conn.Write([]byte(`{"done":true,"output":"ok","error":"undone","data":{"updates":[{"name":"curl"}]}}` + "\n"))
	}()
	var steps []string
	var found *checked
	out, err := (&root{sock: l.Addr().String()}).call(request{Op: "command"}, nil, caller{func(p *Progress) { steps = append(steps, p.Step) }, func() bool { return true }}, 0, &found)
	eq(t, []any{out, err.Error(), <-said, steps}, []any{"ok", "undone", "yes\n", []string{"half"}})
	eq(t, found.Updates[0].Name, "curl", "what was learnt comes with a failure too")
}

func TestOnlyASignedReleaseIsTrusted(t *testing.T) {
	k, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	der, _ := x509.MarshalPKIXPublicKey(&k.PublicKey)
	defer func(before string) { releaseKey = before }(releaseKey)
	if err := checkRelease(nil, nil, nil); err == nil || !strings.Contains(err.Error(), "not signed") {
		t.Error("the built-in key does not read", err)
	}
	releaseKey = base64.StdEncoding.EncodeToString(der)
	program := []byte("agent")
	sums := []byte("00  nyx-server.deb\n" + sha256Hex(program) + "  " + agentFile() + "\n")
	digest := sha256.Sum256(sums)
	sig, _ := ecdsa.SignASN1(rand.Reader, k, digest[:])
	eq(t, checkRelease(program, sums, sig), nil)
	if checkRelease([]byte("other"), sums, sig) == nil || checkRelease(program, append(sums, '\n'), sig) == nil || checkRelease(program, sums, nil) == nil {
		t.Error("a change went unseen")
	}
	// The sum of another file of the release is not enough.
	other := []byte(sha256Hex(program) + "  nyx-server.deb\n")
	digest = sha256.Sum256(other)
	sig, _ = ecdsa.SignASN1(rand.Reader, k, digest[:])
	if checkRelease(program, other, sig) == nil {
		t.Error("another file was taken for the agent")
	}
}

func TestVersionsGoUp(t *testing.T) {
	order := []string{"1.5.3", "1.6.0-beta.2", "1.6.0-beta.10", "1.6.0-rc.1", "1.6.0", "1.10.0", "2.0.0"}
	for i, a := range order {
		for j, b := range order {
			if c := compareVersions(a, b); (c < 0) != (i < j) || (c == 0) != (i == j) {
				t.Error(a, b, c)
			}
		}
	}
}

func TestTheServicesFollowWhereTheAgentIs(t *testing.T) {
	u := unitFor(agentName, "/mnt/tank/.nyx-agent/nyx-agent", "/mnt/tank/.nyx-agent/agent.conf")
	for _, want := range []string{unitMark, "ExecStart=/mnt/tank/.nyx-agent/nyx-agent run --config /mnt/tank/.nyx-agent/agent.conf\n", "ConditionPathExists=/mnt/tank/.nyx-agent/agent.conf\n", "\nUser=nyx-agent\n", "\nNoNewPrivileges=yes\n", "\nCapabilityBoundingSet=\n"} {
		if !strings.Contains(u, want) {
			t.Errorf("%q is missing:\n%s", want, u)
		}
	}
	h := unitFor(helperName, "/usr/local/bin/nyx-agent", defaultPath)
	eq(t, strings.Contains(h, "ExecStart=/usr/local/bin/nyx-agent helper\n") && !strings.Contains(h, "--config"), true, h)
}

// --- from sysfs ---

func sysfs(t *testing.T, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	for name, text := range files {
		path := filepath.Join(dir, name)
		os.MkdirAll(filepath.Dir(path), 0o755)
		os.WriteFile(path, []byte(text+"\n"), 0o644)
	}
	return dir
}

func TestSolderedFlash(t *testing.T) {
	at := func(name, file string) string { return "class/block/" + name + "/device/" + file }
	sys := sysfs(t, map[string]string{
		at("mmcblk0", "life_time"): "0x02 0x09", at("mmcblk0", "pre_eol_info"): "0x01", at("mmcblk0", "name"): "BJTD4R", at("mmcblk0", "serial"): "0x1234", "class/block/mmcblk0/size": "61071360",
		at("mmcblk0p1", "life_time"): "0x0b 0x0b", at("mmcblk0boot0", "life_time"): "0x0b 0x0b",
		at("mmcblk1", "name"):                       "SD16G", // a card says nothing of its wear
		at("mmcblk2", "device_life_time_est_typ_a"): "0x01", at("mmcblk2", "device_life_time_est_typ_b"): "0x01", at("mmcblk2", "pre_eol_info"): "0x03",
		at("mmcblk3", "life_time"): "0x0b 0x01", at("mmcblk4", "life_time"): "0x01 0x01",
	})
	l := emmc(sys)
	var got []string
	for _, d := range l {
		got = append(got, strings.Join([]string{d.Device, js(d.Health), js(d.LifeLeftPct), d.Reason}, "|"))
	}
	eq(t, got, []string{`/dev/mmcblk0|"warn"|20|20% life left`, `/dev/mmcblk2|"crit"|100|its spare blocks are used up`, `/dev/mmcblk3|"crit"|0|0% life left`, `/dev/mmcblk4|"ok"|100|`})
	eq(t, []any{l[0].Model, l[0].Serial, l[0].Kind, *l[0].Capacity}, []any{"BJTD4R", "0x1234", "eMMC", uint64(61071360 * 512)})
	eq(t, emmc(t.TempDir()) == nil, true, "nil keeps what the monitor knew")
}

func TestIntelCards(t *testing.T) {
	sys := sysfs(t, map[string]string{
		"card0/device/vendor": "0x8086", "card0/device/hwmon/hwmon3/energy1_input": "1000000", "card0/device/hwmon/hwmon3/temp1_input": "47000", "card0/device/mem_info_vram_total": "4096", "card0/device/mem_info_vram_used": "1024",
		"card0-HDMI-A-1/device/vendor": "0x8086",
		"card1/device/vendor":          "0x1002", "card1/device/hwmon/hwmon4/energy1_input": "5",
		"card2/device/vendor": "0x8086", // in the processor
	})
	var c intelCards
	now := time.Now()
	first := c.read(sys, now)
	eq(t, len(first) == 1 && first[0].PowerW == nil, true, js(first))
	os.WriteFile(filepath.Join(sys, "card0/device/hwmon/hwmon3/energy1_input"), []byte("301000000\n"), 0o644)
	g := c.read(sys, now.Add(10*time.Second))[0]
	eq(t, []any{g.Name, g.MemUsed, g.MemTotal, int(*g.TempC), int(*g.PowerW), g.LoadPct == nil}, []any{"Intel GPU", uint64(1024), uint64(4096), 47, 30, true})
	os.WriteFile(filepath.Join(sys, "card0/device/hwmon/hwmon3/energy1_input"), []byte("5\n"), 0o644)
	eq(t, c.read(sys, now.Add(20*time.Second))[0].PowerW == nil, true, "a counter that started again")
}

func TestFans(t *testing.T) {
	sys := sysfs(t, map[string]string{
		"class/hwmon/hwmon0/name": "nct6775", "class/hwmon/hwmon0/fan1_input": "912", "class/hwmon/hwmon0/fan1_label": "CPU", "class/hwmon/hwmon0/fan2_input": "0",
		"class/hwmon/hwmon1/name": "applesmc", "class/hwmon/hwmon1/device/fan1_input": "1200",
		"class/hwmon/hwmon2/name": "amdgpu", "class/hwmon/hwmon2/fan1_input": "700", "class/hwmon/hwmon2/device/power/runtime_status": "suspended",
	})
	eq(t, fans(sys), []Fan{{"nct6775 CPU", 912}, {"nct6775 fan2", 0}, {"applesmc fan1", 1200}})
}
