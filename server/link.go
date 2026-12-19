package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// The optional link to a monitor, read-only: the fleet's health and its figures, for the panels
// of the manager.

type monitorLink struct{ url, token, relayKey string }

// link is nil when none is set.
func (s *Server) link(ctx context.Context) (*monitorLink, error) {
	v, err := s.db.setting(ctx, "link")
	c, _ := v.(row)
	l := &monitorLink{strings.TrimRight(str(c, "url"), "/"), str(c, "token"), strings.TrimSpace(str(c, "relay_key"))}
	if err != nil || l.url == "" || l.token == "" {
		return nil, err
	}
	return l, nil
}

// The token must not follow a redirect to another machine.
var linkClient = &http.Client{Timeout: 20 * time.Second, CheckRedirect: noRedirect}

const maxLinkAnswer = 32 << 20

// fromLink gives what the linked monitor answers, nil without a link.
func (s *Server) fromLink(ctx context.Context, path string) (any, error) {
	l, err := s.link(ctx)
	if err != nil || l == nil {
		return nil, err
	}
	if l.relayKey != "" {
		return nil, errNotPorted // sealed calls through the Cloudflare relay
	}
	r, err := http.NewRequestWithContext(ctx, "GET", l.url+"/api/link/"+path, nil)
	if err != nil {
		return nil, badRequest(err.Error())
	}
	r.Header.Set("authorization", "Bearer "+l.token)
	res, err := linkClient.Do(r)
	if err != nil {
		return nil, badRequest(err.Error())
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, maxLinkAnswer+1))
	if err == nil && len(data) > maxLinkAnswer {
		err = errors.New("the monitor's answer is too large")
	}
	if err != nil {
		return nil, badRequest(err.Error())
	}
	if lacksRoute(res.StatusCode, data) {
		// 501 tells the page to show what is missing and why, not an error.
		return nil, refuse(http.StatusNotImplemented, "the monitor is older than this manager ("+version+") and does not offer this yet: update the monitor")
	}
	if res.StatusCode >= 300 {
		return nil, badRequest(fmt.Sprintf("monitor: /api/link/%s: http status %d: %.300s", path, res.StatusCode, data))
	}
	var out any
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, badRequest("monitor: " + err.Error())
	}
	return out, nil
}

// lacksRoute: a missing route, or the app's page where JSON was due, as monitors up to 1.4 answer.
func lacksRoute(status int, body []byte) bool {
	return status == http.StatusNotFound || status < 400 && bytes.HasPrefix(bytes.TrimSpace(body), []byte("<"))
}
