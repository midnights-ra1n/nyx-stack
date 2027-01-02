package main

import (
	"bytes"
	"context"
	"crypto/cipher"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

// Signed calls to the monitor. The agent only ever connects outwards.
//
// Reports and live logs go over one WebSocket the agent keeps open, to the monitor or to the
// Cloudflare relay: no new connection, DNS lookup or Cloudflare request per report. Only when
// something refuses the WebSocket (an older monitor or Worker, a proxy that drops them) do
// the same calls go over HTTPS, and the socket is tried again 10 minutes later.

const (
	callTimeout = 60 * time.Second
	// The agent itself, about 8 MB: a minute asks for more than a slow uplink gives.
	binaryTimeout = 10 * time.Minute
	httpsFor      = 10 * time.Minute
	firstBackoff  = 5 * time.Second
	maxBackoff    = 5 * time.Minute
	// Below the idle timeouts of common reverse proxies: 60 s for nginx, 100 s for Cloudflare.
	keepalive = 25 * time.Second
	// Nothing heard for this long, though both ends ping: the connection is dead.
	deadAfter = 80 * time.Second
	// Addresses are looked up again before a new connection only once they are this old, so
	// that a flapping link does not flood the DNS server.
	dnsReuse    = time.Minute
	binaryLimit = 100 << 20
	binaryAge   = 300 // seconds, as for the requests
	answerLimit = 16 << 20
)

func logf(format string, a ...any) { fmt.Fprintf(os.Stderr, format+"\n", a...) }

// lookup resolves the monitor's name: through the system, or through `servers` when set, say
// Cloudflare when the host runs NextDNS. The first server that answers wins, the next ones are
// fallbacks. Plain DNS: TLS still checks the monitor.
func lookup(ctx context.Context, servers []netip.Addr, host string) ([]netip.Addr, error) {
	if ip, err := netip.ParseAddr(host); err == nil {
		return []netip.Addr{ip}, nil
	}
	if len(servers) == 0 {
		return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	}
	var last error
	for _, s := range servers {
		to := net.JoinHostPort(s.String(), "53")
		r := net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, to)
		}}
		one, cancel := context.WithTimeout(ctx, 4*time.Second)
		ips, err := r.LookupNetIP(one, "ip", strings.TrimSuffix(host, ".")+".") // rooted: no search domain
		cancel()
		if err == nil && len(ips) > 0 {
			return ips, nil
		}
		last = err
	}
	return nil, last
}

func dialAny(ctx context.Context, ips []netip.Addr, port string) (net.Conn, error) {
	err := errors.New("no address")
	for _, ip := range ips {
		var c net.Conn
		if c, err = (&net.Dialer{Timeout: 10 * time.Second}).DialContext(ctx, "tcp", net.JoinHostPort(ip.Unmap().String(), port)); err == nil {
			return c, nil
		}
	}
	return nil, err
}

// newClient uses the trust store of the system, so that a homelab CA works without extra
// configuration.
func newClient(dns []netip.Addr) *http.Client {
	t := &http.Transport{Proxy: http.ProxyFromEnvironment, MaxIdleConns: 1, IdleConnTimeout: 90 * time.Second, TLSHandshakeTimeout: 15 * time.Second}
	if len(dns) > 0 {
		t.DialContext = func(ctx context.Context, _, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			ips, err := lookup(ctx, dns, host)
			if err != nil {
				return nil, err
			}
			return dialAny(ctx, ips, port)
		}
	}
	return &http.Client{Transport: t, Timeout: callTimeout, CheckRedirect: func(r *http.Request, via []*http.Request) error {
		// Signed headers follow a redirect: never to another machine.
		if r.URL.Hostname() != via[0].URL.Hostname() || len(via) > 3 {
			return http.ErrUseLastResponse
		}
		return nil
	}}
}

// link is the way to the monitor: its HTTP client and the socket kept open.
type link struct {
	http *http.Client
	mu   sync.Mutex
	ws   *socket
	// A proxy refused the upgrade: calls go over HTTPS until then.
	httpsUntil time.Time
	// The monitor was out of reach: wait tries again from then on.
	nextTry  time.Time
	backoff  time.Duration
	next     uint32
	addrs    []netip.Addr
	resolved time.Time
}

func newLink(dns []netip.Addr) *link { return &link{http: newClient(dns), backoff: firstBackoff} }

// socket reads in its own goroutine, so that pings are answered and a dead connection is
// noticed while the agent sleeps.
type socket struct {
	*websocket.Conn
	in   chan []byte
	dead chan struct{}
}

func newSocket(ws *websocket.Conn) *socket {
	s := &socket{ws, make(chan []byte, 4), make(chan struct{})}
	ws.SetReadLimit(answerLimit)
	heard := func() { ws.SetReadDeadline(time.Now().Add(deadAfter)) }
	heard()
	ws.SetPongHandler(func(string) error { heard(); return nil })
	ws.SetPingHandler(func(d string) error {
		heard()
		ws.WriteControl(websocket.PongMessage, []byte(d), time.Now().Add(5*time.Second))
		return nil
	})
	go func() {
		defer close(s.dead)
		defer ws.Close()
		for {
			kind, frame, err := ws.ReadMessage()
			if err != nil {
				return
			}
			heard()
			if kind == websocket.BinaryMessage {
				select {
				case s.in <- frame:
				default: // nobody waits: the answer to a call that timed out
				}
			}
		}
	}()
	return s
}

func (s *socket) alive() bool {
	select {
	case <-s.dead:
		return false
	default:
		return true
	}
}

func (s *socket) exchange(id uint32, kind byte, payload []byte) (byte, []byte, error) {
	for len(s.in) > 0 {
		<-s.in
	}
	frame := append(binary.BigEndian.AppendUint32(make([]byte, 0, 5+len(payload)), id), kind)
	s.SetWriteDeadline(time.Now().Add(callTimeout))
	if err := s.WriteMessage(websocket.BinaryMessage, append(frame, payload...)); err != nil {
		return 0, nil, err
	}
	late := time.NewTimer(callTimeout)
	defer late.Stop()
	for {
		select {
		case f := <-s.in:
			if len(f) >= 5 && binary.BigEndian.Uint32(f) == id {
				return f[4], f[5:], nil
			}
		case <-s.dead:
			// The answer may have come right before the end.
			for len(s.in) > 0 {
				if f := <-s.in; len(f) >= 5 && binary.BigEndian.Uint32(f) == id {
					return f[4], f[5:], nil
				}
			}
			return 0, nil, errors.New("closed by the other end")
		case <-late.C:
			return 0, nil, errors.New("no answer in time")
		}
	}
}

// refused is something that answered but did not take the WebSocket: a proxy that drops them,
// or a monitor older than the agent. Any other failure would stop HTTPS just the same.
type refused struct{ error }

// open connects to `wss://…/agent/v1/ws` on the monitor, or `/_relay/ws` on the relay.
func (l *link) open(cfg *Config) (*socket, error) {
	u, err := url.Parse(cfg.url)
	if err != nil || u.Hostname() == "" {
		return nil, fmt.Errorf("NYX_URL %q is not an address", cfg.url)
	}
	port := u.Port()
	if port == "" {
		port = map[bool]string{true: "443", false: "80"}[u.Scheme == "https"]
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if len(l.addrs) == 0 || time.Since(l.resolved) > dnsReuse {
		if l.addrs, err = lookup(ctx, cfg.dns, u.Hostname()); err != nil {
			return nil, err
		}
		l.resolved = time.Now()
	}
	tcp, err := dialAny(ctx, l.addrs, port)
	if err != nil {
		return nil, err
	}
	path := "/agent/v1/ws"
	if cfg.relayKey != "" {
		path = relayPath + "/ws"
	}
	d := websocket.Dialer{NetDialContext: func(context.Context, string, string) (net.Conn, error) { return tcp, nil }, HandshakeTimeout: 20 * time.Second}
	ws, res, err := d.DialContext(ctx, "ws"+strings.TrimPrefix(cfg.url, "http")+path, nil)
	if err != nil {
		tcp.Close()
		// A proxy whose monitor is down or restarting: back soon, and HTTPS would get the same.
		if res != nil && res.StatusCode >= 500 {
			return nil, fmt.Errorf("the proxy answered %s", res.Status)
		}
		return nil, refused{err}
	}
	return newSocket(ws), nil
}

func (l *link) connect(cfg *Config) error {
	l.drop()
	ws, err := l.open(cfg)
	var no refused
	switch {
	case err == nil:
		l.ws, l.nextTry, l.backoff = ws, time.Time{}, firstBackoff
	case errors.As(err, &no):
		logf("websocket to %s refused, using HTTPS for 10 minutes: %v", cfg.url, err)
		l.httpsUntil = time.Now().Add(httpsFor)
	default:
		logf("%s out of reach, trying again in %s: %v", cfg.url, l.backoff, err)
		l.nextTry = time.Now().Add(l.backoff)
		l.backoff = min(l.backoff*2, maxBackoff)
	}
	return err
}

func (l *link) drop() {
	if l.ws != nil {
		l.ws.Close()
		l.ws = nil
	}
}

// reset forgets what was learnt of a monitor, before the calls go to another one.
func (l *link) reset() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.drop()
	l.addrs, l.httpsUntil, l.nextTry, l.backoff = nil, time.Time{}, time.Time{}, firstBackoff
}

func (l *link) httpsOnly() bool { return time.Now().Before(l.httpsUntil) }

var errUseHTTPS = errors.New("use HTTPS")

// overSocket sends one POST over the kept-open WebSocket, in the relay's frames. It answers
// errUseHTTPS only when something refused the WebSocket.
func (l *link) overSocket(cfg *Config, path string, headers [][2]string, body []byte) (http.Header, []byte, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.httpsOnly() {
		return nil, nil, errUseHTTPS
	}
	// A socket a proxy closed while the agent slept may only show when used: one more try on a
	// fresh one, else every report after a quiet spell would go over HTTPS.
	for _, fresh := range []bool{l.ws == nil || !l.ws.alive(), true} {
		if fresh {
			var no refused
			if err := l.connect(cfg); errors.As(err, &no) {
				return nil, nil, errUseHTTPS
			} else if err != nil {
				return nil, nil, err
			}
		}
		l.next++
		// Sealed anew for each try: the monitor refuses a sealed request it has seen.
		key, req := frame(cfg, "POST", path, headers, body)
		sent := plain
		if key != nil {
			sent = sealed
		}
		kind, payload, err := l.ws.exchange(l.next, sent, req)
		if err == nil {
			return answer(key, req, kind, payload)
		}
		l.drop()
		if fresh {
			logf("websocket: %v, sending over HTTPS", err)
			break
		}
	}
	return nil, nil, errUseHTTPS
}

// wait sleeps until `until`, keeping the connection up meanwhile: a ping every 25 s, so that
// no proxy closes the socket as idle, and a new socket when the old one died, with a growing
// pause while the monitor stays out of reach. `wake` ends it early.
func (l *link) wait(cfg *Config, until time.Time, wake <-chan struct{}) {
	for {
		now := time.Now()
		if !now.Before(until) {
			return
		}
		next := now.Add(keepalive)
		if l.nextTry.After(now) && l.nextTry.Before(next) {
			next = l.nextTry
		}
		if until.Before(next) {
			next = until
		}
		t := time.NewTimer(next.Sub(now))
		select {
		case <-t.C:
		case <-wake:
			t.Stop()
			return
		}
		if time.Now().Before(until) {
			l.keepUp(cfg)
		}
	}
}

func (l *link) keepUp(cfg *Config) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.ws != nil && !l.ws.alive() {
		logf("websocket to %s: connection lost, opening a new one", cfg.url)
		l.ws = nil
	}
	if l.ws == nil {
		if l.httpsOnly() || time.Now().Before(l.nextTry) || l.connect(cfg) != nil {
			return
		}
	}
	if l.ws.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second)) != nil {
		l.drop()
	}
}

func (l *link) post(cfg *Config, name string, body []byte, out any) error {
	ts := uint64(time.Now().Unix())
	headers := [][2]string{{"content-type", "application/json"}, {"x-nyx-token", cfg.token}, {"x-nyx-ts", strconv.FormatUint(ts, 10)}, {"x-nyx-sig", sign(cfg.key, ts, body)}}
	path := "/agent/v1/" + name
	head, res, err := l.overSocket(cfg, path, headers, body)
	if err == errUseHTTPS {
		head, res, err = l.overHTTPS(cfg, "POST", path, headers, body, answerLimit)
	}
	if err != nil {
		return wrap(err, "POST %s", path)
	}
	signed := head.Get("x-nyx-reply-sig")
	if signed != "" && !verify(cfg.key, ts, slices.Concat([]byte(headers[3][1]+"\n"), res), signed) {
		return fmt.Errorf("POST %s: the answer is not signed by the monitor", path)
	}
	if err := json.Unmarshal(res, out); err != nil {
		return err
	}
	if r, ok := out.(*Reply); ok && signed == "" {
		// Every stand-in signs, and a certificate only says whose the address is now: it may have
		// changed hands since the monitor gave it.
		if cfg.standIn {
			return fmt.Errorf("POST %s: the stand-in did not sign its answer", path)
		}
		r.Backups = nil
		// A monitor older than this agent does not sign. TLS or the relay's seal vouch for it; over
		// plain HTTP, anyone on the network could have written this.
		if len(r.Commands) > 0 && cfg.relayKey == "" && !strings.HasPrefix(cfg.url, "https://") {
			logf("%d commands refused: unsigned, over plain HTTP. Update the monitor, or use HTTPS", len(r.Commands))
			r.Commands = nil
		}
	}
	return nil
}

func (l *link) report(cfg *Config, r *Report) (Reply, error) {
	var reply Reply
	body, err := r.encode()
	if err == nil {
		err = l.post(cfg, "report", body, &reply)
	}
	return reply, err
}

// logs sends live lines, and tells whether someone is still watching.
func (l *link) logs(cfg *Config, lines []string) (bool, error) {
	var reply struct {
		Live bool `json:"live"`
	}
	body, err := json.Marshal(map[string]any{"lines": list(lines)})
	if err == nil {
		err = l.post(cfg, "logs", body, &reply)
	}
	return reply.Live, err
}

// overHTTPS makes one call, through the relay when there is a relay key: sealed, so that the
// Worker forwards it without reading it.
func (l *link) overHTTPS(cfg *Config, method, path string, headers [][2]string, body []byte, limit int64) (http.Header, []byte, error) {
	var key cipher.AEAD
	var box []byte
	target := cfg.url + path
	if cfg.relayKey != "" {
		key, box = frame(cfg, method, path, headers, body)
		method, target, headers, body = "POST", cfg.url+relayPath, [][2]string{{"content-type", "application/octet-stream"}}, box
	}
	req, err := http.NewRequest(method, target, bytes.NewReader(body))
	if err != nil {
		return nil, nil, err
	}
	for _, h := range headers {
		req.Header.Set(h[0], h[1])
	}
	client := *l.http
	if limit == binaryLimit {
		client.Timeout = binaryTimeout
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, nil, err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	switch {
	case err != nil:
		return nil, nil, err
	case int64(len(data)) > limit:
		return nil, nil, errors.New("the answer is too large")
	case res.StatusCode >= 300:
		return nil, nil, fmt.Errorf("http status %d: %s", res.StatusCode, tail(string(data)))
	case key != nil:
		return answer(key, box, sealed, data)
	}
	return res.Header, data, nil
}

// agentBinary downloads the agent, or what comes with it, and checks the monitor's HMAC over its
// SHA-256, so that a plain-HTTP LAN deployment cannot be fed a tampered binary. Over HTTPS, not
// the socket: it is large and rare.
func (l *link) agentBinary(cfg *Config, name string) ([]byte, error) {
	path := "/agent/v1/binary/" + name
	ts := uint64(time.Now().Unix())
	headers, data, err := l.overHTTPS(cfg, "GET", path, [][2]string{{"x-nyx-token", cfg.token}, {"x-nyx-ts", strconv.FormatUint(ts, 10)}, {"x-nyx-sig", sign(cfg.key, ts, []byte(path))}}, nil, binaryLimit)
	if err != nil {
		return nil, err
	}
	sum := headers.Get("x-nyx-sha256")
	at, err := strconv.ParseUint(headers.Get("x-nyx-ts"), 10, 64)
	if err != nil || sha256Hex(data) != sum || !verify(cfg.key, at, []byte(sum), headers.Get("x-nyx-sig")) {
		return nil, errors.New("binary signature mismatch")
	}
	// Signed for this download: on plain HTTP, an older agent and its signature could be sent again.
	if max(at, ts)-min(at, ts) > binaryAge {
		return nil, errors.New("binary signature too old")
	}
	return data, nil
}

// frame packs the request, then seals it when the monitor is behind the relay.
func frame(cfg *Config, method, path string, headers [][2]string, body []byte) (cipher.AEAD, []byte) {
	text := pack(reqHead{M: method, P: path, H: list(headers), T: uint64(time.Now().Unix())}, body)
	if key := relayCipher(cfg.relayKey); key != nil {
		return key, seal(key, nil, text)
	}
	return nil, text
}

// answer reads a reply of the relay or of the monitor's socket: sealed against the request's
// nonce, so that it cannot be swapped with another one, or plain.
func answer(key cipher.AEAD, request []byte, kind byte, payload []byte) (http.Header, []byte, error) {
	if kind == sealed {
		if key == nil {
			return nil, nil, errors.New("sealed answer, but this agent has no relay key")
		}
		text, ok := unseal(key, request[:nonceLen], payload)
		if !ok {
			return nil, nil, errors.New("relay answer does not open with the relay key")
		}
		payload = text
	}
	var head resHead
	body, ok := unpack(payload, &head)
	if !ok {
		return nil, nil, errors.New("malformed answer")
	}
	if head.S >= 400 {
		return nil, nil, fmt.Errorf("http status %d: %s", head.S, tail(string(body)))
	}
	// With a relay key, only an error of the relay itself may come in clear.
	if key != nil && kind != sealed {
		return nil, nil, errors.New("the relay answered in clear")
	}
	h := http.Header{}
	for _, kv := range head.H {
		h.Set(kv[0], kv[1])
	}
	return h, body, nil
}

// monitorReachable asks with a fresh client: a pooled connection could outlive firewall rules
// that block new ones.
func monitorReachable(cfg *Config) bool {
	for attempt := range 3 {
		if attempt > 0 {
			time.Sleep(2 * time.Second)
		}
		if answers(cfg) {
			return true
		}
	}
	return false
}

func answers(cfg *Config) bool {
	c := newClient(cfg.dns)
	c.Timeout = 5 * time.Second
	defer c.CloseIdleConnections()
	res, err := c.Get(cfg.url + "/api/health")
	if err != nil {
		return false
	}
	res.Body.Close()
	return res.StatusCode < 400
}
