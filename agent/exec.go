package main

import (
	"bufio"
	_ "embed"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"slices"
	"strings"
	"time"
)

// Programs of the host, and the slow commands of the monitor, run one at a time in their own
// goroutine.

func errText(format string, a ...any) error { return fmt.Errorf(format, a...) }

func installed(program string) bool {
	_, err := exec.LookPath(program)
	return err == nil
}

// output is what a program printed on stdout, its error when it could not run or failed.
func output(env []string, program string, args ...string) (string, error) {
	c := exec.Command(program, args...)
	c.Env = append(os.Environ(), append(env, "LC_ALL=C")...)
	// A child left behind with the pipe open must not hold the agent for ever.
	c.WaitDelay = 10 * time.Second
	out, err := c.Output()
	return string(out), err
}

// within stops a program that takes too long, as a middleware that hangs would hold every
// report back.
func within(seconds int, program string, args ...string) (string, error) {
	c := exec.Command(program, args...)
	c.Env = append(os.Environ(), "LC_ALL=C")
	c.WaitDelay = 5 * time.Second
	var b strings.Builder
	c.Stdout = &b
	if err := c.Start(); err != nil {
		return "", err
	}
	t := time.AfterFunc(time.Duration(seconds)*time.Second, func() { c.Process.Kill() })
	defer t.Stop()
	err := c.Wait()
	return b.String(), err
}

// sh runs a program for a command: both outputs, and an error that says what went wrong.
func sh(program string, args ...string) (string, error) { return shEnv(nil, program, args...) }

func shEnv(env []string, program string, args ...string) (string, error) {
	c := exec.Command(program, args...)
	c.Env = append(os.Environ(), env...)
	c.WaitDelay = 10 * time.Second
	out, err := c.CombinedOutput()
	return done(program, string(out), err)
}

func done(program, out string, err error) (string, error) {
	var failed *exec.ExitError
	switch {
	// Over, though something it started still runs: a service restarted by an upgrade.
	case err == nil, errors.Is(err, exec.ErrWaitDelay):
		return out, nil
	case errors.As(err, &failed):
		return "", fmt.Errorf("%s failed:\n%s", program, tail(out))
	}
	return "", wrap(err, "cannot start %s", program)
}

func shInput(data, program string, args ...string) error {
	c := exec.Command(program, args...)
	c.Stdin = strings.NewReader(data)
	out, err := c.CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s: %s: %w", program, strings.TrimSpace(string(out)), err)
	}
	return nil
}

// stream is sh for long commands: it tells how far they have come.
func stream(tell func(*Progress), env []string, parse func(string) *Progress, program string, args ...string) (string, error) {
	c := exec.Command(program, args...)
	c.Env = append(os.Environ(), env...)
	c.WaitDelay = 10 * time.Second
	var errs strings.Builder
	c.Stderr = &errs
	out, err := c.StdoutPipe()
	if err == nil {
		err = c.Start()
	}
	if err != nil {
		return "", wrap(err, "cannot start %s", program)
	}
	var text strings.Builder
	shown := -1
	lines := bufio.NewReader(out)
	for {
		line, err := lines.ReadString('\n')
		if l := strings.TrimRight(line, "\r\n"); line != "" {
			if p := parse(l); p != nil && int(p.Pct) != shown {
				shown = int(p.Pct)
				tell(p)
			}
			if !isAptStatus(l) {
				text.WriteString(l + "\n")
			}
		}
		if err != nil {
			break
		}
	}
	err = c.Wait()
	return done(program, text.String()+errs.String(), err)
}

// run carries out one command, most of them through the helper, and leaves its result for the
// next report.
func (a *agent) run(cfg Config, cmd Command) {
	restart := false
	act := cmd.Action
	var out string
	var err error
	switch {
	case act.Type == "update_agent":
		out, err = a.updateAgent(&cfg)
		restart = err == nil
	case act.Type == "service" && !serviceOp.MatchString(act.Op):
		out, err = readService(act.Op, act.Name)
	default:
		var found *checked
		by := caller{
			progress:  func(p *Progress) { a.tell(func(c *collector) { c.progress = p }) },
			reachable: func() bool { return monitorReachable(&cfg) },
		}
		out, err = a.root.call(request{Op: "command", Action: &act, Sudo: cmd.Sudo}, nil, by, 0, &found)
		a.tell(func(c *collector) {
			if found != nil {
				c.setUpdates(list(found.Updates))
				dnfRestart.Lock()
				dnfRestart.names = found.Restart
				dnfRestart.Unlock()
			}
			// Also after a failure: it may have been undone.
			switch act.Type {
			case "firewall":
				c.firewallEvery.reset()
			case "repos":
				c.reposEvery.reset()
			}
		})
	}
	a.finish(cmd.ID, out, err)
	if restart {
		a.tell(func(*collector) { a.restart = true }) // last, so that the report before the exit carries the result
	}
}

func (a *agent) finish(id, out string, err error) {
	r := CommandResult{id, err == nil, tail(out)}
	if err != nil {
		r.Output = tail(err.Error())
	}
	a.tell(func(c *collector) {
		c.progress = nil
		c.results = append(c.results, r)
	})
}

// updateAgent fetches the agent of the monitor and what proves where it comes from. The helper
// checks it and puts it in place.
func (a *agent) updateAgent(cfg *Config) (string, error) {
	program, err := a.link.agentBinary(cfg, agentFile())
	if err != nil {
		return "", err
	}
	// A monitor built by hand has neither: the helper says what to do then.
	sums, _ := a.link.agentBinary(cfg, "SHA256SUMS")
	signature, missing := a.link.agentBinary(cfg, "SHA256SUMS.sig")
	out, err := a.root.call(request{Op: "replace", Parts: [3]int{len(program), len(sums), len(signature)}}, slices.Concat(program, sums, signature), caller{}, binaryTimeout, nil)
	if err != nil && missing != nil {
		err = wrap(err, "the monitor sends no signature: one older than 1.6.0 is to be updated first")
	}
	return out, err
}

// The installer the monitor serves, built into the agent so that both match. A test keeps it
// equal to `packaging/install.sh`, which lies outside of what Go can embed.
//
//go:embed install.sh
var installSh []byte

// Where the container gets them: not in its /tmp, where any of its users could put a file of
// that name first, then change what root is about to run.
const ctInstall, ctBinary = "/root/.nyx-install.sh", "/root/.nyx-agent.bin"

// installInCt puts this very agent in a container from the host, with the installer, as the
// container may have no curl. It reports where this host does, by its own settings. Arguments
// go straight to `pct`, never through a shell.
func (h *helper) installInCt(vmid uint32, token, key string) (string, error) {
	if !word.MatchString(token) || !word.MatchString(key) {
		return "", errText("invalid token or key")
	}
	cfg, err := loadConfig(h.config)
	if err != nil {
		return "", err
	}
	bin, err := os.Executable()
	if err != nil {
		return "", err
	}
	id := fmt.Sprint(vmid)
	tmp, err := os.CreateTemp("", "nyx-install-*.sh") // in /tmp, under a name nobody can guess
	if err != nil {
		return "", err
	}
	script := tmp.Name()
	defer os.Remove(script)
	if _, err := tmp.Write(installSh); err != nil {
		tmp.Close()
		return "", err
	}
	if err := tmp.Close(); err != nil {
		return "", err
	}
	defer sh("pct", "exec", id, "--", "rm", "-f", ctInstall, ctBinary)
	for from, to := range map[string]string{script: ctInstall, bin: ctBinary} {
		if _, err := sh("pct", "push", id, from, to, "--perms", "0755"); err != nil {
			return "", err
		}
	}
	args := []string{"exec", id, "--", "sh", ctInstall, "--url", cfg.url, "--token", token, "--key", key, "--kind", "lxc", "--binary", ctBinary}
	if cfg.relayKey != "" {
		args = append(args, "--relay-key", cfg.relayKey)
	}
	return sh("pct", args...)
}
