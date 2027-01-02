package main

import (
	"cmp"
	"context"
	encxml "encoding/xml"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
)

// Tasks and events, kept the same in Nyx and in a Nextcloud calendar over CalDAV. What is
// changed here is sent at once. CalDAV cannot push, so changes made there are asked for every
// 30 seconds, and read only when the calendar's tag moved.

const (
	reportBody = `<?xml version="1.0"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"/></c:filter></c:calendar-query>`
	ctagBody   = `<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:cs="http://calendarserver.org/ns/"><d:prop><cs:getctag/></d:prop></d:propfind>`
	icsTime    = "20060102T150405Z"
	maxDav     = 64 << 20
)

var (
	toICS   = map[string]string{"done": "COMPLETED", "doing": "IN-PROCESS", "cancelled": "CANCELLED"}
	fromICS = map[string]string{"COMPLETED": "done", "IN-PROCESS": "doing", "CANCELLED": "cancelled"}
	// The password must not follow a redirect to another machine.
	davClient = &http.Client{Timeout: 20 * time.Second, CheckRedirect: noRedirect}
)

type calendar struct {
	mu   sync.Mutex // one exchange at a time: a task sent during a sync would look deleted there
	ctag string
}

// entry is a task or an event, as the `tasks` collection holds it.
type entry struct {
	uid, title, description, due, kind, status string
	tags                                       []string
}

func (e entry) closed() bool { return e.status == "done" || e.status == "cancelled" }

// splitICS cuts a value at its commas, but not at the escaped ones, and unescapes the parts.
func splitICS(v string) []string {
	out, part, escaped := []string{}, strings.Builder{}, false
	for _, c := range v {
		switch {
		case escaped && (c == 'n' || c == 'N'):
			part.WriteByte('\n')
		case escaped:
			part.WriteRune(c)
		case c == '\\':
			escaped = true
			continue
		case c == ',':
			out = append(out, part.String())
			part.Reset()
		default:
			part.WriteRune(c)
		}
		escaped = false
	}
	return append(out, part.String())
}

// Commas some apps leave bare in a text are part of it.
func unescapeICS(v string) string { return strings.Join(splitICS(v), ",") }

var escapeICS = strings.NewReplacer(`\`, `\\`, ";", `\;`, ",", `\,`, "\r", "", "\n", `\n`).Replace

func digits(v string) string {
	return strings.Map(func(c rune) rune {
		if c < '0' || c > '9' {
			return -1
		}
		return c
	}, v)
}

// icsDate reads `20261105T100000Z` or `20261105`.
// shortcut: local times are read as UTC, resolve their TZID if the offset shows in reminders.
func icsDate(v string) string {
	d := digits(v)
	if len(d) == 8 {
		d += "000000"
	}
	if len(d) < 14 {
		return ""
	}
	t, err := time.Parse("20060102150405", d[:14])
	if err != nil {
		return ""
	}
	return pbDate(t)
}

// parseICS gives the first task or event of a calendar object.
func parseICS(text string) (e entry, ok bool) {
	text = strings.NewReplacer("\r\n ", "", "\r\n\t", "", "\n ", "", "\n\t", "").Replace(text)
	for line := range strings.Lines(text) {
		line = strings.TrimRight(line, "\r\n")
		switch line {
		case "BEGIN:VTODO":
			e.kind = "task"
			continue
		case "BEGIN:VEVENT":
			e.kind = "event"
			continue
		}
		if e.kind == "" {
			continue
		}
		if line == "END:VTODO" || line == "END:VEVENT" {
			break
		}
		key, value, _ := strings.Cut(line, ":")
		key, _, _ = strings.Cut(key, ";")
		switch key {
		case "UID":
			e.uid = value
		case "SUMMARY":
			e.title = unescapeICS(value)
		case "DESCRIPTION":
			e.description = unescapeICS(value)
		case "DUE":
			e.due = icsDate(value)
		case "DTSTART":
			if e.due == "" {
				e.due = icsDate(value)
			}
		case "STATUS":
			e.status = fromICS[value]
		case "CATEGORIES":
			for _, tag := range splitICS(value) {
				// A comma separates tags in the database too.
				if tag = strings.TrimSpace(strings.ReplaceAll(tag, ",", " ")); tag != "" {
					e.tags = append(e.tags, tag)
				}
			}
		}
	}
	e.status = cmp.Or(e.status, "todo")
	return e, e.uid != ""
}

// buildICS writes a task, or an event on a day or for an hour, as calendar apps make them.
func buildICS(e entry) string {
	block := "VTODO"
	if e.kind == "event" {
		block = "VEVENT"
	}
	lines := []string{"BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Nyx//Manager//EN", "BEGIN:" + block, "UID:" + e.uid, "DTSTAMP:" + time.Now().UTC().Format(icsTime), "SUMMARY:" + escapeICS(e.title)}
	if e.description != "" {
		lines = append(lines, "DESCRIPTION:"+escapeICS(e.description))
	}
	at := parseDate(e.due)
	switch {
	case e.kind == "event" && at.IsZero():
	case e.kind == "event" && at.Equal(at.Truncate(24*time.Hour)):
		lines = append(lines, "DTSTART;VALUE=DATE:"+at.Format("20060102"), "DTEND;VALUE=DATE:"+at.AddDate(0, 0, 1).Format("20060102"))
	case e.kind == "event":
		lines = append(lines, "DTSTART:"+at.Format(icsTime), "DTEND:"+at.Add(time.Hour).Format(icsTime))
	default:
		if !at.IsZero() {
			lines = append(lines, "DUE:"+at.Format(icsTime))
		}
		if len(e.tags) > 0 {
			tags := make([]string, len(e.tags))
			for i, t := range e.tags {
				tags[i] = escapeICS(t)
			}
			lines = append(lines, "CATEGORIES:"+strings.Join(tags, ","))
		}
		lines = append(lines, "STATUS:"+cmp.Or(toICS[e.status], "NEEDS-ACTION"))
		if pct := progress(e.description, e.status); pct >= 0 {
			lines = append(lines, fmt.Sprint("PERCENT-COMPLETE:", pct))
		}
	}
	return strings.Join(append(lines, "END:"+block, "END:VCALENDAR", ""), "\r\n")
}

// progress is 100 for a task done, else the share of its checklist that is ticked, and -1
// without one: Nextcloud then keeps what it shows.
func progress(description, status string) int {
	if status == "done" {
		return 100
	}
	items, done := 0, 0
	for l := range strings.Lines(description) {
		l = strings.TrimSpace(l)
		if strings.HasPrefix(l, "- [") {
			items++
		}
		if strings.HasPrefix(l, "- [x]") || strings.HasPrefix(l, "- [X]") {
			done++
		}
	}
	if items == 0 {
		return -1
	}
	return done * 100 / items
}

type davItem struct {
	Href  string `xml:"href"`
	Props []struct {
		Etag string `xml:"prop>getetag"`
		Ctag string `xml:"prop>getctag"`
		Data string `xml:"prop>calendar-data"`
	} `xml:"propstat"`
}

func readDav(data []byte) ([]davItem, error) {
	var out struct {
		Items []davItem `xml:"response"`
	}
	err := encxml.Unmarshal(data, &out)
	return out.Items, err
}

type dav struct{ origin, base, user, password string }

// dav is nil when Nextcloud is not set up.
func (s *Server) dav(ctx context.Context) (*dav, error) {
	v, err := s.db.setting(ctx, "nextcloud")
	c, _ := v.(row)
	d := &dav{origin: strings.TrimRight(str(c, "url"), "/"), user: str(c, "user"), password: str(c, "password")}
	if err != nil || d.origin == "" || d.user == "" || str(c, "calendar") == "" {
		return nil, err
	}
	d.base = d.origin + "/remote.php/dav/calendars/" + d.user + "/" + str(c, "calendar") + "/"
	return d, nil
}

// at is the address of an object Nextcloud named by its path, on that Nextcloud only.
func (d *dav) at(href string) (string, error) {
	if !strings.HasPrefix(href, "/") {
		return "", errors.New("Nextcloud gave an address that is not a path")
	}
	return d.origin + href, nil
}

func (d *dav) send(ctx context.Context, method, address, depth, kind, body string) (*http.Response, []byte, error) {
	r, err := http.NewRequestWithContext(ctx, method, address, strings.NewReader(body))
	if err != nil {
		return nil, nil, err
	}
	r.SetBasicAuth(d.user, d.password)
	r.Header.Set("depth", depth)
	r.Header.Set("content-type", kind+"; charset=utf-8")
	res, err := davClient.Do(r)
	if err != nil {
		return nil, nil, err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, maxDav+1))
	if err == nil && len(data) > maxDav {
		err = errors.New("Nextcloud's answer is too large")
	}
	if err == nil && res.StatusCode >= 300 {
		err = fmt.Errorf("Nextcloud answered %s", res.Status)
	}
	return res, data, err
}

// syncCalendar sends what still waits, then takes what changed there.
func (s *Server) syncCalendar(ctx context.Context) error {
	s.calendar.mu.Lock()
	defer s.calendar.mu.Unlock()
	d, err := s.dav(ctx)
	if d == nil {
		return err
	}
	waiting, err := s.db.list(ctx, "tasks", "etag = ''", "")
	if err != nil {
		return err
	}
	for _, t := range waiting {
		if err := s.push(ctx, d, t); err != nil {
			return err
		}
	}
	_, data, err := d.send(ctx, "PROPFIND", d.base, "0", "application/xml", ctagBody)
	if err != nil {
		return err
	}
	items, err := readDav(data)
	if err != nil {
		return err
	}
	ctag := ""
	for _, i := range items {
		for _, p := range i.Props {
			ctag = cmp.Or(ctag, p.Ctag)
		}
	}
	if ctag == "" {
		return errors.New("Nextcloud gave no calendar tag")
	}
	if ctag == s.calendar.ctag {
		return nil
	}
	if _, data, err = d.send(ctx, "REPORT", d.base, "1", "application/xml", reportBody); err != nil {
		return err
	}
	if items, err = readDav(data); err != nil {
		return err
	}
	local, err := s.db.list(ctx, "tasks", "uid != ''", "")
	if err != nil {
		return err
	}
	there := map[string]bool{}
	for _, i := range items {
		for _, p := range i.Props {
			e, ok := parseICS(p.Data)
			if !ok {
				continue
			}
			there[e.uid] = true
			body := row{"title": e.title, "description": e.description, "due": e.due, "done": e.closed(), "status": e.status, "tags": strings.Join(e.tags, ","), "uid": e.uid, "etag": p.Etag, "href": i.Href, "kind": e.kind}
			if n := slices.IndexFunc(local, func(t row) bool { return t["uid"] == e.uid }); n < 0 {
				_, err = s.db.create(ctx, "tasks", body)
			} else if local[n]["etag"] != p.Etag {
				_, err = s.db.update(ctx, "tasks", str(local[n], "id"), body)
			}
			if err != nil {
				return err
			}
		}
	}
	for _, t := range local {
		// One changed here since its sending has an empty etag: it waits for the next round.
		if !there[str(t, "uid")] && t["etag"] != "" {
			if err := s.db.delete(ctx, "tasks", str(t, "id")); err != nil {
				return err
			}
		}
	}
	s.calendar.ctag = ctag
	return nil
}

// push writes one task or event in the calendar.
func (s *Server) push(ctx context.Context, d *dav, t row) error {
	e := entry{uid: str(t, "uid"), title: str(t, "title"), description: str(t, "description"), due: str(t, "due"), kind: str(t, "kind"), status: str(t, "status")}
	if v := str(t, "tags"); v != "" {
		e.tags = strings.Split(v, ",")
	}
	if e.uid == "" { // from the record: a second try after a lost answer writes the same object
		e.uid = "nyx-" + map[bool]string{true: "event-", false: "task-"}[e.kind == "event"] + str(t, "id")
	}
	if e.status == "" && t["done"] == true { // from before states existed
		e.status = "done"
	}
	address, err := d.base+url.PathEscape(e.uid)+".ics", error(nil)
	if h := str(t, "href"); h != "" {
		address, err = d.at(h)
	}
	if err != nil {
		return err
	}
	res, _, err := d.send(ctx, "PUT", address, "0", "text/calendar", buildICS(e))
	if err != nil {
		return err
	}
	_, err = s.db.update(ctx, "tasks", str(t, "id"), row{"uid": e.uid, "etag": cmp.Or(res.Header.Get("etag"), "pending"), "href": res.Request.URL.EscapedPath()})
	return err
}

// pushNow follows a change made here. One that fails is not lost: its empty etag makes the next
// sync send it.
func (s *Server) pushNow(ctx context.Context, t row) {
	s.calendar.mu.Lock()
	defer s.calendar.mu.Unlock()
	d, err := s.dav(ctx)
	if d != nil {
		err = s.push(ctx, d, t)
	}
	if err != nil {
		log.Printf("nextcloud: %v", err)
	}
}

type taskBody struct {
	Title, Description, Due, Status, Tags, Kind string
	Done                                        bool
	// The id of a work category. Nil, as from an app that knows none, it stays.
	Category *string
	// The phases of the Gantt, as JSON. Nil, as from an app that knows none, they stay.
	Phases *string
}

// fields are those of a task, with `done` following its state: a cancelled one needs no reminder.
func (b taskBody) fields() (row, error) {
	e := entry{status: b.Status}
	switch b.Status {
	case "":
		e.status = map[bool]string{true: "done", false: "todo"}[b.Done]
	case "todo", "doing", "done", "cancelled":
	default:
		return nil, badRequest("unknown task state")
	}
	tags := []string{}
	for t := range strings.SplitSeq(b.Tags, ",") {
		if t = strings.TrimSpace(t); t != "" {
			tags = append(tags, t)
		}
	}
	f := row{"title": b.Title, "description": b.Description, "due": b.Due, "done": e.closed(), "status": e.status, "tags": strings.Join(tags, ",")}
	if b.Category != nil {
		f["category"] = *b.Category
	}
	if b.Phases != nil {
		f["phases"] = *b.Phases
	}
	return f, nil
}

// ownTask gives a task, or an event made here. Those of other apps are only shown: Nyx would
// lose what it does not read of them, such as their end or their repeats.
func (s *Server) ownTask(r *http.Request) (row, error) {
	t, err := s.db.get(r.Context(), "tasks", r.PathValue("id"))
	if err != nil {
		return nil, orNotFound(err)
	}
	if uid := str(t, "uid"); t["kind"] == "event" && uid != "" && !strings.HasPrefix(uid, "nyx-") {
		return nil, badRequest("calendar events are edited in Nextcloud")
	}
	return t, nil
}

func (s *Server) taskRoutes() {
	s.route(signedIn, "POST /api/tasks", func(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
		var b taskBody
		if err := body(r, &b); err != nil {
			return nil, err
		}
		f, err := b.fields()
		if err != nil {
			return nil, err
		}
		f["kind"] = map[bool]string{true: "event", false: "task"}[b.Kind == "event"]
		t, err := s.db.create(r.Context(), "tasks", f)
		if err != nil {
			return nil, saveError(err)
		}
		s.pushNow(r.Context(), t)
		return t, nil
	})
	s.route(signedIn, "PATCH /api/tasks/{id}", func(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
		var b taskBody
		if err := body(r, &b); err != nil {
			return nil, err
		}
		f, err := b.fields()
		if err == nil {
			_, err = s.ownTask(r)
		}
		if err != nil {
			return nil, err
		}
		f["etag"] = ""
		t, err := s.db.update(r.Context(), "tasks", r.PathValue("id"), f)
		if err != nil {
			return nil, saveError(err)
		}
		s.pushNow(r.Context(), t)
		return t, nil
	})
	s.route(signedIn, "DELETE /api/tasks/{id}", func(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
		t, err := s.ownTask(r)
		if err != nil {
			return nil, err
		}
		s.calendar.mu.Lock()
		defer s.calendar.mu.Unlock()
		d, err := s.dav(r.Context())
		if err != nil {
			return nil, err
		}
		if h := str(t, "href"); d != nil && h != "" {
			address, err := d.at(h)
			if err == nil {
				var res *http.Response
				res, _, err = d.send(r.Context(), "DELETE", address, "0", "application/xml", "")
				if res != nil && res.StatusCode == http.StatusNotFound {
					err = nil // already gone there
				}
			}
			if err != nil {
				return nil, badRequest(err.Error())
			}
		}
		return nil, s.db.delete(r.Context(), "tasks", str(t, "id"))
	})
	s.route(signedIn, "POST /api/sync", func(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
		if err := s.syncCalendar(r.Context()); err != nil {
			return nil, badRequest(err.Error())
		}
		return nil, nil
	})
}
