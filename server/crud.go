package main

import (
	"log"
	"net/http"
	"net/url"
	"reflect"
	"regexp"
	"slices"
	"strings"
)

// Generic routes over the collections of a role, so that pages of records need none of their own.

// spec allows a collection.
type spec struct {
	name string
	// Never sent to the browser, nor taken from it.
	hidden []string
	// Keeps the changes made from the interface, shown on the record's page.
	history bool
}

var (
	// An API token neither reads nor writes these, so it cannot make itself an MCP token.
	credentials = []string{"mcp_tokens", "api_tokens", "passkeys"}
	// What an account that only reads never sees: channel addresses hold passwords and keys.
	adminOnly = []string{"notif_channels"}
	// Secrets among the fields of a collection it does see.
	private = map[string][]string{"probes": {"snmp", "push_token"}, "pipelines": {"token"}, "notif_rules": {"last_error"}}
	// Fields holding an object whose passwords are sealed at rest and masked to the browser.
	sealed   = map[string]string{"probes": "snmp"}
	snmpKeys = []string{"community", "auth_pass", "priv_pass"}
)

func (s *Server) crudRoutes() {
	s.route(signedIn, "GET /api/c/{coll}", s.listRecords)
	s.route(signedIn, "POST /api/c/{coll}", s.createRecord)
	s.route(signedIn, "GET /api/c/{coll}/{id}", s.oneRecord)
	s.route(signedIn, "PATCH /api/c/{coll}/{id}", s.updateRecord)
	s.route(signedIn, "DELETE /api/c/{coll}/{id}", s.deleteRecord)
	s.route(signedIn, "GET /api/c/{coll}/{id}/history", s.recordHistory)
}

func (s *Server) spec(r *http.Request, c *call) (spec, error) {
	i := slices.IndexFunc(s.specs, func(p spec) bool { return p.name == r.PathValue("coll") })
	if i < 0 {
		return spec{}, errNotFound
	}
	p := s.specs[i]
	secret := slices.Contains(credentials, p.name)
	if c.token && secret {
		return p, refuse(http.StatusForbidden, notAToken)
	}
	if c.viewer && (secret || slices.Contains(adminOnly, p.name)) {
		return p, refuse(http.StatusForbidden, readOnly)
	}
	return p, nil
}

// unseen are the fields this caller gets no word of.
func unseen(p spec, c *call) []string {
	if c.viewer {
		return slices.Concat(p.hidden, private[p.name])
	}
	return p.hidden
}

// strip takes out of a record what must not leave the server.
func strip(r row, p spec, unseen []string) row {
	if o, ok := r[sealed[p.name]].(row); ok {
		maskFields(o, snmpKeys)
	}
	for _, f := range slices.Concat(unseen, []string{"collectionId", "collectionName"}) {
		delete(r, f)
	}
	return r
}

var (
	quoted = regexp.MustCompile(`"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?`)
	macros = regexp.MustCompile(`@(now|today|yesterday|tomorrow|month|year|week|day|hour|minute|second)`)
	word   = regexp.MustCompile(`[A-Za-z0-9_]+`)
)

// pries tells whether a filter or a sort names a field the answer would hide, or reaches into
// other collections: which records match would give it away, one letter at a time. Comments are
// refused too: PocketBase skips them, so a quote in one would hide what follows from this check.
func pries(expr string, forbidden []string) bool {
	bare := quoted.ReplaceAllString(expr, " ")
	return strings.Contains(bare, "//") || strings.Contains(macros.ReplaceAllString(bare, ""), "@") ||
		slices.ContainsFunc(word.FindAllString(bare, -1), func(w string) bool { return slices.Contains(forbidden, w) })
}

func (s *Server) listRecords(_ http.ResponseWriter, r *http.Request, c *call) (any, error) {
	p, err := s.spec(r, c)
	if err != nil {
		return nil, err
	}
	q, hide := r.URL.Query(), unseen(p, c)
	if pries(q.Get("filter"), hide) || pries(q.Get("sort"), hide) {
		return nil, badRequest("this filter or sort names a hidden field")
	}
	ask := url.Values{"filter": {q.Get("filter")}, "sort": {q.Get("sort")}, "page": {"1"}, "perPage": {"200"}}
	for _, k := range []string{"page", "perPage"} {
		if q.Has(k) {
			ask.Set(k, q.Get(k))
		}
	}
	out, err := s.db.page(r.Context(), p.name, ask)
	if err != nil {
		return nil, saveError(err)
	}
	for _, rec := range out.Items {
		strip(rec, p, hide)
	}
	return out, nil
}

func (s *Server) oneRecord(_ http.ResponseWriter, r *http.Request, c *call) (any, error) {
	p, err := s.spec(r, c)
	if err != nil {
		return nil, err
	}
	rec, err := s.db.get(r.Context(), p.name, r.PathValue("id"))
	if err != nil {
		return nil, orNotFound(err)
	}
	return strip(rec, p, unseen(p, c)), nil
}

// change reads what to save, without the fields nobody may write.
func (s *Server) change(r *http.Request, p spec) (row, error) {
	var b row
	if err := body(r, &b); err != nil {
		return nil, err
	}
	if b == nil {
		return nil, badRequest("not the expected JSON: an object")
	}
	for _, f := range p.hidden {
		delete(b, f)
	}
	return b, nil
}

func (s *Server) seal(p spec, b, old row) {
	if o, ok := b[sealed[p.name]].(row); ok {
		was, _ := old[sealed[p.name]].(row)
		s.vault.sealFields(o, was, snmpKeys)
	}
}

func (s *Server) createRecord(_ http.ResponseWriter, r *http.Request, c *call) (any, error) {
	p, err := s.spec(r, c)
	if err != nil {
		return nil, err
	}
	b, err := s.change(r, p)
	if err != nil {
		return nil, err
	}
	s.seal(p, b, nil)
	rec, err := s.db.create(r.Context(), p.name, b)
	if err != nil {
		return nil, saveError(err)
	}
	s.remember(r, p, rec, "create", []row{})
	c.note(p.name+" "+title(rec), "")
	return strip(rec, p, p.hidden), nil
}

func (s *Server) updateRecord(_ http.ResponseWriter, r *http.Request, c *call) (any, error) {
	p, err := s.spec(r, c)
	if err != nil {
		return nil, err
	}
	b, err := s.change(r, p)
	if err != nil {
		return nil, err
	}
	var old row
	if _, secret := b[sealed[p.name]]; p.history || secret {
		if old, err = s.db.get(r.Context(), p.name, r.PathValue("id")); err != nil {
			return nil, orNotFound(err)
		}
	}
	s.seal(p, b, old)
	rec, err := s.db.update(r.Context(), p.name, r.PathValue("id"), b)
	if err != nil {
		return nil, saveError(err)
	}
	keys := []string{}
	for k := range b {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	c.note(p.name+" "+title(rec), strings.Join(keys, ", "))
	if d := diff(old, rec, keys); p.history && len(d) > 0 {
		s.remember(r, p, rec, "update", d)
	}
	return strip(rec, p, p.hidden), nil
}

func (s *Server) deleteRecord(_ http.ResponseWriter, r *http.Request, c *call) (any, error) {
	p, err := s.spec(r, c)
	if err != nil {
		return nil, err
	}
	id := r.PathValue("id")
	if rec, err := s.db.get(r.Context(), p.name, id); err == nil {
		c.note(p.name+" "+title(rec), "")
	}
	if err := s.db.delete(r.Context(), p.name, id); err != nil {
		return nil, saveError(err)
	}
	// The record's files go with it. The manager's hourly sweep catches any left behind.
	if p.name != "attachments" && slices.ContainsFunc(s.specs, func(p spec) bool { return p.name == "attachments" }) {
		files, err := s.db.list(r.Context(), "attachments", "coll = "+quote(p.name)+" && record = "+quote(id), "")
		if err == nil {
			err = s.db.deleteAll(r.Context(), "attachments", files)
		}
		if err != nil {
			log.Printf("files of %s %s: %v", p.name, id, err)
		}
	}
	return nil, nil
}

func title(r row) string {
	for _, k := range []string{"name", "title", "address"} {
		if t := str(r, k); t != "" {
			return t
		}
	}
	return ""
}

// diff lists the fields sent that the save did change. Notes can be long: their start is enough.
func diff(old, now row, keys []string) []row {
	short := func(v any) any {
		if t, ok := v.(string); ok {
			if c := []rune(t); len(c) > 200 {
				return string(c[:200]) + "…"
			}
		}
		return v
	}
	out := []row{}
	for _, k := range keys {
		if !reflect.DeepEqual(old[k], now[k]) {
			out = append(out, row{"field": k, "from": short(old[k]), "to": short(now[k])})
		}
	}
	return out
}

// remember writes one line of history, only when a person saves: no write in the background.
func (s *Server) remember(r *http.Request, p spec, rec row, action string, changes []row) {
	if !p.history {
		return
	}
	if _, err := s.db.create(r.Context(), "history", row{"coll": p.name, "record": rec["id"], "name": title(rec), "action": action, "changes": changes}); err != nil {
		log.Printf("cannot record the history of %s: %v", p.name, err)
	}
}

func (s *Server) recordHistory(_ http.ResponseWriter, r *http.Request, c *call) (any, error) {
	p, err := s.spec(r, c)
	if err != nil {
		return nil, err
	}
	if !p.history {
		return nil, errNotFound
	}
	out, err := s.db.page(r.Context(), "history", url.Values{"filter": {"coll = " + quote(p.name) + " && record = " + quote(r.PathValue("id"))}, "sort": {"-created"}, "perPage": {"200"}})
	return out.Items, err
}
