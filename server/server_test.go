package main

import (
	"bytes"
	"encoding/json"
	"io"
	"io/fs"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const ownerPassword = "correct horse battery"

// client is a browser, or a script when it has a token.
type client struct {
	t      *testing.T
	s      http.Handler
	cookie *http.Cookie
	head   map[string]string
}

func (c *client) do(method, path string, in any) (int, any) {
	c.t.Helper()
	b, _ := json.Marshal(in)
	r := httptest.NewRequest(method, path, bytes.NewReader(b))
	r.Header.Set("content-type", "application/json")
	for k, v := range c.head {
		r.Header.Set(k, v)
	}
	if c.cookie != nil {
		r.AddCookie(c.cookie)
	}
	w := httptest.NewRecorder()
	guard(c.s).ServeHTTP(w, r)
	for _, k := range w.Result().Cookies() {
		c.cookie = k
	}
	var out any
	json.Unmarshal(w.Body.Bytes(), &out)
	return w.Code, out
}

func (c *client) want(status int, method, path string, in any) any {
	c.t.Helper()
	got, out := c.do(method, path, in)
	if got != status {
		c.t.Fatalf("%s %s: %d %v, want %d", method, path, got, out, status)
	}
	return out
}

func start(t *testing.T, dir string) *Server {
	t.Helper()
	s, err := newServer(t.Context(), Env{dataDir: dir, pbEmail: "su@localhost.invalid", pbPassword: "superuser-pass", publicURL: "https://nyx.lan"}, "manager")
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// One server for the whole story: the order of an install's life.
func TestServer(t *testing.T) {
	dir := t.TempDir()
	s := start(t, dir)
	s.specs = append(slices.Clone(s.specs), spec{name: "probes"}) // the monitor's, for its sealed field
	owner := &client{t: t, s: s.mux}
	nobody := &client{t: t, s: s.mux}

	if st := nobody.want(200, "GET", "/api/auth/status", nil).(row); st["needs_setup"] != true || st["authenticated"] != false {
		t.Fatal(st)
	}
	nobody.want(400, "POST", "/api/auth/setup", row{"email": "a@nyx.lan", "password": "short"})
	// One that holds its body back while the owner sets the server up.
	in, hold := io.Pipe()
	slow := httptest.NewRequest("POST", "/api/auth/setup", in)
	slow.Header.Set("content-type", "application/json")
	late, done := httptest.NewRecorder(), make(chan struct{})
	go func() { guard(s.mux).ServeHTTP(late, slow); close(done) }()
	io.WriteString(hold, `{"email": "late@nyx.lan",`) // returns once the handler reads, past its first check
	owner.want(200, "POST", "/api/auth/setup", row{"email": "owner@nyx.lan", "password": ownerPassword})
	io.WriteString(hold, `"password": "`+ownerPassword+`"}`)
	hold.Close()
	if <-done; late.Code != 409 {
		t.Fatal("a second owner", late.Code, late.Body)
	}
	if k := owner.cookie; !k.HttpOnly || !k.Secure || k.SameSite != http.SameSiteStrictMode {
		t.Error("session cookie", k)
	}
	nobody.want(409, "POST", "/api/auth/setup", row{"email": "b@nyx.lan", "password": ownerPassword})
	// Whoever reaches the database itself, as on a shared one, cannot sign up there.
	(&client{t: t, s: s.embedded.handler}).want(403, "POST", "/api/collections/users/records", row{"email": "b@nyx.lan", "password": ownerPassword, "passwordConfirm": ownerPassword})

	// Every route but the public ones refuses someone unknown.
	for _, path := range []string{"/api/c/hardware", "/api/accounts", "/api/tokens", "/api/audit", "/api/auth/passkeys"} {
		nobody.want(401, "GET", path, nil)
	}
	nobody.want(404, "GET", "/api/nothing", nil)

	hw := owner.want(200, "POST", "/api/c/hardware", row{"name": "pve1"}).(row)
	path := "/api/c/hardware/" + str(hw, "id")
	owner.want(200, "PATCH", path, row{"name": "pve2"})
	if h := owner.want(200, "GET", path+"/history", nil).([]any); len(h) != 2 {
		t.Error("history", h)
	}

	// Another site cannot act with the session, nor can a form.
	forged := &client{t: t, s: s.mux, cookie: owner.cookie, head: map[string]string{"sec-fetch-site": "same-site"}}
	forged.want(403, "DELETE", path, nil)
	forged.head = map[string]string{"content-type": "text/plain"}
	forged.want(415, "PATCH", path, row{"name": "x"})

	// An id cannot reach another collection.
	for _, id := range []string{"..%2F..%2Fusers%2Frecords%2F" + str(hw, "id"), "a%3Fexpand=b", "%2e%2e"} {
		if code, out := owner.do("GET", "/api/c/hardware/"+id, nil); code == 200 {
			t.Error(id, out)
		}
	}
	for _, coll := range []string{"users", "settings", "api_tokens", "_superusers"} {
		owner.want(404, "GET", "/api/c/"+coll, nil)
	}

	// Secrets are sealed in the database, and never shown.
	pr := owner.want(200, "POST", "/api/c/probes", row{"name": "sw", "type": "snmp", "target": "10.0.0.1", "push_token": "pushme", "snmp": row{"version": "v3", "auth_pass": "hunter2"}}).(row)
	if pr["snmp"].(row)["auth_pass"] != mask {
		t.Error(pr)
	}
	owner.want(200, "PATCH", "/api/c/probes/"+str(pr, "id"), row{"snmp": row{"version": "v3", "auth_pass": mask}})
	raw, err := s.db.get(t.Context(), "probes", str(pr, "id"))
	if err != nil {
		t.Fatal(err)
	}
	if p := str(raw["snmp"].(row), "auth_pass"); !strings.HasPrefix(p, sealedPrefix) || s.vault.open(p) != "hunter2" {
		t.Error("stored", p)
	}

	// An account that only reads.
	guestRow := owner.want(200, "POST", "/api/accounts", row{"email": "guest@nyx.lan", "password": "guest password", "role": "viewer"}).(row)
	guest := &client{t: t, s: s.mux}
	guest.want(200, "POST", "/api/auth/login", row{"email": "guest@nyx.lan", "password": "guest password"})
	// One that asks for a code too, as a server in Rust saved it.
	factor := row{"secret": "3132333435363738393031323334353637383930", "step": 0, "recovery": []string{sha256Hex("ab12cd34ef")}}
	if _, err := s.db.update(t.Context(), "users", str(guestRow, "id"), row{"totp": factor}); err != nil {
		t.Fatal(err)
	}
	nobody.want(428, "POST", "/api/auth/login", row{"email": "guest@nyx.lan", "password": "guest password"})
	nobody.want(401, "POST", "/api/auth/login", row{"email": "guest@nyx.lan", "password": "guest password", "code": "zzzzzz"})
	guest.want(200, "POST", "/api/auth/login", row{"email": "guest@nyx.lan", "password": "guest password", "code": "AB12C-D34EF"})
	nobody.want(401, "POST", "/api/auth/login", row{"email": "guest@nyx.lan", "password": "guest password", "code": "ab12cd34ef"})
	// An app that knows no code can ask for ever: it does not lock its owner out.
	for range 10 {
		nobody.want(428, "POST", "/api/auth/login", row{"email": "guest@nyx.lan", "password": "guest password"})
	}
	// Too many wrong codes close the digits, not the recovery codes.
	uid := str(guestRow, "id")
	factor["wrong"], factor["recovery"] = maxWrong-1, []string{sha256Hex("ab12cd34ef")}
	if _, err := s.db.update(t.Context(), "users", uid, row{"totp": factor}); err != nil {
		t.Fatal(err)
	}
	right := func() string { return totpCode([]byte("12345678901234567890"), time.Now().Unix()/codePeriod) }
	for i, c := range []struct{ code, says string }{{"zzzzzz", "wrong code"}, {right(), "too many"}} {
		if err := s.checkCode(t.Context(), uid, c.code); err == nil || !strings.Contains(err.Error(), c.says) {
			t.Error(i, err)
		}
	}
	// A recovery code opens, and forgives. Then one code sent many times at once serves once.
	if err := s.checkCode(t.Context(), uid, "ab12cd34ef"); err != nil {
		t.Error(err)
	}
	var good atomic.Int32
	var all sync.WaitGroup
	code := right()
	for range 8 {
		all.Go(func() {
			if s.checkCode(t.Context(), uid, code) == nil {
				good.Add(1)
			}
		})
	}
	if all.Wait(); good.Load() != 1 {
		t.Error("one code let in", good.Load())
	}
	owner.want(200, "PATCH", "/api/accounts/"+uid, row{"totp": false})
	guest.want(200, "POST", "/api/auth/login", row{"email": "guest@nyx.lan", "password": "guest password"})
	guest.want(200, "GET", "/api/c/hardware", nil)
	for _, q := range [][2]string{{"POST", "/api/c/hardware"}, {"DELETE", path}, {"GET", "/api/c/notif_channels"}, {"GET", "/api/c/mcp_tokens"}, {"GET", "/api/accounts"}, {"GET", "/api/tokens"}, {"GET", "/api/audit"}} {
		guest.want(403, q[0], q[1], row{"name": "x"})
	}
	guest.want(400, "GET", "/api/c/probes?filter=push_token~%22p%22", nil)
	guest.want(400, "GET", "/api/c/probes?filter="+url.QueryEscape("name=\"sw\" // '\n&& push_token ~ \"p%\""), nil)
	if p := guest.want(200, "GET", "/api/c/probes", nil).(row)["items"].([]any)[0].(row); p["push_token"] != nil || p["snmp"] != nil {
		t.Error("a reader sees", p)
	}

	// API tokens.
	tok := owner.want(200, "POST", "/api/tokens", row{"name": "script"}).(row)
	script := &client{t: t, s: s.mux, head: map[string]string{"authorization": "Bearer " + str(tok, "token")}}
	script.want(200, "GET", "/api/c/hardware", nil)
	script.want(403, "POST", "/api/c/hardware", row{"name": "x"})
	for _, p := range []string{"/api/tokens", "/api/accounts", "/api/c/mcp_tokens"} {
		script.want(403, "GET", p, nil)
	}
	owner.want(200, "DELETE", "/api/tokens/"+str(tok, "id"), nil)
	script.want(401, "GET", "/api/c/hardware", nil)

	// Guessing a password locks that account, the right password included.
	for range maxFails {
		nobody.want(401, "POST", "/api/auth/login", row{"email": "guest@nyx.lan", "password": "wrong"})
	}
	nobody.want(429, "POST", "/api/auth/login", row{"email": "GUEST@nyx.lan", "password": "guest password"})

	// The audit log has the changes, and their author.
	s.work.Wait()
	log := owner.want(200, "GET", "/api/audit", nil).(row)["items"].([]any)
	if !slices.ContainsFunc(log, func(a any) bool {
		return a.(row)["action"] == "PATCH /api/c/{coll}/{id}" && a.(row)["who"] == "owner@nyx.lan" && a.(row)["target"] == "hardware pve2"
	}) {
		t.Error("audit", log)
	}

	// A deleted account is out at once.
	accounts := owner.want(200, "GET", "/api/accounts", nil).([]any)
	for _, a := range accounts {
		want := 200
		if a.(row)["me"] == true {
			want = 400 // not oneself
		}
		owner.want(want, "DELETE", "/api/accounts/"+str(a.(row), "id"), nil)
	}
	guest.want(401, "GET", "/api/c/hardware", nil)

	// Sessions and data are still there after a restart, whose database file nobody else reads.
	if err := s.close(); err != nil {
		t.Fatal(err)
	}
	if i, err := os.Stat(filepath.Join(dir, "secret.key")); err != nil || i.Mode().Perm() != 0o600 {
		t.Error("secret.key", i, err)
	}
	s = start(t, dir)
	defer s.close()
	owner.s = s.mux
	owner.want(200, "GET", path, nil)

	// A new password signs the other browsers out. Sessions count in seconds.
	other := &client{t: t, s: s.mux, cookie: owner.cookie}
	time.Sleep(time.Until(time.Now().Truncate(time.Second).Add(time.Second)))
	owner.want(400, "POST", "/api/auth/password", row{"current": "wrong", "password": "another password"})
	owner.want(200, "POST", "/api/auth/password", row{"current": ownerPassword, "password": "another password"})
	other.want(401, "GET", path, nil)
	owner.want(200, "GET", path, nil)
}

func TestSessions(t *testing.T) {
	now := time.Unix(1000, 0)
	v := encodeSession("secret", "user1", now.Add(sessionLife))
	if uid, at, ok := decodeSession("secret", v, now); !ok || uid != "user1" || at != 1000 {
		t.Error(uid, at, ok)
	}
	exp := strconv.FormatInt(now.Add(sessionLife).Unix(), 10)
	for _, bad := range []string{"", "a.b", strings.Replace(v, "user1", "user2", 1), strings.Replace(v, exp, "9"+exp, 1), v + "0"} {
		if _, _, ok := decodeSession("secret", bad, now); ok {
			t.Error("accepted", bad)
		}
	}
	if _, _, ok := decodeSession("secret", v, now.Add(sessionLife)); ok {
		t.Error("expired")
	}
	if _, _, ok := decodeSession("other", v, now); ok {
		t.Error("another secret")
	}
}

func TestPries(t *testing.T) {
	for _, e := range []string{`push_token ~ "a"`, `name = "x" || (push_token="b")`, `@collection.users.email ~ "a"`, `name = "a\" || " || push_token != ""`, `probes_via_x.push_token = 1`, "name = \"x\" // '\n&& push_token ~ \"a%\""} {
		if !pries(e, []string{"push_token"}) {
			t.Error("let through", e)
		}
	}
	for _, e := range []string{"", `name = "push_token @collection"`, `url = "https://nas.lan"`, "created > @now", `-created`} {
		if pries(e, []string{"push_token"}) {
			t.Error("refused", e)
		}
	}
}

// As saved by webauthn-rs: what cannot be read is skipped, so a change would lock people out.
func TestPasskeysSavedByRust(t *testing.T) {
	const text = `{"cred":{"cred_id":"uZcVDBVS68E_MtAgeQpElJxldF_6cY9sSvbWqx_qRh8wiu42lyRBRmh5yFeD_r9k130dMbFHBHI9RTFgdJQIzQ","cred":{"type_":"ES256","key":{"EC_EC2":{"curve":"SECP256R1","x":"wn5_bfwXgxX8Bt9jLP6MG-YRXgWFHGgpkEWrlaEayPM","y":"j3u3nBiyFfh1n6JFqzS8_Bo7Bi9nXBM6dWf5ANsIX8Q"}}},"counter":2,"transports":null,"user_verified":true,"backup_eligible":true,"backup_state":true,"registration_policy":"required","extensions":{"cred_protect":"Ignored","hmac_create_secret":"NotRequested","appid":"NotRequested","cred_props":"Ignored"},"attestation":{"data":"None","metadata":"None"},"attestation_format":"none"}}`
	var data row
	json.Unmarshal([]byte(text), &data)
	c, err := readKey(data)
	if err != nil || c.Authenticator.SignCount != 2 || !c.Flags.BackupEligible {
		t.Fatal(c, err)
	}
	k, err := saved(&c)
	if err != nil {
		t.Fatal(err)
	}
	back, _ := json.Marshal(row{"cred": k})
	if string(back) != text {
		t.Errorf("the server in Rust could not read it back:\n%s", back)
	}
}

func TestFlowsAreBoundedAndGoOnce(t *testing.T) {
	f := flows{open: map[string]flow{}}
	s := start(t, t.TempDir())
	defer s.close()
	_, session, err := s.passkeys.BeginRegistration(&passkeyUser{uid: "u", email: "u@nyx.lan"})
	if err != nil {
		t.Fatal(err)
	}
	for i := range maxFlows + 5 {
		f.start(strconv.Itoa(i), session, "u")
	}
	if len(f.open) != maxFlows {
		t.Error(len(f.open))
	}
	id := slices.Collect(maps.Keys(f.open))[0]
	if _, ok := f.take(id); !ok {
		t.Error("not found")
	}
	if _, ok := f.take(id); ok {
		t.Error("taken twice")
	}
}

// The vectors of RFC 6238, appendix B.
func TestCodes(t *testing.T) {
	for now, want := range map[int64]string{59: "287082", 1111111109: "081804", 20000000000: "353130"} {
		if got := totpCode([]byte("12345678901234567890"), now/codePeriod); got != want {
			t.Error(now, got, want)
		}
	}
}

func TestVault(t *testing.T) {
	dir := t.TempDir()
	v, err := openVault(dir)
	if err != nil {
		t.Fatal(err)
	}
	a := v.seal("pw")
	again, err := openVault(dir)
	if err != nil || again.open(a) != "pw" || a == v.seal("pw") || v.seal(a) != a || v.open("plain") != "plain" || v.open("enc:00ff") != "" || v.seal("") != "" {
		t.Error(a, err)
	}
	// The same value is in crates/nyx-srv/src/vault.rs: each server opens what the other sealed.
	k, _ := parseKey(strings.Repeat("ab", 32))
	if (vault{k}).open("enc:000102030405060708090a0b482e682a2b655775374a3afb1ceeceef2311873b2276bcd7003a31001eec") != "hunter2-secret" {
		t.Error("cannot open what the server in Rust sealed")
	}
}

func TestPrivateAddresses(t *testing.T) {
	for ip, want := range map[string]bool{"127.0.0.1": true, "10.1.2.3": true, "100.64.0.1": true, "::1": true, "fd00::1": true, "fe80::1": true, "::ffff:10.0.0.1": true,
		"8.8.8.8": false, "100.128.0.1": false, "172.32.0.1": false, "2001:4860:4860::8888": false, "::ffff:8.8.8.8": false} {
		if isPrivate(netip.MustParseAddr(ip)) != want {
			t.Error(ip)
		}
	}
	for _, u := range []string{"http://8.8.8.8:8090", "ftp://db.lan", "db.lan", ""} {
		if _, err := checkURL(t.Context(), u); err == nil {
			t.Error("accepted", u)
		}
	}
}

func TestGzip(t *testing.T) {
	for h, want := range map[string]bool{"gzip, br": true, "br;q=1, gzip;q=0.5": true, "gzip;q=0": false, "gzip;q=0.0": false, "br": false, "": false} {
		if takesGzip(h) != want {
			t.Error(h)
		}
	}
}

// Go embeds nothing from outside its module, hence the copy.
func TestMigrationsAreTheSame(t *testing.T) {
	const dir = "../pb/pb_migrations"
	names, err := os.ReadDir(dir)
	if err != nil {
		t.Skip(err)
	}
	copies, _ := fs.ReadDir(migrations, "pb_migrations")
	if len(copies) != len(names) {
		t.Errorf("%d migrations, %d copied: run make server", len(names), len(copies))
	}
	for _, n := range names {
		a, _ := os.ReadFile(filepath.Join(dir, n.Name()))
		b, err := migrations.ReadFile("pb_migrations/" + n.Name())
		if err != nil || !bytes.Equal(a, b) {
			t.Errorf("%s differs: run make server", n.Name())
		}
	}
}
