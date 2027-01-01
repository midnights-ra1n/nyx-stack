package main

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"rsc.io/qr"
)

// Around the inventory: files attached to records, QR codes for labels, read-only shares, DNS
// checks and interventions that repeat.

const (
	uploadRoute = "POST /api/attachments/{coll}/{id}"
	maxFile     = 50 << 20
)

var (
	attachable = []string{"hardware", "virtual_assets", "components", "racks", "interventions", "deployments", "decisions", "subscriptions", "backups", "runbooks"}
	// Shown in the page as they are. Anything else is downloaded, so a page or an SVG someone
	// uploaded never runs here.
	inline    = []string{"image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf"}
	shareable = []string{"hardware", "virtual_assets", "map"}
	// Never in a share: money, notes and management access.
	// All a share says of a record, as PUBLIC_FIELDS on its page: a field added later stays private.
	public     = []string{"name", "tags", "category", "type", "manufacturer", "model", "serial", "status", "location", "cpu", "ram", "storage", "ports", "firmware", "parent", "hostname", "vcpu", "ram_mb", "disk_gb", "warranty_until"}
	shareToken = regexp.MustCompile(`^[0-9a-f]{48}$`)
	errGone    = refuse(http.StatusNotFound, "this link does not exist or has expired")
)

// cleanName makes a file name safe to store, and to send back in a header.
func cleanName(raw string) string {
	if i := strings.LastIndexAny(raw, `/\`); i >= 0 {
		raw = raw[i+1:]
	}
	name := []rune(strings.Map(func(c rune) rune {
		if unicode.IsControl(c) || c == '"' || c == ';' || c == unicode.ReplacementChar {
			return -1
		}
		return c
	}, raw))
	return cmp.Or(strings.TrimSpace(string(name[:min(len(name), 120)])), "file")
}

func (s *Server) upload(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
	coll, id := r.PathValue("coll"), r.PathValue("id")
	if !slices.Contains(attachable, coll) {
		return nil, errNotFound
	}
	if _, err := s.db.get(r.Context(), coll, id); err != nil {
		return nil, orNotFound(err)
	}
	// shortcut: a file is held in memory while it is saved, stream it if larger ones are allowed.
	data, err := io.ReadAll(io.LimitReader(r.Body, maxFile+1))
	if err != nil || len(data) == 0 || len(data) > maxFile {
		return nil, badRequest("a file must hold between 1 byte and 50 MB")
	}
	raw := cmp.Or(r.Header.Get("x-file-name"), "file")
	if plain, err := url.PathUnescape(raw); err == nil {
		raw = plain
	}
	kind, _, err := mime.ParseMediaType(r.Header.Get("content-type"))
	if err != nil || len(kind) > 99 || !strings.Contains(kind, "/") {
		kind = "application/octet-stream"
	}
	name := cleanName(raw)
	rec, err := s.db.upload(r.Context(), "attachments", map[string]string{"coll": coll, "record": id, "name": name, "size": fmt.Sprint(len(data)), "mime": kind}, "file", name, data)
	if err != nil {
		return nil, saveError(err)
	}
	return rec, nil
}

func (s *Server) download(w http.ResponseWriter, r *http.Request, _ *call) (any, error) {
	rec, err := s.db.get(r.Context(), "attachments", r.PathValue("id"))
	if err != nil {
		return nil, orNotFound(err)
	}
	data, err := s.db.file(r.Context(), "attachments", str(rec, "id"), str(rec, "file"))
	if err != nil {
		return nil, orNotFound(err)
	}
	how, kind := "attachment", "application/octet-stream"
	if m := str(rec, "mime"); r.URL.Query().Get("download") != "true" && slices.Contains(inline, m) {
		how, kind = "inline", m
	}
	ascii := strings.Map(func(c rune) rune {
		if c > unicode.MaxASCII {
			return '_'
		}
		return c
	}, cleanName(str(rec, "name")))
	h := w.Header()
	h.Set("content-type", kind)
	h.Set("content-disposition", how+`; filename="`+ascii+`"`)
	h.Set("content-security-policy", "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'")
	h.Set("cache-control", "private, no-store")
	w.Write(data)
	return handled, nil
}

// tidyFiles removes the files whose record is gone.
func (s *Server) tidyFiles(ctx context.Context) error {
	files, err := s.db.list(ctx, "attachments", "", "")
	if err != nil {
		return err
	}
	gone, known := []row{}, map[[2]string]bool{}
	for _, f := range files {
		key := [2]string{str(f, "coll"), str(f, "record")}
		there, seen := known[key]
		if !seen {
			if slices.Contains(attachable, key[0]) {
				_, err := s.db.get(ctx, key[0], key[1])
				// Only a record that is not there: any other failure must delete nothing.
				if e, ok := errors.AsType[*pbError](err); err != nil && !(ok && e.status == http.StatusNotFound) {
					return err
				}
				there = err == nil
			}
			known[key] = there
		}
		if !there {
			gone = append(gone, f)
		}
	}
	return s.db.deleteAll(ctx, "attachments", gone)
}

// qrCode is an SVG, for the labels printed from the inventory.
func qrCode(w http.ResponseWriter, r *http.Request, _ *call) (any, error) {
	text := r.URL.Query().Get("text")
	if text == "" || len(text) > 512 {
		return nil, badRequest("a QR code holds 1 to 512 characters")
	}
	code, err := qr.Encode(text, qr.M)
	if err != nil {
		return nil, badRequest(err.Error())
	}
	const quiet = 4 // modules left blank around, or scanners miss it
	var d strings.Builder
	for y := range code.Size {
		for x := range code.Size {
			if code.Black(x, y) {
				fmt.Fprintf(&d, "M%d %dh1v1h-1z", x+quiet, y+quiet)
			}
		}
	}
	side := code.Size + 2*quiet
	w.Header().Set("content-type", "image/svg+xml")
	w.Header().Set("cache-control", "private, max-age=86400")
	fmt.Fprintf(w, `<?xml version="1.0" standalone="yes"?><svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="%[1]d" height="%[1]d" viewBox="0 0 %[2]d %[2]d" shape-rendering="crispEdges"><rect width="%[2]d" height="%[2]d" fill="#fff"/><path d="%[3]s" fill="#000"/></svg>`, side*max(1, (160+side-1)/side), side, d.String())
	return handled, nil
}

// createShare makes a read-only link. Its token is shown once: only its hash is kept.
func (s *Server) createShare(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
	var b struct {
		Coll, Record, Label string
		Days                int // 0 for a link that does not expire
	}
	if err := body(r, &b); err != nil {
		return nil, err
	}
	if !slices.Contains(shareable, b.Coll) || b.Days < 0 || b.Days > 3650 {
		return nil, badRequest("cannot share this")
	}
	if b.Coll != "map" {
		if _, err := s.db.get(r.Context(), b.Coll, b.Record); err != nil {
			return nil, orNotFound(err)
		}
	}
	expires := ""
	if b.Days > 0 {
		expires = pbDate(time.Now().AddDate(0, 0, b.Days))
	}
	label := []rune(b.Label)
	token := randomHex(24)
	rec, err := s.db.create(r.Context(), "shares", row{"token_hash": sha256Hex(token), "coll": b.Coll, "record": b.Record, "label": string(label[:min(len(label), 120)]), "expires_at": expires})
	if err != nil {
		return nil, saveError(err)
	}
	return row{"id": rec["id"], "token": token}, nil
}

// only keeps the named fields of each record.
func only(rows []row, fields ...string) []row {
	out := make([]row, len(rows))
	for i, r := range rows {
		out[i] = row{}
		for _, f := range fields {
			out[i][f] = r[f]
		}
	}
	return out
}

// shared is the record behind a link, for anyone who holds it: no account, nothing to write.
func (s *Server) shared(w http.ResponseWriter, r *http.Request, _ *call) (any, error) {
	ctx, token := r.Context(), r.PathValue("token")
	if !shareToken.MatchString(token) {
		return nil, errGone
	}
	share, err := s.db.first(ctx, "shares", "token_hash = "+quote(sha256Hex(token)))
	if err != nil {
		return nil, err
	}
	if share == nil {
		return nil, errGone
	}
	if v := str(share, "expires_at"); v != "" && !parseDate(v).After(time.Now()) {
		return nil, errGone
	}
	w.Header().Set("x-robots-tag", "noindex")
	coll, id := str(share, "coll"), str(share, "record")
	if coll == "map" {
		svg, _, _, err := s.drawMap(ctx, "svg")
		return row{"kind": "map", "label": share["label"], "svg": svg}, err
	}
	if !slices.Contains(shareable, coll) {
		return nil, errGone
	}
	rec, err := s.db.get(ctx, coll, id)
	if err != nil {
		if orNotFound(err) == errNotFound {
			return nil, errGone
		}
		return nil, err
	}
	name := str(rec, "name")
	maps.DeleteFunc(rec, func(k string, _ any) bool { return !slices.Contains(public, k) })
	out := row{"kind": coll, "label": share["label"], "record": rec}
	related := []struct {
		key, coll, filter, sort string
		fields                  []string
	}{{"guests", "virtual_assets", "parent = " + quote(name), "name", []string{"name", "type", "status"}}}
	if coll == "hardware" {
		of := "device = " + quote(id)
		related = append(related, struct {
			key, coll, filter, sort string
			fields                  []string
		}{"components", "components", of, "type,name", []string{"name", "type", "model", "capacity", "slot", "status"}}, struct {
			key, coll, filter, sort string
			fields                  []string
		}{"ports", "ports", of, "name", []string{"name", "speed", "vlan"}})
	}
	for _, q := range related {
		rows, err := s.db.list(ctx, q.coll, q.filter, q.sort)
		if err != nil {
			return nil, err
		}
		out[q.key] = only(rows, q.fields...)
	}
	return out, nil
}

// dnsVerdict compares what a DNS record says with what its name resolves to, and with the IPAM.
func dnsVerdict(rec row, resolved []netip.Addr, addresses []row) row {
	name, kind, value := str(rec, "name"), str(rec, "type"), strings.TrimSpace(str(rec, "value"))
	if rec["type"] == nil {
		kind = "A"
	}
	short := func(n string) string { n, _, _ = strings.Cut(n, "."); return strings.ToLower(n) }
	problems, got := []string{}, make([]string, len(resolved))
	for i, ip := range resolved {
		got[i] = ip.String()
	}
	if kind == "A" || kind == "AAAA" {
		ip, err := netip.ParseAddr(value)
		if err != nil {
			problems = append(problems, value+" is not an address")
		} else {
			if len(resolved) > 0 && !slices.Contains(resolved, ip) {
				problems = append(problems, fmt.Sprintf("resolves to %s, not %s", strings.Join(got, ", "), ip))
			}
			if i := slices.IndexFunc(addresses, func(a row) bool { return a["address"] == value }); i < 0 {
				problems = append(problems, ip.String()+" is not in the IPAM")
			} else {
				names := []string{}
				for _, k := range []string{"hostname", "device"} {
					if n := str(addresses[i], k); n != "" {
						names = append(names, short(n))
					}
				}
				if len(names) > 0 && !slices.Contains(names, short(name)) {
					problems = append(problems, fmt.Sprintf("the IPAM gives %s to %s", ip, strings.Join(names, ", ")))
				}
			}
		}
	}
	if len(resolved) == 0 && slices.Contains([]string{"A", "AAAA", "CNAME"}, kind) {
		problems = append(problems, "does not resolve from the manager")
	}
	return row{"id": rec["id"], "resolved": got, "problems": problems}
}

// dnsCheck resolves every record with the manager's own resolver.
func (s *Server) dnsCheck(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
	var records, addresses []row
	if err := s.lists(r.Context(), []wanted{{&records, "dns_records", "name"}, {&addresses, "ip_addresses", ""}}); err != nil {
		return nil, err
	}
	out := make([]row, len(records))
	var work sync.WaitGroup
	slots := make(chan struct{}, 32)
	for i, rec := range records {
		work.Go(func() {
			slots <- struct{}{}
			defer func() { <-slots }()
			ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
			defer cancel()
			ips, _ := net.DefaultResolver.LookupNetIP(ctx, "ip", strings.TrimRight(str(rec, "name"), "."))
			for n := range ips {
				ips[n] = ips[n].Unmap()
			}
			slices.SortFunc(ips, netip.Addr.Compare)
			out[i] = dnsVerdict(rec, slices.Compact(ips), addresses)
		})
	}
	work.Wait()
	return out, nil
}

// nextDate is the day a repeating intervention comes back, the zero time when it does not.
func nextDate(done time.Time, every int, unit string) time.Time {
	if every <= 0 || every > 36500 {
		return time.Time{}
	}
	switch unit {
	case "days":
		return done.AddDate(0, 0, every)
	case "weeks":
		return done.AddDate(0, 0, 7*every)
	case "years":
		every *= 12
	case "months":
	default:
		return time.Time{}
	}
	// A month after 31 January is the last day of February, not early March.
	first := time.Date(done.Year(), done.Month()+time.Month(every), 1, 0, 0, 0, 0, time.UTC)
	return first.AddDate(0, 0, min(done.Day(), first.AddDate(0, 1, -1).Day())-1)
}

var ticked = regexp.MustCompile(`(?m)^(.*?)- \[[xX]\]`)

// repeatInterventions gives each one done its next, planned and with nothing ticked, once.
func (s *Server) repeatInterventions(ctx context.Context) error {
	rows, err := s.db.list(ctx, "interventions", "status = 'done' && every > 0 && next_made = false", "")
	if err != nil {
		return err
	}
	for _, i := range rows {
		done := parseDate(str(i, "done_at"))
		if done.IsZero() {
			done = time.Now().UTC()
		}
		if next := nextDate(done, int(num(i, "every")), str(i, "every_unit")); !next.IsZero() {
			again := only([]row{i}, "title", "type", "asset", "owner", "category", "tags", "every", "every_unit")[0]
			again["status"], again["scheduled_at"] = "todo", next.Format("2006-01-02")+" 00:00:00.000Z"
			again["checklist"] = ticked.ReplaceAllString(str(i, "checklist"), "${1}- [ ]")
			if _, err := s.db.create(ctx, "interventions", again); err != nil {
				return err
			}
		}
		if _, err := s.db.update(ctx, "interventions", str(i, "id"), row{"next_made": true}); err != nil {
			return err
		}
	}
	return nil
}

func (s *Server) recordRoutes() {
	s.route(signedIn, uploadRoute, s.upload)
	s.route(signedIn, "GET /api/attachments/{id}", s.download)
	s.route(signedIn, "GET /api/qr", qrCode)
	s.route(signedIn, "POST /api/shares", s.createShare)
	s.route(anyone, "GET /api/public/{token}", s.shared)
	s.route(signedIn, "POST /api/dns/check", s.dnsCheck)
}

// filePath is where PocketBase keeps a file of a record.
func filePath(coll, id, name string) string {
	return "/api/files/" + coll + "/" + id + "/" + url.PathEscape(path.Base(name))
}
