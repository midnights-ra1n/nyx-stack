package main

import (
	"context"
	"log"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Who changed what: one line for each change by a person or an API token, and for each sign-in.
// Written by the code every route goes through, so that a new one is covered without a thought.

const auditKeep = 180 * 24 * time.Hour

// Routes that take a body but change nothing anyone would look for later.
var quiet = []string{"/api/notify/preview", "/api/notify/translate", "/api/pages/preview", "/api/probes/reload", "/api/pipelines/refresh", "/api/ipam/simulate",
	"/api/system/check", "/api/proxmox/test", "/api/dns/check", "/api/costs/cre", "/api/auth/passkey/register/start"}

// trace records a change that succeeded. The answer does not wait for it.
func (s *Server) trace(r *http.Request, c *call) {
	if c.uid == "" || r.Method == http.MethodGet || r.Method == http.MethodHead || slices.Contains(quiet, r.URL.Path) {
		return
	}
	target := c.target
	if target == "" {
		target = pathValues(r.Pattern, r)
	}
	via, action, detail := "web", r.Pattern, c.detail
	if c.token {
		via = "token"
	}
	if d := []rune(detail); len(d) > 300 {
		detail = string(d[:300])
	}
	s.work.Go(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		who := c.uid
		if a, err := s.account(ctx, c.uid); err == nil && a != nil {
			who = a.email
		}
		s.audit(ctx, who, via, action, target, detail)
	})
}

// pathValues gives the variable parts of a path: `abc` of `/api/hosts/abc`.
func pathValues(pattern string, r *http.Request) string {
	var out []string
	for part := range strings.SplitSeq(pattern, "/") {
		if strings.HasPrefix(part, "{") {
			out = append(out, r.PathValue(strings.Trim(part, "{}")))
		}
	}
	return strings.Join(out, " ")
}

func (s *Server) audit(ctx context.Context, who, via, action, target, detail string) {
	if _, err := s.db.create(ctx, "audit", row{"who": who, "via": via, "action": action, "target": target, "detail": detail}); err != nil {
		log.Print("cannot write the audit log: ", err)
	}
}

func (s *Server) auditRoutes() {
	s.route(person, "GET /api/audit", func(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
		n, err := strconv.Atoi(r.FormValue("page"))
		if err != nil {
			n = 1
		}
		p, err := s.db.page(r.Context(), "audit", url.Values{"sort": {"-created"}, "page": {strconv.Itoa(n)}, "perPage": {"100"}})
		for i, a := range p.Items {
			p.Items[i] = pick(a, "id", "created", "who", "via", "action", "target", "detail")
		}
		return p, err
	})
}
