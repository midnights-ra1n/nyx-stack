import Foundation

// MARK: - Session

struct AuthStatus: Decodable {
    var email: String?
    var needsSetup: Bool?
    var passkeys: Bool?
    var https: Bool?
    var linked: Bool?
    var embedded: Bool?
    var databaseSetup: Bool?
}

// MARK: - Monitor

struct HostIssue: Decodable, Hashable {
    var level: String = ""
    var message: String = ""
}

struct Host: Decodable, Identifiable, Hashable {
    var id: String = ""
    var name: String = ""
    var kind: String = "physical"
    var parent: String = ""
    var vmid: Int = 0
    var guestVmid: Int = 0
    var ip: String = ""
    var hostname: String = ""
    var os: String = ""
    var kernel: String = ""
    var arch: String = ""
    var agentVersion: String = ""
    var pveNode: String = ""
    var muted: Bool = false
    var mcpHidden: Bool = false
    var tags: StringList?
    var lastSeen: Int64 = 0
    var status: String = "off"
    var installed: Bool = false
    var oci: Bool = false
    var rebootRequired: Bool = false
    var agentOutdated: Bool = false

    var cpu: Double?
    var mem: Double?
    var swap: Double?
    var disk: Double?
    var temp: Double?
    var uptimeS: Double?
    var rx: Double?
    var tx: Double?

    var updates: Int = 0
    var security: Int = 0
    var containersRunning: Int = 0
    var containersTotal: Int = 0
    var servicesRunning: Int = 0
    var servicesFailed: Int = 0
    var servicesTotal: Int = 0

    var issues: [HostIssue]?
    var guests: [Guest]?

    // Present on a host's detail only.
    var disks: [Disk]?
    var containers: [ContainerInfo]?
    var smart: [SmartDisk]?
    var updateList: [SystemUpdate]?
    var services: [ServiceInfo]?
    var alerting: Alerting?

    var level: NyxLevel { NyxLevel(status) }
    var tagList: [String] { tags?.values ?? [] }
    var isOnline: Bool { level != .off }

    var displayKind: String {
        if kind == "vm" && (vmid > 0 || guestVmid > 0) { return "ct" }
        return kind
    }
}

/// `tags` reaches us either as a list or as a comma separated string.
struct StringList: Decodable, Hashable {
    var values: [String]

    init(_ values: [String]) { self.values = values }

    init(from decoder: Decoder) throws {
        let single = try decoder.singleValueContainer()
        if let list = try? single.decode([String].self) {
            values = list
        } else if let text = try? single.decode(String.self) {
            values = text.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        } else {
            values = []
        }
    }
}

struct Guest: Decodable, Identifiable, Hashable {
    var vmid: Int = 0
    var name: String = ""
    var kind: String = ""
    var status: String = ""
    var node: String = ""
    var oci: Bool = false
    var os: String = ""
    var ip: String = ""
    var uptimeS: Double = 0
    var cpuPct: Double = 0
    var memUsed: Double = 0
    var memTotal: Double = 0
    var diskUsed: Double = 0
    var diskTotal: Double = 0

    var id: Int { vmid }
    var running: Bool { status == "running" }
}

struct Disk: Decodable, Identifiable, Hashable {
    var mount: String = ""
    var used: Double = 0
    var total: Double = 0
    var fs: String = ""
    var device: String = ""

    var id: String { mount + device }
    var pct: Double { Fmt.percentOfCapacity(used, total) }
}

struct ContainerInfo: Decodable, Identifiable, Hashable {
    var name: String = ""
    var image: String = ""
    var state: String = ""
    var status: String = ""
    var id: String = ""
    var cpuPct: Double = 0
    var memUsed: Double = 0
    var memLimit: Double = 0
    var memPct: Double = 0

    var ident: String { id.isEmpty ? name : id + name }
    var running: Bool { state == "running" }
}

struct SmartDisk: Decodable, Identifiable, Hashable {
    var device: String = ""
    var model: String = ""
    var health: String = ""
    var lifeLeftPct: Int?
    var tempC: Int?
    var powerOnHours: Double?
    var reason: String = ""
    var kind: String = ""
    var serial: String = ""
    var capacity: Double?
    var badSectors: Double = 0
    var powerCycles: Double?
    var writtenBytes: Double?

    var id: String { device + serial }
    var level: NyxLevel {
        switch health.lowercased() {
        case "ok", "passed", "good": return .ok
        case "warn", "warning", "caution": return .warn
        case "crit", "critical", "failed", "bad": return .crit
        default: return .off
        }
    }

    var healthLabel: String {
        switch level {
        case .ok: return String(localized: "Sain")
        case .warn: return String(localized: "À surveiller")
        case .crit: return String(localized: "Critique")
        case .off: return String(localized: "Inconnu")
        case .info: return String(localized: "Info")
        }
    }
}

struct SystemUpdate: Decodable, Identifiable, Hashable {
    var name: String = ""
    var from: String = ""
    var to: String = ""
    var security: Bool = false

    var id: String { name + to }
}

struct ServiceInfo: Decodable, Identifiable, Hashable {
    var name: String = ""
    var active: String = ""
    var sub: String = ""
    var description: String = ""

    var id: String { name }
    var level: NyxLevel {
        if active == "failed" { return .crit }
        if active == "active" || sub == "running" { return .ok }
        return .off
    }
}

struct MaintenanceSettings: Decodable, Hashable {
    var checkFrequency: String = "daily"
    var checkDays: String = ""
    var checkHour: Int = 4
    var autoInstall: Bool = false
    var agentAutoUpdate: Bool = true
    var agentBeta: Bool = false
    var cveLookup: Bool = false
    var retentionDays: Int = 30
}

struct Alerting: Decodable, Hashable {
    var checks: [String]?
    var warn: Double = 0
    var crit: Double = 0
    var tempWarn: Double = 0
    var tempCrit: Double = 0
    var offlineMin: Int = 0
    var ignore: [String]?
}

struct Overview: Decodable {
    var hostsOnline: Int = 0
    var hostsTotal: Int = 0
    var alerts: Int = 0
    var alertsCrit: Int = 0
    var hostsToUpdate: Int = 0
    var containersRunning: Int = 0
    var containersTotal: Int = 0
    var availability7D: Double?
    var cpu: Double = 0
    var mem: Double = 0
    var storage: [StorageDisk]?
    var thresholds: Thresholds?
}

struct Thresholds: Decodable, Hashable {
    var warn: Double = 75
    var crit: Double = 90
    var tempWarn: Double?
    var tempCrit: Double?
}

struct KindCount: Identifiable, Hashable {
    var kind: String
    var count: Int

    var id: String { kind }
}

struct StorageDisk: Decodable, Identifiable, Hashable {
    var host: String = ""
    var hostId: String = ""
    var mount: String = ""
    var used: Double = 0
    var total: Double = 0
    var pct: Double = 0

    var id: String { hostId + mount }
}

struct Probe: Decodable, Identifiable, Hashable {
    var id: String = ""
    var name: String = ""
    var type: String = ""
    var target: String = ""
    var up: Bool?
    var latencyMs: Double = 0
    var message: String = ""
    var certDays: Int?
    var warnDays: Int = 21
    var muted: Bool = false
    var history: [Bool]?
    var uptime90D: Double?
    var intervalS: Int?
    var readings: [ProbeReading]?

    var level: NyxLevel {
        guard let up else { return .off }
        if !up { return .crit }
        // A watched certificate turns a healthy probe into a warning by itself.
        if let certDays, certDays <= warnDays { return certDays <= 7 ? .crit : .warn }
        return .ok
    }

    var typeLabel: String {
        switch type {
        case "ping": return String(localized: "ICMP")
        case "http", "https": return String(localized: "Web")
        case "dns": return String(localized: "DNS")
        case "cert": return String(localized: "TLS")
        case "snmp": return String(localized: "SNMP")
        default: return type.uppercased()
        }
    }

    var typeIcon: String {
        switch type {
        case "ping": return "dot.radiowaves.left.and.right"
        case "http", "https": return "globe"
        case "dns": return "network"
        case "cert": return "lock.shield.fill"
        case "snmp": return "point.3.connected.trianglepath.dotted"
        default: return "waveform.path.ecg"
        }
    }
}

struct ProbeReading: Decodable, Identifiable, Hashable {
    var label: String = ""
    var value: Double?
    var unit: String = ""
    var level: String = ""

    var id: String { label }
}

struct AlertRecord: Decodable, Identifiable, Hashable {
    var id: String = ""
    var message: String = ""
    var severity: String = "warn"
    var created: String = ""
    var host: String = ""
    var open: Bool = true

    var level: NyxLevel { NyxLevel(severity) }
}

struct AlertList: Decodable {
    var items: [AlertRecord] = []
    var totalItems: Int = 0
}

struct MapNode: Decodable, Identifiable, Hashable {
    var id: String = ""
    var label: String = ""
    var state: String = "ok"
    var type: String = ""
    var parent: Int?
    var x: Double?
    var y: Double?
    var link: String?
    var detail: DetailBag?

    var level: NyxLevel { NyxLevel(state) }
}

/// The key/value figures a map node carries, whatever their JSON types.
struct DetailBag: Decodable, Hashable {
    var values: [(String, String)] = []

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: AnyKey.self)
        for key in container.allKeys {
            if let text = try? container.decode(String.self, forKey: key), !text.isEmpty {
                values.append((key.stringValue, text))
            } else if let number = try? container.decode(Double.self, forKey: key) {
                values.append((key.stringValue, Fmt.number(number, digits: 0)))
            } else if let flag = try? container.decode(Bool.self, forKey: key) {
                values.append((key.stringValue, flag ? "oui" : "non"))
            }
        }
        values.sort { $0.0 < $1.0 }
    }

    static func == (lhs: DetailBag, rhs: DetailBag) -> Bool { lhs.values.map(\.0) == rhs.values.map(\.0) }
    func hash(into hasher: inout Hasher) { hasher.combine(values.map(\.0)) }
}

struct AnyKey: CodingKey {
    var stringValue: String
    var intValue: Int?
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { self.intValue = intValue; self.stringValue = "\(intValue)" }
}

// MARK: - Series

struct SeriesPoint: Decodable, Identifiable, Hashable {
    var t: Double = 0
    var cpu: Double?
    var mem: Double?
    var disk: Double?
    var temp: Double?
    var rx: Double?
    var tx: Double?

    var id: Double { t }
    var date: Date { Date(timeIntervalSince1970: t) }
}

struct ProbeSeriesPoint: Decodable, Identifiable, Hashable {
    var t: Double = 0
    var v: Double = 0

    var id: Double { t }
    var date: Date { Date(timeIntervalSince1970: t) }
}

// MARK: - Manager

struct ManagerOverview: Decodable {
    var categories: [InventoryCategory] = []
    var addresses: Int = 0
    var vlans: Int = 0
    var runningDeploys: Int = 0
    var hardware: Int = 0
    var virtual: Int = 0
    var openTasks: Int = 0
    var openInterventions: Int = 0
    var subnets: [Subnet] = []
    var conflicts: [IpamConflict] = []
    var tasks: [NyxTask] = []
    var deployments: [Deployment] = []
    var linked: Bool = false
}

struct InventoryCategory: Decodable, Identifiable, Hashable {
    var name: String = ""
    var total: Int = 0
    var inService: Int = 0

    var id: String { name }
}

struct Subnet: Decodable, Identifiable, Hashable {
    var id: String = ""
    var name: String = ""
    var cidr: String = ""
    var vlan: Int?
    var gateway: String = ""
    var section: String = ""
    var vrf: String = ""
    var location: String = ""
    var threshold: Double = 0
    var used: Int = 0
    var capacity: String = ""
    var pct: Double = 0
    var depth: Int = 0
}

struct IpamConflict: Decodable, Identifiable, Hashable {
    var severity: String = "warn"
    var message: String = ""
    var kind: String = ""
    var address: String = ""

    var id: String { message }
    var level: NyxLevel { NyxLevel(severity) }
}

struct NyxTask: Decodable, Identifiable, Hashable {
    var id: String = ""
    var title: String = ""
    var description: String = ""
    var due: String = ""
    var done: Bool = false
    var status: String = "todo"
    var tags: String = ""

    var level: NyxLevel {
        if done || status == "done" { return .ok }
        if status == "cancelled" { return .off }
        guard let date = Fmt.date(due) else { return .info }
        if date < Date() { return .crit }
        return .warn
    }

    var tagList: [String] {
        tags.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }
}

struct Deployment: Decodable, Identifiable, Hashable {
    var id: String = ""
    var name: String = ""
    var title: String = ""
    var status: String = ""
    var due: String = ""
    var created: String = ""

    enum CodingKeys: String, CodingKey {
        case id, name, title, status, due, created
    }

    init(id: String = "", name: String = "", title: String = "", status: String = "", due: String = "", created: String = "") {
        self.id = id
        self.name = name
        self.title = title
        self.status = status
        self.due = due
        self.created = created
    }

    /// A manager record may carry a name, a title, or neither.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decodeIfPresent(String.self, forKey: .id) ?? ""
        name = try container.decodeIfPresent(String.self, forKey: .name) ?? ""
        title = try container.decodeIfPresent(String.self, forKey: .title) ?? ""
        status = try container.decodeIfPresent(String.self, forKey: .status) ?? ""
        due = try container.decodeIfPresent(String.self, forKey: .due) ?? ""
        created = try container.decodeIfPresent(String.self, forKey: .created) ?? ""
    }

    var displayName: String { name.isEmpty ? (title.isEmpty ? String(localized: "Déploiement") : title) : name }
    var level: NyxLevel {
        switch status {
        case "running", "doing": return .info
        case "done": return .ok
        case "failed": return .crit
        default: return .warn
        }
    }
}
