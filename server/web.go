package main

import (
	"context"
	"crypto/tls"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"
)

// The web interfaces, copied from web/dist by `make server`.
//
//go:embed all:ui
var uiFiles embed.FS

// httpError is an answer people may read. Any other error is logged, and stays in the logs.
type httpError struct {
	status int
	text   string
}

func (e *httpError) Error() string { return e.text }

func refuse(status int, text string) error { return &httpError{status, text} }
func badRequest(text string) error         { return refuse(http.StatusBadRequest, text) }

var errNotFound = refuse(http.StatusNotFound, "not found")

// saveError tells why the database refused a value; anything else is our fault.
func saveError(err error) error {
	if e, ok := errors.AsType[*pbError](err); ok && e.status < 500 {
		return badRequest(e.Error())
	}
	return err
}

// orNotFound hides the difference between a record that is not there and a bad id.
func orNotFound(err error) error {
	if e, ok := errors.AsType[*pbError](err); ok && e.status < 500 {
		return errNotFound
	}
	return err
}

// access is who may call a route. Each route names its own, and the zero value is refused when
// the server starts: a route cannot be left open by forgetting it.
type access int

const (
	_        access = iota
	anyone          // no account
	signedIn        // a browser or an API token; changes need an administrator
	person          // an administrator in a browser: what hands out secrets or credentials
	me              // anyone in a browser, for what is their own
)

type handler func(w http.ResponseWriter, r *http.Request, c *call) (any, error)

// call is what a route knows of who asks.
type call struct {
	uid    string
	token  bool // an API token, not a browser
	viewer bool // may only read
	// What was changed, by name, and how, for the audit log. Never a secret.
	target, detail string
}

func (c *call) note(target, detail string) { c.target, c.detail = target, detail }

const maxBody = 2 << 20

func (s *Server) route(who access, pattern string, h handler) {
	if who == 0 {
		panic("no access set for " + pattern)
	}
	s.mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		c := &call{}
		out, err := s.admit(who, r, c)
		if err == nil {
			switch pattern {
			case setupRoute: // reads its own, larger
			case uploadRoute:
				r.Body = http.MaxBytesReader(w, r.Body, maxFile+1)
			default:
				r.Body = http.MaxBytesReader(w, r.Body, maxBody)
			}
			out, err = h(w, r, c)
		}
		if err != nil {
			fail(w, r, err)
			return
		}
		s.trace(r, c)
		if out != handled {
			reply(w, http.StatusOK, out)
		}
	})
}

// handled is returned by a route that wrote its own answer.
var handled any = new(int)

func reply(w http.ResponseWriter, status int, v any) {
	b, err := json.Marshal(v)
	if err != nil {
		log.Print("answer: ", err)
		status, b = http.StatusInternalServerError, []byte(`{"error":"internal error, see server logs"}`)
	}
	w.Header().Set("content-type", "application/json")
	w.Header().Set("cache-control", "no-store")
	w.WriteHeader(status)
	w.Write(b)
}

func fail(w http.ResponseWriter, r *http.Request, err error) {
	if e, ok := errors.AsType[*httpError](err); ok {
		reply(w, e.status, row{"error": e.text})
		return
	}
	if r.Context().Err() == nil { // not for someone who left
		log.Printf("%s: %v", r.Pattern, err)
	}
	reply(w, http.StatusInternalServerError, row{"error": "internal error, see server logs"})
}

// body reads JSON, said to be JSON: a form of another site cannot say so.
func body(r *http.Request, out any) error {
	if kind, _, _ := mime.ParseMediaType(r.Header.Get("content-type")); kind != "application/json" {
		return refuse(http.StatusUnsupportedMediaType, "send JSON, with content-type: application/json")
	}
	d := json.NewDecoder(r.Body)
	err := d.Decode(out)
	if err == nil {
		if _, more := d.Token(); more != io.EOF {
			err = errors.New("more than one value")
		}
	}
	if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
		return refuse(http.StatusRequestEntityTooLarge, "request too large")
	}
	if err != nil {
		return badRequest("not the expected JSON: " + err.Error())
	}
	return nil
}

// csp: the browser refuses any request to a third party, even if a dependency tried one.
const csp = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"

func guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("content-security-policy", csp)
		h.Set("x-content-type-options", "nosniff")
		h.Set("referrer-policy", "no-referrer")
		defer func() {
			if p := recover(); p != nil && p != http.ErrAbortHandler {
				log.Printf("%s: %v", r.Pattern, p)
				reply(w, http.StatusInternalServerError, row{"error": "internal error, see server logs"})
			}
		}()
		next.ServeHTTP(w, r)
	})
}

// app serves the interface of a role: the file when there is one, the page otherwise.
func app(role string) http.HandlerFunc {
	files, err := fs.Sub(uiFiles, "ui/"+role)
	return func(w http.ResponseWriter, r *http.Request) {
		// An API route this version lacks says so, rather than answering with the page.
		if strings.HasPrefix(r.URL.Path, "/api/") || strings.HasPrefix(r.URL.Path, "/agent/") {
			fail(w, r, errNotFound)
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			fail(w, r, refuse(http.StatusMethodNotAllowed, "method not allowed"))
			return
		}
		name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		data, e := fs.ReadFile(files, name)
		if e != nil {
			name = "index.html"
			data, e = fs.ReadFile(files, name)
		}
		if err != nil || e != nil {
			http.Error(w, "UI not built", http.StatusNotFound)
			return
		}
		h := w.Header()
		h.Set("content-type", contentType(name))
		h.Set("cache-control", "no-cache")
		h.Set("vary", "accept-encoding")
		if strings.HasPrefix(name, "assets/") {
			h.Set("cache-control", "public, max-age=31536000, immutable")
		}
		if takesGzip(r.Header.Get("accept-encoding")) {
			if z, err := fs.ReadFile(files, name+".gz"); err == nil { // made by web/vite.config.ts
				h.Set("content-encoding", "gzip")
				data = z
			}
		}
		h.Set("content-length", strconv.Itoa(len(data)))
		if r.Method == http.MethodGet {
			w.Write(data)
		}
	}
}

// contentType knows what the interface is made of, without the system's table, which differs
// from one machine to the next and is missing from our images.
func contentType(name string) string {
	switch path.Ext(name) {
	case ".html":
		return "text/html; charset=utf-8"
	case ".js":
		return "text/javascript"
	case ".css":
		return "text/css"
	case ".svg":
		return "image/svg+xml"
	case ".png":
		return "image/png"
	case ".woff2":
		return "font/woff2"
	case ".webmanifest":
		return "application/manifest+json"
	case ".json":
		return "application/json"
	}
	return "application/octet-stream"
}

func takesGzip(accept string) bool {
	for e := range strings.SplitSeq(accept, ",") {
		name, params, _ := strings.Cut(strings.TrimSpace(e), ";")
		if strings.TrimSpace(name) != "gzip" {
			continue
		}
		q, has := strings.CutPrefix(strings.TrimSpace(params), "q=")
		v, err := strconv.ParseFloat(q, 64)
		return !has || err != nil || v > 0
	}
	return false
}

// serve answers until ctx ends, then lets requests finish for grace.
func serve(ctx context.Context, env Env, h http.Handler, grace time.Duration) error {
	srv := &http.Server{Handler: guard(h), ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 2 * time.Minute, MaxHeaderBytes: 64 << 10}
	l, err := net.Listen("tcp", env.bind)
	if err != nil {
		return err
	}
	if env.tlsCert != "" {
		cert, err := tls.LoadX509KeyPair(env.tlsCert, env.tlsKey)
		if err != nil {
			return err
		}
		srv.TLSConfig = &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12}
	}
	fmt.Printf("listening on %s (public URL %s)\n", env.bind, env.publicURL)
	done := make(chan error, 1)
	go func() {
		if srv.TLSConfig != nil {
			done <- srv.ServeTLS(l, "", "")
		} else {
			done <- srv.Serve(l)
		}
	}()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
	}
	last, cancel := context.WithTimeout(context.Background(), grace)
	defer cancel()
	if err := srv.Shutdown(last); err != nil {
		return srv.Close()
	}
	return nil
}

// every runs f now and then at each period until ctx ends, and logs its failures.
func every(ctx context.Context, period time.Duration, name string, f func(context.Context) error) {
	for t := time.NewTicker(period); ; {
		if err := f(ctx); err != nil && ctx.Err() == nil {
			log.Printf("%s: %v", name, err)
		}
		select {
		case <-ctx.Done():
			t.Stop()
			return
		case <-t.C:
		}
	}
}
