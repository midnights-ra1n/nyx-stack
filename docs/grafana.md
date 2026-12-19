# Grafana

The monitor serves everything it knows at `/metrics`, in the Prometheus format. Something
has to store it for Grafana: [VictoriaMetrics](https://victoriametrics.com) is a single
small binary that does it with little memory. The monitor itself writes nothing more to disk.

```
Nyx monitor ──/metrics──▶ VictoriaMetrics ──▶ Grafana
```

## 1. Create a token

In the monitor, open **Settings → Integrations → Grafana** and click **Create token**.
Copy it now: it is shown only once. A new token replaces the old one at once.

## 2. Store and show the metrics

Pick one of the two ways.

### With the Nyx Docker setup

The `grafana` profile of the [Docker setup](deployment.md#docker) runs VictoriaMetrics and
Grafana with the data source and the dashboard already in place. Next to `compose.yaml`:

```sh
curl -fsSLO https://raw.githubusercontent.com/midnights-ra1n/nyx-stack/stable/packaging/docker/nyx-dashboard.json
```

In `.env`:

```sh
NYX_METRICS_TOKEN=the-token
NYX_GRAFANA_PASSWORD=a-long-password
```

Then `docker compose --profile monitor --profile grafana up -d`, open
`http://your-server:3000` and sign in as `admin`. The **Nyx** dashboard is the home page;
data appears after a minute.

Optional `.env` settings: `NYX_METRICS_RETENTION` (default `90d`), and when Grafana runs on
another machine than the monitor, `NYX_METRICS_HOST=monitor.example.com` with
`NYX_METRICS_SCHEME=https`.

### With your own Grafana and VictoriaMetrics

A compose file of its own is enough. Here the monitor's container is reached on a shared
Docker network, `nyx-metrics`: create it once with `docker network create nyx-metrics` and
add it to the monitor's service. Put the token in `.env` as `NYX_METRICS_TOKEN`.

```yaml
services:
  victoriametrics:
    image: victoriametrics/victoria-metrics:latest
    restart: unless-stopped
    command:
      - -promscrape.config=/etc/vm/scrape.yml
      - -retentionPeriod=90d
    environment:
      NYX_METRICS_TOKEN: ${NYX_METRICS_TOKEN}
    configs:
      - source: scrape
        target: /etc/vm/scrape.yml
    volumes:
      - vm-data:/victoria-metrics-data
    networks: [nyx-metrics]

  grafana:
    image: grafana/grafana-oss:latest
    restart: unless-stopped
    ports:
      - 3000:3000
    volumes:
      - grafana-data:/var/lib/grafana
    networks: [nyx-metrics]

configs:
  scrape:
    content: |
      scrape_configs:
        - job_name: nyx
          scrape_interval: 60s
          metrics_path: /metrics
          bearer_token: "%{NYX_METRICS_TOKEN}"
          static_configs:
            - targets: ["monitor:8081"]

volumes:
  vm-data:
  grafana-data:

networks:
  nyx-metrics:
    external: true
```

`%{NYX_METRICS_TOKEN}` is read by VictoriaMetrics from its environment. For a monitor on
another machine, use its address as the target and add `scheme: https`. The same job
works in `prometheus.yml`.

Then, in Grafana:

1. **Connections → Data sources → Add → Prometheus**, URL `http://victoriametrics:8428`, **Save & test**.
2. **Dashboards → New → Import**, upload [`nyx-dashboard.json`](../packaging/docker/nyx-dashboard.json) and pick that data source.

## Scraping the agents directly

Optional, for host figures without a monitor or at the pace of your own scrape. Each agent
can serve its own `/metrics`, from memory, with the same names and `host` label as the
monitor's (here the machine's host name, without `host_id`). Probes, pipelines, alerts and
integrations stay in the monitor.

In `/etc/nyx/agent.conf`, then `sudo systemctl restart nyx-agent`:

```sh
NYX_METRICS_LISTEN=0.0.0.0:9101
NYX_METRICS_TOKEN=output-of-openssl-rand-hex-24
```

With Ansible: `nyx_agent_metrics_listen` and `nyx_agent_metrics_token`. The agent refuses
to start on a non-loopback address without a token of 16 characters or more. Open port
`9101` to your collector only (host page, **Firewall → Add a rule**), and check with
`curl -H "Authorization: Bearer TOKEN" http://HOST:9101/metrics`.

Add a job, the same token on every host:

```yaml
        - job_name: nyx-agents
          scrape_interval: 60s
          bearer_token: "%{NYX_AGENT_METRICS_TOKEN}"
          static_configs:
            - targets: ["pve-01.lan:9101", "nas.lan:9101"]
```

With the `grafana` profile, set instead `NYX_AGENT_METRICS_TARGETS='"pve-01.lan:9101", "nas.lan:9101"'`
and `NYX_AGENT_METRICS_TOKEN` in `.env`. A host scraped both ways appears twice: pick one
with `{job="nyx"}` or `{job="nyx-agents"}`.

## Good to know

- **Scrape interval:** agents report every 15 s (60 s while nobody looks, with **Slow
  agents down while nobody looks**), Meross plugs every 5 s, apps every minute. 60 s suits
  most dashboards; 15 s follows the hosts live.
- **Units:** sizes and rates are binary (GiB, MiB/s), as in Nyx: use Grafana's
  `bytes(IEC)` and `bytes/sec(IEC)` units.
- **Offline hosts** keep their last values. Filter with `nyx_host_up`, for example
  `nyx_host_cpu_usage_percent and on(host_id) nyx_host_up == 1`.
- **Plain HTTP** sends the token in clear: prefer HTTPS across networks.
- **Privacy:** the bundled Grafana never contacts grafana.com. For your own, set
  `GF_ANALYTICS_REPORTING_ENABLED`, `GF_ANALYTICS_CHECK_FOR_UPDATES` and
  `GF_NEWS_NEWS_FEED_ENABLED` to `false`.

## Troubleshooting

Look at `docker compose logs victoriametrics`, or open the list of targets at
`http://victoriametrics:8428/targets`.

| In the log | Fix |
| --- | --- |
| `401` | Wrong token: create a new one and update `.env` |
| `404` | Metrics are off in the monitor: create a token |
| `no such host` | The monitor is not on the same Docker network, or the target name is wrong |
| `connection refused` or timeout | Wrong address or port, or a firewall in between |
| Certificate error | Use a trusted certificate, or `http` on the LAN |
| Agent, on 9101 | `NYX_METRICS_LISTEN` unset or the agent not restarted; `journalctl -u nyx-agent` says why |

## Metrics

Every host metric carries `host` (name) and `host_id`. States use one scale:
`-1` off or unknown, `0` ok, `1` warning (or running, for pipelines), `2` critical.

| Metric | Labels beyond host | Meaning |
| --- | --- | --- |
| `nyx_monitor_uptime_seconds` | | Seconds since the monitor started |
| `nyx_hosts`, `nyx_hosts_online` | | Hosts known, and reporting |
| `nyx_threshold_warning`, `nyx_threshold_critical` | `metric` (`cpu`, `memory`, `swap`, `disk`, `temperature`, then the other measures of the [alerts](monitoring.md#alerts-and-thresholds), such as `load5`; `percent`, the disks' pair, for older dashboards) | Thresholds set in the monitor |
| `nyx_host_info` | `kind`, `parent`, `hostname`, `ip`, `os`, `kernel`, `arch`, `agent_version`, `pve_node` | Always 1 |
| `nyx_host_up` | | 1 while the agent reports |
| `nyx_host_status` | | Worst state of the host |
| `nyx_host_muted`, `nyx_host_updating`, `nyx_host_reboot_required` | | 0 or 1 |
| `nyx_host_last_seen_timestamp_seconds` | | Unix time of the last report |
| `nyx_host_uptime_seconds` | | Uptime |
| `nyx_host_cpu_usage_percent` | | CPU usage |
| `nyx_host_memory_used_bytes`, `nyx_host_memory_total_bytes` | | Memory |
| `nyx_host_swap_used_bytes`, `nyx_host_swap_total_bytes` | | Swap |
| `nyx_host_network_receive_bytes_per_second`, `nyx_host_network_transmit_bytes_per_second` | | Traffic |
| `nyx_host_temperature_celsius` | | Hottest sensor |
| `nyx_host_updates_pending`, `nyx_host_security_updates_pending` | | Packages with an update |
| `nyx_host_logs_buffered` | | Log lines held in memory |
| `nyx_host_cpus`, `nyx_host_load1`, `nyx_host_load5`, `nyx_host_load15` | | CPUs the host may use, and its load average. `nyx_host_load1 / nyx_host_cpus` above 1 means work waits |
| `nyx_host_memory_usage_percent` | | Memory in use, as a share |
| `nyx_host_agent_outdated` | | 1 when the agent runs another version than the one wanted |
| `nyx_host_availability_7d_percent` | | Share of the last 7 days the host reported, against what the monitor heard |
| `nyx_network_receive_bytes_per_second`, `nyx_network_transmit_bytes_per_second` | `iface` | Traffic of each interface |
| `nyx_disk_used_bytes`, `nyx_disk_total_bytes` | `mount`, `fs`, `device` | Filesystems |
| `nyx_host_disk_full_days` | | Days until the fullest disk is full, at the pace of the last week. Absent without a trend |
| `nyx_disk_usage_percent` | `mount`, `fs`, `device` | Filesystem space in use, as `df` shows it |
| `nyx_disk_read_bytes_per_second`, `nyx_disk_write_bytes_per_second`, `nyx_disk_busy_percent` | `device` | Activity of each whole disk |
| `nyx_pool_health` | `pool`, `type` | ZFS, RAID or Btrfs pool: 0, 1 or 2 |
| `nyx_pool_size_bytes`, `nyx_pool_allocated_bytes`, `nyx_pool_usage_percent`, `nyx_pool_fragmentation_percent` | same | ZFS pool space; fragmentation of its free space |
| `nyx_pool_errors` | same | Most read, write and checksum errors of one of its disks |
| `nyx_zfs_arc_size_bytes`, `nyx_zfs_arc_max_bytes`, `nyx_zfs_arc_hit_ratio` | | ZFS cache, and the share of reads it answered since boot |
| `nyx_zfs_arc_hits_total`, `nyx_zfs_arc_misses_total` | | Counters since boot: `rate()` gives the recent hit ratio |
| `nyx_dataset_used_bytes`, `nyx_dataset_available_bytes`, `nyx_dataset_referenced_bytes`, `nyx_dataset_compression_ratio`, `nyx_dataset_quota_bytes` | `dataset`, `type`, `mount` | ZFS file systems and volumes |
| `nyx_truenas_info` | `version` | Always 1 on a TrueNAS host |
| `nyx_truenas_alerts` | `level` | TrueNAS alerts not dismissed, per level |
| `nyx_truenas_task_status`, `nyx_truenas_task_enabled`, `nyx_truenas_task_last_run_timestamp_seconds` | `task`, `type` | Replication, snapshot and cloud sync tasks: -1 not run, 0 ok, 1 running, 2 failed |
| `nyx_service_active`, `nyx_service_failed`, `nyx_service_restarts` | `service`, `state`, `sub` | systemd services |
| `nyx_service_cpu_usage_percent`, `nyx_service_memory_used_bytes` | same | Running services |
| `nyx_ups_on_battery`, `nyx_ups_battery_percent`, `nyx_ups_runtime_seconds`, `nyx_ups_load_percent` | `ups`, `model` | UPS. `host` and `host_id` are empty for one [of the network](integrations.md#ups-eaton-apc-and-others), and the series stops while it does not answer |
| `nyx_gpu_usage_percent`, `nyx_gpu_temperature_celsius`, `nyx_gpu_power_watts`, `nyx_gpu_memory_used_bytes`, `nyx_gpu_memory_total_bytes` | `gpu`, `model` | Graphics cards |
| `nyx_smart_health` | `device`, `model`, `serial`, `type` | SMART verdict |
| `nyx_smart_life_left_percent`, `nyx_smart_temperature_celsius`, `nyx_smart_power_on_hours`, `nyx_smart_power_cycles`, `nyx_smart_written_bytes`, `nyx_smart_capacity_bytes`, `nyx_smart_bad_sectors` | same | SMART details, when the drive reports them |
| `nyx_container_running` | `container`, `image`, `state` | Docker containers |
| `nyx_container_cpu_usage_percent`, `nyx_container_memory_used_bytes`, `nyx_container_memory_limit_bytes` | same | Container usage |
| `nyx_container_update_available` | same | 1 when a newer image was published under its tag |
| `nyx_guest_running` | `vmid`, `guest`, `type`, `node`, `status` | Proxmox VMs and containers, seen from the node |
| `nyx_guest_uptime_seconds`, `nyx_guest_cpu_usage_percent`, `nyx_guest_memory_used_bytes`, `nyx_guest_memory_total_bytes`, `nyx_guest_disk_used_bytes`, `nyx_guest_disk_total_bytes`, `nyx_guest_network_receive_bytes_per_second`, `nyx_guest_network_transmit_bytes_per_second` | same | Guest usage |
| `nyx_guest_network_receive_bytes_total`, `nyx_guest_network_transmit_bytes_total` | same | Counters since the guest started |
| `nyx_vpn_up`, `nyx_vpn_receive_bytes_per_second`, `nyx_vpn_transmit_bytes_per_second` | `iface`, `type`, `ip` | VPN links |
| `nyx_firewall_active`, `nyx_firewall_rules` | `backend` | Host firewall |
| `nyx_listening_ports` | | Ports the host listens on |
| `nyx_probe_up`, `nyx_probe_latency_seconds`, `nyx_probe_success_ratio` | `probe`, `probe_id`, `type`, `target` (no host) | Every probe |
| `nyx_probe_certificate_expiry_days` | same | Days until the certificate expires |
| `nyx_probe_availability_7d_percent` | same | Share of the checks of the last 7 days that passed |
| `nyx_probe_value`, `nyx_probe_value_status` | `probe`, `probe_id`, `label`, `unit` | SNMP readings |
| `nyx_probes_availability_7d_percent` | | All probes over 7 days |
| `nyx_pipeline_status`, `nyx_pipeline_error` | `pipeline`, `provider`, `repo`, `branch` (no host) | CI/CD pipelines |
| `nyx_alerts_open` | `severity` | Open alerts |
| `nyx_power_watts`, `nyx_power_volts`, `nyx_power_amps`, `nyx_power_plug_error` | `plug` | Plugs, from Meross or Home Assistant. Meross plugs are read every 5 s |
| `nyx_power_energy_wh_total` | `plug` | Counter of the energy used since the monitor started, in Wh: `increase(nyx_power_energy_wh_total[1h])` is the Wh of the last hour, exact between scrapes |
| `nyx_tempo_days_remaining` | `colour` | EDF Tempo days left |
| `nyx_tempo_today`, `nyx_tempo_tomorrow` | `colour` | Colour of the day, always 1 |
| `nyx_nextdns_queries_24h`, `nyx_nextdns_blocked_24h` | | [NextDNS](integrations.md#nextdns) queries of the last 24 hours |
| `nyx_nextdns_blocked_domain_24h` | `domain` | The ten most blocked domains |
| `nyx_app_up`, `nyx_app_read_milliseconds`, `nyx_app_*` | `app`, `kind` | [Apps](integrations.md#apps) read through their API, and the exporters they relay |

