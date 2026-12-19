package main

import (
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestICS(t *testing.T) {
	e, ok := parseICS("BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:abc\r\nSUMMARY:Replace\\, the\r\n  disk, now\r\nDESCRIPTION:C:\\\\new\\nline2\r\nDUE;VALUE=DATE:20261110\r\nCATEGORIES:home,a\\,b\r\nCATEGORIES:work\r\nSTATUS:COMPLETED\r\nEND:VTODO\r\nBEGIN:VTODO\r\nUID:other\r\nEND:VTODO\r\n")
	want := entry{uid: "abc", title: "Replace, the disk, now", description: "C:\\new\nline2", due: "2026-11-10 00:00:00.000Z", kind: "task", status: "done", tags: []string{"home", "a b", "work"}}
	if !ok || !reflect.DeepEqual(e, want) {
		t.Errorf("%#v", e)
	}
	if e, _ := parseICS("BEGIN:VEVENT\nUID:e\nDTSTART;TZID=Europe/Paris:20261105T100000\nEND:VEVENT\n"); e.kind != "event" || e.due != "2026-11-05 10:00:00.000Z" {
		t.Errorf("%#v", e)
	}
	if _, ok := parseICS("BEGIN:VCALENDAR\nEND:VCALENDAR"); ok {
		t.Error("nothing to read")
	}
	for _, status := range []string{"todo", "doing", "done", "cancelled"} {
		in := entry{uid: "u", title: "A, b; c\\", description: "x\ny", due: "2026-11-10 08:30:00.000Z", kind: "task", status: status, tags: []string{"web", "a;b"}}
		if out, _ := parseICS(buildICS(in)); !reflect.DeepEqual(in, out) {
			t.Errorf("%#v", out)
		}
	}
	// A title cannot add a line of its own.
	if ics := buildICS(entry{uid: "u", kind: "task", title: "a\r\nATTACH:x"}); strings.Contains(ics, "\nATTACH") || strings.Contains(ics, "a\r\\n") {
		t.Error(ics)
	}
	for due, want := range map[string]string{"2026-12-31 00:00:00.000Z": "DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101\r\n", "2026-12-08 14:30:00.000Z": "DTSTART:20261208T143000Z\r\nDTEND:20261208T153000Z\r\n"} {
		if ics := buildICS(entry{uid: "u", kind: "event", due: due}); !strings.Contains(ics, want) {
			t.Error(ics)
		}
	}
	if progress("Plan\n- [x] order\n  - [ ] swap\n- [X] rebuild", "doing") != 66 || progress("no list", "todo") != -1 || progress("- [ ] a", "done") != 100 {
		t.Error("progress")
	}
}

func TestRepeats(t *testing.T) {
	for _, c := range []struct {
		from  string
		every int
		unit  string
		want  string
	}{{"2026-01-31", 1, "months", "2026-02-28"}, {"2026-11-30", 3, "months", "2027-02-28"}, {"2028-02-29", 1, "years", "2029-02-28"}, {"2026-03-01", 2, "weeks", "2026-03-15"}, {"2026-03-01", 0, "days", "0001-01-01"}, {"2026-03-01", 1, "fortnights", "0001-01-01"}} {
		from, _ := time.Parse(time.DateOnly, c.from)
		if got := nextDate(from, c.every, c.unit).Format(time.DateOnly); got != c.want {
			t.Error(c, got)
		}
	}
	if got := ticked.ReplaceAllString("- [x] Dust\n- [ ] Test\n  - [X] Log", "${1}- [ ]"); got != "- [ ] Dust\n- [ ] Test\n  - [ ] Log" {
		t.Error(got)
	}
}

func TestFileNames(t *testing.T) {
	for raw, want := range map[string]string{"../../etc/passwd": "passwd", `C:\docs\invoice "2026".pdf`: "invoice 2026.pdf", "  ": "file", "a\r\nset-cookie: x;": "aset-cookie: x", "a/": "file"} {
		if got := cleanName(raw); got != want {
			t.Errorf("%q gives %q", raw, got)
		}
	}
}

func TestDNSVerdicts(t *testing.T) {
	ipam := []row{{"address": "10.0.0.5", "hostname": "nas"}, {"address": "10.0.0.6", "device": "pve-01"}}
	for _, c := range []struct{ name, value, got, want string }{
		{"nas.home.lan", "10.0.0.5", "10.0.0.5", "[]"}, {"nas.home.lan", "10.0.0.5", "10.0.0.9", "[resolves to 10.0.0.9, not 10.0.0.5]"},
		{"web.home.lan", "10.0.0.6", "10.0.0.6", "[the IPAM gives 10.0.0.6 to pve-01]"}, {"x.lan", "10.0.0.7", "", "[10.0.0.7 is not in the IPAM does not resolve from the manager]"},
	} {
		var found []netip.Addr
		if c.got != "" {
			found = []netip.Addr{netip.MustParseAddr(c.got)}
		}
		if v := fmt.Sprint(dnsVerdict(row{"name": c.name, "type": "A", "value": c.value}, found, ipam)["problems"]); v != c.want {
			t.Error(c, v)
		}
	}
}

// raw sends bytes rather than JSON.
func (c *client) raw(method, path string, head map[string]string, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "https://nyx.lan"+path, strings.NewReader(body))
	for k, v := range head {
		r.Header.Set(k, v)
	}
	if c.cookie != nil {
		r.AddCookie(c.cookie)
	}
	w := httptest.NewRecorder()
	c.s.ServeHTTP(w, r)
	return w
}

func TestFilesSharesAndCalendar(t *testing.T) {
	s := start(t, t.TempDir())
	defer s.close()
	owner, nobody := &client{t: t, s: s.mux}, &client{t: t, s: s.mux}
	owner.want(200, "POST", "/api/auth/setup", row{"email": "owner@nyx.lan", "password": ownerPassword})
	hw := str(owner.want(200, "POST", "/api/c/hardware", row{"name": "nas", "notes": "root pw", "mgmt_ip": "10.0.0.2", "model": "DS920+"}).(row), "id")

	// A page someone uploads is never shown as one.
	page := map[string]string{"content-type": "text/html", "x-file-name": "facture%20n%C2%B01.html"}
	if w := nobody.raw("POST", "/api/attachments/hardware/"+hw, page, "<script>"); w.Code != 401 {
		t.Error(w.Code)
	}
	for _, path := range []string{"/api/attachments/users/" + hw, "/api/attachments/hardware/nothere", "/api/attachments/hardware/..%2F..%2Fusers"} {
		if w := owner.raw("POST", path, page, "x"); w.Code != 404 {
			t.Error(path, w.Code)
		}
	}
	if w := owner.raw("POST", "/api/attachments/hardware/"+hw, page, ""); w.Code != 400 {
		t.Error("empty", w.Code)
	}
	if w := owner.raw("POST", "/api/attachments/hardware/"+hw, page, strings.Repeat("x", maxFile+1)); w.Code != 400 {
		t.Error("too large", w.Code)
	}
	if w := owner.raw("POST", "/api/attachments/hardware/"+hw, page, "<script>"); w.Code != 200 {
		t.Fatal(w.Code, w.Body)
	}
	files, err := s.db.list(t.Context(), "attachments", "", "")
	if err != nil || len(files) != 1 || files[0]["name"] != "facture n°1.html" {
		t.Fatal(files, err)
	}
	w := owner.raw("GET", "/api/attachments/"+str(files[0], "id"), nil, "")
	if w.Body.String() != "<script>" || w.Header().Get("content-type") != "application/octet-stream" || w.Header().Get("content-disposition") != `attachment; filename="facture n_1.html"` || !strings.HasPrefix(w.Header().Get("content-security-policy"), "sandbox") {
		t.Error(w.Header(), w.Body)
	}
	if w := nobody.raw("GET", "/api/attachments/"+str(files[0], "id"), nil, ""); w.Code != 401 {
		t.Error(w.Code)
	}

	// The sweep keeps the files of records that are there, and those it cannot tell about.
	if err := s.tidyFiles(t.Context()); err != nil {
		t.Error(err)
	}
	gone, cancel := context.WithCancel(t.Context())
	cancel()
	s.tidyFiles(gone)
	if files, _ := s.db.list(t.Context(), "attachments", "", ""); len(files) != 1 {
		t.Error("the sweep deleted a file in use")
	}

	// A share shows one record, without what is private, until it ends.
	share := owner.want(200, "POST", "/api/shares", row{"coll": "hardware", "record": hw, "label": "x", "days": 1}).(row)
	owner.want(400, "POST", "/api/shares", row{"coll": "users", "record": hw})
	nobody.want(401, "POST", "/api/shares", row{"coll": "map"})
	public := "/api/public/" + str(share, "token")
	rec := nobody.want(200, "GET", public, nil).(row)["record"].(row)
	if rec["model"] != "DS920+" || rec["notes"] != nil || rec["mgmt_ip"] != nil {
		t.Error(rec)
	}
	nobody.want(404, "GET", "/api/public/"+strings.Repeat("0", 48), nil)
	nobody.want(404, "GET", "/api/public/x'", nil)
	if _, err := s.db.update(t.Context(), "shares", str(share, "id"), row{"expires_at": pbDate(time.Now().Add(-time.Minute))}); err != nil {
		t.Fatal(err)
	}
	nobody.want(404, "GET", public, nil)

	if w := owner.raw("GET", "/api/qr?text=https://nyx.lan/hardware", nil, ""); !strings.Contains(w.Body.String(), "<svg ") {
		t.Error(w.Body)
	}

	// Tasks go both ways with a calendar.
	cloud := &fakeCloud{files: map[string]string{}}
	web := httptest.NewServer(cloud)
	defer web.Close()
	owner.want(200, "PUT", "/api/settings/nextcloud", row{"url": web.URL + "/", "user": "me", "password": "pw", "calendar": "home"})
	task := owner.want(200, "POST", "/api/tasks", row{"title": "Order, disks", "tags": " web, ,now "}).(row)
	mine := "/remote.php/dav/calendars/me/home/nyx-task-" + str(task, "id") + ".ics"
	if !strings.Contains(cloud.files[mine], `SUMMARY:Order\, disks`) || task["tags"] != "web,now" {
		t.Fatal(cloud.files, task)
	}
	owner.want(400, "PATCH", "/api/tasks/"+str(task, "id"), row{"title": "x", "status": "nonsense"})
	cloud.files["/remote.php/dav/calendars/me/home/theirs.ics"] = "BEGIN:VEVENT\r\nUID:theirs\r\nSUMMARY:Holiday\r\nDTSTART:20261224\r\nEND:VEVENT\r\n"
	cloud.files[mine] = strings.Replace(cloud.files[mine], "NEEDS-ACTION", "COMPLETED", 1)
	cloud.tag++
	owner.want(200, "POST", "/api/sync", nil)
	if l := owner.want(200, "GET", "/api/tasks", nil).([]any); len(l) != 1 || l[0].(row)["done"] != true {
		t.Error(l)
	}
	events := owner.want(200, "GET", "/api/events", nil).([]any)
	if len(events) != 1 {
		t.Fatal(events)
	}
	owner.want(400, "DELETE", "/api/tasks/"+str(events[0].(row), "id"), nil) // of another app
	owner.want(200, "DELETE", "/api/tasks/"+str(task, "id"), nil)
	if cloud.files[mine] != "" {
		t.Error("still in the calendar")
	}
	// What fails to be sent is kept, and sent later.
	cloud.down = true
	owner.want(200, "POST", "/api/tasks", row{"title": "Later"})
	owner.want(400, "POST", "/api/sync", nil)
	cloud.down = false
	owner.want(200, "POST", "/api/sync", nil)
	if len(cloud.files) != 2 {
		t.Error(cloud.files)
	}
	// An address made up by the calendar's server gets no password.
	if a, err := (&dav{origin: "https://cloud.lan"}).at("@evil.example/x"); err == nil {
		t.Error(a)
	}
}

// fakeCloud is a calendar of Nextcloud, as far as Nyx asks.
type fakeCloud struct {
	files map[string]string
	tag   int
	down  bool
}

func (f *fakeCloud) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if user, pw, _ := r.BasicAuth(); user != "me" || pw != "pw" || f.down {
		w.WriteHeader(503)
		return
	}
	body, _ := io.ReadAll(r.Body)
	etag := func(v string) string { return `"` + base64.StdEncoding.EncodeToString([]byte(v)) + `"` }
	switch r.Method {
	case "PUT":
		f.files[r.URL.Path] = string(body)
		f.tag++
		w.Header().Set("etag", etag(string(body)))
		w.WriteHeader(201)
	case "DELETE":
		delete(f.files, r.URL.Path)
		f.tag++
	case "PROPFIND":
		w.WriteHeader(207)
		fmt.Fprintf(w, `<d:multistatus xmlns:d="DAV:" xmlns:cs="http://calendarserver.org/ns/"><d:response><d:propstat><d:prop><cs:getctag>%d</cs:getctag></d:prop></d:propstat></d:response></d:multistatus>`, f.tag)
	case "REPORT":
		w.WriteHeader(207)
		fmt.Fprint(w, `<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">`)
		for path, data := range f.files {
			fmt.Fprintf(w, `<d:response><d:href>%s</d:href><d:propstat><d:prop><d:getetag>%s</d:getetag><cal:calendar-data>%s</cal:calendar-data></d:prop></d:propstat></d:response>`, path, etag(data), strings.ReplaceAll(data, "\r", "&#13;"))
		}
		fmt.Fprint(w, `</d:multistatus>`)
	}
}
