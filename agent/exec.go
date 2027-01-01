package main

import (
	"bufio"
	_ "embed"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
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

// stream is sh for long commands: it tells the monitor how far they have come.
func (a *agent) stream(env []string, parse func(string) *Progress, program string, args ...string) (string, error) {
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
				a.tell(func(c *collector) { c.progress = p })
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

// run carries out one command and leaves its result for the next report.
func (a *agent) run(cfg Config, cmd Command) {
	restart := false
	act := cmd.Action
	var out string
	var err error
	nas := truenasVersion() != ""
	switch act.Type {
	case "check_updates":
		if nas {
			l := truenasUpdate()
			a.tell(func(c *collector) { c.setUpdates(l) })
			out = fmt.Sprintf("%d TrueNAS update available", len(l))
		} else if onHaos() {
			if l := haUpdates(); l != nil {
				a.tell(func(c *collector) { c.setUpdates(l) })
				out = fmt.Sprintf("%d updates available", len(l))
			} else {
				err = errText("the Supervisor of Home Assistant did not answer")
			}
		} else if l := checkUpdates(); l != nil {
			a.tell(func(c *collector) { c.setUpdates(l) })
			out = fmt.Sprintf("%d updates available", len(l))
		} else {
			err = errText("no supported package manager")
		}
	case "update_system", "clean_system":
		if nas {
			err = errText("TrueNAS updates itself as a whole, from its web interface under System, Update: Nyx does not change its packages.")
		} else if onHaos() {
			err = errText("Home Assistant updates from its own interface, under Settings, where it can take a backup first.")
		} else if act.Type == "update_system" {
			out, err = a.upgrade()
		} else {
			out, err = a.clean()
		}
	case "update_agent":
		out, err = a.updateAgent(&cfg)
		restart = err == nil
	case "container":
		if onHaos() {
			out, err = haContainer(act.Op, act.Name)
		} else {
			out, err = runContainer(act.Op, act.Name)
		}
	case "service":
		out, err = runService(act.Op, act.Name)
	case "firewall":
		out, err = changeFirewall(&cfg, FirewallChange{act.Op, act.Rule})
		a.tell(func(c *collector) { c.firewallEvery.reset() }) // also after a failure: it may have been undone
	case "repos":
		out, err = writeRepos(act.Files)
		a.tell(func(c *collector) { c.reposEvery.reset() })
	case "update_oci":
		out, err = updateOci(node(hostname()), act.Vmid, act.Image)
	case "install_in_ct":
		out, err = a.installInCt(&cfg, act.Vmid, act.Token, act.Key)
	default:
		err = errText("this agent (%s) is older than the monitor and cannot do this: update the agent", version)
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

func (a *agent) updateAgent(cfg *Config) (string, error) {
	data, err := a.link.agentBinary(cfg)
	if err != nil {
		return "", err
	}
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	if exe, err = filepath.EvalSymlinks(exe); err != nil {
		return "", err
	}
	// Run once before it takes over: a binary for another processor, or cut short, would leave
	// the host without an agent.
	trial := exe + ".trial"
	defer os.Remove(trial)
	if err := replaceFile(trial, data, 0o755); err != nil {
		return "", err
	}
	if _, err := within(20, trial, "version"); err != nil {
		return "", wrap(err, "the new agent does not start on this host, the current one stays")
	}
	if err := os.Rename(trial, exe); err != nil { // atomic, a running binary can be replaced on Linux
		return "", err
	}
	return "agent binary replaced, restarting", nil
}

// The installer the monitor serves, built into the agent so that both match. A test keeps it
// equal to `packaging/install.sh`, which lies outside of what Go can embed.
//
//go:embed install.sh
var installSh []byte

// Where the container gets them: not in its /tmp, where any of its users could put a file of
// that name first, then change what root is about to run.
const ctInstall, ctBinary = "/root/.nyx-install.sh", "/root/.nyx-agent.bin"

// installInCt puts the agent in a container from the host: the binary and the installer are
// pushed first, as the container may have no curl. Arguments go straight to `pct`, never
// through a shell.
func (a *agent) installInCt(cfg *Config, vmid uint32, token, key string) (string, error) {
	if !word.MatchString(token) || !word.MatchString(key) {
		return "", errText("invalid token or key")
	}
	data, err := a.link.agentBinary(cfg)
	if err != nil {
		return "", err
	}
	id := fmt.Sprint(vmid)
	script, bin := runDir+"/ct"+id+"-install.sh", runDir+"/ct"+id+"-agent"
	defer os.Remove(script)
	defer os.Remove(bin)
	if err := errors.Join(os.WriteFile(script, installSh, 0o600), os.WriteFile(bin, data, 0o600)); err != nil {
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
