package main

import (
	"context"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"
)

// API tokens, for scripts: `Authorization: Bearer nyx_…`. Only a SHA-256 of each is stored. One
// reads, or reads and writes, may expire, and acts as the account that made it, but never reaches
// what hands out secrets.

// Every token starts with it, so that secret scanners and people know one.
const tokenPrefix = "nyx_"

// bearer is the API token of a request. Other bearer tokens (the manager's link, metrics, Home
// Assistant) have routes of their own.
func bearer(h http.Header) string {
	t, ok := strings.CutPrefix(h.Get("authorization"), "Bearer ")
	if t = strings.TrimSpace(t); !ok || !strings.HasPrefix(t, tokenPrefix) {
		return ""
	}
	return t
}

// allows tells whether a token may do this now.
func allows(t row, reads bool, now time.Time) error {
	if e := parseDate(str(t, "expires")); !e.IsZero() && !e.After(now) || e.IsZero() && str(t, "expires") != "" {
		return refuse(http.StatusUnauthorized, "this API token has expired")
	}
	if !reads && str(t, "scope") != "write" {
		return refuse(http.StatusForbidden, "this API token can only read")
	}
	return nil
}

func (s *Server) tokenOwner(ctx context.Context, token string, reads bool) (string, error) {
	t, err := s.db.first(ctx, "api_tokens", "token_hash = "+quote(sha256Hex(token)))
	if err != nil {
		return "", err
	}
	if t == nil || str(t, "user") == "" {
		return "", refuse(http.StatusUnauthorized, "invalid API token")
	}
	now := time.Now()
	if err := allows(t, reads, now); err != nil {
		return "", err
	}
	// Once an hour at most: a script that polls must not write to disk each time.
	if now.Sub(parseDate(str(t, "last_used"))) > time.Hour {
		if _, err := s.db.update(ctx, "api_tokens", str(t, "id"), row{"last_used": pbDate(now)}); err != nil {
			return "", err
		}
	}
	return str(t, "user"), nil
}

func pick(r row, keys ...string) row {
	out := make(row, len(keys))
	for _, k := range keys {
		out[k] = r[k]
	}
	return out
}

func publicToken(t row) row {
	return pick(t, "id", "name", "hint", "scope", "expires", "last_used", "created")
}

func (s *Server) tokenRoutes() {
	s.route(person, "GET /api/tokens", func(_ http.ResponseWriter, r *http.Request, c *call) (any, error) {
		rows, err := s.db.list(r.Context(), "api_tokens", "user = "+quote(c.uid), "-created")
		for i, t := range rows {
			rows[i] = publicToken(t)
		}
		return rows, err
	})
	s.route(person, "POST /api/tokens", s.addToken)
	s.route(person, "DELETE /api/tokens/{id}", func(_ http.ResponseWriter, r *http.Request, c *call) (any, error) {
		return nil, s.deleteOwn(r, c, "api_tokens")
	})
}

// deleteOwn removes a record of the account that asks, and tells nothing of those of others.
func (s *Server) deleteOwn(r *http.Request, c *call, coll string) error {
	t, err := s.db.get(r.Context(), coll, r.PathValue("id"))
	if err != nil {
		return orNotFound(err)
	}
	if str(t, "user") != c.uid {
		return errNotFound
	}
	return s.db.delete(r.Context(), coll, str(t, "id"))
}

func (s *Server) addToken(_ http.ResponseWriter, r *http.Request, c *call) (any, error) {
	var b struct {
		Name, Scope string
		Days        int
	}
	if err := body(r, &b); err != nil {
		return nil, err
	}
	b.Name = strings.TrimSpace(b.Name)
	if b.Scope == "" {
		b.Scope = "read"
	}
	switch n := utf8.RuneCountInString(b.Name); {
	case n == 0 || n > 80:
		return nil, badRequest("a token needs a name of 1 to 80 characters")
	case b.Scope != "read" && b.Scope != "write":
		return nil, badRequest("scope is read or write")
	case b.Days < 0 || b.Days > 3650:
		return nil, badRequest("days is between 0 (never expires) and 3650")
	}
	token, expires := tokenPrefix+randomHex(24), ""
	if b.Days > 0 {
		expires = pbDate(time.Now().AddDate(0, 0, b.Days))
	}
	// The hint is enough to tell tokens apart, never enough to use one.
	t, err := s.db.create(r.Context(), "api_tokens", row{"user": c.uid, "name": b.Name, "scope": b.Scope, "expires": expires, "token_hash": sha256Hex(token), "hint": token[:8] + "…" + token[len(token)-4:]})
	if err != nil {
		return nil, err
	}
	out := publicToken(t)
	out["token"] = token
	return out, nil
}
