package main

import (
	"bytes"
	"embed"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"ganigeorgiev.com/pocketbase/pocketbase/apis"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	_ "ganigeorgiev.com/pocketbase/pocketbase/migrations" // its own tables
	"ganigeorgiev.com/pocketbase/pocketbase/plugins/jsvm"
)

// The schema, copied from pb/pb_migrations by `make server`: a test keeps both equal.
//
//go:embed pb_migrations
var migrations embed.FS

// database is PocketBase inside this process. It listens on nothing: calls go straight to its
// handler, with a token made here, so that there is no port to reach and no password to send.
type database struct {
	app     core.App
	handler http.Handler
	email   string
}

// openDatabase opens or creates the database of a data folder. The superuser of the first
// migration is kept: an earlier server, in Rust, signs in with it.
func openDatabase(dir, email, password string) (*database, error) {
	scripts := filepath.Join(dir, "pb_migrations")
	if err := os.MkdirAll(scripts, 0o750); err != nil {
		return nil, err
	}
	files, err := migrations.ReadDir("pb_migrations")
	if err != nil {
		return nil, err
	}
	for _, f := range files {
		data, err := migrations.ReadFile("pb_migrations/" + f.Name())
		if err != nil {
			return nil, err
		}
		if err := unpack(filepath.Join(scripts, f.Name()), data); err != nil {
			return nil, err
		}
	}
	app := core.NewBaseApp(core.BaseAppConfig{DataDir: filepath.Join(dir, "pb_data")})
	// No folder of hooks: nobody can add code to the database by dropping a file there.
	if err := jsvm.Register(app, jsvm.Config{MigrationsDir: scripts, HooksDir: filepath.Join(dir, "no-hooks")}); err != nil {
		return nil, err
	}
	if err := app.Bootstrap(); err != nil {
		return nil, err
	}
	os.Setenv("NYX_PB_EMAIL", email) // read by the first migration
	os.Setenv("NYX_PB_PASSWORD", password)
	err = app.RunAllMigrations()
	os.Unsetenv("NYX_PB_PASSWORD")
	if err != nil {
		return nil, errors.Join(err, app.ResetBootstrapState())
	}
	// PocketBase would write a line to disk for each request. In memory only: the setting stays.
	app.Settings().Logs.MaxDays = 0
	router, err := apis.NewRouter(app)
	if err != nil {
		return nil, err
	}
	mux, err := router.BuildMux()
	if err != nil {
		return nil, err
	}
	return &database{app, mux, email}, nil
}

// unpack writes a file only when it differs, so that a normal start writes nothing.
func unpack(path string, data []byte) error {
	if now, err := os.ReadFile(path); err == nil && bytes.Equal(now, data) {
		return nil
	}
	return replaceFile(path, data)
}

// replaceFile never leaves a file half written, nor readable by others.
func replaceFile(path string, data []byte) error {
	tmp := path + ".tmp"
	if err := os.Remove(tmp); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if err := writeNew(tmp, data); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func (d *database) token() (string, error) {
	su, err := d.app.FindAuthRecordByEmail(core.CollectionNameSuperusers, d.email)
	if err != nil {
		return "", errors.New("the database has no superuser " + d.email)
	}
	return su.NewStaticAuthToken(24 * time.Hour)
}

// close writes what SQLite still holds. The last thing a server does.
func (d *database) close() error { return d.app.ResetBootstrapState() }

// RoundTrip makes the database answer an http.Client, in memory.
func (d *database) RoundTrip(r *http.Request) (*http.Response, error) {
	in := r.Clone(r.Context())
	in.RemoteAddr, in.RequestURI = "127.0.0.1:0", r.URL.RequestURI()
	if in.Body == nil {
		in.Body = http.NoBody
	}
	defer in.Body.Close()
	out := &answer{head: http.Header{}, status: http.StatusOK}
	d.handler.ServeHTTP(out, in)
	return &http.Response{StatusCode: out.status, Status: http.StatusText(out.status), Header: out.head, Body: io.NopCloser(&out.body),
		ContentLength: int64(out.body.Len()), Request: r, Proto: "HTTP/1.1", ProtoMajor: 1, ProtoMinor: 1}, nil
}

type answer struct {
	head   http.Header
	body   bytes.Buffer
	status int
}

func (a *answer) Header() http.Header         { return a.head }
func (a *answer) Write(b []byte) (int, error) { return a.body.Write(b) }
func (a *answer) WriteHeader(s int)           { a.status = s }
