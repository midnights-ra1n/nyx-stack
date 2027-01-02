package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"slices"
	"strings"
	"sync"
	"time"
)

// The agent is two processes. The one that talks to the monitor (`nyx-agent run`) belongs to a
// user without any right, so that a flaw in it gives nothing of the host. The helper
// (`nyx-agent helper`) is root and never touches the network: it does what is listed in `do`,
// asked over a Unix socket only the agent's user can open, and trusts nothing that comes from
// it. What changes the system also takes a sudo password, see gate.go.
//
// In a container, as with Docker or Home Assistant OS, there is no systemd to start two of them:
// the agent then does it all itself.

const (
	helperDir  = "/run/nyx-agent-helper"
	helperSock = helperDir + "/sock"
	// Package sources are the largest thing a request holds.
	requestLimit = 8 << 20
	// A scan that takes longer is given up by the agent, whose reports wait for it.
	scanLimit = 3 * time.Minute
	// Connections served at once: the agent uses two.
	maxCallers = 8
)

// request is one line of JSON, then the files of `replace`.
type request struct {
	Op       string    `json:"op"`
	Mem      uint64    `json:"mem,omitempty"`
	Settings *settable `json:"settings,omitempty"`
	Action   *Action   `json:"action,omitempty"`
	Sudo     string    `json:"sudo,omitempty"`
	// Sizes of the files that follow: the agent, SHA256SUMS and its signature.
	Parts [3]int `json:"parts,omitzero"`
}

// reply is one line of JSON: a step, a question, or the end.
type reply struct {
	Progress *Progress `json:"progress,omitempty"`
	// Asks the agent whether the monitor still answers, and waits for `yes` or `no`.
	Reachable bool            `json:"reachable,omitempty"`
	Done      bool            `json:"done,omitempty"`
	Data      json.RawMessage `json:"data,omitempty"`
	Output    string          `json:"output,omitempty"`
	Error     string          `json:"error,omitempty"`
}

// caller is what an operation needs of the one who asked for it while it runs.
type caller struct {
	progress  func(*Progress)
	reachable func() bool
}

// settable is what may change in the settings without root: never the monitor, nor the keys. The
// stand-ins are, as the monitor names them: an agent someone broke into can name one of its own.
// It has the key of the host by then, so such a host is enrolled again in any case.
type settable struct {
	Kind          string   `json:"kind"`
	CtAutoinstall bool     `json:"ct_autoinstall"`
	DNS           []string `json:"dns"`
	Backups       []string `json:"backups"`
}

// checked is what a command learnt of the packages, nil when it did not look.
type checked struct {
	Updates []PackageUpdate `json:"updates"`
	Restart []string        `json:"restart"`
}

type helper struct {
	config string
	gate   *gate
	// Guards what the scans keep from one call to the next.
	scans    sync.Mutex
	docker   docker
	services services
	guests   proxmox
	// One change at a time: of the firewall, which a scan reads and repairs, and of the rest.
	firewall, changes sync.Mutex
}

func newHelper(config string) *helper {
	return &helper{config: config, gate: newGate(config), services: newServices(), guests: proxmox{ipsEvery: every{period: rarePeriod}}}
}

// do is all that root does for the agent.
func (h *helper) do(r request, files []byte, by caller) (data any, out string, err error) {
	switch r.Op {
	case "sudo":
		info, err := h.gate.describe()
		return info, "", err
	case "containers":
		h.scans.Lock()
		defer h.scans.Unlock()
		return h.docker.containers(r.Mem), "", nil
	case "services":
		h.scans.Lock()
		defer h.scans.Unlock()
		return h.services.read(bootTime()), "", nil
	case "guests":
		h.scans.Lock()
		defer h.scans.Unlock()
		return h.guests.read(hostname()), "", nil
	case "smart":
		return scanSmart(), "", nil
	case "disks":
		l, _ := disks()
		return l, "", nil
	case "truenas":
		return scanTruenas(truenasVersion()), "", nil
	case "firewall":
		h.firewall.Lock()
		defer h.firewall.Unlock()
		return scanFirewall(), "", nil
	case "save":
		if r.Settings == nil {
			break
		}
		return nil, "", h.save(*r.Settings)
	case "readable":
		// Written over by something that knew only the agent of before, as an older playbook.
		_, gid, err := agentUser()
		if err != nil {
			return nil, "", err
		}
		return nil, "", openSettings(h.config, gid)
	case "replace":
		h.changes.Lock()
		defer h.changes.Unlock()
		out, err := h.replace(r.Parts, files)
		return nil, out, err
	case "command":
		if r.Action == nil {
			break
		}
		act, err := h.gate.pass(*r.Action, r.Sudo)
		if err != nil {
			return nil, "", err
		}
		return h.command(act, by)
	}
	return nil, "", errText("unknown request")
}

// command carries out what the monitor ordered, once the gate let it through.
func (h *helper) command(act Action, by caller) (any, string, error) {
	var out string
	var err error
	switch act.Type {
	case "container":
		if onHaos() {
			out, err = haContainer(act.Op, act.Name)
		} else {
			out, err = runContainer(act.Op, act.Name)
		}
		return nil, out, err
	case "service":
		out, err = changeService(act.Op, act.Name)
		return nil, out, err
	case "power_off":
		// `-i` because nothing that would hold the machine up survives the cut either.
		_, err = sh("systemctl", "poweroff", "-i")
		return nil, "shutting down", err
	case "firewall":
		h.firewall.Lock()
		defer h.firewall.Unlock()
		out, err = changeFirewall(by.reachable, FirewallChange{act.Op, act.Rule})
		return nil, out, err
	}
	h.changes.Lock()
	defer h.changes.Unlock()
	switch act.Type {
	case "check_updates":
		c, err := checkPackages()
		if err != nil {
			return nil, "", err
		}
		return c, fmt.Sprintf("%d updates available", len(c.Updates)), nil
	case "update_system", "clean_system":
		switch {
		case truenasVersion() != "":
			return nil, "", errText("TrueNAS updates itself as a whole, from its web interface under System, Update: Nyx does not change its packages.")
		case onHaos():
			return nil, "", errText("Home Assistant updates from its own interface, under Settings, where it can take a backup first.")
		case act.Type == "clean_system":
			out, err = clean(by.progress)
			return nil, out, err
		}
		c, out, err := upgrade(by.progress)
		return c, out, err
	case "repos":
		out, err = writeRepos(act.Files)
	case "update_oci":
		out, err = updateOci(node(hostname()), act.Vmid, act.Image)
	case "install_in_ct":
		out, err = h.installInCt(act.Vmid, act.Token, act.Key)
	default:
		err = errText("this agent (%s) is older than the monitor and cannot do this: update the agent", version)
	}
	return nil, out, err
}

// save changes what is settable in the file, and leaves the rest as root wrote it.
func (h *helper) save(s settable) error {
	c, err := parseConfig(h.config, readFile(h.config), func(string) string { return "" })
	if err != nil {
		return err
	}
	c.kind, c.ctAutoinstall = s.Kind, s.CtAutoinstall
	if c.dns, err = parseDNS(strings.Join(s.DNS, ",")); err != nil {
		return err
	}
	if c.backups, err = checkBackups(s.Backups); err != nil {
		return err
	}
	if err := c.check(); err != nil {
		return err
	}
	return c.save()
}

// --- the socket, on the helper's side ---

func serveHelper(config string) error {
	if os.Geteuid() != 0 {
		return errText("the helper runs as root, started by its service")
	}
	h := newHelper(config)
	if _, err := h.gate.describe(); err != nil {
		return err
	}
	// An update of the agent brings its units along: this starts before the other part does.
	gid, err := makeUser()
	if err != nil {
		return err
	}
	if err := errors.Join(openSettings(config, gid), writeUnits(config)); err != nil {
		return err
	}
	if err := errors.Join(os.RemoveAll(helperDir), os.Mkdir(helperDir, 0o750), os.Chown(helperDir, 0, gid)); err != nil {
		return err
	}
	l, err := net.Listen("unix", helperSock)
	if err != nil {
		return err
	}
	if err := errors.Join(os.Chown(helperSock, 0, gid), os.Chmod(helperSock, 0o660)); err != nil {
		return err
	}
	// The other part starts after this: it finds the socket there.
	if err := ready(); err != nil {
		return err
	}
	return h.serve(l, func() { os.Exit(0) })
}

// ready tells systemd, which waits for it where the unit says `Type=notify`.
func ready() error {
	to := os.Getenv("NOTIFY_SOCKET")
	if to == "" {
		return nil
	}
	conn, err := net.Dial("unixgram", to)
	if err != nil {
		return err
	}
	defer conn.Close()
	_, err = conn.Write([]byte("READY=1"))
	return err
}

// serve answers until `leave`, called once the agent was replaced: systemd then starts the new one.
func (h *helper) serve(l net.Listener, leave func()) error {
	slots := make(chan struct{}, maxCallers)
	for {
		conn, err := l.Accept()
		if err != nil {
			return err
		}
		select {
		case slots <- struct{}{}:
		default:
			conn.Close()
			continue
		}
		go func() {
			replaced := h.answer(conn)
			conn.Close()
			<-slots
			if replaced {
				h.changes.Lock() // not under a command that runs
				leave()
			}
		}()
	}
}

// answer serves one request, and tells whether it replaced the agent.
func (h *helper) answer(conn net.Conn) bool {
	conn.SetReadDeadline(time.Now().Add(30 * time.Second))
	in := bufio.NewReader(conn)
	line, err := readLine(in, requestLimit)
	var r request
	if err != nil || json.Unmarshal(line, &r) != nil {
		return false
	}
	var files []byte
	if size := r.size(); size < 0 || size > binaryLimit {
		return false
	} else if size > 0 {
		files = make([]byte, size)
		if _, err := io.ReadFull(in, files); err != nil {
			return false
		}
	}
	conn.SetReadDeadline(time.Time{})
	// A failure to write is an agent that left: what was asked goes on without it.
	out := json.NewEncoder(conn)
	data, text, err := h.do(r, files, caller{
		progress: func(p *Progress) { out.Encode(reply{Progress: p}) },
		reachable: func() bool {
			if out.Encode(reply{Reachable: true}) != nil {
				return false
			}
			conn.SetReadDeadline(time.Now().Add(time.Minute))
			line, err := readLine(in, 16)
			return err == nil && string(line) == "yes"
		},
	})
	end := reply{Done: true, Output: text}
	if err != nil {
		end.Error = err.Error()
	}
	if data != nil {
		end.Data, _ = json.Marshal(data)
	}
	out.Encode(end)
	return r.Op == "replace" && err == nil
}

// size is that of the files, -1 when one makes no sense.
func (r request) size() (n int) {
	for _, p := range r.Parts {
		if p < 0 || p > binaryLimit {
			return -1
		}
		n += p
	}
	return n
}

func readLine(r *bufio.Reader, limit int) ([]byte, error) {
	var line []byte
	for {
		part, err := r.ReadSlice('\n')
		if len(line)+len(part) > limit {
			return nil, errors.New("line too long")
		}
		line = append(line, part...)
		if err == nil {
			return line[:len(line)-1], nil
		}
		if err != bufio.ErrBufferFull {
			return nil, err
		}
	}
}

// --- the agent's side ---

// root is the way to what needs root: the helper, or this process where it is alone.
type root struct {
	here *helper
	sock string
	// The last scan that failed and why, told once.
	failed map[string]string
}

func newRoot(config string) *root {
	r := &root{sock: helperSock, failed: map[string]string{}}
	if os.Geteuid() == 0 && !helperInstalled() {
		r.here = newHelper(config)
	}
	return r
}

// call asks for one thing and waits for its end, for ever without a `limit`. `data` takes what
// comes back besides text, also with an error.
func (p *root) call(r request, files []byte, by caller, limit time.Duration, data any) (string, error) {
	if p.here != nil {
		got, out, err := p.here.do(r, files, by)
		if got != nil && data != nil {
			b, _ := json.Marshal(got)
			err = errors.Join(err, json.Unmarshal(b, data))
		}
		return out, err
	}
	conn, err := net.Dial("unix", p.sock)
	if err != nil {
		return "", wrap(err, "the root part of the agent does not answer: see `systemctl status nyx-agent-helper`")
	}
	defer conn.Close()
	if limit > 0 {
		conn.SetDeadline(time.Now().Add(limit))
	}
	line, err := json.Marshal(r)
	if err != nil {
		return "", err
	}
	if _, err := conn.Write(slices.Concat(line, []byte("\n"), files)); err != nil {
		return "", err
	}
	in := json.NewDecoder(conn)
	for {
		var a reply
		if err := in.Decode(&a); err != nil {
			return "", wrap(err, "the root part of the agent stopped before the end")
		}
		switch {
		case a.Progress != nil && by.progress != nil:
			by.progress(a.Progress)
		case a.Reachable:
			word := "no\n"
			if by.reachable != nil && by.reachable() {
				word = "yes\n"
			}
			if _, err := io.WriteString(conn, word); err != nil {
				return "", err
			}
		case a.Done:
			var err error
			if a.Error != "" {
				err = errors.New(a.Error)
			}
			if a.Data != nil && data != nil {
				err = errors.Join(err, json.Unmarshal(a.Data, data))
			}
			return a.Output, err
		}
	}
}

// scan is a reading only root can make: the zero value, "could not read it", when it fails.
func scan[T any](p *root, op string, mem uint64) (v T) {
	_, err := p.call(request{Op: op, Mem: mem}, nil, caller{}, scanLimit, &v)
	why := ""
	if err != nil {
		why = err.Error()
	}
	if p.failed[op] != why && why != "" {
		logf("%s: %s", op, why)
	}
	p.failed[op] = why
	return v
}

// save keeps the settings a monitor may change.
func (p *root) save(c Config) error {
	if p.here != nil {
		return c.save()
	}
	_, err := p.call(request{Op: "save", Settings: &settable{c.kind, c.ctAutoinstall, c.dnsNames(), c.backups}}, nil, caller{}, scanLimit, nil)
	return err
}
