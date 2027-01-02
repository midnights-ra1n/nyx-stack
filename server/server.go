// Nyx's server in Go, in the making: docs/development.md tells what it does so far. The server in
// Rust, in crates/, is the one releases ship.
package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/go-webauthn/webauthn/webauthn"
)

var version = "dev"

// errNotPorted answers for what only the server in Rust does so far.
var errNotPorted = refuse(http.StatusNotImplemented, "the server in Go does not do this yet")

type Server struct {
	env       Env
	mux       *http.ServeMux
	db        *store
	embedded  *database // nil with a shared nyx-db
	vault     vault
	secret    string // signs the sessions
	specs     []spec
	passkeys  *webauthn.WebAuthn
	accounts  accounts
	limiter   limiter
	flows     flows
	setupOnce sync.Mutex
	codes     sync.Mutex // the second steps at sign-in
	calendar  calendar
	// Writes that outlive their request: the database closes after them.
	work sync.WaitGroup
}

// The collections of each role, for the generic routes.
var roles = map[string][]spec{
	"manager": {
		{name: "hardware", history: true}, {name: "components"}, {name: "virtual_assets", history: true}, {name: "subnets"}, {name: "ip_addresses"},
		{name: "routes"}, {name: "vlans"}, {name: "vrfs"}, {name: "deployments"}, {name: "interventions"}, {name: "decisions", history: true}, {name: "work_categories"},
		{name: "attachments"}, {name: "subscriptions", history: true}, {name: "relations"}, {name: "backups", history: true}, {name: "dns_records"},
		{name: "runbooks", history: true}, {name: "shares", hidden: []string{"token_hash"}}, {name: "ports"}, {name: "racks"}, {name: "stock_places"},
		{name: "map_nodes"}, {name: "map_links"}, {name: "map_zones"}, {name: "vpn_links"}, {name: "mcp_tokens", hidden: []string{"token_hash"}},
		{name: "notif_channels"}, {name: "notif_rules"}, {name: "notif_events"},
	},
}

func newServer(ctx context.Context, env Env, role string) (*Server, error) {
	v, err := openVault(env.dataDir)
	if err != nil {
		return nil, err
	}
	c, err := findConnection(ctx, env, role)
	if err != nil {
		return nil, err
	}
	s := &Server{env: env, mux: http.NewServeMux(), vault: v, specs: roles[role], passkeys: newPasskeys(env.publicURL),
		accounts: accounts{seen: map[string]cached{}}, limiter: limiter{seen: map[string]attempts{}}, flows: flows{open: map[string]flow{}}}
	if c.URL != nil {
		s.db = remote(*c.URL, c.Email, c.Password)
	} else {
		if s.embedded, err = openDatabase(env.dataDir, c.Email, c.Password); err != nil {
			return nil, err
		}
		s.db = embedded(s.embedded)
	}
	secret, err := s.db.setting(ctx, "session_secret")
	if err == nil && secret == nil {
		secret = randomHex(32)
		err = s.db.setSetting(ctx, "session_secret", secret)
	}
	if err == nil {
		// An empty key would sign sessions anyone can forge.
		if s.secret, _ = secret.(string); len(s.secret) < 32 {
			err = errors.New("the session_secret of the database is damaged")
		}
	}
	if err != nil {
		return nil, errors.Join(err, s.close())
	}
	s.mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("ok")) })
	s.authRoutes()
	s.passkeyRoutes()
	s.tokenRoutes()
	s.auditRoutes()
	s.crudRoutes()
	s.managerRoutes()
	s.taskRoutes()
	s.recordRoutes()
	s.mux.Handle("/", app(role))
	return s, nil
}

// close waits for the last writes, then closes the database.
func (s *Server) close() error {
	s.work.Wait()
	if s.embedded == nil {
		return nil
	}
	return s.embedded.close()
}

func run(role, port string) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	env, err := loadEnv(port)
	if err != nil {
		return err
	}
	s, err := newServer(ctx, env, role)
	if err != nil {
		if ctx.Err() != nil { // stopped while it waited for the database choice
			return nil
		}
		return err
	}
	for _, l := range []struct {
		period time.Duration
		name   string
		f      func(context.Context) error
	}{
		{24 * time.Hour, "audit retention", func(ctx context.Context) error {
			return s.db.prune(ctx, "audit", "created", time.Now().Add(-auditKeep))
		}},
		{30 * time.Second, "nextcloud", s.syncCalendar},
		{5 * time.Minute, "repeating interventions", s.repeatInterventions},
		{time.Hour, "attachment cleanup", s.tidyFiles},
	} {
		s.work.Go(func() { every(ctx, l.period, l.name, l.f) })
	}
	err = serve(ctx, env, s.mux, 5*time.Second)
	stop()
	return errors.Join(err, s.close())
}

func main() {
	log.SetFlags(0) // journald has the time
	role := strings.TrimPrefix(filepath.Base(os.Args[0]), "nyx-")
	if len(os.Args) > 1 {
		role = os.Args[1]
	}
	if roles[role] == nil {
		log.Fatalf("nyx-server %s: the server in Go only knows the role manager so far", version)
	}
	if err := run(role, "8082"); err != nil {
		log.Fatal(err)
	}
}
