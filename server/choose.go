package main

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// connection is which database a server uses, decided once. NYX_PB_* decide for unattended
// installs. Otherwise the choice made on first start is in `database.json`, and until then only
// the interface and that choice are served.
type connection struct {
	URL      *string `json:"url"` // a shared nyx-db; null for the one in this process
	Email    string  `json:"email"`
	Password string  `json:"password"`
}

func connectionFromEnv(e Env) (*connection, error) {
	switch {
	case e.pbEmail != "" && e.pbPassword != "":
		c := &connection{Email: e.pbEmail, Password: e.pbPassword}
		if e.pbURL != "" {
			c.URL = &e.pbURL
		}
		return c, nil
	case e.pbURL != "":
		return nil, errors.New("NYX_PB_URL needs NYX_PB_EMAIL and NYX_PB_PASSWORD")
	}
	return nil, nil
}

// findConnection asks through the interface on the very first start.
func findConnection(ctx context.Context, env Env, role string) (connection, error) {
	if c, err := connectionFromEnv(env); err != nil || c != nil {
		if err != nil {
			return connection{}, err
		}
		return *c, nil
	}
	file := filepath.Join(env.dataDir, "database.json")
	if _, err := os.Stat(file); errors.Is(err, fs.ErrNotExist) {
		if err := choose(ctx, env, role, file); err != nil {
			return connection{}, err
		}
	}
	var c connection
	b, err := os.ReadFile(file)
	if err == nil {
		err = json.Unmarshal(b, &c)
	}
	return c, err
}

func choose(ctx context.Context, env Env, role, file string) error {
	log.Print("waiting for the database choice in the web interface")
	done, chosen := context.WithCancel(ctx)
	defer chosen()
	s := &Server{env: env, mux: http.NewServeMux()}
	s.route(anyone, "GET /api/auth/status", func(http.ResponseWriter, *http.Request, *call) (any, error) {
		return row{"database_setup": true, "embedded": true}, nil
	})
	s.route(anyone, "POST /api/database", func(_ http.ResponseWriter, r *http.Request, _ *call) (any, error) {
		var b struct{ Mode, URL, Email, Password string }
		if err := body(r, &b); err != nil {
			return nil, err
		}
		c := connection{Email: "nyx@localhost.invalid", Password: randomHex(24)}
		switch b.Mode {
		case "local":
		case "remote":
			addr, err := checkURL(r.Context(), b.URL)
			if err != nil {
				return nil, err
			}
			if err := tryDatabase(r.Context(), addr, b.Email, b.Password); err != nil {
				return nil, err
			}
			c = connection{&addr, b.Email, b.Password}
		default:
			return nil, badRequest("mode is local or remote")
		}
		// Never over a choice already made, even by someone who asked at the same time.
		data, err := json.Marshal(c)
		if err == nil {
			err = writeNew(file, data)
		}
		if errors.Is(err, fs.ErrExist) {
			return nil, refuse(http.StatusConflict, "already chosen")
		}
		if err == nil {
			chosen()
		}
		return nil, err
	})
	s.mux.Handle("/", app(role))
	if err := serve(done, env, s.mux, time.Second); err != nil {
		return err
	}
	return ctx.Err()
}

func isPrivate(ip netip.Addr) bool {
	ip = ip.Unmap()
	// The last one is shared address space, used by Tailscale.
	return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || netip.MustParsePrefix("100.64.0.0/10").Contains(ip)
}

// checkURL refuses plain HTTP outside a private network: the superuser's password and token
// travel with every request.
func checkURL(ctx context.Context, raw string) (string, error) {
	raw = strings.TrimRight(strings.TrimSpace(raw), "/")
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.Scheme != "http" && u.Scheme != "https" {
		return "", badRequest("Enter a full address, such as https://db.example.com.")
	}
	if u.Scheme == "https" {
		return raw, nil
	}
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", u.Hostname())
	if err != nil || len(ips) == 0 {
		return "", badRequest("Cannot resolve this address.")
	}
	for _, ip := range ips {
		if !isPrivate(ip) {
			return "", badRequest("Use HTTPS: this address is outside your private network.")
		}
	}
	return raw, nil
}

// tryDatabase makes a typo show up here, and not as a failed start.
func tryDatabase(ctx context.Context, addr, email, password string) error {
	db := remote(addr, email, password)
	if _, err := db.signedIn(ctx, false); err != nil {
		if e, ok := errors.AsType[*pbError](err); ok && e.status >= 400 && e.status < 500 {
			return badRequest("Wrong email or password.")
		}
		return badRequest("Cannot reach this address.")
	}
	if _, err := db.first(ctx, "settings", ""); err != nil {
		return badRequest("This is not a nyx-db database.")
	}
	return nil
}
