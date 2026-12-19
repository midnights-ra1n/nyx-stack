package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// row is a record, or any JSON object.
type row = map[string]any

func str(r row, k string) string { s, _ := r[k].(string); return s }

// store reads and writes PocketBase as its superuser, in this process or on a shared nyx-db.
// Collections have no API rules, so this is the only way to the data.
type store struct {
	http  *http.Client
	url   string
	login func(context.Context) (string, error)
	mu    sync.Mutex
	token string
}

func embedded(d *database) *store {
	return &store{http: &http.Client{Transport: d}, url: "http://database", login: func(context.Context) (string, error) { return d.token() }}
}

func remote(addr, email, password string) *store {
	s := &store{http: &http.Client{Timeout: 30 * time.Second, CheckRedirect: noRedirect}, url: addr}
	s.login = func(ctx context.Context) (string, error) {
		var out struct{ Token string }
		err := s.call(ctx, "POST", "/api/collections/_superusers/auth-with-password", nil, row{"identity": email, "password": password}, "", &out)
		if err == nil && out.Token == "" {
			err = errors.New("no token in the answer")
		}
		return out.Token, err
	}
	return s
}

// noRedirect: the superuser's token must not follow one to another machine.
func noRedirect(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

type pbError struct {
	status int
	text   string
}

func (e *pbError) Error() string { return fmt.Sprintf("PocketBase %d: %s", e.status, e.text) }

// form is a body that is not JSON.
type form struct {
	kind string
	data []byte
}

// call sends one request. The answer is read as JSON, or as it is into a *[]byte.
func (s *store) call(ctx context.Context, method, path string, query url.Values, body any, token string, out any) error {
	var in io.Reader
	kind := "application/json"
	if f, ok := body.(form); ok {
		in, kind = bytes.NewReader(f.data), f.kind
	} else if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		in = bytes.NewReader(b)
	}
	if len(query) > 0 {
		path += "?" + query.Encode()
	}
	r, err := http.NewRequestWithContext(ctx, method, s.url+path, in)
	if err != nil {
		return err
	}
	r.Header.Set("content-type", kind)
	if token != "" {
		r.Header.Set("authorization", token)
	}
	res, err := s.http.Do(r)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	if err != nil {
		return err
	}
	if res.StatusCode >= 300 {
		return &pbError{res.StatusCode, string(data)}
	}
	if raw, ok := out.(*[]byte); ok {
		*raw = data
		return nil
	}
	if out == nil || len(data) == 0 {
		return nil
	}
	return json.Unmarshal(data, out)
}

func (s *store) signedIn(ctx context.Context, again bool) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.token == "" || again {
		t, err := s.login(ctx)
		if err != nil {
			return "", err
		}
		s.token = t
	}
	return s.token, nil
}

func (s *store) req(ctx context.Context, method, path string, query url.Values, body, out any) error {
	token, err := s.signedIn(ctx, false)
	if err != nil {
		return err
	}
	err = s.call(ctx, method, path, query, body, token, out)
	if e, ok := errors.AsType[*pbError](err); ok && (e.status == http.StatusUnauthorized || e.status == http.StatusForbidden) {
		if token, err = s.signedIn(ctx, true); err != nil {
			return err
		}
		err = s.call(ctx, method, path, query, body, token, out)
	}
	return err
}

// recordPath is the address of one record. Ids come from request paths, already decoded: a `/`,
// a `?` or a `..` in one would reach another collection, with the superuser's rights.
func recordPath(coll, id string) (string, error) {
	if id == "" || strings.IndexFunc(id, func(c rune) bool {
		return !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' || c == '-')
	}) >= 0 {
		return "", &pbError{http.StatusNotFound, "not a record id"}
	}
	return "/api/collections/" + coll + "/records/" + id, nil
}

// quote writes a value for a filter.
func quote(s string) string {
	return "'" + strings.NewReplacer(`\`, `\\`, `'`, `\'`).Replace(s) + "'"
}

const pbTime = "2006-01-02 15:04:05.000Z"

func pbDate(t time.Time) string { return t.UTC().Format(pbTime) }

// parseDate reads a date of a record; the zero time for an empty one.
func parseDate(s string) time.Time {
	t, _ := time.Parse(time.RFC3339, strings.Replace(s, " ", "T", 1))
	return t
}

type page struct {
	Items      []row `json:"items"`
	TotalItems int   `json:"totalItems"`
}

func (s *store) page(ctx context.Context, coll string, query url.Values) (page, error) {
	p := page{Items: []row{}}
	err := s.req(ctx, "GET", "/api/collections/"+coll+"/records", query, nil, &p)
	return p, err
}

// list gives every record a filter matches.
func (s *store) list(ctx context.Context, coll, filter, sort string) ([]row, error) {
	out := []row{}
	for n := 1; ; n++ {
		p, err := s.page(ctx, coll, url.Values{"filter": {filter}, "sort": {sort}, "page": {strconv.Itoa(n)}, "perPage": {"1000"}, "skipTotal": {"1"}})
		if err != nil {
			return nil, err
		}
		if out = append(out, p.Items...); len(p.Items) < 1000 {
			return out, nil
		}
	}
}

// first is nil when nothing matches.
func (s *store) first(ctx context.Context, coll, filter string) (row, error) {
	p, err := s.page(ctx, coll, url.Values{"filter": {filter}, "perPage": {"1"}, "skipTotal": {"1"}})
	if err != nil || len(p.Items) == 0 {
		return nil, err
	}
	return p.Items[0], nil
}

func (s *store) record(ctx context.Context, method, coll, id string, body any) (row, error) {
	path, err := recordPath(coll, id)
	if err != nil {
		return nil, err
	}
	var out row
	err = s.req(ctx, method, path, nil, body, &out)
	return out, err
}

func (s *store) get(ctx context.Context, coll, id string) (row, error) {
	return s.record(ctx, "GET", coll, id, nil)
}

func (s *store) update(ctx context.Context, coll, id string, body row) (row, error) {
	return s.record(ctx, "PATCH", coll, id, body)
}

func (s *store) delete(ctx context.Context, coll, id string) error {
	_, err := s.record(ctx, "DELETE", coll, id, nil)
	return err
}

func (s *store) create(ctx context.Context, coll string, body row) (row, error) {
	var out row
	err := s.req(ctx, "POST", "/api/collections/"+coll+"/records", nil, body, &out)
	return out, err
}

// upload creates a record that holds a file.
func (s *store) upload(ctx context.Context, coll string, fields map[string]string, field, name string, data []byte) (row, error) {
	var b bytes.Buffer
	w := multipart.NewWriter(&b)
	for k, v := range fields {
		if err := w.WriteField(k, v); err != nil {
			return nil, err
		}
	}
	part, err := w.CreateFormFile(field, name)
	if err == nil {
		_, err = part.Write(data)
	}
	if err == nil {
		err = w.Close()
	}
	if err != nil {
		return nil, err
	}
	var out row
	err = s.req(ctx, "POST", "/api/collections/"+coll+"/records", nil, form{w.FormDataContentType(), b.Bytes()}, &out)
	return out, err
}

// file reads a file of a record.
func (s *store) file(ctx context.Context, coll, id, name string) ([]byte, error) {
	var out []byte
	err := s.req(ctx, "GET", filePath(coll, id, name), nil, nil, &out)
	return out, err
}

// deleteAll removes records in transactions of at most 500.
func (s *store) deleteAll(ctx context.Context, coll string, rows []row) error {
	for len(rows) > 0 {
		n := min(len(rows), 500)
		reqs := make([]row, 0, n)
		for _, r := range rows[:n] {
			path, err := recordPath(coll, str(r, "id"))
			if err != nil {
				return err
			}
			reqs = append(reqs, row{"method": "DELETE", "url": path})
		}
		if err := s.req(ctx, "POST", "/api/batch", nil, row{"requests": reqs}, nil); err != nil {
			return err
		}
		rows = rows[n:]
	}
	return nil
}

// prune deletes records older than cutoff, a batch at a time. An empty date means "not happened
// yet", and must not match: it sorts before every date.
func (s *store) prune(ctx context.Context, coll, field string, cutoff time.Time) error {
	filter := fmt.Sprintf("%s != '' && %s < %s", field, field, quote(pbDate(cutoff)))
	for {
		p, err := s.page(ctx, coll, url.Values{"filter": {filter}, "sort": {field}, "fields": {"id"}, "perPage": {"500"}, "skipTotal": {"1"}})
		if err != nil || len(p.Items) == 0 {
			return err
		}
		if err := s.deleteAll(ctx, coll, p.Items); err != nil {
			return err
		}
	}
}

// setting is nil when it was never set.
func (s *store) setting(ctx context.Context, key string) (any, error) {
	r, err := s.first(ctx, "settings", "key = "+quote(key))
	return r["value"], err
}

func (s *store) setSetting(ctx context.Context, key string, value any) error {
	r, err := s.first(ctx, "settings", "key = "+quote(key))
	if err != nil {
		return err
	}
	if r == nil {
		_, err = s.create(ctx, "settings", row{"key": key, "value": value})
	} else {
		_, err = s.update(ctx, "settings", str(r, "id"), row{"value": value})
	}
	return err
}

// userLogin checks a password, and gives the account.
func (s *store) userLogin(ctx context.Context, email, password string) (row, error) {
	var out struct{ Record row }
	err := s.call(ctx, "POST", "/api/collections/users/auth-with-password", nil, row{"identity": email, "password": password}, "", &out)
	return out.Record, err
}
