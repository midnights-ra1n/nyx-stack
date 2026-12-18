package main

import (
	"cmp"
	"errors"
	"net/url"
	"os"
	"strings"
)

// Env is the runtime configuration, all from the environment: docs/configuration.md.
type Env struct {
	bind, dataDir, publicURL, tlsCert, tlsKey string
	// With the two after it, skips the first-start choice: see database.go.
	pbURL, pbEmail, pbPassword      string
	relayURL, relaySecret, relayKey string
	updateDir                       string
}

func loadEnv(port string) (Env, error) {
	get := os.Getenv
	e := Env{
		bind: cmp.Or(get("NYX_BIND"), "0.0.0.0:"+port), dataDir: cmp.Or(get("NYX_DATA_DIR"), "nyx-data"),
		publicURL: strings.TrimRight(cmp.Or(get("NYX_PUBLIC_URL"), "http://localhost:"+port), "/"),
		tlsCert:   get("NYX_TLS_CERT"), tlsKey: get("NYX_TLS_KEY"),
		pbURL: strings.TrimRight(get("NYX_PB_URL"), "/"), pbEmail: get("NYX_PB_EMAIL"), pbPassword: get("NYX_PB_PASSWORD"),
		relayURL: strings.TrimRight(get("NYX_RELAY_URL"), "/"), relaySecret: get("NYX_RELAY_SECRET"), relayKey: get("NYX_RELAY_KEY"),
		updateDir: get("NYX_UPDATE_DIR"),
	}
	if e.relayURL != "" {
		if len(e.relaySecret) < 32 {
			return e, errors.New("NYX_RELAY_SECRET of 32 characters or more is required with NYX_RELAY_URL")
		}
		if _, err := parseKey(e.relayKey); err != nil {
			return e, errors.New("NYX_RELAY_KEY must be 64 hexadecimal characters (openssl rand -hex 32)")
		}
	}
	if (e.tlsCert == "") != (e.tlsKey == "") {
		return e, errors.New("NYX_TLS_CERT and NYX_TLS_KEY go together")
	}
	_, err := url.Parse(e.publicURL)
	return e, err
}

// https: passkeys and MCP are refused unless the instance is really served over HTTPS.
func (e Env) https() bool { return strings.HasPrefix(e.publicURL, "https://") }
