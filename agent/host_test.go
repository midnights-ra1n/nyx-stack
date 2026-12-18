package main

import (
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// --- packages ---

func TestApt(t *testing.T) {
	out := "Listing...\nopenssl/stable-security 3.0.15-1 amd64 [upgradable from: 3.0.14-1]\ncurl/stable 8.5.0-2 arm64 [upgradable from: 8.5.0-1]\n"
	eq(t, parseApt(out), []PackageUpdate{{Name: "openssl", Version: "3.0.15-1", Security: true}, {Name: "curl", Version: "8.5.0-2"}})
	eq(t, aptInstalled(out)["curl"], "8.5.0-1")
	eq(t, aptProgress("dlstatus:1:50.0000:Retrieving file 1 of 2"), &Progress{12, "Retrieving file 1 of 2"})
	eq(t, aptProgress("pmstatus:libc6:amd64:0.0000:Preparing libc6:amd64"), &Progress{25, "Preparing libc6:amd64"})
	eq(t, aptProgress("pmstatus:dpkg-exec:100.0000:Running dpkg").Pct, uint8(100))
	eq(t, aptProgress("Get:1 http://deb.debian.org 1/2") == nil, true)
	errs := "Hit:1 http://deb.debian.org/debian bookworm InRelease\nErr:2 https://mirror.invalid/debian bookworm InRelease\n  Could not resolve 'mirror.invalid'\nReading package lists...\nW: Failed to fetch https://mirror.invalid/x\n"
	eq(t, aptErrors(errs), "Err:2 https://mirror.invalid/debian bookworm InRelease\n  Could not resolve 'mirror.invalid'\nW: Failed to fetch https://mirror.invalid/x")
	eq(t, aptFailed.MatchString(errs) && !aptFailed.MatchString("Hit:1 x\nW: y\n"), true)
}

func TestDnf(t *testing.T) {
	u := parseDnf("\nkernel.x86_64  6.8.9-300.fc40  updates\nopenssl-libs.x86_64 1:3.2.2-3 baseos-security\nObsoleting Packages\nold.x86_64 1 updates\n")
	eq(t, u, []PackageUpdate{{Name: "kernel", Version: "6.8.9-300.fc40"}, {Name: "openssl-libs", Version: "1:3.2.2-3", Security: true}})
	l := parseDnf("openssh.x86_64 8.7p1-38.el9_4.1 baseos\nopenssl-libs.x86_64 1:3.2.2-3.el9 baseos\n")
	addDnfCves(l, "CVE-2024-6409 Moderate/Sec. openssh-8.7p1-38.el9_4.1.x86_64\nCVE-2024-6387 Important/Sec. openssh-8.7p1-38.el9_4.1.x86_64\nCVE-2024-5535 Low/Sec. openssl-libs-1:3.2.2-3.el9.x86_64\nRHBA-2024:1 bugfix curl-8.5.0-1.x86_64\n")
	eq(t, []any{l[0].Cves, l[0].Severity, l[0].Security, l[1].Cves, l[1].Severity}, []any{[]string{"CVE-2024-6387", "CVE-2024-6409"}, "high", true, []string{"CVE-2024-5535"}, "low"})
	pct := func(l string) int {
		if p := dnfProgress(l); p != nil {
			return int(p.Pct)
		}
		return -1
	}
	eq(t, []int{pct("(1/2): curl-8.5.0.x86_64.rpm   1.2 MB/s | 300 kB  00:00"), pct("  Upgrading        : curl-8.5.0.x86_64    2/4"), pct("[4/4] Upgrading curl-8.5.0.x86_64"), pct("Total download size: 12 MB/s"), pct("9/4")}, []int{12, 62, 100, -1, -1})
}

func TestAChangelogGivesTheCvesSinceTheInstalledVersion(t *testing.T) {
	log := "openssl (3.0.15-1~deb12u1) bookworm-security; urgency=high\n\n  * Fix CVE-2024-5535 and CVE-2024-6119.\n  * Also CVE-2024-5535 again.\n\n -- Maint <m@d.org>  Mon, 1 Sep 2024\n\nopenssl (3.0.14-1~deb12u2) bookworm; urgency=medium\n\n  * CVE-2024-4741.\n\nopenssl (3.0.14-1~deb12u1) bookworm; urgency=medium\n\n  * CVE-2023-0001.\n"
	since := func(text, v string) string { c, s := changelogSince(text, v); return strings.Join(c, " ") + " " + s }
	eq(t, since(log, "3.0.14-1~deb12u1"), "CVE-2024-4741 CVE-2024-5535 CVE-2024-6119 high")
	eq(t, since(log, "3.0.14-1~deb12u2+b1"), "CVE-2024-5535 CVE-2024-6119 high", "a binary rebuild reads as its source")
	eq(t, since(log, "1.0"), "CVE-2024-5535 CVE-2024-6119 high", "without the installed version, only the newest entry")
	eq(t, since("", "1.0"), " ")
}

func TestOnlyANewerInstalledKernelAsksForARestart(t *testing.T) {
	for _, c := range []struct {
		running, installed string
		want               bool
	}{
		{"6.8.12-4-pve", "6.8.12-4-pve 6.8.12-10-pve", true}, {"5.14.0-427.13.1.el9_4.x86_64", "5.14.0-427.13.1.el9_4.x86_64 5.14.0-503.11.1.el9_5.x86_64", true},
		{"6.1.0-25-amd64", "6.1.0-21-amd64 6.1.0-25-amd64", false}, {"6.8.12-4-pve", "", false}, {"6.8.12-4-pve", "5.15.0-91-generic 6.9.0-1-generic", false},
	} {
		eq(t, newerKernel(c.running, strings.Fields(c.installed)), c.want, c)
	}
}

func TestSourceFilesAreWrittenAndDeleted(t *testing.T) {
	p := filepath.Join(t.TempDir(), "d", "a.list")
	eq(t, putRepo(RepoFile{p, "deb http://x y main\n"}), nil)
	b, _ := os.ReadFile(p)
	eq(t, string(b), "deb http://x y main\n")
	eq(t, []error{putRepo(RepoFile{p, ""}), putRepo(RepoFile{p, ""})}, []error{nil, nil})
	eq(t, exists(p), false)
}

// --- smart ---

func smart(t *testing.T, text string) SmartDisk {
	t.Helper()
	var s smartData
	if !decode(text, &s) {
		t.Fatal("not read:", text)
	}
	return parseSmart("/dev/x", s)
}

func TestSmart(t *testing.T) {
	d := smart(t, `{"model_name":"Samsung 980","smart_status":{"passed":true},"temperature":{"current":38},"power_on_time":{"hours":1200},"serial_number":"S1","user_capacity":{"bytes":1000},"power_cycle_count":7,"nvme_smart_health_information_log":{"percentage_used":15,"critical_warning":0,"data_units_written":2}}`)
	eq(t, js(d), `{"device":"/dev/x","model":"Samsung 980","health":"ok","life_left_pct":85,"temp_c":38,"power_on_hours":1200,"reason":"","kind":"NVMe","serial":"S1","capacity":1000,"bad_sectors":0,"power_cycles":7,"written_bytes":1024000}`)
	hdd := smart(t, `{"smart_status":{"passed":true},"rotation_rate":7200,"logical_block_size":4096,"ata_smart_attributes":{"table":[{"id":241,"value":100,"raw":{"value":10}}]}}`)
	eq(t, []any{hdd.Kind, *hdd.WrittenBytes}, []any{"HDD", uint64(40960)})
	eq(t, []string{smart(t, `{"rotation_rate":0}`).Kind, smart(t, `{}`).Kind, smart(t, `{}`).Model}, []string{"SSD", "", "unknown"})
	worn := smart(t, `{"nvme_smart_health_information_log":{"percentage_used":130}}`)
	eq(t, []any{*worn.LifeLeftPct, worn.Health}, []any{uint8(0), Crit})
	bad := smart(t, `{"smart_status":{"passed":true},"ata_smart_attributes":{"table":[{"id":5,"value":100,"raw":{"value":8}},{"id":197,"value":100,"raw":{"value":0}}]}}`)
	eq(t, []any{bad.Health, bad.Reason}, []any{Warn, "8 bad sectors"})
	eq(t, smart(t, `{"smart_status":{"passed":false}}`).Health, Crit)
	at := func(v string) Health {
		return smart(t, `{"ata_smart_attributes":{"table":[{"id":231,"value":`+v+`,"raw":{"value":0}}]}}`).Health
	}
	eq(t, []Health{at("90"), at("20"), at("10")}, []Health{Ok, Warn, Crit})
	eq(t, smart(t, `{"model_name":"m","temperature":{"current":"hot"},"power_cycle_count":3}`).Model, "m", "one odd field does not lose the drive")
}

// --- pools, UPSes, graphics cards ---

func TestZfs(t *testing.T) {
	text := "  pool: rpool\n state: ONLINE\nstatus: Some supported and requested features are not enabled on the pool.\n  scan: scrub repaired 0B in 00:12:01 with 0 errors on Sun Nov  8 00:36:02 2026\nconfig:\n\n\tNAME        STATE     READ WRITE CKSUM\n\trpool       ONLINE       0     0     0\n\nerrors: No known data errors\n\n" +
		"  pool: tank\n state: DEGRADED\nstatus: One or more devices could not be used.\n  scan: resilver in progress since Sun Nov  8 00:36:02 2026\nerrors: No known data errors\n\n  pool: old\n state: ONLINE\nstatus: One or more devices has experienced an unrecoverable error.  An\n\tattempt was made\nerrors: No known data errors\n" +
		"\n  pool: lost\n state: ONLINE\nerrors: 3 data errors, use '-v' for a list\n"
	p := zpools(text)
	var got []string
	for _, x := range p {
		h, _ := x.Health.MarshalText()
		got = append(got, x.Name+" "+x.State+" "+string(h))
	}
	eq(t, got, []string{"rpool ONLINE ok", "tank DEGRADED crit", "old ONLINE warn", "lost ONLINE crit"})
	eq(t, p[0].Reason == "" && strings.HasPrefix(p[1].Activity, "resilver in progress"), true)
	eq(t, len(zpools("no pools available\n")), 0)

	p = zpools("  pool: tank\n state: ONLINE\nconfig:\n\n\tNAME        STATE     READ WRITE CKSUM\n\ttank        ONLINE       0     0     0\n\t    sda     ONLINE       0     0  1.2K\n\t    sdb     ONLINE       3     0     0\n\nerrors: No known data errors\n")
	zpoolSizes(p, "tank\t4000\t1000\t12%\nother\t1\t1\t-\n")
	eq(t, js(p[0]), `{"name":"tank","kind":"zfs","state":"ONLINE","health":"ok","reason":"","activity":"","size":4000,"allocated":1000,"frag_pct":12,"errors":1200}`)
	d := datasets("tank\tfilesystem\t100\t900\t10\t1.50x\t0\t/mnt/tank\ntank/vm\tvolume\t50\t900\t50\t1.00x\t0\t-\n")
	eq(t, d, []Dataset{{"tank", "filesystem", 100, 900, 10, 1.5, 0, "/mnt/tank"}, {"tank/vm", "volume", 50, 900, 50, 1, 0, ""}})
}

func TestSoftwareRaid(t *testing.T) {
	text := "Personalities : [raid1] [raid5]\nmd0 : active raid1 sdb1[1] sda1[0]\n      976630464 blocks super 1.2 [2/2] [UU]\n      bitmap: 0/8 pages [0KB], 65536KB chunk\n\n" +
		"md1 : active raid5 sdc1[0] sdd1[1]\n      1953260928 blocks level 5, 64k chunk [3/2] [UU_]\n\nmd2 : active raid1 sde1[2] sdf1[0]\n      976630464 blocks [2/1] [U_]\n      [=>...................]  recovery = 12.6% (37043392/292945152) finish=127.5min speed=33440K/sec\n\n" +
		"md3 : inactive sdg1[0](S)\n      976630464 blocks super 1.2\n\nmd4 : active raid0 sdh1[0] sdi1[1]\n      100 blocks 512k chunks\n\nunused devices: <none>\n"
	var got []string
	for _, p := range mdstat(text) {
		h, _ := p.Health.MarshalText()
		got = append(got, p.Name+"|"+p.State+"|"+string(h)+"|"+p.Activity)
	}
	eq(t, got, []string{"md0|raid1 [2/2]|ok|", "md1|raid5 [3/2]|crit|", "md2|raid1 [2/1]|warn|recovery = 12.6%", "md3|inactive|crit|", "md4|raid0|ok|"})
}

func TestBtrfsAndCards(t *testing.T) {
	eq(t, btrfsErrors("write_errs 0\nread_errs 2\nflush_errs 0\ncorruption_errs 1\n"), uint64(3))
	m := "/dev/sda1 / ext4 rw 0 0\n/dev/sdb /srv/my\\040data btrfs rw 0 0\n"
	eq(t, btrfsMount(m, func(d string) bool { return d == "/dev/sdb" }), "/srv/my data")
	eq(t, btrfsMount(m, func(d string) bool { return d == "/dev/sda1" }), "")
	eq(t, []Health{btrfsPool("/", 2, false, 0).Health, btrfsPool("/", 2, false, 3).Health, btrfsPool("/", 2, true, 3).Health}, []Health{Ok, Warn, Crit})
	g, _ := nvidia("NVIDIA GeForce RTX 3060, 12, 1024, 12288, 45, 30.15\n")
	eq(t, js(g), `{"name":"NVIDIA GeForce RTX 3060","load_pct":12,"mem_used":1073741824,"mem_total":12884901888,"temp_c":45,"power_w":30.15}`)
	g, _ = nvidia("Quadro, [N/A], 10, 20, 40, [N/A]")
	eq(t, g.PowerW == nil && g.LoadPct == nil, true)
	_, ok := nvidia("NVIDIA-SMI has failed")
	eq(t, ok, false)
	eq(t, float("nan", 1) == nil && float("inf", 1) == nil, true, "JSON has neither")
}

func serveOnce(t *testing.T, f func(net.Conn)) string {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	go func() {
		if c, err := l.Accept(); err == nil {
			defer c.Close()
			f(c)
		}
	}()
	return l.Addr().String()
}

func TestUpsDaemons(t *testing.T) {
	addr := serveOnce(t, func(c net.Conn) {
		buf := make([]byte, 200)
		for {
			n, err := c.Read(buf)
			if err != nil {
				return
			}
			switch string(buf[:n]) {
			case "LIST UPS\n":
				io.WriteString(c, "BEGIN LIST UPS\nUPS eaton \"Eaton in the rack\"\nUPS lost \"\"\nEND LIST UPS\n")
			case "LIST VAR eaton\n":
				io.WriteString(c, "BEGIN LIST VAR eaton\nVAR eaton battery.charge \"97\"\nVAR eaton battery.charge.low \"20\"\nVAR eaton battery.runtime \"1860\"\nVAR eaton ups.model \"Ellipse PRO 850\"\nVAR eaton ups.status \"OB DISCHRG\"\nEND LIST VAR eaton\n")
			default:
				io.WriteString(c, "ERR DATA-STALE\n")
			}
		}
	})
	l, err := nut(addr)
	eq(t, l, []Ups{{Name: "eaton", Model: "Ellipse PRO 850", Status: "OB DISCHRG", ChargePct: ptr(float32(97)), RuntimeS: ptr(uint64(1860))}, {Name: "lost"}}, err)
	addr = serveOnce(t, func(c net.Conn) {
		io.WriteString(c, "BEGIN LIST UPS\nUPS ups \"\"\nEND LIST UPS\nERR ACCESS-DENIED\n")
		io.Copy(io.Discard, c)
	})
	if _, err := nut(addr); err == nil {
		t.Error("refused is not unplugged")
	}
	addr = serveOnce(t, func(c net.Conn) {
		io.ReadFull(c, make([]byte, 8))
		for _, l := range []string{"UPSNAME  : rack\n", "MODEL    : Smart-UPS 1500 \n", "STATUS   : ONBATT LOWBATT \n", "LOADPCT  : 12.5 Percent\n", "BCHARGE  : 9.0 Percent\n", "TIMELEFT : 2.5 Minutes\n", ""} {
			c.Write(append([]byte{0, byte(len(l))}, l...))
		}
	})
	u, err := apcupsd(addr)
	eq(t, u, Ups{"rack", "Smart-UPS 1500", "OB LB", ptr(float32(9)), ptr(uint64(150)), ptr(float32(12.5))}, err)
	eq(t, apcUps("STATUS   : COMMLOST ONLINE\n").Status, "", "what it says is old")
}

func TestTruenas(t *testing.T) {
	var alerts []nasAlert
	decode(`[{"level":"WARNING","klass":"ZpoolCapacityWarning","formatted":"Space usage for pool \"tank\" is 85%.\n","dismissed":false},{"level":"INFO","klass":"Old","formatted":"gone","dismissed":true}]`, &alerts)
	eq(t, nasAlerts(alerts), []NasAlert{{"WARNING", "ZpoolCapacityWarning", `Space usage for pool "tank" is 85%.`}})
	tasks := func(kind, text string) NasTask {
		var l []nasTask
		decode(text, &l)
		return nasTasks(kind, l)[0]
	}
	eq(t, tasks("replication", `[{"name":"tank to backup","enabled":true,"state":{"state":"ERROR","datetime":{"$date":1765000000000},"error":"no route"}}]`), NasTask{"replication", "tank to backup", true, "ERROR", 1765000000, "no route"})
	eq(t, tasks("snapshot", `[{"dataset":"tank/data","naming_schema":"auto-%Y","enabled":false,"state":{"state":"PENDING"}}]`), NasTask{"snapshot", "tank/data (auto-%Y)", false, "PENDING", 0, ""})
	eq(t, tasks("cloudsync", `[{"description":"B2","job":null}]`), NasTask{"cloudsync", "B2", true, "", 0, ""})
}

// --- proxmox ---

func TestGuests(t *testing.T) {
	var all []pveGuest
	decode(`[{"vmid":101,"name":"web","type":"lxc","status":"running","node":"pve1","uptime":90,"cpu":0.25,"mem":512,"maxmem":1024,"disk":10,"maxdisk":100,"netin":1000,"netout":2000},
		{"vmid":100,"name":"db","type":"qemu","status":"stopped","node":"pve1"},{"vmid":200,"name":"other","type":"lxc","status":"running","node":"pve2"}]`, &all)
	conf := "ostype: debian\nnet0: name=eth0,bridge=vmbr0,ip=192.168.1.20/24,gw=192.168.1.1,type=veth\n[snap]\nostype: alpine\n"
	want := []Guest{{Vmid: 100, Name: "db", Kind: "qemu", Status: "stopped", Node: "pve1"},
		{Vmid: 101, Name: "web", Kind: "lxc", Status: "running", Node: "pve1", OS: "debian", IP: "192.168.1.20", UptimeS: 90, CPUPct: 25, MemUsed: 512, MemTotal: 1024, DiskUsed: 10, DiskTotal: 100, netIn: 1000, netOut: 2000}}
	read := func(uint32) string { return conf }
	eq(t, localGuests(all, "pve1", read), want)

	vmlist := `{"version":12,"ids":{"101":{"node":"pve1","type":"lxc","version":3},"100":{"node":"pve1","type":"qemu","version":4},"200":{"node":"pve2","type":"lxc","version":5},"102":{"node":"pve1","type":"lxc","version":6}}}`
	for _, schema := range []string{"pve2.3-vm", "pve-vm-9.0"} {
		rrd := "pve2-node/pve1:5:0.1:8:1\n" + schema + "/101:90:web:running:0:1793000000:2:0.25:1024:512:100:10:1000:2000:0:0\n" + schema + "/100:0:db:stopped:0:1793000000:4:U:0:U:0:0:U:U:U:U\n"
		got := localGuests(pveStatus(vmlist, rrd), "pve1", read)
		eq(t, got[:2], want, "the files say what pvesh does", schema)
		eq(t, got[2].Status, "unknown", "no figures yet")
	}
	eq(t, pveStatus("", "") == nil && pveStatus(vmlist, "pve2.3-vm/101:90:web\n") == nil, true, "then pvesh is asked")

	eq(t, staticIP("net0: name=eth0,ip=dhcp,ip6=auto\n"), "")
	now := []Guest{{Vmid: 101, netIn: 4000, netOut: 2000}}
	guestRates(now, []Guest{{Vmid: 101, netIn: 1000, netOut: 3000}}, 30)
	eq(t, []uint64{now[0].RxBps, now[0].TxBps}, []uint64{100, 0}, "a restart must not show as a burst")
	for conf, oci := range map[string]bool{"hostname: ct\n": false, "entrypoint: /sbin/init\n": false, "entrypoint: /lib/systemd/systemd\n": false, "hostname: ct\n[before]\nentrypoint: nginx\n": false, "entrypoint: nginx -g daemon\\ off;\n": true} {
		eq(t, noInit(conf), oci, conf)
	}
}

const (
	ociOld = "#My app\narch: amd64\nentrypoint: /docker-entrypoint.sh nginx\nenv: TOKEN=secret\nhostname: web\nmemory: 512\nmp0: local-lvm:vm-101-disk-1,mp=/data,size=4G\nnet0: name=eth0,bridge=vmbr0,hwaddr=BC:24:11:00:00:01,ip=dhcp\nostype: debian\nrootfs: local-lvm:vm-101-disk-0,size=2G\nunprivileged: 1\nunused0: local-lvm:vm-101-disk-5\n"
	ociNew = "arch: amd64\nentrypoint: /docker-entrypoint.sh nginx -g 'daemon off;'\nenv: PATH=/usr/bin\nhostname: CT101\nostype: alpine\nrootfs: local-lvm:vm-101-disk-2,size=2G\nlxc.init.cwd: /app\n"
)

func TestOci(t *testing.T) {
	m := mergeConf(ociOld, ociNew, "local-lvm:vm-101-disk-0")
	eq(t, m, "#My app\n#nyx-previous-rootfs: local-lvm:vm-101-disk-0\nenv: TOKEN=secret\nhostname: web\nmemory: 512\nmp0: local-lvm:vm-101-disk-1,mp=/data,size=4G\nnet0: name=eth0,bridge=vmbr0,hwaddr=BC:24:11:00:00:01,ip=dhcp\nunprivileged: 1\nunused0: local-lvm:vm-101-disk-5\n"+
		"arch: amd64\nentrypoint: /docker-entrypoint.sh nginx -g 'daemon off;'\nostype: alpine\nrootfs: local-lvm:vm-101-disk-2,size=2G\nlxc.init.cwd: /app\nunused1: local-lvm:vm-101-disk-0\n")
	eq(t, []string{previousDisk(m), unusedKey(m, "local-lvm:vm-101-disk-0")}, []string{"local-lvm:vm-101-disk-0", "unused1"})
	eq(t, strings.Count(mergeConf(m, ociNew, "local-lvm:vm-101-disk-2"), ociMark), 1, "a second update replaces the mark")
	for conf, want := range map[string]uint64{ociOld: 2, "rootfs: zfs:subvol-1-disk-0,size=512M\n": 1, "rootfs: zfs:subvol-1-disk-0,size=1.5T\n": 1536} {
		_, gib := rootfs(conf)
		eq(t, gib, want, conf)
	}
	eq(t, ociCheck(ociOld), nil)
	for _, bad := range []string{ociOld + "[before]\nrootfs: x\n", ociOld + "lock: backup\n", ociOld + "lxc.idmap: u 0 100000 65536\n", "rootfs: local:1\n"} {
		if ociCheck(bad) == nil {
			t.Error("accepted", bad)
		}
	}
	l := []template{{"local:vztmpl/old.tar", 100}, {"local:vztmpl/nginx_latest.tar", 500}}
	eq(t, []string{newest(l, 400), newest(l, 600)}, []string{"local:vztmpl/nginx_latest.tar", ""})
}

func TestUninstall(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "nyx")
	os.Mkdir(dir, 0o755)
	config, server := filepath.Join(dir, "agent.conf"), filepath.Join(dir, "server.env")
	os.WriteFile(config, nil, 0o600)
	os.WriteFile(server, nil, 0o600)
	eq(t, removeConfig(config), nil)
	eq(t, !exists(config) && exists(server), true, "a server's settings must survive")
	os.Remove(server)
	eq(t, removeConfig(config), nil, "twice is not an error")
	eq(t, exists(dir), false)
	eq(t, runningCts("VMID       Status     Lock         Name\n101        running                 web\n102        stopped                 db\n103        running    backup       mail\n"), []string{"101", "103"})
}

// --- firewall ---

// The ruleset of a common playbook, with Docker and fail2ban running.
const playbook = "-P INPUT DROP\n-P FORWARD DROP\n-P OUTPUT ACCEPT\n-N DOCKER\n-N DOCKER-USER\n-N FW-INPUT\n-N f2b-sshd\n" +
	"-A INPUT -p tcp -m multiport --dports 22 -j f2b-sshd\n-A INPUT -j FW-INPUT\n-A FORWARD -j DOCKER-USER\n-A DOCKER-USER -j RETURN\n" +
	"-A FW-INPUT -i lo -j ACCEPT\n-A FW-INPUT -m state --state RELATED,ESTABLISHED -j ACCEPT\n-A FW-INPUT -s 192.168.1.20/32 -j ACCEPT\n" +
	"-A FW-INPUT -i wg0 -j ACCEPT\n-A FW-INPUT -p tcp -m tcp --dport 22 -m state --state NEW -j ACCEPT\n-A FW-INPUT -p udp -m udp --dport 51820 -j ACCEPT\n" +
	"-A f2b-sshd -s 1.2.3.4/32 -j REJECT --reject-with icmp-port-unreachable\n-A f2b-sshd -j RETURN\n"

func rows(rules []FwRule) (out []string) {
	for _, r := range rules {
		out = append(out, strings.Join([]string{r.Action, r.Proto, r.Port, r.Source, r.Iface, r.Family, r.Chain, r.Comment}, "|"))
	}
	return out
}

func TestIptablesFollowsTheAdminsChainsAndLeavesOthersAlone(t *testing.T) {
	fw := iptablesRead([]chains{parseChains("4", playbook)})
	eq(t, []any{fw.Active, fw.DefaultIn}, []any{true, "drop"})
	eq(t, rows(fw.Rules), []string{"f2b-sshd|tcp|22|||4|INPUT|", "allow||||lo|4|FW-INPUT|", "allow|||||4|FW-INPUT|state related,established", "allow|||192.168.1.20||4|FW-INPUT|", "allow||||wg0|4|FW-INPUT|", "allow|tcp|22|||4|FW-INPUT|", "allow|udp|51820|||4|FW-INPUT|"})
	eq(t, iptablesRead([]chains{parseChains("4", "-P INPUT ACCEPT\n")}).Active, false)
	with := iptablesRead([]chains{parseChains("4", playbook+"-N NYX-INPUT\n-A INPUT ! -i lo -j NYX-INPUT\n-A NYX-INPUT -p tcp -m tcp --dport 8443 -j ACCEPT\n")})
	eq(t, rows(with.Rules)[7], "allow|tcp|8443|||4|NYX-INPUT|")
	line := `-A NYX-INPUT -s 192.168.1.0/24 -p tcp -m tcp --dport 22 -m comment --comment "ssh from lan" -j ACCEPT`
	r := iptablesRule(splitArgs(line), "4", line)
	eq(t, []string{r.Comment, r.Chain, strings.Join(splitArgs(r.Raw)[12:], "|")}, []string{"ssh from lan", "NYX-INPUT", "--comment|ssh from lan|-j|ACCEPT"})
}

func TestDockerRulesMatchThePublishedPort(t *testing.T) {
	r := FwRule{Action: "deny", Proto: "tcp", Port: "8080"}
	eq(t, strings.Join(iptablesSpecs(r, true)[0], " "), "-p tcp -m conntrack --ctstate DNAT --ctdir ORIGINAL --ctorigdstport 8080 -m comment --comment nyx -j DROP")
	lan := FwRule{Action: "allow", Proto: "tcp", Port: "8080", Source: "192.168.1.0/24"}
	eq(t, strings.Join(iptablesSpecs(lan, true)[0], " "), "-p tcp -s 192.168.1.0/24 -m conntrack --ctstate DNAT --ctdir ORIGINAL --ctorigdstport 8080 -m comment --comment nyx -j RETURN")
	eq(t, len(iptablesSpecs(FwRule{Action: "deny", Port: "8080"}, false)), 2, "no protocol: tcp and udp")
	line := "-A DOCKER-USER -s 192.168.1.0/24 -p tcp -m conntrack --ctstate DNAT --ctorigdstport 8080 --ctdir ORIGINAL -m comment --comment nyx -j RETURN"
	eq(t, rows([]FwRule{iptablesRule(splitArgs(line), "4", line)}), []string{"allow|tcp|8080|192.168.1.0/24||4|DOCKER-USER|nyx"})
	eq(t, []int{position(r, []string{dockerReturn}), position(r, []string{line, dockerReturn}), position(r, nil), position(lan, []string{line, dockerReturn})}, []int{1, 2, 0, 1})
}

func TestSavesWithoutTheChainsOtherToolsRebuild(t *testing.T) {
	save := "# Generated by iptables-save\n*nat\n:PREROUTING ACCEPT [10:600]\n:DOCKER - [0:0]\n-A PREROUTING -m addrtype --dst-type LOCAL -j DOCKER\n" +
		"-A POSTROUTING -s 172.17.0.0/16 ! -o docker0 -j MASQUERADE\n-A DOCKER ! -i docker0 -p tcp -m tcp --dport 8080 -j DNAT --to-destination 172.17.0.2:80\nCOMMIT\n" +
		"*filter\n:INPUT DROP [5:300]\n:DOCKER-USER - [0:0]\n:FW-INPUT - [0:0]\n:NYX-INPUT - [0:0]\n:f2b-sshd - [0:0]\n-A INPUT ! -i lo -j NYX-INPUT\n" +
		"-A INPUT -p tcp -m multiport --dports 22 -j f2b-sshd\n-A INPUT -j FW-INPUT\n-A FORWARD -j DOCKER-USER\n-A FORWARD -o br-0123456789ab -j DOCKER\n" +
		"-A DOCKER-USER -p tcp -m conntrack --ctstate DNAT --ctorigdstport 8080 --ctdir ORIGINAL -j DROP\n-A FW-INPUT -i lo -j ACCEPT\n-A f2b-sshd -s 1.2.3.4/32 -j REJECT\nCOMMIT\n"
	eq(t, normalize(keepOwn(save)), []string{"*nat", ":PREROUTING ACCEPT", "COMMIT", "*filter", ":INPUT DROP", ":DOCKER-USER -", ":FW-INPUT -", ":NYX-INPUT -", "-A INPUT ! -i lo -j NYX-INPUT", "-A INPUT -j FW-INPUT",
		"-A FORWARD -j DOCKER-USER", "-A DOCKER-USER -p tcp -m conntrack --ctstate DNAT --ctorigdstport 8080 --ctdir ORIGINAL -j DROP", "-A FW-INPUT -i lo -j ACCEPT", "COMMIT"})
	eq(t, normalize(":INPUT DROP [5:300]\n# x\n-A INPUT -j ACCEPT"), normalize(":INPUT DROP [0:0]\n-A INPUT -j ACCEPT\n"))
	g := groupSnapshot("4 -A NYX-INPUT -p tcp --dport 22 -j ACCEPT\n6 -A DOCKER-USER -j DROP\n4 -A NYX-INPUT -s 1.2.3.4 -j DROP\n4 -A INPUT -j DROP\nx bad\n")
	eq(t, []any{len(g), len(g[[2]string{"4", nyxChain}]), g[[2]string{"6", dockerChain}]}, []any{2, 2, []string{"-A DOCKER-USER -j DROP"}})
}

func TestUfw(t *testing.T) {
	text := "Status: active\n\n     To                         Action      From\n     --                         ------      ----\n[ 1] 22/tcp                     ALLOW IN    192.168.1.0/24             # ssh\n[ 2] 80,443/tcp                 ALLOW IN    Anywhere\n[ 3] Anywhere on wg0            ALLOW IN    Anywhere\n[ 4] 53                         ALLOW OUT   Anywhere\n[ 5] 80,443/tcp (v6)            ALLOW IN    Anywhere (v6)\n"
	r := ufwRules(text)
	eq(t, rows(r), []string{"allow|tcp|22|192.168.1.0/24||4||ssh", "allow|tcp|80,443|||||", "allow||||wg0|4||"})
	eq(t, ufwNumbered(text)[1], numbered{2, r[1].Raw}, "the raw rule finds its number again")
	eq(t, strings.Join(ufwArgs(FwRule{Action: "deny", Proto: "tcp", Port: "8000:8100", Source: "10.0.0.0/8"}), " "), "deny proto tcp from 10.0.0.0/8 to any port 8000:8100 comment nyx")
}

func TestFirewalld(t *testing.T) {
	r := richRule(`rule family="ipv4" source address="10.0.0.0/8" port port="8000-8100" protocol="tcp" drop`)
	eq(t, rows([]FwRule{r}), []string{"deny|tcp|8000:8100|10.0.0.0/8||4||"})
	ops := func(op string, r FwRule) []string { o, _ := firewalldOps(FirewallChange{op, r}); return o }
	eq(t, ops("add", FwRule{Action: "allow", Proto: "tcp", Port: "8080"}), []string{"--add-port=8080/tcp"})
	eq(t, ops("add", FwRule{Action: "reject", Port: "53", Source: "fd00::/8"}), []string{`--add-rich-rule=rule family="ipv6" source address="fd00::/8" port port="53" protocol="tcp" reject`, `--add-rich-rule=rule family="ipv6" source address="fd00::/8" port port="53" protocol="udp" reject`})
	eq(t, ops("delete", FwRule{Raw: r.Raw}), []string{"--remove-rich-rule=" + r.Raw[5:]})
	eq(t, []string{invert("--add-port=22/tcp"), invert("--remove-rich-rule=rule drop")}, []string{"--remove-port=22/tcp", "--add-rich-rule=rule drop"})
}

func TestNftablesInputChainsOnly(t *testing.T) {
	fw := nftRead("table inet filter { # handle 1\n\tchain input { # handle 1\n\t\ttype filter hook input priority filter; policy drop;\n\t\tct state established,related accept # handle 4\n\t\tip saddr 192.168.1.0/24 tcp dport { 80, 443 } accept comment \"web\" # handle 5\n\t\tiifname \"wg0\" accept # handle 6\n\t}\n\tchain output { # handle 2\n\t\ttype filter hook output priority filter; policy accept;\n\t\ttcp dport 25 drop # handle 7\n\t}\n}\n")
	eq(t, fw.DefaultIn, "drop")
	eq(t, rows(fw.Rules), []string{"allow||||||" + "|state established,related", "allow|tcp|80,443|192.168.1.0/24||4||web", "allow||||wg0|||"})
}

func TestOpenPortsOnceWithTheirContainer(t *testing.T) {
	ss := "tcp LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:((\"sshd\",pid=1,fd=3))\ntcp LISTEN 0 4096 [::]:22 [::]:* users:((\"sshd\",pid=1,fd=4))\ntcp LISTEN 0 511 127.0.0.1:3000 0.0.0.0:* users:((\"node\",pid=2,fd=5))\nudp UNCONN 0 0 127.0.0.53%lo:53 0.0.0.0:* users:((\"systemd-resolve\",pid=3,fd=6))\ntcp LISTEN 0 128 192.168.1.10:8080 0.0.0.0:* users:((\"caddy\",pid=4,fd=7))\ntcp LISTEN 0 128 [fd00::10]:8080 [::]:* users:((\"caddy\",pid=4,fd=8))\ntcp LISTEN 0 4096 0.0.0.0:9000 0.0.0.0:* users:((\"docker-proxy\",pid=5,fd=4))\n"
	var running []dockerContainer
	decode(`[{"Names":["/portainer"],"Ports":[{"IP":"0.0.0.0","PrivatePort":9000,"PublicPort":9000,"Type":"tcp"},{"PrivatePort":8000,"Type":"tcp"}]},{"Names":["/grafana"],"Ports":[{"IP":"0.0.0.0","PrivatePort":3000,"PublicPort":3001,"Type":"tcp"},{"IP":"::","PrivatePort":3000,"PublicPort":3001,"Type":"tcp"},{"IP":"127.0.0.1","PrivatePort":9090,"PublicPort":9090,"Type":"tcp"}]}]`, &running)
	eq(t, addPublished(parseSS(ss), running), []Listener{{"tcp", 22, "*", "sshd", false}, {"tcp", 3001, "*", "grafana", true}, {"tcp", 8080, "192.168.1.10, fd00::10", "caddy", false}, {"tcp", 9000, "*", "portainer", true}})
}

func TestAChangeThatCutsTheMonitorOffIsUndone(t *testing.T) {
	undone := 0
	try := func(reachable bool, fails, stuck error) error {
		_, err := guarded(func() bool { return reachable }, func() (string, error) { return "done", fails }, func() error { undone++; return stuck })
		return err
	}
	eq(t, try(true, nil, nil), nil)
	eq(t, undone, 0)
	for _, err := range []error{try(false, nil, nil), try(true, errors.New("no"), nil), try(false, nil, errors.New("stuck"))} {
		if err == nil {
			t.Error("a failure was told as a success")
		}
	}
	eq(t, undone, 3)
}
