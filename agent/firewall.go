package main

import (
	"cmp"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// The host's firewall: what filters incoming traffic, its rules, and the ports open to the
// network. Rules are added and removed through the tool already in charge (ufw, firewalld or
// iptables), and undone when the monitor is out of reach after.
//
// Two chains are Nyx's to keep: `NYX-INPUT`, where its iptables rules go, and Docker's
// `DOCKER-USER`, the only place that filters published ports. The agent records them in
// fwSnapshot and puts them back when a restart or a reload emptied them.

const (
	// Enough for a large nftables ruleset, small enough for every report that carries it.
	rawMax      = 20_000
	nyxChain    = "NYX-INPUT"
	dockerChain = "DOCKER-USER"
	fwSnapshot  = "/etc/nyx/firewall.rules"
	// What Docker leaves in DOCKER-USER on its own.
	dockerReturn = "-A DOCKER-USER -j RETURN"
)

var (
	families = [2][2]string{{"4", "iptables"}, {"6", "ip6tables"}}
	// Chains other tools create and fill at start: never expanded, saved or restored by Nyx.
	otherTools = regexp.MustCompile(`^(DOCKER|f2b-|LIBVIRT|KUBE-|CNI-|ts-|NETBIRD|CROWDSEC|sshguard)`)
	dockerNic  = regexp.MustCompile(`^(docker0|docker_gwbridge|br-[0-9a-fA-F]{12})$`)
)

func otherTool(chain string) bool { return chain != dockerChain && otherTools.MatchString(chain) }

// ask gives what a program prints when it succeeds.
func ask(program string, args ...string) (string, bool) {
	out, err := within(30, program, args...)
	return out, err == nil
}

// scanFirewall is never nil: "no firewall" must reach the monitor too.
func scanFirewall() *Firewall {
	keepChains()
	fw := readFirewall()
	fw.Listening = listening()
	return &fw
}

// --- reading ---

// chains holds the rules of the filter table, by chain, as `iptables -S` prints them.
type chains struct {
	family, policy string
	rules          map[string][]string
}

func parseChains(family, text string) chains {
	c := chains{family: family, rules: map[string][]string{}}
	for l := range strings.Lines(text) {
		t := strings.Fields(l)
		switch {
		case len(t) > 2 && t[0] == "-P":
			if t[1] == "INPUT" {
				c.policy = strings.ToLower(t[2])
			}
			c.rules[t[1]] = nil
		case len(t) > 1 && t[0] == "-N":
			c.rules[t[1]] = nil
		case len(t) > 1 && t[0] == "-A":
			c.rules[t[1]] = append(c.rules[t[1]], strings.TrimSpace(l))
		}
	}
	return c
}

// readFirewall looks at the tool in charge: the one that is on, else the one installed.
// Docker's rules and the state of saving come on top, whatever the tool.
func readFirewall() Firewall {
	var tables []chains
	for _, f := range families {
		if text, ok := ask(f[1], "-S"); ok {
			tables = append(tables, parseChains(f[0], text))
		}
	}
	fw := pickFirewall(tables)
	for _, t := range tables {
		if lines, ok := t.rules[dockerChain]; ok {
			fw.Docker = true
			for _, l := range lines {
				if l != dockerReturn {
					fw.Rules = append(fw.Rules, iptablesRule(splitArgs(l), t.family, l))
				}
			}
		}
	}
	persistence(&fw)
	return fw
}

func pickFirewall(tables []chains) Firewall {
	ufw, hasUfw := ask("ufw", "status", "verbose")
	if strings.HasPrefix(ufw, "Status: active") {
		return ufwRead(ufw)
	}
	if s, _ := ask("firewall-cmd", "--state"); strings.TrimSpace(s) == "running" {
		return firewalldRead()
	}
	if rs, _ := ask("nft", "-a", "list", "ruleset"); strings.Contains(rs, "table inet ") && strings.Contains(rs, "hook input") {
		return nftRead(rs)
	}
	var ipt Firewall
	if len(tables) > 0 {
		ipt = iptablesRead(tables)
	}
	switch {
	case ipt.Active:
		return ipt
	case hasUfw:
		return ufwRead(ufw)
	case installed("firewall-cmd"):
		return Firewall{Backend: "firewalld"}
	}
	return ipt
}

// changeFirewall applies a change, then checks the monitor can still be reached; if not, puts
// the rules back as they were.
func changeFirewall(cfg *Config, c FirewallChange) (string, error) {
	if err := c.check(); err != nil {
		return "", err
	}
	fw := readFirewall()
	switch {
	case c.Op == "save":
		return saveIptables(fw)
	case c.Op == "persist":
		out, err := installPersistence(fw)
		if err != nil {
			return "", err
		}
		saved, err := saveIptables(readFirewall())
		return out + saved, err
	case c.Rule.Chain == dockerChain:
		return iptablesChange(cfg, c, fw)
	case fw.Backend == "ufw" && fw.Active:
		return ufwChange(cfg, c, fw)
	case fw.Backend == "ufw":
		return "", errText("ufw is installed but off: run `ufw enable` on the host first")
	case fw.Backend == "firewalld" && fw.Active:
		return firewalldChange(cfg, c)
	case fw.Backend == "firewalld":
		return "", errText("firewalld is installed but stopped: run `systemctl enable --now firewalld` first")
	case fw.Backend == "iptables":
		return iptablesChange(cfg, c, fw)
	case fw.Backend == "nftables":
		return "", errText("Nyx shows nftables rules but does not edit them: change /etc/nftables.conf and run `nft -f` on it")
	}
	return "", errText("no firewall found: install ufw, firewalld or iptables on the host")
}

func guarded(reachable func() bool, apply func() (string, error), undo func() error) (string, error) {
	out, err := apply()
	if err == nil && reachable() {
		return out, nil
	}
	if u := undo(); u != nil {
		return "", errText("the change went wrong and could not be undone, check the host: %v", u)
	}
	if err != nil {
		return "", wrap(err, "the change failed, the rules are back as they were")
	}
	return "", errText("the monitor was out of reach after the change, so it was undone")
}

// protos: a port without a protocol means both, as iptables and firewalld need one per rule.
func protos(r FwRule) []string {
	switch {
	case r.Port == "":
		return []string{""}
	case r.Proto == "":
		return []string{"tcp", "udp"}
	}
	return []string{r.Proto}
}

// splitArgs splits like a shell would, for the quoted comments `iptables -S` prints.
func splitArgs(line string) []string {
	var args []string
	var cur strings.Builder
	quoted, started, escaped := false, false, false
	end := func() {
		if started || cur.Len() > 0 {
			args = append(args, cur.String())
		}
		cur.Reset()
		started = false
	}
	for _, c := range line {
		switch {
		case escaped:
			cur.WriteRune(c)
			escaped = false
		case c == '\\' && quoted:
			escaped = true
		case c == '"':
			quoted, started = !quoted, true
		case (c == ' ' || c == '\t' || c == '\n') && !quoted:
			end()
		default:
			cur.WriteRune(c)
		}
	}
	end()
	return args
}

func verb(action string) string {
	switch action {
	case "deny":
		return "drop"
	case "reject":
		return "reject"
	}
	return "accept"
}

// --- ufw ---

func ufwRead(verbose string) Firewall {
	fw := Firewall{Backend: "ufw", Active: strings.HasPrefix(verbose, "Status: active")}
	for l := range strings.Lines(verbose) {
		if d, ok := strings.CutPrefix(l, "Default: "); ok && fw.DefaultIn == "" {
			fw.DefaultIn, _, _ = strings.Cut(strings.TrimSpace(d), " ")
		}
	}
	if fw.DefaultIn == "deny" {
		fw.DefaultIn = "drop"
	}
	// shortcut: an inactive ufw lists no rules; `ufw show added` has them if that is ever wanted.
	if fw.Active {
		text, _ := ask("ufw", "status", "numbered")
		fw.Rules = ufwRules(text)
	}
	return fw
}

type numbered struct {
	n    int
	body string
}

var ufwLine = regexp.MustCompile(`^\s*\[\s*(\d+)\](.*)$`)

// ufwNumbered reads `ufw status numbered`.
func ufwNumbered(text string) (out []numbered) {
	for l := range strings.Lines(text) {
		if m := ufwLine.FindStringSubmatch(strings.TrimRight(l, "\n")); m != nil {
			out = append(out, numbered{int(number(m[1])), strings.TrimSpace(m[2])})
		}
	}
	return out
}

func ufwRules(text string) []FwRule {
	var rules []FwRule
	for _, l := range ufwNumbered(text) {
		r := ufwRule(l.body)
		if r.Action == "" {
			continue
		}
		// A rule for both families is listed twice: one row, removed as a pair.
		twin := slices.IndexFunc(rules, func(x FwRule) bool { return twins(x, r) })
		if twin >= 0 {
			rules[twin].Family = ""
			continue
		}
		rules = append(rules, r)
	}
	return rules
}

// twins are the IPv4 and IPv6 halves of one ufw rule.
func twins(four, six FwRule) bool {
	ok := four.Family == "4" && six.Family == "6"
	four.Family, four.Raw, six.Family, six.Raw = "", "", "", ""
	return ok && four == six
}

// ufwRule reads one line such as `22/tcp (v6)   ALLOW IN   Anywhere (v6)   # ssh`. Outgoing and
// routed rules get no action and are left out.
func ufwRule(body string) FwRule {
	r := FwRule{Raw: body, Family: "4"}
	text, comment, _ := strings.Cut(body, " # ")
	r.Comment = strings.TrimSpace(comment)
	var cols []string
	for c := range strings.SplitSeq(text, "  ") {
		if c = strings.TrimSpace(c); c != "" {
			cols = append(cols, c)
		}
	}
	cols = append(cols, "", "", "")
	if strings.Contains(cols[0]+cols[2], "(v6)") {
		r.Family = "6"
	}
	to, iface, _ := strings.Cut(strings.ReplaceAll(cols[0], " (v6)", ""), " on ")
	r.Iface = iface
	if f := strings.Fields(to); len(f) > 0 && f[len(f)-1] != "Anywhere" {
		r.Port, r.Proto, _ = strings.Cut(f[len(f)-1], "/")
	}
	if f := strings.Fields(strings.ReplaceAll(cols[2], " (v6)", "")); len(f) > 0 && f[0] != "Anywhere" {
		r.Source = f[0]
	}
	if w := strings.Fields(cols[1]); len(w) == 1 || (len(w) > 1 && w[1] == "IN") {
		r.Action = strings.ToLower(w[0])
	}
	return r
}

func ufwArgs(r FwRule) []string {
	a := []string{r.Action}
	if r.Proto != "" {
		a = append(a, "proto", r.Proto)
	}
	a = append(a, "from", cmp.Or(r.Source, "any"))
	if r.Port != "" {
		a = append(a, "to", "any", "port", r.Port)
	}
	return append(a, "comment", cmp.Or(r.Comment, "nyx"))
}

func ufwChange(cfg *Config, c FirewallChange, fw Firewall) (string, error) {
	saved := map[string][]byte{}
	for _, f := range []string{"/etc/ufw/user.rules", "/etc/ufw/user6.rules"} {
		if b, err := os.ReadFile(f); err == nil {
			saved[f] = b
		}
	}
	apply := func() (string, error) {
		if c.Op == "delete" {
			text, _ := ask("ufw", "status", "numbered")
			l := ufwNumbered(text)
			i := slices.IndexFunc(l, func(x numbered) bool { return x.body == c.Rule.Raw })
			if i < 0 {
				return "", errText("rule not found, it may have changed meanwhile")
			}
			r := ufwRule(l[i].body)
			var out string
			for j, x := range slices.Backward(l) { // from the end, so the numbers stay right
				if j != i && !twins(r, ufwRule(x.body)) {
					continue
				}
				o, err := sh("ufw", "--force", "delete", strconv.Itoa(x.n))
				if err != nil {
					return "", err
				}
				out += o
			}
			return out, nil
		}
		args := ufwArgs(c.Rule)
		// Specific rules first, so that "allow my LAN" stays ahead of "block everyone".
		if c.Rule.Source != "" && slices.ContainsFunc(fw.Rules, func(r FwRule) bool { return r.Chain == "" }) {
			if out, err := sh("ufw", append([]string{"insert", "1"}, args...)...); err == nil {
				return out, nil
			}
		}
		return sh("ufw", args...)
	}
	undo := func() error {
		for f, b := range saved {
			if err := os.WriteFile(f, b, 0o640); err != nil {
				return err
			}
		}
		_, err := sh("ufw", "reload")
		return err
	}
	return guarded(func() bool { return monitorReachable(cfg) }, apply, undo)
}

// --- firewalld ---

func firewalldZone() string {
	z, _ := ask("firewall-cmd", "--get-default-zone")
	return "--zone=" + strings.TrimSpace(z)
}

func firewalldRead() Firewall {
	zone := firewalldZone()
	get := func(what string) string { s, _ := ask("firewall-cmd", zone, what); return s }
	fw := Firewall{Backend: "firewalld", Active: true}
	for _, s := range strings.Fields(get("--list-services")) {
		fw.Rules = append(fw.Rules, FwRule{Action: "allow", Port: s, Raw: "service " + s})
	}
	for _, p := range strings.Fields(get("--list-ports")) {
		port, proto, _ := strings.Cut(p, "/")
		fw.Rules = append(fw.Rules, FwRule{Action: "allow", Proto: proto, Port: strings.ReplaceAll(port, "-", ":"), Raw: "port " + p})
	}
	for l := range strings.Lines(get("--list-rich-rules")) {
		if l = strings.TrimSpace(l); l != "" {
			fw.Rules = append(fw.Rules, richRule(l))
		}
	}
	target, _ := ask("firewall-cmd", "--permanent", zone, "--get-target")
	switch strings.TrimSpace(target) {
	case "ACCEPT":
		fw.DefaultIn = "accept"
	case "DROP":
		fw.DefaultIn = "drop"
	default:
		fw.DefaultIn = "reject" // `default` and `%%REJECT%%`
	}
	return fw
}

// lastAction finds the verdict at the end of a rule.
func lastAction(words []string) string {
	for _, w := range slices.Backward(words) {
		switch w {
		case "accept":
			return "allow"
		case "drop":
			return "deny"
		case "reject":
			return "reject"
		}
	}
	return "other"
}

// richRule reads `rule family="ipv4" source address="10.0.0.0/8" port port="22" protocol="tcp" accept`.
func richRule(line string) FwRule {
	t := splitArgs(line)
	value := func(k string) string {
		for _, a := range t {
			if v, ok := strings.CutPrefix(a, k); ok {
				return v
			}
		}
		return ""
	}
	return FwRule{
		Action: lastAction(t), Proto: value("protocol="), Source: value("address="),
		Port:   cmp.Or(value("name="), strings.ReplaceAll(value("port="), "-", ":")),
		Family: map[string]string{"ipv4": "4", "ipv6": "6"}[value("family=")],
		Raw:    "rich " + line,
	}
}

func firewalldOps(c FirewallChange) ([]string, error) {
	r := c.Rule
	if c.Op == "delete" {
		kind, what, _ := strings.Cut(r.Raw, " ")
		flag := map[string]string{"service": "--remove-service=", "port": "--remove-port=", "rich": "--remove-rich-rule="}[kind]
		if flag == "" {
			return nil, errText("rule not found")
		}
		return []string{flag + what}, nil
	}
	port := strings.ReplaceAll(r.Port, ":", "-")
	var ops []string
	for _, p := range protos(r) {
		if r.Source == "" && r.Action == "allow" {
			ops = append(ops, "--add-port="+port+"/"+p)
			continue
		}
		rule := "rule"
		if r.Source != "" {
			family := "ipv4"
			if strings.Contains(r.Source, ":") {
				family = "ipv6"
			}
			rule += fmt.Sprintf(` family="%s" source address="%s"`, family, r.Source)
		}
		if p != "" {
			rule += fmt.Sprintf(` port port="%s" protocol="%s"`, port, p)
		}
		ops = append(ops, "--add-rich-rule="+rule+" "+verb(r.Action))
	}
	return ops, nil
}

func invert(op string) string {
	if rest, ok := strings.CutPrefix(op, "--add-"); ok {
		return "--remove-" + rest
	}
	return "--add-" + strings.TrimPrefix(op, "--remove-")
}

// firewalldChange goes to the runtime first, so that a bad change can be taken back; saved only
// once it held.
func firewalldChange(cfg *Config, c FirewallChange) (string, error) {
	zone := firewalldZone()
	ops, err := firewalldOps(c)
	if err != nil {
		return "", err
	}
	var back []string
	for _, o := range ops {
		back = append(back, invert(o))
	}
	out, err := guarded(func() bool { return monitorReachable(cfg) },
		func() (string, error) { return sh("firewall-cmd", append([]string{zone}, ops...)...) },
		func() error { _, err := sh("firewall-cmd", append([]string{zone}, back...)...); return err })
	if err != nil {
		return "", err
	}
	kept, err := sh("firewall-cmd", append([]string{"--permanent", zone}, ops...)...)
	if err != nil {
		return "", wrap(err, "applied, but not kept after a restart")
	}
	return out + kept, nil
}

// --- iptables ---

// iptablesRead gives the rules met from INPUT on, in the order they apply. Unconditional jumps
// into chains of the admin's own, such as `-A INPUT -j FW-INPUT`, are followed.
func iptablesRead(tables []chains) Firewall {
	fw := Firewall{Backend: "iptables"}
	for _, t := range tables {
		if t.family == "4" {
			fw.DefaultIn = t.policy
		}
		fw.Rules = append(fw.Rules, t.walk("INPUT", 0)...)
	}
	fw.Active = fw.DefaultIn != "accept" || len(fw.Rules) > 0
	return fw
}

// after is the argument that follows `flag`.
func after(t []string, flag string) string {
	if i := slices.Index(t, flag); i >= 0 && i+1 < len(t) {
		return t[i+1]
	}
	return ""
}

func (c chains) walk(chain string, depth int) (out []FwRule) {
	for _, line := range c.rules[chain] {
		t := splitArgs(line)
		target := after(t, "-j")
		_, known := c.rules[target]
		// Nyx's own jump carries `! -i lo`: followed too.
		if known && !otherTool(target) && target != dockerChain && depth < 4 && (len(t) == 4 || target == nyxChain) {
			out = append(out, c.walk(target, depth+1)...)
		} else {
			out = append(out, iptablesRule(t, c.family, line))
		}
	}
	return out
}

func iptablesRule(t []string, family, line string) FwRule {
	t = append(slices.Clip(t), "", "")
	r := FwRule{
		Proto: strings.ReplaceAll(after(t, "-p"), "all", ""), Source: strings.TrimSuffix(strings.TrimSuffix(after(t, "-s"), "/32"), "/128"), Iface: after(t, "-i"),
		Port: after(t, "--dport") + after(t, "--dports") + after(t, "--ctorigdstport"), Family: family, Chain: t[1], Raw: strings.TrimSpace(line), Comment: after(t, "--comment"),
	}
	switch target := after(t, "-j"); {
	case target == "ACCEPT", target == "RETURN" && r.Chain == dockerChain: // back to Docker, which lets it in
		r.Action = "allow"
	case target == "DROP":
		r.Action = "deny"
	default:
		r.Action = strings.ToLower(target)
	}
	// A state alone says "replies", not "this port": the UI leaves those out.
	state := strings.Trim(strings.ReplaceAll(after(t, "--ctstate")+after(t, "--state"), "DNAT", ""), ",")
	if r.Comment == "" && state != "" && r.Port == "" {
		r.Comment = "state " + strings.ToLower(state)
	}
	return r
}

// iptablesSpecs are the arguments of a new rule. Docker has already rewritten the destination of
// a published port when DOCKER-USER sees it: the port the client asked for is in conntrack.
func iptablesSpecs(r FwRule, docker bool) (specs [][]string) {
	for _, p := range protos(r) {
		var s []string
		if p != "" {
			s = append(s, "-p", p)
		}
		if r.Source != "" {
			s = append(s, "-s", r.Source)
		}
		target := strings.ToUpper(verb(r.Action))
		if docker {
			s = append(s, "-m", "conntrack", "--ctstate", "DNAT", "--ctdir", "ORIGINAL")
			if target == "ACCEPT" {
				target = "RETURN"
			}
		}
		if r.Port != "" {
			s = append(s, map[bool]string{true: "--ctorigdstport", false: "--dport"}[docker], r.Port)
		}
		specs = append(specs, append(s, "-m", "comment", "--comment", cmp.Or(r.Comment, "nyx"), "-j", target))
	}
	return specs
}

// position is the 1-based place of a new rule in its chain, 0 to append: rules for a source go
// on top, the others last, before the RETURN Docker may keep at the end.
func position(r FwRule, chain []string) int {
	if r.Source != "" {
		return 1
	}
	if n := len(chain); n > 0 && chain[n-1] == dockerReturn {
		return n
	}
	return 0
}

// chainRules are the `-A` lines of a live chain, and whether the chain exists.
func chainRules(bin, chain string) (lines []string, exists bool) {
	text, exists := ask(bin, "-S", chain)
	for l := range strings.Lines(text) {
		if strings.HasPrefix(l, "-A ") {
			lines = append(lines, strings.TrimSpace(l))
		}
	}
	return lines, exists
}

func iptablesChange(cfg *Config, c FirewallChange, fw Firewall) (string, error) {
	saved := map[string]string{}
	for _, f := range families {
		if text, ok := ask(f[1] + "-save"); ok {
			saved[f[1]+"-restore"] = text
		}
	}
	docker := c.Rule.Chain == dockerChain
	chain := nyxChain
	if docker {
		chain = dockerChain
	}
	apply := func() (string, error) {
		if c.Op == "delete" {
			// Only a rule listed right now: what the UI showed may be gone.
			i := slices.IndexFunc(fw.Rules, func(r FwRule) bool { return r.Raw == c.Rule.Raw && r.Family == c.Rule.Family })
			if i < 0 {
				return "", errText("rule not found, it may have changed meanwhile")
			}
			args := splitArgs(fw.Rules[i].Raw)
			args[0] = "-D" // removes the first rule with this exact spec
			return sh(iptablesBin(fw.Rules[i].Family), args...)
		}
		added := false
		for _, f := range families {
			family, bin := f[0], f[1]
			other := map[string]string{"4": ":", "6": "."}[family]
			if strings.Contains(c.Rule.Source, other) || !installed(bin) {
				continue
			}
			live, exists := chainRules(bin, chain)
			if docker && !exists {
				continue
			}
			if !exists {
				if _, err := sh(bin, "-N", chain); err != nil {
					return "", err
				}
			}
			if !docker {
				if err := ensureJump(bin); err != nil {
					return "", err
				}
			}
			for _, spec := range iptablesSpecs(c.Rule, docker) {
				args := []string{"-A", chain}
				if n := position(c.Rule, live); n > 0 {
					args = []string{"-I", chain, strconv.Itoa(n)}
				}
				if _, err := sh(bin, append(args, spec...)...); err != nil {
					return "", err
				}
				added = true
			}
		}
		if !added && docker {
			return "", errText("Docker's DOCKER-USER chain is missing: is Docker running, with its iptables rules on?")
		}
		if !added {
			return "", errText("no iptables on this host for this address family")
		}
		return "", nil
	}
	undo := func() error {
		for restore, text := range saved {
			if err := shInput(text, restore); err != nil {
				return err
			}
		}
		return nil
	}
	out, err := guarded(func() bool { return monitorReachable(cfg) }, apply, undo)
	if err != nil {
		return "", err
	}
	// The file then also says "nothing" when the last rule went.
	if err := writeSnapshot(chainsNow()); err != nil {
		return "", wrap(err, "applied, but Nyx could not record it to put it back after a restart")
	}
	switch {
	case fw.SavedBy != "netfilter-persistent" && fw.SavedBy != "iptables-services":
		return out + "Nyx puts this rule back after a restart.", nil
	case fw.Unsaved:
		return out + "Not written to the boot file, which already differed from the live rules: press Save once they are right. Nyx puts its own rules back after a restart either way.", nil
	}
	kept, err := saveIptables(readFirewall())
	return out + kept, err
}

func iptablesBin(family string) string {
	if family == "6" {
		return "ip6tables"
	}
	return "iptables"
}

// ensureJump: NYX-INPUT goes first in INPUT, loopback aside, so local programs stay unaffected.
func ensureJump(bin string) error {
	if _, err := sh(bin, "-C", "INPUT", "!", "-i", "lo", "-j", nyxChain); err == nil {
		return nil
	}
	_, err := sh(bin, "-I", "INPUT", "1", "!", "-i", "lo", "-j", nyxChain)
	return err
}

// --- keeping Nyx's chains ---

// chainsNow gives lines `<family> -A <chain> …` of the chains Nyx keeps, as they are now.
func chainsNow() string {
	var b strings.Builder
	for _, f := range families {
		for _, chain := range []string{nyxChain, dockerChain} {
			lines, _ := chainRules(f[1], chain)
			for _, l := range lines {
				if l != dockerReturn {
					fmt.Fprintln(&b, f[0], l)
				}
			}
		}
	}
	return b.String()
}

func writeSnapshot(rules string) error {
	if err := os.MkdirAll(filepath.Dir(fwSnapshot), 0o755); err != nil {
		return err
	}
	return replaceFile(fwSnapshot, []byte(rules), 0o600)
}

// keepChains puts back the rules of a chain found empty, as after a restart: Docker recreates
// DOCKER-USER empty, and a reload of the boot file can drop NYX-INPUT. Records the chains while
// they hold rules, so that changes made by hand are kept too.
// shortcut: emptying one of these chains by hand brings its rules back; remove them from Nyx.
func keepChains() {
	b, err := os.ReadFile(fwSnapshot)
	if err != nil {
		return // nothing changed from Nyx yet
	}
	saved, restored := string(b), false
	for at, lines := range groupSnapshot(saved) {
		bin, chain := iptablesBin(at[0]), at[1]
		live, exists := chainRules(bin, chain)
		if !slices.ContainsFunc(live, func(l string) bool { return l != dockerReturn }) {
			if !exists {
				if _, err := sh(bin, "-N", chain); err != nil {
					continue
				}
			}
			for i, l := range lines {
				args := append([]string{"-I", chain, strconv.Itoa(i + 1)}, splitArgs(l)[2:]...)
				if _, err := sh(bin, args...); err == nil {
					restored = true
				}
			}
		}
		if chain == nyxChain {
			ensureJump(bin)
		}
	}
	if now := chainsNow(); !restored && now != "" && now != saved {
		if err := writeSnapshot(now); err != nil {
			logf("firewall rules not recorded: %v", err)
		}
	}
}

// groupSnapshot sorts the recorded rules by family and chain.
func groupSnapshot(text string) map[[2]string][]string {
	g := map[[2]string][]string{}
	for l := range strings.Lines(text) {
		family, rule, _ := strings.Cut(strings.TrimSpace(l), " ")
		t := strings.Fields(rule)
		if (family == "4" || family == "6") && len(t) > 2 && t[0] == "-A" && (t[1] == nyxChain || t[1] == dockerChain) {
			at := [2]string{family, t[1]}
			g[at] = append(g[at], rule)
		}
	}
	return g
}

// --- saving iptables for the next boot ---

// bootFiles is what reloads iptables at boot, and the file of each family.
func bootFiles() (by string, files [2]string) {
	switch {
	case exists("/usr/sbin/netfilter-persistent"):
		return "netfilter-persistent", [2]string{"/etc/iptables/rules.v4", "/etc/iptables/rules.v6"}
	case exists("/usr/lib/systemd/system/iptables.service"):
		return "iptables-services", [2]string{"/etc/sysconfig/iptables", "/etc/sysconfig/ip6tables"}
	}
	return "", files
}

func persistence(fw *Firewall) {
	if fw.Backend == "ufw" || fw.Backend == "firewalld" {
		fw.SavedBy = fw.Backend
	}
	if fw.Backend != "iptables" {
		return
	}
	by, files := bootFiles()
	fw.SavedBy = by
	switch {
	case by != "":
		for i, f := range families {
			live, ok := ask(f[1] + "-save")
			if !ok {
				continue
			}
			saved, err := os.ReadFile(files[i])
			if err != nil {
				fw.Unsaved = fw.Unsaved || (i == 0 && strings.Contains(live, "\n-A "))
			} else if !slices.Equal(normalize(keepOwn(live)), normalize(string(saved))) {
				fw.Unsaved = true
			}
		}
	case installed("apt-get"):
		fw.Installable = "iptables-persistent"
	case installed("dnf"):
		fw.Installable = "iptables-services"
	}
}

// keepOwn is `iptables-save` without the chains other tools rebuild at start: saved, Docker's
// would come back at boot pointing to containers that are gone.
func keepOwn(save string) string {
	var b strings.Builder
	for l := range strings.Lines(save) {
		t := splitArgs(l)
		if len(t) == 0 {
			continue
		}
		drop := otherTool(strings.TrimPrefix(t[0], ":")) && t[0][0] == ':'
		drop = drop || (len(t) > 1 && t[0] == "-A" && otherTool(t[1])) || otherTool(after(t, "-j")) || otherTool(after(t, "-g"))
		drop = drop || dockerNic.MatchString(after(t, "-i")) || dockerNic.MatchString(after(t, "-o"))
		if !drop {
			b.WriteString(l)
		}
	}
	return b.String()
}

// normalize gives the rules as they compare: no comments, no counters.
func normalize(text string) (out []string) {
	for l := range strings.Lines(text) {
		l = strings.TrimSpace(l)
		if l == "" || l[0] == '#' {
			continue
		}
		if l[0] == ':' {
			f := strings.Fields(l)
			l = strings.Join(f[:min(len(f), 2)], " ")
		}
		out = append(out, l)
	}
	return out
}

func saveIptables(fw Firewall) (string, error) {
	if fw.Backend != "iptables" {
		return "", errText("%s saves its own rules", cmp.Or(fw.Backend, "nothing"))
	}
	by, files := bootFiles()
	if by == "" {
		return "", errText("nothing reloads iptables rules at boot: install iptables-persistent or iptables-services")
	}
	var done []string
	for i, f := range families {
		live, ok := ask(f[1] + "-save")
		if !ok {
			continue
		}
		file := files[i]
		if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
			return "", err
		}
		// The previous file, written by hand or by a playbook.
		if old, err := os.ReadFile(file); err == nil {
			if err := replaceFile(file+".nyx-bak", old, 0o600); err != nil {
				return "", err
			}
		}
		if err := replaceFile(file, []byte(keepOwn(live)), 0o600); err != nil {
			return "", err
		}
		done = append(done, file)
	}
	unit := by
	if by == "iptables-services" {
		unit = "iptables"
	}
	sh("systemctl", "enable", unit)
	return "Saved to " + strings.Join(done, " and ") + ", the previous file kept as .nyx-bak. Docker, fail2ban and other tools rebuild their own chains, so they are left out.", nil
}

func installPersistence(fw Firewall) (string, error) {
	switch {
	case fw.Backend != "iptables":
		return "", errText("%s saves its own rules", cmp.Or(fw.Backend, "nothing"))
	case fw.Installable == "iptables-persistent":
		// Nyx saves the rules itself, without other tools' chains.
		if err := shInput("iptables-persistent iptables-persistent/autosave_v4 boolean false\niptables-persistent iptables-persistent/autosave_v6 boolean false\n", "debconf-set-selections"); err != nil {
			return "", err
		}
		// --no-remove: on Ubuntu it would otherwise uninstall ufw.
		return shEnv([]string{"DEBIAN_FRONTEND=noninteractive"}, "apt-get", "install", "-y", "--no-remove", "iptables-persistent")
	case fw.Installable == "iptables-services":
		out, err := sh("dnf", "install", "-y", "iptables-services")
		if err != nil {
			return "", err
		}
		more, err := sh("systemctl", "enable", "iptables")
		return out + more, err
	case fw.SavedBy != "":
		return "", nil
	}
	return "", errText("no package to save iptables rules on this system")
}

// --- nftables, shown only ---

func nftRead(ruleset string) Firewall {
	fw := Firewall{Backend: "nftables", Active: true, DefaultIn: "accept", Raw: ruleset}
	if r := []rune(ruleset); len(r) > rawMax {
		fw.Raw = string(r[:rawMax])
	}
	input := false
	for l := range strings.Lines(ruleset) {
		l = strings.TrimSpace(l)
		switch {
		case strings.HasPrefix(l, "chain "):
			input = false
		case strings.Contains(l, "hook input"):
			input = true
			if _, p, ok := strings.Cut(l, "policy "); ok {
				p, _, _ = strings.Cut(p, ";")
				fw.DefaultIn = strings.TrimSpace(p)
			}
		case input && l != "" && l != "}":
			fw.Rules = append(fw.Rules, nftRule(l))
		}
	}
	return fw
}

// nftRule reads `ip saddr 10.0.0.0/8 tcp dport { 80, 443 } accept comment "web" # handle 7`.
func nftRule(line string) FwRule {
	body, _, _ := strings.Cut(line, " # handle")
	body, comment, _ := strings.Cut(body, " comment ")
	t := strings.Fields(body)
	value := func(k string) string {
		v := after(t, k)
		if v != "{" {
			return strings.ReplaceAll(strings.Trim(v, `"`), "-", ":")
		}
		var set []string
		for _, w := range t[slices.Index(t, k)+2:] {
			if w == "}" {
				break
			}
			set = append(set, strings.TrimSuffix(w, ","))
		}
		return strings.Join(set, ",")
	}
	before := func(k string) string {
		if i := slices.Index(t, k); i > 0 {
			return t[i-1]
		}
		return ""
	}
	r := FwRule{Action: lastAction(t), Source: value("saddr"), Iface: value("iifname"), Port: value("dport"), Comment: strings.Trim(comment, `"`), Raw: line,
		Family: map[string]string{"ip": "4", "ip6": "6"}[before("saddr")]}
	if p := before("dport"); p == "tcp" || p == "udp" {
		r.Proto = p
	}
	if state := value("state"); r.Comment == "" && state != "" && r.Port == "" {
		r.Comment = "state " + state
	}
	return r
}

// --- open ports ---

func listening() []Listener {
	text, _ := ask("ss", "-Hlntup")
	l := parseSS(text)
	// Without docker-proxy nothing listens on a published port: Docker's API knows them.
	var running []dockerContainer
	if exists(dockerSocket) && dockerGet("/containers/json", &running) {
		l = addPublished(l, running)
	}
	return l
}

// parseSS reads `tcp LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=1,fd=3))`, one entry
// per port.
func parseSS(text string) []Listener {
	var out []Listener
	for l := range strings.Lines(text) {
		t := strings.Fields(l)
		if len(t) < 5 {
			continue
		}
		i := strings.LastIndex(t[4], ":")
		if i < 0 {
			continue
		}
		port, err := strconv.ParseUint(t[4][i+1:], 10, 16)
		if err != nil {
			continue
		}
		_, process, _ := strings.Cut(l, `(("`)
		process, _, _ = strings.Cut(process, `"`)
		out = addListener(out, Listener{Proto: t[0], Port: uint16(port), Addr: t[4][:i], Process: process})
	}
	return out
}

func addListener(l []Listener, n Listener) []Listener {
	n.Addr, _, _ = strings.Cut(strings.Trim(n.Addr, "[]"), "%")
	n.Addr = strings.TrimSuffix(n.Addr, "]")
	if strings.HasPrefix(n.Addr, "127.") || n.Addr == "::1" || strings.HasPrefix(n.Addr, "::ffff:127.") {
		return l // not reachable from the network
	}
	if n.Addr == "0.0.0.0" || n.Addr == "::" || n.Addr == "" {
		n.Addr = "*"
	}
	at, found := slices.BinarySearchFunc(l, n, func(a, b Listener) int { return cmp.Or(cmp.Compare(a.Port, b.Port), cmp.Compare(a.Proto, b.Proto)) })
	if !found {
		return slices.Insert(l, at, n)
	}
	x := &l[at]
	if n.Docker && !x.Docker {
		x.Docker, x.Process = true, n.Process // docker-proxy: name the container
	}
	if n.Addr == "*" {
		x.Addr = "*"
	} else if x.Addr != "*" && !slices.Contains(strings.Split(x.Addr, ", "), n.Addr) {
		x.Addr += ", " + n.Addr
	}
	return l
}

func addPublished(l []Listener, running []dockerContainer) []Listener {
	for _, c := range running {
		for _, p := range c.Ports {
			if p.PublicPort > 0 { // else exposed, not published
				l = addListener(l, Listener{Proto: cmp.Or(p.Type, "tcp"), Port: p.PublicPort, Addr: p.IP, Process: c.name(), Docker: true})
			}
		}
	}
	return l
}
