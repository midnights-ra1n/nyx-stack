package main

import (
	"crypto/sha256"
	"crypto/subtle"
	"fmt"
	"math"
	"net"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

// Optional Prometheus endpoint, for scraping an agent straight from Prometheus, VictoriaMetrics
// or Grafana Alloy without going through the monitor. Off unless `NYX_METRICS_LISTEN` is set.
// Serves the figures of the last report from memory: a scrape reads nothing from disk and starts
// no measurement. Metric names match the monitor's `/metrics`, so the Nyx dashboard works on both.

func serveMetrics(cfg Config, latest *atomic.Pointer[string]) error {
	l, err := net.Listen("tcp", cfg.metricsListen.String())
	if err != nil {
		return wrap(err, "cannot serve metrics")
	}
	s := http.Server{Handler: metricsHandler(cfg.metricsToken, latest), ReadTimeout: 5 * time.Second, WriteTimeout: 10 * time.Second, IdleTimeout: 2 * time.Minute, MaxHeaderBytes: 8 << 10}
	go s.Serve(l)
	return nil
}

func metricsHandler(token string, latest *atomic.Pointer[string]) http.Handler {
	want := sha256.Sum256([]byte("Bearer " + token))
	mux := http.NewServeMux()
	mux.HandleFunc("GET /metrics", func(w http.ResponseWriter, r *http.Request) {
		// Digests compare in constant time, whatever the length of what was sent.
		given := sha256.Sum256([]byte(r.Header.Get("Authorization")))
		if token != "" && subtle.ConstantTimeCompare(given[:], want[:]) != 1 {
			http.Error(w, "missing or wrong bearer token", http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "text/plain; version=0.0.4")
		if s := latest.Load(); s != nil {
			w.Write([]byte(*s))
		}
	})
	return mux
}

type family struct {
	name, help string
	body       strings.Builder
}

type gauges struct {
	base   []string
	order  []*family
	byName map[string]*family
}

var labelEscape = strings.NewReplacer(`\`, `\\`, `"`, `\"`, "\n", `\n`)

// add writes one sample; labels are name, value, name, value.
func (g *gauges) add(name, help string, value float64, labels ...string) {
	if math.IsNaN(value) || math.IsInf(value, 0) {
		return
	}
	f := g.byName[name]
	if f == nil {
		f = &family{name: name, help: help}
		g.byName[name] = f
		g.order = append(g.order, f)
	}
	f.body.WriteString(name + "{")
	for i, l := 0, slices.Concat(g.base, labels); i < len(l); i += 2 {
		if i > 0 {
			f.body.WriteByte(',')
		}
		fmt.Fprintf(&f.body, `%s="%s"`, l[i], labelEscape.Replace(l[i+1]))
	}
	f.body.WriteString("} " + strconv.FormatFloat(value, 'f', -1, 64) + "\n")
}

// opt is add for a figure the hardware may not give.
func opt[T uint8 | int32 | uint64 | float32](g *gauges, name, help string, value *T, labels ...string) {
	if value != nil {
		// Through text, as 3.1 in 32 bits reads 3.0999999046 in 64.
		v, _ := strconv.ParseFloat(fmt.Sprint(*value), 64)
		g.add(name, help, v, labels...)
	}
}

func f32(v float32) float64 {
	f, _ := strconv.ParseFloat(strconv.FormatFloat(float64(v), 'g', -1, 32), 64)
	return f
}

func flag(b bool) float64 {
	if b {
		return 1
	}
	return 0
}

// renderMetrics turns a report into Prometheus text. Every sample carries `host`, as on the
// monitor, so dashboards filter the same way.
func renderMetrics(r *Report) string {
	g := &gauges{base: []string{"host", r.Hostname}, byName: map[string]*family{}}
	g.add("nyx_host_info", "Always 1", 1, "kind", r.Kind, "ip", r.IP, "os", r.OS, "kernel", r.Kernel, "arch", r.Arch, "agent_version", r.AgentVersion)
	g.add("nyx_host_up", "1 while the agent runs", 1)
	g.add("nyx_host_uptime_seconds", "Uptime", float64(r.UptimeS))
	g.add("nyx_host_cpu_usage_percent", "CPU usage", f32(r.CPUPct))
	g.add("nyx_host_memory_used_bytes", "Memory used", float64(r.MemUsed))
	g.add("nyx_host_memory_total_bytes", "Memory size", float64(r.MemTotal))
	g.add("nyx_host_swap_used_bytes", "Swap used", float64(r.SwapUsed))
	g.add("nyx_host_swap_total_bytes", "Swap size", float64(r.SwapTotal))
	g.add("nyx_host_network_receive_bytes_per_second", "Traffic in", float64(r.NetRxBps))
	g.add("nyx_host_network_transmit_bytes_per_second", "Traffic out", float64(r.NetTxBps))
	g.add("nyx_host_reboot_required", "1 when a restart is needed", flag(r.RebootRequired))
	opt(g, "nyx_host_temperature_celsius", "Hottest sensor", r.TempC)
	for _, d := range r.Disks {
		l := []string{"mount", d.Mount, "fs", d.Fs, "device", d.Device}
		g.add("nyx_disk_used_bytes", "Filesystem space used", float64(d.Used), l...)
		g.add("nyx_disk_total_bytes", "Filesystem size", float64(d.Total), l...)
	}
	for _, d := range r.Smart {
		l := []string{"device", d.Device, "model", d.Model, "serial", d.Serial, "type", d.Kind}
		g.add("nyx_smart_health", "SMART verdict: 0 ok, 1 warning, 2 critical", float64(d.Health), l...)
		opt(g, "nyx_smart_life_left_percent", "Remaining endurance", d.LifeLeftPct, l...)
		opt(g, "nyx_smart_temperature_celsius", "Drive temperature", d.TempC, l...)
		opt(g, "nyx_smart_power_on_hours", "Hours powered on", d.PowerOnHours, l...)
		g.add("nyx_smart_bad_sectors", "Reallocated and pending sectors", float64(d.BadSectors), l...)
		opt(g, "nyx_smart_power_cycles", "Power cycles", d.PowerCycles, l...)
		opt(g, "nyx_smart_written_bytes", "Bytes written over the drive's life", d.WrittenBytes, l...)
		opt(g, "nyx_smart_capacity_bytes", "Drive capacity", d.Capacity, l...)
	}
	for _, p := range r.Pools {
		g.add("nyx_pool_health", "ZFS, RAID or Btrfs: 0 ok, 1 warning, 2 critical", float64(p.Health), "pool", p.Name, "type", p.Kind)
	}
	for _, u := range r.Ups {
		l := []string{"ups", u.Name, "model", u.Model}
		g.add("nyx_ups_on_battery", "1 while the mains is out", flag(slices.Contains(strings.Fields(u.Status), "OB")), l...)
		opt(g, "nyx_ups_battery_percent", "Battery charge", u.ChargePct, l...)
		opt(g, "nyx_ups_runtime_seconds", "Time left on battery", u.RuntimeS, l...)
		opt(g, "nyx_ups_load_percent", "Load", u.LoadPct, l...)
	}
	for i, c := range r.Gpus {
		l := []string{"gpu", strconv.Itoa(i), "model", c.Name}
		opt(g, "nyx_gpu_usage_percent", "GPU usage", c.LoadPct, l...)
		opt(g, "nyx_gpu_temperature_celsius", "GPU temperature", c.TempC, l...)
		opt(g, "nyx_gpu_power_watts", "GPU power draw", c.PowerW, l...)
		g.add("nyx_gpu_memory_used_bytes", "GPU memory used", float64(c.MemUsed), l...)
		g.add("nyx_gpu_memory_total_bytes", "GPU memory size", float64(c.MemTotal), l...)
	}
	for _, c := range r.Containers {
		l := []string{"container", c.Name, "image", c.Image, "state", c.State}
		g.add("nyx_container_running", "1 while the container runs", flag(c.State == "running"), l...)
		if c.State == "running" {
			g.add("nyx_container_cpu_usage_percent", "Share of one core", f32(c.CPUPct), l...)
			g.add("nyx_container_memory_used_bytes", "Memory used", float64(c.MemUsed), l...)
		}
	}
	g.extras(r)
	var b strings.Builder
	for _, f := range g.order {
		fmt.Fprintf(&b, "# HELP %s %s\n# TYPE %s gauge\n%s", f.name, f.help, f.name, f.body.String())
	}
	return b.String()
}

func share(part, whole uint64) float64 { return float64(part) * 100 / float64(whole) }

// extras are the families the monitor serves from `crates/nyx-proto/src/prom.rs`: load,
// interfaces, disk I/O, pool space, ZFS and TrueNAS.
func (g *gauges) extras(r *Report) {
	if r.CPUs > 0 {
		g.add("nyx_host_cpus", "CPUs the host may use.", float64(r.CPUs))
		g.add("nyx_host_load1", "Load average over 1 minute.", f32(r.Load[0]))
		g.add("nyx_host_load5", "Load average over 5 minutes.", f32(r.Load[1]))
		g.add("nyx_host_load15", "Load average over 15 minutes.", f32(r.Load[2]))
	}
	if r.MemTotal > 0 {
		g.add("nyx_host_memory_usage_percent", "Memory in use, as a share of the total.", share(r.MemUsed, r.MemTotal))
	}
	for _, n := range r.Nics {
		g.add("nyx_network_receive_bytes_per_second", "Inbound traffic of one interface.", float64(n.RxBps), "iface", n.Name)
		g.add("nyx_network_transmit_bytes_per_second", "Outbound traffic of one interface.", float64(n.TxBps), "iface", n.Name)
	}
	for _, d := range r.Disks {
		if d.Total > 0 {
			g.add("nyx_disk_usage_percent", "Filesystem space in use, as df counts it.", share(d.Used, d.Total), "mount", d.Mount, "fs", d.Fs, "device", d.Device)
		}
	}
	for _, d := range r.DiskIO {
		g.add("nyx_disk_read_bytes_per_second", "Bytes read per second by a whole disk.", float64(d.ReadBps), "device", d.Device)
		g.add("nyx_disk_write_bytes_per_second", "Bytes written per second by a whole disk.", float64(d.WriteBps), "device", d.Device)
		g.add("nyx_disk_busy_percent", "Share of the time the disk was busy.", f32(d.BusyPct), "device", d.Device)
	}
	for _, p := range r.Pools {
		l := []string{"pool", p.Name, "type", p.Kind}
		g.add("nyx_pool_errors", "Most read, write and checksum errors of one of its disks.", float64(p.Errors), l...)
		if p.Size > 0 {
			g.add("nyx_pool_size_bytes", "Pool size.", float64(p.Size), l...)
			g.add("nyx_pool_allocated_bytes", "Pool space in use.", float64(p.Allocated), l...)
			g.add("nyx_pool_usage_percent", "Pool space in use, as a share of its size.", share(p.Allocated, p.Size), l...)
		}
		opt(g, "nyx_pool_fragmentation_percent", "ZFS free space fragmentation.", p.FragPct, l...)
	}
	if z := r.Zfs; z != nil {
		g.add("nyx_zfs_arc_size_bytes", "Bytes the ZFS ARC holds.", float64(z.ArcSize))
		g.add("nyx_zfs_arc_max_bytes", "Most the ZFS ARC may hold.", float64(z.ArcMax))
		g.add("nyx_zfs_arc_hits_total", "Reads the ARC answered since boot.", float64(z.ArcHits))
		g.add("nyx_zfs_arc_misses_total", "Reads the ARC sent to the disks since boot.", float64(z.ArcMisses))
		if reads := z.ArcHits + z.ArcMisses; reads > 0 {
			g.add("nyx_zfs_arc_hit_ratio", "Share of reads the ARC answered since boot.", float64(z.ArcHits)/float64(reads))
		}
		for _, d := range z.Datasets {
			l := []string{"dataset", d.Name, "type", d.Kind, "mount", d.Mount}
			g.add("nyx_dataset_used_bytes", "ZFS dataset space, children and snapshots included.", float64(d.Used), l...)
			g.add("nyx_dataset_available_bytes", "ZFS dataset space left.", float64(d.Avail), l...)
			g.add("nyx_dataset_referenced_bytes", "ZFS dataset data alone.", float64(d.Refer), l...)
			g.add("nyx_dataset_compression_ratio", "ZFS compression ratio.", f32(d.CompressRatio), l...)
			if d.Quota > 0 {
				g.add("nyx_dataset_quota_bytes", "ZFS dataset quota.", float64(d.Quota), l...)
			}
		}
	}
	if t := r.TrueNas; t != nil {
		g.add("nyx_truenas_info", "TrueNAS version, always 1.", 1, "version", t.Version)
		for _, level := range []string{"INFO", "NOTICE", "WARNING", "ERROR", "CRITICAL"} {
			n := 0
			for _, a := range t.Alerts {
				if a.Level == level || (level == "CRITICAL" && (a.Level == "ALERT" || a.Level == "EMERGENCY")) {
					n++
				}
			}
			g.add("nyx_truenas_alerts", "Alerts TrueNAS shows, by level.", float64(n), "level", strings.ToLower(level))
		}
		for _, k := range t.Tasks {
			l := []string{"task", k.Name, "type", k.Kind}
			g.add("nyx_truenas_task_status", "Last run of a TrueNAS task: -1 not run, 0 ok, 1 running, 2 failed.", taskCode(k.State), l...)
			g.add("nyx_truenas_task_enabled", "1 when the TrueNAS task is enabled.", flag(k.Enabled), l...)
			if k.LastRun > 0 {
				g.add("nyx_truenas_task_last_run_timestamp_seconds", "Unix time of the last run of a TrueNAS task.", float64(k.LastRun), l...)
			}
		}
	}
}

func taskCode(state string) float64 {
	switch state {
	case "SUCCESS", "FINISHED":
		return 0
	case "RUNNING", "PENDING", "WAITING":
		return 1
	case "ERROR", "FAILED", "ABORTED":
		return 2
	}
	return -1
}
