package main

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	sessionLife = 7 * 24 * time.Hour
	maxFails    = 5
	lockout     = time.Minute
	// How long a role is trusted without asking the database: what a change made on the other
	// server of a shared database takes to count here.
	accountTTL = 30 * time.Second
	// Room for a backup with its metrics history.
	setupBody  = 512 << 20
	setupRoute = "POST /api/auth/setup"
	// `{user: epoch}` in the settings: when each account's password last changed.
	sessionsSince = "sessions_since"
	readOnly      = "this account can only read"
	notAToken     = "an API token cannot do this: sign in to the web interface"
)

var (
	// Settings without a secret, which pages need to show things as they were set.
	plainSettings = []string{"thresholds", "maintenance", "reminders", "charts", "map_layout", "monitor_dashboard", "dashboard", "costs"}
	// Requests with a body that only compute an answer.
	readsByPost = []string{"/api/ipam/simulate", "/api/notify/translate"}
)

type account struct {
	email  string
	viewer bool
	// Sessions opened before this are over: the password changed since.
	since int64
}

type cached struct {
	account *account
	at      time.Time
}

// accounts are those lately seen, so that a page with twenty requests asks the database once.
type accounts struct {
	mu   sync.Mutex
	seen map[string]cached
}

func (a *accounts) forget(uid string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	delete(a.seen, uid)
}

// account is nil for one that was deleted: its sessions and tokens end with it.
func (s *Server) account(ctx context.Context, uid string) (*account, error) {
	s.accounts.mu.Lock()
	hit, ok := s.accounts.seen[uid]
	s.accounts.mu.Unlock()
	if ok && time.Since(hit.at) < accountTTL {
		return hit.account, nil
	}
	user, err := s.db.first(ctx, "users", "id = "+quote(uid))
	if err != nil {
		return nil, err
	}
	var found *account
	if user != nil {
		since, err := s.db.setting(ctx, sessionsSince)
		if err != nil {
			return nil, err
		}
		all, _ := since.(row)
		t, _ := all[uid].(float64)
		role := str(user, "role")
		found = &account{str(user, "email"), role != "" && role != "admin", int64(t)} // any unknown role only reads
	}
	s.accounts.mu.Lock()
	defer s.accounts.mu.Unlock()
	maps.DeleteFunc(s.accounts.seen, func(_ string, c cached) bool { return time.Since(c.at) >= accountTTL })
	s.accounts.seen[uid] = cached{found, time.Now()}
	return found, nil
}

// endSessions signs an account out everywhere, for a new password.
func (s *Server) endSessions(ctx context.Context, uid string) error {
	v, err := s.db.setting(ctx, sessionsSince)
	if err != nil {
		return err
	}
	all, _ := v.(row)
	if all == nil {
		all = row{}
	}
	now := time.Now().Unix()
	maps.DeleteFunc(all, func(_ string, t any) bool { n, _ := t.(float64); return int64(n)+int64(sessionLife.Seconds()) <= now })
	all[uid] = now
	defer s.accounts.forget(uid)
	return s.db.setSetting(ctx, sessionsSince, all)
}

// admit finds who asks and checks that they may. Every route goes through it.
func (s *Server) admit(who access, r *http.Request, c *call) (any, error) {
	if who == anyone {
		return nil, nil
	}
	reads := r.Method == http.MethodGet || r.Method == http.MethodHead
	var a *account
	var err error
	if t := bearer(r.Header); t != "" {
		c.token = true
		if c.uid, err = s.tokenOwner(r.Context(), t, reads); err == nil {
			a, err = s.account(r.Context(), c.uid)
		}
	} else if !reads && foreign(r.Header) {
		return nil, refuse(http.StatusForbidden, "this request came from another site")
	} else {
		c.uid, a, err = s.cookieAccount(r)
	}
	switch {
	case err != nil:
		return nil, err
	case a == nil:
		return nil, refuse(http.StatusUnauthorized, "login required")
	case c.token && who != signedIn:
		return nil, refuse(http.StatusForbidden, notAToken)
	}
	c.viewer = a.viewer
	if a.viewer && who != me && !(reads && (who == signedIn || plainSetting(r.URL.Path))) && !slices.Contains(readsByPost, r.URL.Path) {
		return nil, refuse(http.StatusForbidden, readOnly)
	}
	return nil, nil
}

func plainSetting(path string) bool {
	key, ok := strings.CutPrefix(path, "/api/settings/")
	return ok && slices.Contains(plainSettings, key)
}

// foreign tells whether the browser says another site, or another app of the same domain, sent
// this: SameSite=Strict lets `other.home.lan` act on `nyx.home.lan`.
func foreign(h http.Header) bool {
	v := h.Get("sec-fetch-site")
	return v == "cross-site" || v == "same-site"
}

func (s *Server) cookieAccount(r *http.Request) (string, *account, error) {
	k, err := r.Cookie(s.cookieName())
	if err != nil {
		return "", nil, nil
	}
	uid, opened, ok := decodeSession(s.secret, k.Value, time.Now())
	if !ok {
		return "", nil, nil
	}
	a, err := s.account(r.Context(), uid)
	if err != nil || a == nil || opened < a.since {
		return "", nil, err
	}
	return uid, a, nil
}

func encodeSession(secret, uid string, expires time.Time) string {
	return fmt.Sprintf("%s.%d.%s", uid, expires.Unix(), sign(secret, expires.Unix(), uid))
}

// decodeSession gives the account, and when the session was opened.
func decodeSession(secret, value string, now time.Time) (string, int64, bool) {
	p := strings.SplitN(value, ".", 3)
	if len(p) != 3 {
		return "", 0, false
	}
	exp, err := strconv.ParseInt(p[1], 10, 64)
	if err != nil || exp <= now.Unix() || !verify(secret, exp, p[0], p[2]) {
		return "", 0, false
	}
	return p[0], exp - int64(sessionLife.Seconds()), true
}

// cookieName follows this install's secret: browsers share cookies between the ports of a host,
// so a fixed name let the other server there replace the session. A shared database shares the
// secret, hence the name, and its sessions are good on both.
func (s *Server) cookieName() string { return "nyx_session_" + sign(s.secret, 0, "cookie")[:8] }

// signIn gives a browser its session. `Secure` follows the page the browser is on, not the public
// URL: browsers silently drop a `Secure` cookie on plain HTTP.
func (s *Server) signIn(w http.ResponseWriter, r *http.Request, uid string) {
	secure := s.env.https()
	if o := r.Header.Get("origin"); o != "" {
		secure = strings.HasPrefix(o, "https://")
	}
	http.SetCookie(w, &http.Cookie{Name: s.cookieName(), Value: encodeSession(s.secret, uid, time.Now().Add(sessionLife)), Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode, MaxAge: int(sessionLife.Seconds()), Secure: secure})
}

type attempts struct {
	n  int
	at time.Time
}

// limiter counts failures of each account, in memory on purpose: a restart forgives.
type limiter struct {
	mu   sync.Mutex
	seen map[string]attempts
}

// attempt counts before the password is checked, so that many sent at once all count. False
// when there were too many.
func (l *limiter) attempt(id string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	maps.DeleteFunc(l.seen, func(_ string, a attempts) bool { return time.Since(a.at) >= lockout })
	id = strings.ToLower(id)
	a := l.seen[id]
	if a.n >= maxFails {
		return false
	}
	l.seen[id] = attempts{a.n + 1, time.Now()}
	return true
}

// undo takes back one attempt, and no more: the others still count.
func (l *limiter) undo(id string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	id = strings.ToLower(id)
	if a, ok := l.seen[id]; ok && a.n > 0 {
		l.seen[id] = attempts{a.n - 1, a.at}
	}
}

func (l *limiter) succeeded(id string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.seen, strings.ToLower(id))
}

var errTooMany = refuse(http.StatusTooManyRequests, "too many attempts, wait a minute")

func (s *Server) authRoutes() {
	s.route(anyone, "GET /api/auth/status", s.authStatus)
	s.route(anyone, setupRoute, s.setup)
	s.route(anyone, "POST /api/auth/login", s.login)
	s.route(anyone, "POST /api/auth/logout", s.logout)
	s.route(me, "POST /api/auth/password", s.changePassword)
	s.route(person, "GET /api/accounts", s.listAccounts)
	s.route(person, "POST /api/accounts", s.addAccount)
	s.route(person, "PATCH /api/accounts/{id}", s.updateAccount)
	s.route(person, "DELETE /api/accounts/{id}", s.deleteAccount)
}

func (s *Server) hasUsers(ctx context.Context) (bool, error) {
	u, err := s.db.first(ctx, "users", "")
	return u != nil, err
}

func (s *Server) authStatus(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
	ready, err := s.hasUsers(r.Context())
	if err != nil {
		return nil, err
	}
	_, a, err := s.cookieAccount(r)
	if err != nil {
		return nil, err
	}
	out := row{"needs_setup": !ready, "authenticated": a != nil, "passkeys": s.passkeys != nil, "https": s.env.https(), "public_url": s.env.publicURL,
		"shared_database": s.embedded == nil, "email": nil, "role": nil, "relay": nil}
	if a != nil {
		out["email"], out["role"] = a.email, "admin"
		if a.viewer {
			out["role"] = "viewer"
		}
	}
	return out, nil
}

func goodPassword(p string) error {
	if len(p) < 10 {
		return badRequest("password must be at least 10 characters")
	}
	return nil
}

func (s *Server) setup(w http.ResponseWriter, r *http.Request, _ *call) (any, error) {
	fresh := func() error {
		ready, err := s.hasUsers(r.Context())
		if err == nil && ready {
			err = refuse(http.StatusConflict, "already set up")
		}
		return err
	}
	if err := fresh(); err != nil {
		return nil, err
	}
	r.Body = http.MaxBytesReader(w, r.Body, setupBody) // only without accounts
	var b struct {
		Email, Password string
		Backup          json.RawMessage
	}
	if err := body(r, &b); err != nil {
		return nil, err
	}
	if err := goodPassword(b.Password); err != nil {
		return nil, err
	}
	if len(b.Backup) > 0 && string(b.Backup) != "null" {
		return nil, errNotPorted
	}
	// One at a time, and asked again: a body can be sent slowly enough for the owner to finish
	// before it does. Locked only now, so that one cannot hold the owner up either.
	s.setupOnce.Lock()
	defer s.setupOnce.Unlock()
	if err := fresh(); err != nil {
		return nil, err
	}
	u, err := s.db.create(r.Context(), "users", row{"email": b.Email, "password": b.Password, "passwordConfirm": b.Password, "verified": true})
	if err != nil {
		return nil, saveError(err)
	}
	s.signIn(w, r, str(u, "id"))
	return row{"email": u["email"]}, nil
}

func (s *Server) login(w http.ResponseWriter, r *http.Request, _ *call) (any, error) {
	var b struct{ Email, Password, Code string }
	if err := body(r, &b); err != nil {
		return nil, err
	}
	// No address is longer, and the limiter keeps in memory what it is given.
	if len(b.Email) > 254 {
		return nil, refuse(http.StatusUnauthorized, "invalid email or password")
	}
	if !s.limiter.attempt(b.Email) {
		return nil, errTooMany
	}
	u, err := s.db.userLogin(r.Context(), b.Email, b.Password)
	if err != nil {
		// Only for an account that exists: made-up ones would let anyone fill the log.
		if known, e := s.db.first(r.Context(), "users", "email = "+quote(b.Email)); e == nil && known != nil {
			s.audit(r.Context(), b.Email, "web", "login failed", "", "")
		}
		return nil, refuse(http.StatusUnauthorized, "invalid email or password")
	}
	if err := s.checkCode(r.Context(), str(u, "id"), b.Code); err != nil {
		if strings.TrimSpace(b.Code) == "" {
			// An app that signs in on its own and knows no code must not lock its owner out.
			s.limiter.undo(b.Email)
		} else {
			s.audit(r.Context(), b.Email, "web", "login failed", "", "code")
		}
		return nil, err
	}
	s.limiter.succeeded(b.Email)
	s.audit(r.Context(), b.Email, "web", "login", "", "password")
	s.signIn(w, r, str(u, "id"))
	return row{"email": u["email"]}, nil
}

func (s *Server) logout(w http.ResponseWriter, _ *http.Request, _ *call) (any, error) {
	http.SetCookie(w, &http.Cookie{Name: s.cookieName(), Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode, MaxAge: -1})
	return nil, nil
}

// changePassword signs out every other browser of the account; this one gets a new session.
func (s *Server) changePassword(w http.ResponseWriter, r *http.Request, c *call) (any, error) {
	var b struct{ Current, Password string }
	if err := body(r, &b); err != nil {
		return nil, err
	}
	if err := goodPassword(b.Password); err != nil {
		return nil, err
	}
	if !s.limiter.attempt(c.uid) {
		return nil, errTooMany
	}
	u, err := s.db.get(r.Context(), "users", c.uid)
	if err != nil {
		return nil, err
	}
	// 400, not 401: the session is fine, and the interface treats 401 as being signed out.
	if _, err := s.db.userLogin(r.Context(), str(u, "email"), b.Current); err != nil {
		return nil, badRequest("the current password is wrong")
	}
	if _, err := s.db.update(r.Context(), "users", c.uid, row{"password": b.Password, "passwordConfirm": b.Password}); err != nil {
		return nil, saveError(err)
	}
	s.limiter.succeeded(c.uid)
	if err := s.endSessions(r.Context(), c.uid); err != nil {
		return nil, err
	}
	s.signIn(w, r, c.uid)
	return nil, nil
}

func roleOf(u row) string {
	if str(u, "role") == "viewer" {
		return "viewer"
	}
	return "admin"
}

func (s *Server) listAccounts(_ http.ResponseWriter, r *http.Request, c *call) (any, error) {
	rows, err := s.db.list(r.Context(), "users", "", "email")
	out := []row{}
	for _, u := range rows {
		out = append(out, row{"id": u["id"], "email": u["email"], "role": roleOf(u), "created": u["created"], "me": u["id"] == c.uid, "totp": u["totp"] != nil && u["totp"] != ""})
	}
	return out, err
}

func goodRole(role string) error {
	if role != "admin" && role != "viewer" {
		return badRequest("role is admin or viewer")
	}
	return nil
}

func (s *Server) addAccount(_ http.ResponseWriter, r *http.Request, c *call) (any, error) {
	var b struct{ Email, Password, Role string }
	if err := body(r, &b); err != nil {
		return nil, err
	}
	if err := goodPassword(b.Password); err != nil {
		return nil, err
	}
	if err := goodRole(b.Role); err != nil {
		return nil, err
	}
	b.Email = strings.TrimSpace(b.Email)
	u, err := s.db.create(r.Context(), "users", row{"email": b.Email, "password": b.Password, "passwordConfirm": b.Password, "verified": true, "role": b.Role})
	if err != nil {
		return nil, saveError(err)
	}
	c.note(b.Email, b.Role)
	return row{"id": u["id"]}, nil
}

// notMe: the last administrator could otherwise lock everyone out.
func notMe(r *http.Request, c *call) error {
	if r.PathValue("id") == c.uid {
		return badRequest("another administrator has to do this to your account")
	}
	return nil
}

func (s *Server) updateAccount(_ http.ResponseWriter, r *http.Request, c *call) (any, error) {
	var b struct {
		Role, Password *string
		// False stops asking a code, for someone who lost their phone. Only they can turn it on.
		Totp *bool
	}
	if err := notMe(r, c); err != nil {
		return nil, err
	}
	if err := body(r, &b); err != nil {
		return nil, err
	}
	change, what := row{}, []string{}
	if b.Role != nil {
		if err := goodRole(*b.Role); err != nil {
			return nil, err
		}
		change["role"], what = *b.Role, append(what, *b.Role)
	}
	if b.Password != nil {
		if err := goodPassword(*b.Password); err != nil {
			return nil, err
		}
		change["password"], change["passwordConfirm"] = *b.Password, *b.Password
		what = append(what, "new password")
	}
	if b.Totp != nil && !*b.Totp {
		change["totp"], what = nil, append(what, "no code at sign-in")
	}
	id := r.PathValue("id")
	s.codes.Lock()
	u, err := s.db.update(r.Context(), "users", id, change)
	s.codes.Unlock()
	if err != nil {
		return nil, saveError(err)
	}
	s.accounts.forget(id)
	if b.Password != nil {
		if err := s.endSessions(r.Context(), id); err != nil {
			return nil, err
		}
	}
	c.note(str(u, "email"), strings.Join(what, ", "))
	return nil, nil
}

func (s *Server) deleteAccount(_ http.ResponseWriter, r *http.Request, c *call) (any, error) {
	if err := notMe(r, c); err != nil {
		return nil, err
	}
	id := r.PathValue("id")
	u, err := s.db.get(r.Context(), "users", id)
	if err != nil {
		return nil, orNotFound(err)
	}
	for _, coll := range []string{"passkeys", "api_tokens"} {
		rows, err := s.db.list(r.Context(), coll, "user = "+quote(id), "")
		if err == nil {
			err = s.db.deleteAll(r.Context(), coll, rows)
		}
		if err != nil {
			return nil, err
		}
	}
	if err := s.db.delete(r.Context(), "users", id); err != nil {
		return nil, err
	}
	s.accounts.forget(id)
	c.note(str(u, "email"), "")
	return nil, nil
}
