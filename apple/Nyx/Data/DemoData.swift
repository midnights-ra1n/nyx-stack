import Foundation

/// Believable hosts, probes and manager figures so the app can be explored without a server.
enum Demo {
    static let now: Double = Date().timeIntervalSince1970

    // MARK: Hosts

    static let hosts: [Host] = {
        let pveDisks = [
            Disk(mount: "/", used: 42e9, total: 120e9, fs: "ext4", device: "/dev/nvme0n1p2"),
            Disk(mount: "/var/lib/vz", used: 1.4e12, total: 2e12, fs: "zfs", device: "rpool/data"),
            Disk(mount: "/boot/efi", used: 0.2e9, total: 1e9, fs: "vfat", device: "/dev/nvme0n1p1"),
        ]
        let pveSmart = [
            SmartDisk(device: "/dev/nvme0n1", model: "Samsung 980 PRO 2TB", health: "ok", lifeLeftPct: 94, tempC: 41, powerOnHours: 12_480, reason: "", kind: "NVMe", serial: "S6B0NJ0T", capacity: 2e12, badSectors: 0),
            SmartDisk(device: "/dev/sda", model: "WD Red Plus 4TB", health: "ok", lifeLeftPct: 88, tempC: 36, powerOnHours: 21_902, reason: "", kind: "HDD", serial: "WD-WCC7K", capacity: 4e12, badSectors: 0),
            SmartDisk(device: "/dev/sdb", model: "WD Red Plus 4TB", health: "warn", lifeLeftPct: 71, tempC: 39, powerOnHours: 24_115, reason: "8 secteurs réalloués", kind: "HDD", serial: "WD-WCC8L", capacity: 4e12, badSectors: 8),
        ]
        let pveContainers = [
            ContainerInfo(name: "web-01", image: "nginx:1.27", state: "running", status: "Up 21 days", id: "a1", cpuPct: 1.2, memUsed: 120e6, memLimit: 512e6, memPct: 23),
            ContainerInfo(name: "db-01", image: "postgres:17", state: "running", status: "Up 21 days", id: "a2", cpuPct: 3.4, memUsed: 780e6, memLimit: 2e9, memPct: 39),
            ContainerInfo(name: "media-01", image: "jellyfin:latest", state: "running", status: "Up 9 days", id: "a3", cpuPct: 18.0, memUsed: 1.8e9, memLimit: 4e9, memPct: 45),
            ContainerInfo(name: "watchtower", image: "containrrr/watchtower", state: "exited", status: "Exited (0) 2 hours ago", id: "a4", cpuPct: 0, memUsed: 0, memLimit: 0, memPct: 0),
            ContainerInfo(name: "homepage", image: "ghcr.io/gethomepage", state: "running", status: "Up 3 days", id: "a5", cpuPct: 0.4, memUsed: 90e6, memLimit: 256e6, memPct: 35),
        ]
        let pveServices = [
            ServiceInfo(name: "pveproxy", active: "active", sub: "running", description: "Proxmox API proxy"),
            ServiceInfo(name: "pvedaemon", active: "active", sub: "running", description: "Proxmox daemon"),
            ServiceInfo(name: "ssh", active: "active", sub: "running", description: "OpenSSH server"),
            ServiceInfo(name: "smartmontools", active: "active", sub: "running", description: "S.M.A.R.T. monitoring"),
            ServiceInfo(name: "nyx-agent", active: "active", sub: "running", description: "Nyx host agent"),
        ]
        let pveUpdates = [
            SystemUpdate(name: "openssl", from: "3.0.13", to: "3.0.16", security: true),
            SystemUpdate(name: "proxmox-kernel-6.8", from: "6.8.12-1", to: "6.8.12-4", security: false),
            SystemUpdate(name: "zfsutils-linux", from: "2.2.4", to: "2.2.6", security: false),
        ]
        let nasSmart = [
            SmartDisk(device: "/dev/sda", model: "Seagate IronWolf 8TB", health: "ok", lifeLeftPct: 91, tempC: 34, powerOnHours: 15_300, reason: "", kind: "HDD", serial: "ZA1", capacity: 8e12, badSectors: 0),
            SmartDisk(device: "/dev/sdb", model: "Seagate IronWolf 8TB", health: "ok", lifeLeftPct: 90, tempC: 35, powerOnHours: 15_300, reason: "", kind: "HDD", serial: "ZA2", capacity: 8e12, badSectors: 0),
            SmartDisk(device: "/dev/sdc", model: "Seagate IronWolf 8TB", health: "ok", lifeLeftPct: 89, tempC: 34, powerOnHours: 15_298, reason: "", kind: "HDD", serial: "ZA3", capacity: 8e12, badSectors: 0),
            SmartDisk(device: "/dev/sdd", model: "Seagate IronWolf 8TB", health: "ok", lifeLeftPct: 93, tempC: 36, powerOnHours: 9_120, reason: "", kind: "HDD", serial: "ZA4", capacity: 8e12, badSectors: 0),
            SmartDisk(device: "/dev/sde", model: "Crucial MX500 1TB", health: "ok", lifeLeftPct: 97, tempC: 32, powerOnHours: 5_600, reason: "", kind: "SSD", serial: "MX1", capacity: 1e12, badSectors: 0),
        ]
        return [
            Host(
                id: "pve", name: "pve-01", kind: "proxmox", ip: "192.168.1.10", hostname: "pve-01.lab",
                os: "Debian GNU/Linux 12 (bookworm)", kernel: "6.8.12-4-pve", arch: "x86_64",
                agentVersion: "1.4.0", pveNode: "pve-01", tags: StringList(["prod", "lab"]),
                lastSeen: Int64(now - 3), status: "ok", installed: true,
                cpu: 28, mem: 46, swap: 2, disk: 63, temp: 46, uptimeS: 41 * 86_400, rx: 4.2e6, tx: 1.8e6,
                updates: 3, security: 1, containersRunning: 4, containersTotal: 5,
                servicesRunning: 38, servicesFailed: 0, servicesTotal: 40,
                issues: [], guests: [
                    Guest(vmid: 110, name: "web-01", kind: "lxc", status: "running", node: "pve-01", ip: "192.168.1.21"),
                    Guest(vmid: 111, name: "db-01", kind: "lxc", status: "running", node: "pve-01", ip: "192.168.1.22"),
                    Guest(vmid: 112, name: "media-01", kind: "lxc", status: "running", node: "pve-01", ip: "192.168.1.23"),
                    Guest(vmid: 201, name: "docker-01", kind: "qemu", status: "running", node: "pve-01", ip: "192.168.1.24"),
                    Guest(vmid: 202, name: "ha-01", kind: "qemu", status: "running", node: "pve-01", ip: "192.168.1.25"),
                ],
                disks: pveDisks, containers: pveContainers, smart: pveSmart,
                updateList: pveUpdates, services: pveServices
            ),
            Host(
                id: "nas", name: "nas-01", kind: "physical", ip: "192.168.1.20", hostname: "nas-01.lab",
                os: "Debian GNU/Linux 12 (bookworm)", kernel: "6.1.0-25-amd64", arch: "x86_64",
                agentVersion: "1.4.0", tags: StringList(["prod", "stockage"]),
                lastSeen: Int64(now - 5), status: "ok", installed: true,
                cpu: 12, mem: 61, swap: 0, disk: 78, temp: 39, uptimeS: 120 * 86_400, rx: 12.5e6, tx: 8.1e6,
                updates: 2, security: 0, containersRunning: 6, containersTotal: 6,
                servicesRunning: 22, servicesFailed: 0, servicesTotal: 22,
                issues: [
                    HostIssue(level: "warn", message: "8 secteurs réalloués sur /dev/sdb"),
                ],
                disks: [
                    Disk(mount: "/", used: 38e9, total: 64e9, fs: "ext4", device: "/dev/nvme0n1p2"),
                    Disk(mount: "/srv/medias", used: 18.4e12, total: 21.8e12, fs: "xfs", device: "/dev/md0"),
                    Disk(mount: "/srv/backups", used: 4.2e12, total: 7.2e12, fs: "ext4", device: "/dev/md1"),
                ],
                containers: [
                    ContainerInfo(name: "plex", image: "plexinc/pms", state: "running", status: "Up 9 days", id: "b1", cpuPct: 22, memUsed: 1.2e9, memLimit: 4e9, memPct: 30),
                    ContainerInfo(name: "immich", image: "ghcr.io/immich-app/server", state: "running", status: "Up 9 days", id: "b2", cpuPct: 4, memUsed: 900e6, memLimit: 2e9, memPct: 45),
                ],
                smart: nasSmart,
                updateList: [
                    SystemUpdate(name: "linux-image-amd64", from: "6.1.0-25", to: "6.1.0-28", security: false),
                    SystemUpdate(name: "samba", from: "4.17.12", to: "4.17.13", security: false),
                ],
                services: [
                    ServiceInfo(name: "smbd", active: "active", sub: "running", description: "Samba"),
                    ServiceInfo(name: "nginx", active: "active", sub: "running", description: "Web server"),
                    ServiceInfo(name: "nyx-agent", active: "active", sub: "running", description: "Nyx host agent"),
                    ServiceInfo(name: "docker", active: "active", sub: "running", description: "Docker"),
                ]
            ),
            Host(
                id: "fw", name: "fw-01", kind: "physical", ip: "192.168.1.1", hostname: "fw-01.lab",
                os: "OPNsense 24.7", kernel: "FreeBSD 14.1", arch: "x86_64",
                agentVersion: "1.4.0", tags: StringList(["réseau"]),
                lastSeen: Int64(now - 4), status: "ok", installed: true,
                cpu: 8, mem: 22, disk: 31, temp: 52, uptimeS: 203 * 86_400, rx: 22e6, tx: 14e6,
                updates: 0, security: 0, servicesRunning: 41, servicesFailed: 0, servicesTotal: 41,
                disks: [Disk(mount: "/", used: 6e9, total: 32e9, fs: "ufs", device: "/dev/ada0p2")],
                smart: [SmartDisk(device: "/dev/ada0", model: "Kingston SSD 32GB", health: "ok", lifeLeftPct: 99, tempC: 38, powerOnHours: 8_900, reason: "", kind: "SSD", serial: "FW1", capacity: 32e9, badSectors: 0)],
                services: [ServiceInfo(name: "nginx", active: "active", sub: "running", description: "GUI"), ServiceInfo(name: "nyx-agent", active: "active", sub: "running", description: "Nyx host agent")]
            ),
            Host(
                id: "backup", name: "backup-01", kind: "physical", ip: "192.168.1.30", hostname: "backup-01.lab",
                os: "Debian GNU/Linux 12 (bookworm)", kernel: "6.1.0-25-amd64", arch: "x86_64",
                agentVersion: "1.3.2", tags: StringList(["prod", "sauvegarde"]),
                lastSeen: Int64(now - 6), status: "warn", installed: true, agentOutdated: true,
                cpu: 76, mem: 82, swap: 18, disk: 91, temp: 84, uptimeS: 17 * 86_400, rx: 3.1e6, tx: 9.8e6,
                updates: 12, security: 5, servicesRunning: 19, servicesFailed: 1, servicesTotal: 21,
                issues: [
                    HostIssue(level: "crit", message: "/data est utilisé à 91 %"),
                    HostIssue(level: "warn", message: "Température élevée : 84 °C"),
                    HostIssue(level: "warn", message: "12 mises à jour, dont 5 de sécurité"),
                ],
                disks: [
                    Disk(mount: "/", used: 24e9, total: 64e9, fs: "ext4", device: "/dev/sda2"),
                    Disk(mount: "/data", used: 43.7e12, total: 48e12, fs: "xfs", device: "/dev/md2"),
                ],
                smart: [
                    SmartDisk(device: "/dev/sdb", model: "Toshiba MG08 16TB", health: "ok", lifeLeftPct: 76, tempC: 44, powerOnHours: 28_400, reason: "", kind: "HDD", serial: "T1", capacity: 16e12, badSectors: 0),
                    SmartDisk(device: "/dev/sdc", model: "Toshiba MG08 16TB", health: "crit", lifeLeftPct: 12, tempC: 52, powerOnHours: 31_120, reason: "Échec du test court", kind: "HDD", serial: "T2", capacity: 16e12, badSectors: 184),
                ],
                updateList: [
                    SystemUpdate(name: "openssh-server", from: "9.2p1-2", to: "9.2p1-3", security: true),
                    SystemUpdate(name: "borgbackup", from: "1.2.4", to: "1.2.8", security: false),
                ],
                services: [
                    ServiceInfo(name: "borgbackup", active: "active", sub: "running", description: "Backups"),
                    ServiceInfo(name: "restic-rest", active: "failed", sub: "failed", description: "REST server"),
                    ServiceInfo(name: "nyx-agent", active: "active", sub: "running", description: "Nyx host agent"),
                ]
            ),
            Host(
                id: "old", name: "ancien-portable", kind: "physical", ip: "192.168.1.44", hostname: "lab-old",
                os: "Ubuntu 24.04", kernel: "6.8.0-45", arch: "x86_64",
                agentVersion: "1.3.0", tags: StringList(["lab"]),
                lastSeen: Int64(now - 5_400), status: "off", installed: true,
                cpu: 0, mem: 0, disk: 64, temp: nil, uptimeS: 0, updates: 4, security: 1
            ),
            Host(
                id: "pi", name: "pi-01", kind: "physical", ip: "192.168.1.50", hostname: "pi-01.lab",
                os: "Debian GNU/Linux 12 (bookworm)", kernel: "6.6.51+rpt-rpi-v8", arch: "aarch64",
                agentVersion: "1.4.0", tags: StringList(["lab", "domotique"]),
                lastSeen: Int64(now - 7), status: "ok", installed: true,
                cpu: 15, mem: 24, disk: 28, temp: 61, uptimeS: 88 * 86_400, rx: 0.4e6, tx: 0.2e6,
                updates: 1, security: 0, containersRunning: 3, containersTotal: 3,
                servicesRunning: 17, servicesFailed: 0, servicesTotal: 17,
                disks: [Disk(mount: "/", used: 9.8e9, total: 32e9, fs: "ext4", device: "/dev/mmcblk0p2")],
                containers: [ContainerInfo(name: "mosquitto", image: "eclipse-mosquitto:2", state: "running", status: "Up 30 days", id: "c1", cpuPct: 0.3, memUsed: 12e6, memLimit: 128e6, memPct: 9)],
                smart: [SmartDisk(device: "/dev/mmcblk0", model: "SanDisk EDGE 32GB", health: "ok", lifeLeftPct: 86, tempC: 37, powerOnHours: 14_000, reason: "", kind: "SSD", serial: "SD1", capacity: 32e9, badSectors: 0)]
            ),
            Host(
                id: "web", name: "web-01", kind: "lxc", parent: "pve", vmid: 110, guestVmid: 110, ip: "192.168.1.21", hostname: "web-01.lab",
                os: "Debian GNU/Linux 12", kernel: "6.8.12-4-pve", arch: "x86_64",
                agentVersion: "1.4.0", tags: StringList(["prod", "web"]),
                lastSeen: Int64(now - 2), status: "ok", installed: true,
                cpu: 6, mem: 18, swap: 0, disk: 22, temp: nil, uptimeS: 41 * 86_400, rx: 2.1e6, tx: 3.4e6,
                updates: 0, security: 0, servicesRunning: 12, servicesFailed: 0, servicesTotal: 12,
                disks: [Disk(mount: "/", used: 4.2e9, total: 20e9, fs: "ext4", device: "/dev/rbd0")],
                services: [ServiceInfo(name: "nginx", active: "active", sub: "running", description: "nginx"), ServiceInfo(name: "php8.2-fpm", active: "active", sub: "running", description: "PHP FPM")]
            ),
            Host(
                id: "db", name: "db-01", kind: "lxc", parent: "pve", vmid: 111, guestVmid: 111, ip: "192.168.1.22", hostname: "db-01.lab",
                os: "Debian GNU/Linux 12", kernel: "6.8.12-4-pve", arch: "x86_64",
                agentVersion: "1.4.0", tags: StringList(["prod", "données"]),
                lastSeen: Int64(now - 2), status: "ok", installed: true,
                cpu: 22, mem: 66, swap: 4, disk: 55, temp: nil, uptimeS: 41 * 86_400, rx: 5.4e6, tx: 9.2e6,
                updates: 1, security: 1, servicesRunning: 6, servicesFailed: 0, servicesTotal: 6,
                disks: [Disk(mount: "/", used: 11e9, total: 20e9, fs: "ext4", device: "/dev/rbd1")],
                updateList: [SystemUpdate(name: "postgresql-16", from: "16.4", to: "16.6", security: true)],
                services: [ServiceInfo(name: "postgresql", active: "active", sub: "running", description: "PostgreSQL 16")]
            ),
            Host(
                id: "media", name: "media-01", kind: "lxc", parent: "pve", vmid: 112, guestVmid: 112, ip: "192.168.1.23", hostname: "media-01.lab",
                os: "Debian GNU/Linux 12", kernel: "6.8.12-4-pve", arch: "x86_64",
                agentVersion: "1.4.0", tags: StringList(["média"]),
                lastSeen: Int64(now - 3), status: "ok", installed: true,
                cpu: 41, mem: 48, disk: 82, uptimeS: 9 * 86_400, rx: 18e6, tx: 12e6,
                updates: 2, security: 0, servicesRunning: 4, servicesFailed: 0, servicesTotal: 4,
                disks: [Disk(mount: "/", used: 16.4e9, total: 20e9, fs: "ext4", device: "/dev/rbd2")],
                containers: [ContainerInfo(name: "jellyfin", image: "jellyfin:10.10", state: "running", status: "Up 9 days", id: "d1", cpuPct: 18, memUsed: 900e6, memLimit: 4e9, memPct: 22)]
            ),
            Host(
                id: "docker", name: "docker-01", kind: "vm", parent: "pve", vmid: 201, guestVmid: 201, ip: "192.168.1.24", hostname: "docker-01.lab",
                os: "Debian GNU/Linux 12", kernel: "6.8.12-4-pve", arch: "x86_64",
                agentVersion: "1.4.0", tags: StringList(["prod", "conteneurs"]),
                lastSeen: Int64(now - 4), status: "ok", installed: true,
                cpu: 34, mem: 58, swap: 6, disk: 44, uptimeS: 21 * 86_400, rx: 6.8e6, tx: 4.1e6,
                updates: 5, security: 0, containersRunning: 12, containersTotal: 13,
                servicesRunning: 9, servicesFailed: 0, servicesTotal: 9,
                disks: [Disk(mount: "/", used: 26e9, total: 60e9, fs: "ext4", device: "/dev/vda2")],
                containers: [
                    ContainerInfo(name: "traefik", image: "traefik:v3", state: "running", status: "Up 21 days", id: "e1", cpuPct: 1, memUsed: 80e6, memLimit: 512e6, memPct: 16),
                    ContainerInfo(name: "grafana", image: "grafana/grafana:11", state: "running", status: "Up 21 days", id: "e2", cpuPct: 2, memUsed: 210e6, memLimit: 1e9, memPct: 21),
                    ContainerInfo(name: "uptime-kuma", image: "louislam/uptime-kuma", state: "running", status: "Up 21 days", id: "e3", cpuPct: 1, memUsed: 160e6, memLimit: 512e6, memPct: 31),
                    ContainerInfo(name: "n8n", image: "n8nio/n8n", state: "running", status: "Up 4 days", id: "e4", cpuPct: 3, memUsed: 320e6, memLimit: 1e9, memPct: 32),
                    ContainerInfo(name: "vaultwarden", image: "vaultwarden/server", state: "running", status: "Up 21 days", id: "e5", cpuPct: 0.5, memUsed: 70e6, memLimit: 256e6, memPct: 27),
                ]
            ),
            Host(
                id: "ha", name: "ha-01", kind: "vm", parent: "pve", vmid: 202, guestVmid: 202, ip: "192.168.1.25", hostname: "ha-01.lab",
                os: "Home Assistant OS 14", kernel: "6.6.51-haos", arch: "x86_64",
                agentVersion: "1.4.0", tags: StringList(["domotique"]),
                lastSeen: Int64(now - 8), status: "ok", installed: true,
                cpu: 9, mem: 27, disk: 35, uptimeS: 30 * 86_400, rx: 0.6e6, tx: 0.5e6
            ),
            Host(
                id: "git", name: "git-01", kind: "lxc", parent: "pve", vmid: 113, guestVmid: 113, ip: "192.168.1.26", hostname: "git-01.lab",
                os: "Debian GNU/Linux 12", kernel: "6.8.12-4-pve", arch: "x86_64",
                agentVersion: "1.4.0", tags: StringList(["lab", "dev"]),
                lastSeen: Int64(now - 3), status: "ok", installed: true,
                cpu: 3, mem: 12, disk: 18, uptimeS: 41 * 86_400, updates: 0
            ),
            Host(
                id: "vps1", name: "vps-paris", kind: "vps", ip: "51.15.42.8", hostname: "vps-paris",
                os: "Debian GNU/Linux 12", kernel: "6.1.0-25-cloud-amd64", arch: "x86_64",
                agentVersion: "1.4.0", tags: StringList(["prod", "externe"]),
                lastSeen: Int64(now - 3), status: "ok", installed: true,
                cpu: 18, mem: 42, disk: 51, uptimeS: 88 * 86_400, rx: 2.2e6, tx: 1.9e6,
                updates: 2, security: 1, servicesRunning: 14, servicesFailed: 0, servicesTotal: 14,
                disks: [Disk(mount: "/", used: 38e9, total: 80e9, fs: "ext4", device: "/dev/vda2")]
            ),
            Host(
                id: "vps2", name: "vps-mail", kind: "vps", ip: "51.15.42.9", hostname: "vps-mail",
                os: "AlmaLinux 9", kernel: "5.14.0-427", arch: "x86_64",
                agentVersion: "1.4.0", tags: StringList(["prod", "externe", "mail"]),
                lastSeen: Int64(now - 9), status: "ok", installed: true,
                cpu: 11, mem: 33, disk: 40, uptimeS: 60 * 86_400, rx: 1.4e6, tx: 1.1e6,
                updates: 0, servicesRunning: 11, servicesFailed: 0, servicesTotal: 11,
                disks: [Disk(mount: "/", used: 18e9, total: 40e9, fs: "xfs", device: "/dev/vda2")]
            ),
        ]
    }()

    // MARK: Overview

    static var overview: Overview {
        let online = hosts.filter(\.isOnline)
        let total = hosts.count
        return Overview(
            hostsOnline: online.count,
            hostsTotal: total,
            alerts: 3,
            alertsCrit: 1,
            hostsToUpdate: hosts.filter { $0.updates > 0 }.count,
            containersRunning: hosts.reduce(0) { $0 + $1.containersRunning },
            containersTotal: hosts.reduce(0) { $0 + $1.containersTotal },
            availability7D: 99.94,
            cpu: 22.4,
            mem: 45.8,
            storage: hosts.flatMap { host in
                (host.disks ?? []).prefix(2).map {
                    StorageDisk(host: host.name, hostId: host.id, mount: $0.mount, used: $0.used, total: $0.total, pct: $0.pct)
                }
            },
            thresholds: Thresholds(warn: 75, crit: 90, tempWarn: 80, tempCrit: 90)
        )
    }

    // MARK: Probes

    static let probes: [Probe] = [
        Probe(id: "p1", name: "Passerelle", type: "ping", target: "192.168.1.1", up: true, latencyMs: 0.9, message: "0.9 ms", history: history(ups: 40), uptime90D: 99.99, intervalS: 30),
        Probe(id: "p2", name: "Nas", type: "ping", target: "192.168.1.20", up: true, latencyMs: 1.4, message: "1.4 ms", history: history(ups: 40), uptime90D: 99.87, intervalS: 30),
        Probe(id: "p3", name: "Nyx", type: "cert", target: "https://nyx.example.org", up: true, latencyMs: 78, message: "Certificat valide 34 jours", certDays: 34, warnDays: 21, history: history(ups: 40), uptime90D: 100, intervalS: 300),
        Probe(id: "p4", name: "Cloud", type: "cert", target: "https://cloud.example.org", up: true, latencyMs: 112, message: "Certificat valide 5 jours", certDays: 5, warnDays: 21, history: history(ups: 40, misses: 1), uptime90D: 99.2, intervalS: 300),
        Probe(id: "p5", name: "DNS Quad9", type: "dns", target: "9.9.9.9", up: true, latencyMs: 12.4, message: "example.org → 93.184.216.34", history: history(ups: 40), uptime90D: 100, intervalS: 60),
        Probe(id: "p6", name: "Site public", type: "http", target: "https://example.org", up: true, latencyMs: 214, message: "HTTP 200", history: history(ups: 40, misses: 2), uptime90D: 99.4, intervalS: 60),
        Probe(id: "p7", name: "Switch cave", type: "snmp", target: "192.168.1.2", up: true, latencyMs: 3.1, message: "SNMP v2c", history: history(ups: 40), uptime90D: 99.98, intervalS: 60,
              readings: [
                  ProbeReading(label: "Température", value: 38, unit: "°C", level: "ok"),
                  ProbeReading(label: "Uptime", value: 91, unit: "j", level: "ok"),
                  ProbeReading(label: "Ports actifs", value: 14, unit: "", level: "ok"),
              ]),
        Probe(id: "p8", name: "Ancien VPS", type: "ping", target: "203.0.113.9", up: false, latencyMs: 0, message: "Délai dépassé", history: history(ups: 12, misses: 28), uptime90D: 41.3, intervalS: 60),
    ]

    private static func history(ups: Int, misses: Int = 0) -> [Bool] {
        (0..<40).map { i in
            let aligned = ups == 40 ? true : (i % (misses + 4) != 0)
            return aligned
        }
    }

    // MARK: Alerts and work

    static let alerts: [AlertRecord] = [
        AlertRecord(id: "a1", message: "backup-01 : /data utilisé à 91 %", severity: "crit", created: timestamp(minutesAgo: 25), host: "backup-01"),
        AlertRecord(id: "a2", message: "Le certificat de cloud.example.org expire dans 5 jours", severity: "warn", created: timestamp(minutesAgo: 120), host: ""),
        AlertRecord(id: "a3", message: "Disque /dev/sdc de backup-01 : test SMART en échec", severity: "crit", created: timestamp(minutesAgo: 180), host: "backup-01"),
        AlertRecord(id: "a4", message: "3 mises à jour disponibles sur pve-01", severity: "info", created: timestamp(minutesAgo: 300), host: "pve-01"),
    ]

    static func timestamp(minutesAgo: Double) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd HH:mm:ss.SSS'Z'"
        f.timeZone = TimeZone(identifier: "UTC")
        return f.string(from: Date().addingTimeInterval(-minutesAgo * 60))
    }

    static let tasks: [NyxTask] = [
        NyxTask(id: "t1", title: "Remplacer le disque /dev/sdc", description: "Test SMART en échec sur backup-01.", due: dateString(days: 1), done: false, status: "doing", tags: "matériel,critique"),
        NyxTask(id: "t2", title: "Mettre à jour pve-01", description: "3 paquets, dont openssl (sécurité).", due: dateString(days: 0), done: false, status: "todo", tags: "prod,mises-à-jour"),
        NyxTask(id: "t3", title: "Renouveler le certificat cloud", description: "", due: dateString(days: 3), done: false, status: "todo", tags: "tls"),
        NyxTask(id: "t4", title: "Sauvegarde hors site", description: "Vérifier la copie mensuelle chez le prestataire.", due: dateString(days: 6), done: false, status: "todo", tags: "sauvegarde"),
        NyxTask(id: "t5", title: "Nettoyer les logs du NAS", description: "", due: dateString(days: -2), done: true, status: "done", tags: "maintenance"),
    ]

    static let hardware: [InventoryItem] = [
        InventoryItem(["id": "hwpve01", "name": "pve-01", "category": "Server", "status": "In service", "manufacturer": "Minisforum", "model": "MS-01", "serial": "MS01-2409-1183", "location": "Rack", "cpu": "Intel Core i9-12900H", "ram": "96 GB DDR5", "storage": "2 × 2 TB NVMe", "ports": "2 × 10 GbE SFP+, 2 × 2.5 GbE", "firmware": "Proxmox VE 9", "mgmt_ip": "192.168.1.10", "purchased_at": "2024-09-14 00:00:00.000Z", "warranty_until": "2026-09-14 00:00:00.000Z", "price": "689", "supplier": "Amazon", "tags": "prod,proxmox"]),
        InventoryItem(["id": "hwnas01", "name": "nas-01", "category": "NAS", "status": "In service", "manufacturer": "Synology", "model": "DS923+", "serial": "2310QZR0042", "location": "Rack", "ram": "32 GB DDR4 ECC", "storage": "4 × 8 TB HDD", "firmware": "DSM 7", "mgmt_ip": "192.168.1.20", "warranty_until": "2028-03-01 00:00:00.000Z", "tags": "stockage"]),
        InventoryItem(["id": "hwsw01", "name": "sw-core", "category": "Switch", "status": "In service", "manufacturer": "MikroTik", "model": "CRS326-24G-2S+", "ports": "24 × 1 GbE, 2 × SFP+", "mgmt_ip": "192.168.1.2", "location": "Rack"]),
        InventoryItem(["id": "hwfw01", "name": "fw-01", "category": "Firewall", "status": "In service", "manufacturer": "Protectli", "model": "VP2420", "firmware": "OPNsense", "mgmt_ip": "192.168.1.1", "location": "Rack"]),
        InventoryItem(["id": "hwups01", "name": "ups-01", "category": "UPS", "status": "Spare", "manufacturer": "APC", "model": "Back-UPS 900", "power": "900 VA / 540 W", "location": "Garage"]),
    ]

    static let virtuals: [InventoryItem] = [
        InventoryItem(["id": "vaweb01", "name": "web-01", "type": "container", "parent": "pve-01", "ip": "192.168.1.21", "status": "running", "vcpu": "2", "ram_mb": "1024", "disk_gb": "16", "vmid": "110", "pve_node": "pve-01"]),
        InventoryItem(["id": "vadb01", "name": "db-01", "type": "container", "parent": "pve-01", "ip": "192.168.1.22", "status": "running", "vcpu": "4", "ram_mb": "4096", "disk_gb": "64", "vmid": "111", "pve_node": "pve-01"]),
        InventoryItem(["id": "vaha01", "name": "ha-01", "type": "vm", "parent": "pve-01", "ip": "192.168.1.25", "status": "running", "vcpu": "2", "ram_mb": "4096", "disk_gb": "32", "vmid": "202", "pve_node": "pve-01"]),
        InventoryItem(["id": "vajf01", "name": "jellyfin", "type": "docker", "parent": "nas-01", "image": "jellyfin/jellyfin:latest", "status": "running"]),
    ]

    static let manager: ManagerOverview = ManagerOverview(
        categories: [
            InventoryCategory(name: "Serveurs", total: 4, inService: 4),
            InventoryCategory(name: "Réseau", total: 6, inService: 6),
            InventoryCategory(name: "Stockage", total: 8, inService: 7),
            InventoryCategory(name: "Clients", total: 9, inService: 8),
            InventoryCategory(name: "Divers", total: 5, inService: 4),
        ],
        addresses: 187, vlans: 5, runningDeploys: 1, hardware: 32, virtual: 18,
        openTasks: 4, openInterventions: 2,
        subnets: [
            Subnet(id: "s1", name: "LAN principal", cidr: "192.168.1.0/24", vlan: 1, gateway: "192.168.1.1", section: "Maison", used: 158, capacity: "254", pct: 62, depth: 0),
            Subnet(id: "s2", name: "Serveurs", cidr: "192.168.10.0/24", vlan: 10, gateway: "192.168.10.1", section: "Maison", used: 41, capacity: "254", pct: 16, depth: 0),
            Subnet(id: "s3", name: "Objets connectés", cidr: "192.168.20.0/24", vlan: 20, gateway: "192.168.20.1", section: "Maison", used: 223, capacity: "254", pct: 88, depth: 0),
            Subnet(id: "s4", name: "Invités", cidr: "192.168.30.0/24", vlan: 30, gateway: "192.168.30.1", section: "Maison", used: 9, capacity: "254", pct: 4, depth: 0),
            Subnet(id: "s5", name: "Bac à sable", cidr: "10.0.0.0/16", vlan: 0, gateway: "10.0.0.1", section: "Lab", used: 27, capacity: "65534", pct: 0.1, depth: 0),
        ],
        conflicts: [
            IpamConflict(severity: "crit", message: "192.168.1.42 est attribuée à nas-01 et pi-01", kind: "address", address: "192.168.1.42"),
            IpamConflict(severity: "warn", message: "192.168.20.0/24 est utilisée à 88 %, au-delà de son seuil de 80 %", kind: "subnet"),
            IpamConflict(severity: "info", message: "3 adresses connues du monitoring ne sont pas enregistrées dans l'IPAM", kind: "inventory"),
        ],
        tasks: tasks,
        deployments: [
            Deployment(id: "d1", name: "Migration Proxmox 8.3", status: "done", created: "2026-11-24 09:00:00.000Z"),
            Deployment(id: "d2", name: "Refonte du site vitrine", status: "running", created: "2026-12-01 14:30:00.000Z"),
            Deployment(id: "d3", name: "Passage du lab en HTTPS", status: "planned", created: "2026-11-20 18:00:00.000Z"),
        ],
        linked: true
    )

    static func dateString(days: Int) -> String {
        let date = Calendar.current.date(byAdding: .day, value: days, to: Date()) ?? Date()
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd 08:00:00.000Z"
        return f.string(from: date)
    }

    // MARK: Map

    static let mapNodes: [MapNode] = [
        MapNode(id: "internet", label: "Internet", state: "ok", type: "internet", parent: nil, detail: bag(["Fournisseur": "Free Pro", "Débit": "1 Gbit/s"])),
        MapNode(id: "fw", label: "fw-01", state: "ok", type: "physical", parent: 0, detail: bag(["Adresse": "192.168.1.1", "CPU": "8 %"])),
        MapNode(id: "pve", label: "pve-01", state: "ok", type: "proxmox", parent: 1, detail: bag(["Adresse": "192.168.1.10", "CPU": "28 %", "Mémoire": "46 %"])),
        MapNode(id: "nas", label: "nas-01", state: "ok", type: "physical", parent: 1, detail: bag(["Adresse": "192.168.1.20", "Disques": "5"])),
        MapNode(id: "backup", label: "backup-01", state: "warn", type: "physical", parent: 1, detail: bag(["Adresse": "192.168.1.30", "Disque": "91 %"])),
        MapNode(id: "pi", label: "pi-01", state: "ok", type: "physical", parent: 1, detail: bag(["Adresse": "192.168.1.50"])),
        MapNode(id: "web", label: "web-01", state: "ok", type: "ct", parent: 2, detail: bag(["CTID": "110", "Adresse": "192.168.1.21"])),
        MapNode(id: "db", label: "db-01", state: "ok", type: "ct", parent: 2, detail: bag(["CTID": "111", "Adresse": "192.168.1.22"])),
        MapNode(id: "media", label: "media-01", state: "ok", type: "ct", parent: 2, detail: bag(["CTID": "112", "Adresse": "192.168.1.23"])),
        MapNode(id: "docker", label: "docker-01", state: "ok", type: "vm", parent: 2, detail: bag(["VMID": "201", "Adresse": "192.168.1.24"])),
        MapNode(id: "ha", label: "ha-01", state: "ok", type: "vm", parent: 2, detail: bag(["VMID": "202"])),
        MapNode(id: "git", label: "git-01", state: "ok", type: "ct", parent: 2, detail: bag(["CTID": "113"])),
        MapNode(id: "old", label: "ancien-portable", state: "off", type: "physical", parent: 1, detail: bag(["Adresse": "192.168.1.44"])),
        MapNode(id: "vps1", label: "vps-paris", state: "ok", type: "vps", parent: 0, detail: bag(["Adresse": "51.15.42.8"])),
        MapNode(id: "vps2", label: "vps-mail", state: "ok", type: "vps", parent: 0, detail: bag(["Adresse": "51.15.42.9"])),
    ]

    private static func bag(_ values: [String: String]) -> DetailBag {
        // DetailBag has a custom decoder; build it from JSON to keep one shape.
        let data = (try? JSONSerialization.data(withJSONObject: values)) ?? Data("{}".utf8)
        return (try? JSONDecoder().decode(DetailBag.self, from: data)) ?? DetailBag.empty
    }

    // MARK: Series

    static func fleetSeries(range: RangeChoice = .day, seed: Double = 1) -> [SeriesPoint] {
        points(range: range, seed: seed, cpuBase: 22, memBase: 46) { i, count in
            let t = Double(i) / Double(max(count - 1, 1))
            let cpu = 22 + sin(t * .pi * 5.2 + seed) * 9 + sin(t * .pi * 17 + seed * 2) * 2.2
            let mem = 46 + sin(t * .pi * 2.4 + 0.4) * 5 + sin(t * .pi * 11) * 1.4
            return (cpu, mem)
        }
    }

    static func hostSeries(_ host: Host, range: RangeChoice = .day) -> [SeriesPoint] {
        let baseCPU = host.cpu ?? 12
        let baseMem = host.mem ?? 30
        let seed = Double(abs(host.id.hashValue % 100)) / 10
        return points(range: range, seed: seed, cpuBase: baseCPU, memBase: baseMem) { i, count in
            let t = Double(i) / Double(max(count - 1, 1))
            let cpu = max(1, baseCPU + sin(t * .pi * 6 + seed) * baseCPU * 0.35 + sin(t * .pi * 19 + seed) * 2)
            let mem = max(1, min(99, baseMem + sin(t * .pi * 2 + seed) * 4 + sin(t * .pi * 13) * 1.2))
            return (cpu, mem)
        }
    }

    private static func points(range: RangeChoice, seed: Double, cpuBase: Double, memBase: Double, value: (Int, Int) -> (Double, Double)) -> [SeriesPoint] {
        let count: Int
        let span: Double
        switch range {
        case .hour: count = 60; span = 3_600
        case .day: count = 96; span = 86_400
        case .week: count = 84; span = 7 * 86_400
        case .month: count = 90; span = 30 * 86_400
        }
        let end = Date().timeIntervalSince1970 - 60
        let step = span / Double(count - 1)
        return (0..<count).map { i in
            let (cpu, mem) = value(i, count)
            return SeriesPoint(
                t: end - span + Double(i) * step,
                cpu: min(99, max(1, cpu)),
                mem: min(99, max(1, mem)),
                disk: nil, temp: nil, rx: nil, tx: nil
            )
        }
    }
}

extension DetailBag {
    static let empty = try! JSONDecoder().decode(DetailBag.self, from: Data("{}".utf8))
}
