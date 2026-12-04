import Foundation
import Observation

enum RangeChoice: String, CaseIterable, Hashable {
    case hour = "1h"
    case day = "24h"
    case week = "7d"
    case month = "30d"

    var label: String {
        switch self {
        case .hour: return "1 h"
        case .day: return "24 h"
        case .week: return "7 j"
        case .month: return "30 j"
        }
    }
}

/// Everything the app reads, in one observable place. Each tab shares it, so a refresh
/// updates the overview, the host list and the charts together.
@MainActor
@Observable
final class NyxStore {
    enum Phase {
        case loading, onboarding, login, ready
    }

    // Session
    var phase: Phase = .loading
    var server: String = ""
    var managerServer: String = ""
    var email: String?
    var needsSetup = false
    var isDemo = false
    var isBusy = false
    var isLoading = false
    var errorMessage: String?
    var lastUpdated: Date?

    // Data
    var overview: Overview?
    var hosts: [Host] = []
    var probes: [Probe] = []
    var mapNodes: [MapNode] = []
    var alerts: [AlertRecord] = []
    var fleetSeries: [SeriesPoint] = []
    var hostSeries: [String: [SeriesPoint]] = [:]
    var manager: ManagerOverview?
    var tasks: [NyxTask] = []

    // Preferences
    var selectedRange: RangeChoice = .day
    var refreshSeconds: Int = 15
    var showSettings = false

    @ObservationIgnored private var bootstrapped = false
    @ObservationIgnored private let defaults = UserDefaults.standard

    private enum Keys {
        static let server = "nyx.server"
        static let manager = "nyx.manager"
        static let refresh = "nyx.refresh"
        static let demo = "nyx.demo"
        static let range = "nyx.range"
    }

    init() {
        server = defaults.string(forKey: Keys.server) ?? ""
        managerServer = defaults.string(forKey: Keys.manager) ?? ""
        isDemo = defaults.bool(forKey: Keys.demo)
        refreshSeconds = defaults.object(forKey: Keys.refresh) as? Int ?? 15
        if let raw = defaults.string(forKey: Keys.range), let range = RangeChoice(rawValue: raw) {
            selectedRange = range
        }
    }

    // MARK: Clients

    var api: NyxClient? { NyxClient(server) }
    var managerAPI: NyxClient? { NyxClient(managerServer) }

    static func normalize(_ raw: String) -> String {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return "" }
        text = text.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if !text.contains("://") { text = "http://" + text }
        return text
    }

    // MARK: Lifecycle

    func bootstrap() async {
        guard !bootstrapped else { return }
        bootstrapped = true
        if isDemo {
            loadDemo()
            phase = .ready
            return
        }
        guard !server.isEmpty else {
            phase = .onboarding
            return
        }
        await connect()
    }

    func connect() async {
        errorMessage = nil
        guard let client = api else {
            phase = .onboarding
            return
        }
        phase = .loading
        guard await client.health() else {
            phase = .login
            errorMessage = "Impossible de joindre \(server). Vérifiez l'adresse et le réseau."
            return
        }
        do {
            let status = try await client.status()
            needsSetup = status.needsSetup ?? false
            email = status.email
            if status.email != nil {
                phase = .ready
                await refresh()
            } else {
                phase = .login
            }
        } catch {
            phase = .login
            errorMessage = error.localizedDescription
        }
    }

    func signIn(server rawServer: String, email rawEmail: String, password: String) async {
        errorMessage = nil
        let normalized = Self.normalize(rawServer)
        guard let client = NyxClient(normalized) else {
            errorMessage = "Adresse invalide. Exemple : http://192.168.1.10:8081"
            return
        }
        isBusy = true
        defer { isBusy = false }
        guard await client.health() else {
            errorMessage = "Aucune réponse de \(normalized). Le serveur est-il allumé ?"
            return
        }
        do {
            let status = try await client.login(email: rawEmail.trimmingCharacters(in: .whitespaces), password: password)
            server = normalized
            defaults.set(normalized, forKey: Keys.server)
            email = status.email ?? rawEmail
            isDemo = false
            defaults.set(false, forKey: Keys.demo)
            phase = .ready
            await refresh()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func signOut() async {
        if !isDemo, let api { await api.logout() }
        NyxClient.clearCookies(for: URL(string: Self.normalize(server)))
        reset()
        phase = server.isEmpty ? .onboarding : .login
    }

    func enterDemo() {
        isDemo = true
        defaults.set(true, forKey: Keys.demo)
        errorMessage = nil
        loadDemo()
        phase = .ready
    }

    func leaveDemo() async {
        isDemo = false
        defaults.set(false, forKey: Keys.demo)
        reset()
        if server.isEmpty {
            phase = .onboarding
        } else {
            await connect()
        }
    }

    func saveConnection(server rawServer: String, manager rawManager: String) async {
        let clean = Self.normalize(rawServer)
        let cleanManager = Self.normalize(rawManager)
        server = clean
        managerServer = cleanManager
        defaults.set(clean, forKey: Keys.server)
        defaults.set(cleanManager, forKey: Keys.manager)
        isDemo = false
        defaults.set(false, forKey: Keys.demo)
        await connect()
    }

    func setRefresh(_ seconds: Int) {
        refreshSeconds = seconds
        defaults.set(seconds, forKey: Keys.refresh)
    }

    func setRange(_ range: RangeChoice) {
        guard range != selectedRange else { return }
        selectedRange = range
        defaults.set(range.rawValue, forKey: Keys.range)
        Task { await refreshSeries() }
    }

    private func reset() {
        overview = nil
        hosts = []
        probes = []
        mapNodes = []
        alerts = []
        fleetSeries = []
        hostSeries = [:]
        manager = nil
        tasks = []
        email = nil
        lastUpdated = nil
        errorMessage = nil
        WidgetBridge.clear()
    }

    // MARK: Loading

    func refresh() async {
        guard phase == .ready else { return }
        if isDemo {
            lastUpdated = Date()
            return
        }
        guard let api else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            async let overviewTask: Overview = api.get("/api/overview")
            async let hostsTask: [Host] = api.get("/api/hosts")
            async let probesTask: [Probe] = api.get("/api/probes")
            async let mapTask: [MapNode] = api.get("/api/map")
            let (freshOverview, freshHosts, freshProbes, freshMap) = try await (overviewTask, hostsTask, probesTask, mapTask)

            overview = freshOverview
            hosts = merge(freshHosts, into: hosts)
            probes = freshProbes
            mapNodes = freshMap
            errorMessage = nil
            lastUpdated = Date()

            if let list: AlertList = try? await api.get("/api/c/alerts?filter=open%3Dtrue&sort=-created&perPage=20") {
                alerts = list.items
            }
            WidgetBridge.update(overview: overview, hosts: hosts, alerts: alerts, probes: probes)
            if let mclient = managerAPI {
                if let fresh: ManagerOverview = try? await mclient.get("/api/overview") { manager = fresh }
                if let fresh: [NyxTask] = try? await mclient.get("/api/tasks") { tasks = fresh }
            } else {
                manager = nil
                tasks = []
            }
            await refreshSeries()
        } catch let error as NyxAPIError {
            if case .unauthorized = error {
                await handleUnauthorized()
            } else {
                errorMessage = error.localizedDescription
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func handleUnauthorized() async {
        NyxClient.clearCookies(for: URL(string: Self.normalize(server)))
        reset()
        phase = .login
        errorMessage = "Session expirée. Reconnectez-vous."
    }

    /// A fresh list loses the detail of the host currently open; keep what was read.
    private func merge(_ fresh: [Host], into old: [Host]) -> [Host] {
        fresh.map { new in
            guard let previous = old.first(where: { $0.id == new.id }), previous.disks != nil else { return new }
            var merged = new
            merged.disks = previous.disks
            merged.containers = previous.containers
            merged.smart = previous.smart
            merged.services = previous.services
            merged.updateList = previous.updateList
            return merged
        }
    }

    func refreshSeries() async {
        guard phase == .ready else { return }
        if isDemo {
            fleetSeries = Demo.fleetSeries(range: selectedRange, seed: Double(selectedRange.rawValue.count))
            for host in hosts {
                hostSeries[host.id] = Demo.hostSeries(host, range: selectedRange)
            }
            return
        }
        guard let api else { return }
        if let points: [SeriesPoint] = try? await api.get("/api/series?range=\(selectedRange.rawValue)") {
            fleetSeries = points
        }
    }

    func loadHostSeries(_ id: String) async {
        if isDemo {
            if let host = hosts.first(where: { $0.id == id }) {
                hostSeries[id] = Demo.hostSeries(host, range: selectedRange)
            }
            return
        }
        guard let api else { return }
        if let points: [SeriesPoint] = try? await api.get("/api/series?host=\(id)&range=\(selectedRange.rawValue)") {
            hostSeries[id] = points
        }
    }

    func fetchHost(_ id: String) async {
        if isDemo { return }
        guard let api else { return }
        if let detail: Host = try? await api.get("/api/hosts/\(id)"), let index = hosts.firstIndex(where: { $0.id == id }) {
            hosts[index] = detail
        }
        await loadHostSeries(id)
    }

    // MARK: Actions

    func setTask(_ task: NyxTask, done: Bool) async {
        if isDemo {
            if let index = tasks.firstIndex(where: { $0.id == task.id }) {
                tasks[index].done = done
                tasks[index].status = done ? "done" : "todo"
            }
            return
        }
        guard let client = managerAPI else { return }
        do {
            _ = try await client.send("/api/tasks/\(task.id)", method: "PATCH", json: ["done": done, "status": done ? "done" : "todo"])
            if let index = tasks.firstIndex(where: { $0.id == task.id }) {
                tasks[index].done = done
                tasks[index].status = done ? "done" : "todo"
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func setMuted(_ host: Host, muted: Bool) async {
        if isDemo {
            if let index = hosts.firstIndex(where: { $0.id == host.id }) { hosts[index].muted = muted }
            return
        }
        guard let client = managerAPI ?? api else { return }
        do {
            _ = try await client.send("/api/hosts/\(host.id)", method: "PATCH", json: ["muted": muted])
            if let index = hosts.firstIndex(where: { $0.id == host.id }) { hosts[index].muted = muted }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    // MARK: Demo

    private func loadDemo() {
        overview = Demo.overview
        hosts = Demo.hosts
        probes = Demo.probes
        mapNodes = Demo.mapNodes
        alerts = Demo.alerts
        WidgetBridge.update(overview: overview, hosts: hosts, alerts: alerts, probes: probes)
        manager = Demo.manager
        tasks = Demo.tasks
        fleetSeries = Demo.fleetSeries(range: selectedRange, seed: 1)
        hostSeries = Dictionary(uniqueKeysWithValues: hosts.map { ($0.id, Demo.hostSeries($0, range: selectedRange)) })
        email = "vous@homelab.local"
        lastUpdated = Date()
        neededSetupUpdate()
    }

    private func neededSetupUpdate() {
        needsSetup = false
    }

    // MARK: Derived

    var hostsTreeRoot: [Host] {
        hosts.filter { $0.parent.isEmpty }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    func children(of host: Host) -> [Host] {
        hosts.filter { $0.parent == host.id }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    var criticalAlerts: [AlertRecord] {
        alerts.filter { $0.level == .crit }
    }

    var hostKinds: [KindCount] {
        Dictionary(grouping: hosts, by: { $0.displayKind })
            .map { KindCount(kind: $0.key, count: $0.value.count) }
            .sorted { $0.count > $1.count }
    }
}
