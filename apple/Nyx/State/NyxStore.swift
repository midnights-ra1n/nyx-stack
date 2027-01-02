import Foundation
import Observation

enum RangeChoice: String, CaseIterable, Hashable {
    case hour = "1h"
    case day = "24h"
    case week = "7d"
    case month = "30d"

    var label: String {
        switch self {
        case .hour: return String(localized: "1 h")
        case .day: return String(localized: "24 h")
        case .week: return String(localized: "7 j")
        case .month: return String(localized: "30 j")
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

    // Session. Either server may be missing: Nyx runs with the monitor alone, the manager
    // alone, or both.
    var phase: Phase = .loading
    /// The monitor's address.
    var server: String = ""
    var managerServer: String = ""
    /// Servers set here whose session is missing or that did not answer.
    var signedOut: Set<ServerRole> = []
    /// A server found on the network (the manager's link, the other default port) that still
    /// needs a sign-in: the card that links it starts with this address.
    var suggested: [ServerRole: String] = [:]
    /// What failed when linking a server from its card.
    var linkError: String?
    var email: String?
    var needsSetup = false
    /// The account asks for a code after its password: the sign-in cards show a field for it.
    var codeAsked = false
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
    var hardware: [InventoryItem] = []
    var virtuals: [InventoryItem] = []
    /// A record to show above every tab: from a list, a scanned label or a `nyx://` link.
    var openedItem: ItemRef?

    // Preferences
    var selectedRange: RangeChoice = .day
    var refreshSeconds: Int = 15
    var showSettings = false
    /// The tab on screen; the overview's tiles and links move it.
    var tab: AppTab = .overview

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

    var hasMonitor: Bool { !server.isEmpty && !signedOut.contains(.monitor) }
    var hasManager: Bool { !managerServer.isEmpty && !signedOut.contains(.manager) }
    var api: NyxClient? { hasMonitor ? NyxClient(server) : nil }
    var managerAPI: NyxClient? { hasManager ? NyxClient(managerServer) : nil }
    var hasAnyServer: Bool { !server.isEmpty || !managerServer.isEmpty }
    /// Whether a server's screens are offered: set up here, signed in or not.
    var showsMonitor: Bool { isDemo || !server.isEmpty }
    var showsManager: Bool { isDemo || !managerServer.isEmpty }

    func address(_ role: ServerRole) -> String {
        role == .monitor ? server : managerServer
    }

    /// Files `url` as `role`; the other field loses it if it held the same address.
    private func setAddress(_ role: ServerRole, _ url: String) {
        if role == .monitor { server = url } else { managerServer = url }
        if !url.isEmpty, address(role.other) == url { setAddress(role.other, "") }
        defaults.set(server, forKey: Keys.server)
        defaults.set(managerServer, forKey: Keys.manager)
    }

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
        guard hasAnyServer else {
            phase = .onboarding
            return
        }
        await connect()
    }

    /// Opens the saved servers with their sessions. An address saved in the wrong field (the
    /// manager as the monitor) moves to the right one, and a missing server is looked for.
    func connect() async {
        errorMessage = nil
        phase = .loading
        var found: [ServerRole: String] = [:]
        var out: Set<ServerRole> = []
        for slot in ServerRole.allCases {
            let url = address(slot)
            guard !url.isEmpty, let client = NyxClient(url) else { continue }
            guard await client.health() else {
                out.insert(slot)
                errorMessage = String(localized: "Impossible de joindre \(url). Vérifiez l'adresse et le réseau.")
                continue
            }
            guard let status = try? await client.status(), status.email != nil else {
                out.insert(slot)
                continue
            }
            email = status.email
            found[await client.role() ?? slot] = url
        }
        for (role, url) in found {
            setAddress(role, url)
            out.remove(role)
        }
        signedOut = out.filter { !address($0).isEmpty }
        guard !found.isEmpty else {
            phase = hasAnyServer ? .login : .onboarding
            return
        }
        await joinMissing(email: email ?? "", password: nil)
        phase = .ready
        await refresh()
    }

    /// Signs in to the address typed, whichever server it is, then to the other one when it
    /// can be found and the same account opens it.
    func signIn(server rawServer: String, email rawEmail: String, password: String, code: String = "") async {
        errorMessage = nil
        let normalized = Self.normalize(rawServer)
        guard let client = NyxClient(normalized) else {
            errorMessage = "Adresse invalide. Exemple : http://192.168.1.10:8081"
            return
        }
        isBusy = true
        defer { isBusy = false }
        guard await client.health() else {
            errorMessage = String(localized: "Aucune réponse de \(normalized). Le serveur est-il allumé ?")
            return
        }
        let login = rawEmail.trimmingCharacters(in: .whitespaces)
        do {
            let status = try await client.login(email: login, password: password, code: code)
            codeAsked = false
            guard let role = await client.role() else {
                errorMessage = String(localized: "Ce serveur répond mais n'est ni un monitoring ni un manager Nyx.")
                return
            }
            setAddress(role, normalized)
            signedOut.remove(role)
            email = status.email ?? login
            isDemo = false
            defaults.set(false, forKey: Keys.demo)
            await joinMissing(email: login, password: password)
            phase = .ready
            await refresh()
        } catch {
            if (error as? NyxAPIError)?.asksCode == true { codeAsked = true }
            errorMessage = error.localizedDescription
        }
    }

    /// Looks for the server that is missing or signed out: the address already saved, the
    /// monitor the manager is linked to, then the other default port of the same machine.
    /// One that opens with the session or the password is linked; one that does not is
    /// suggested in its card.
    private func joinMissing(email: String, password: String?) async {
        for role in ServerRole.allCases where address(role).isEmpty || signedOut.contains(role) {
            var candidates: [String] = []
            if !address(role).isEmpty { candidates.append(address(role)) }
            if role == .monitor, let manager = managerAPI, let link = await manager.linkedMonitor() {
                candidates.append(Self.normalize(link))
            }
            for known in [server, managerServer] where !known.isEmpty && !signedOut.contains(known == server ? .monitor : .manager) {
                if let sibling = NyxClient.sibling(of: known) { candidates.append(sibling) }
            }
            for url in candidates where url != address(role.other) {
                guard let client = NyxClient(url), await client.health() else { continue }
                var open = (try? await client.status())?.email != nil
                if !open, let password, !email.isEmpty {
                    open = (try? await client.login(email: email, password: password)) != nil
                }
                guard open else {
                    if suggested[role] == nil { suggested[role] = url }
                    continue
                }
                if await client.role() == role {
                    setAddress(role, url)
                    signedOut.remove(role)
                    suggested[role] = nil
                    break
                }
            }
        }
    }

    /// The card of a missing server: its address, and the account when it is not the same.
    func link(_ role: ServerRole, address raw: String, email rawEmail: String, password: String, code: String = "") async {
        linkError = nil
        let url = Self.normalize(raw)
        guard let client = NyxClient(url) else {
            linkError = "Adresse invalide. Exemple : http://192.168.1.10:\(role == .monitor ? 8081 : 8082)"
            return
        }
        isBusy = true
        defer { isBusy = false }
        guard await client.health() else {
            linkError = String(localized: "Aucune réponse de \(url). Le serveur est-il allumé ?")
            return
        }
        if (try? await client.status())?.email == nil {
            guard !password.isEmpty else {
                linkError = String(localized: "Saisissez le mot de passe de ce serveur.")
                return
            }
            do {
                _ = try await client.login(email: rawEmail.trimmingCharacters(in: .whitespaces), password: password, code: code)
                codeAsked = false
            } catch {
                if (error as? NyxAPIError)?.asksCode == true { codeAsked = true }
                linkError = error.localizedDescription
                return
            }
        }
        guard let actual = await client.role() else {
            linkError = String(localized: "Ce serveur répond mais n'est ni un monitoring ni un manager Nyx.")
            return
        }
        guard actual == role else {
            linkError = String(localized: "Cette adresse est celle du \(actual.label), pas du \(role.label).")
            return
        }
        setAddress(role, url)
        signedOut.remove(role)
        suggested[role] = nil
        await refresh()
    }

    func signOut() async {
        if !isDemo {
            for client in [NyxClient(server), NyxClient(managerServer)].compactMap({ $0 }) { await client.logout() }
        }
        for url in [server, managerServer] where !url.isEmpty {
            NyxClient.clearCookies(for: URL(string: url))
        }
        reset()
        phase = hasAnyServer ? .login : .onboarding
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
        if hasAnyServer {
            await connect()
        } else {
            phase = .onboarding
        }
    }

    /// From Settings: the two addresses as typed. `connect` files each by what it is.
    func saveConnection(server rawServer: String, manager rawManager: String) async {
        server = Self.normalize(rawServer)
        managerServer = Self.normalize(rawManager)
        if server == managerServer { managerServer = "" }
        defaults.set(server, forKey: Keys.server)
        defaults.set(managerServer, forKey: Keys.manager)
        suggested = [:]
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
        hardware = []
        virtuals = []
        openedItem = nil
        email = nil
        lastUpdated = nil
        errorMessage = nil
        linkError = nil
        signedOut = []
        suggested = [:]
        WidgetBridge.clear()
    }

    // MARK: Loading

    func refresh() async {
        guard phase == .ready else { return }
        if isDemo {
            lastUpdated = Date()
            return
        }
        isLoading = true
        defer { isLoading = false }
        errorMessage = nil
        // Side by side: one slow server does not hold the other back.
        async let monitor: Void = refreshMonitor()
        async let manager: Void = refreshManager()
        _ = await (monitor, manager)
        lastUpdated = Date()
        if !hasMonitor && !hasManager {
            reset()
            phase = .login
            errorMessage = String(localized: "Session expirée. Reconnectez-vous.")
        }
    }

    /// Leaves `phase` alone: the watch can wake the app away from the servers, and the next
    /// opening must still start from the saved session, not from a failed one.
    func refreshForWatch() async {
        guard !isDemo else { return }
        await refreshMonitor()
    }

    private func refreshMonitor() async {
        guard let api else {
            overview = nil
            hosts = []
            probes = []
            mapNodes = []
            alerts = []
            fleetSeries = []
            return
        }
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
            if let list: AlertList = try? await api.get("/api/c/alerts?filter=open%3Dtrue&sort=-created&perPage=20") {
                alerts = list.items
            }
            WidgetBridge.update(overview: overview, hosts: hosts, alerts: alerts, probes: probes)
            await refreshSeries()
        } catch NyxAPIError.unauthorized {
            signedOut.insert(.monitor)
            NyxClient.clearCookies(for: URL(string: server))
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func refreshManager() async {
        guard let client = managerAPI else {
            manager = nil
            tasks = []
            hardware = []
            virtuals = []
            return
        }
        do {
            async let overviewTask: ManagerOverview = client.get("/api/overview")
            async let tasksTask: [NyxTask] = client.get("/api/tasks")
            async let hardwareTask: InventoryList = client.get("/api/c/hardware?sort=name&perPage=500")
            async let virtualTask: InventoryList = client.get("/api/c/virtual_assets?sort=name&perPage=500")
            let (freshOverview, freshTasks, freshHardware, freshVirtual) = try await (overviewTask, tasksTask, hardwareTask, virtualTask)
            manager = freshOverview
            tasks = freshTasks
            hardware = freshHardware.items
            virtuals = freshVirtual.items
        } catch NyxAPIError.unauthorized {
            signedOut.insert(.manager)
            manager = nil
            tasks = []
            hardware = []
            virtuals = []
            NyxClient.clearCookies(for: URL(string: managerServer))
        } catch {
            errorMessage = errorMessage ?? error.localizedDescription
        }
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

    // MARK: Inventory

    func items(_ kind: InventoryKind) -> [InventoryItem] {
        kind == .hardware ? hardware : virtuals
    }

    func item(_ ref: ItemRef) -> InventoryItem? {
        items(ref.kind).first { $0.id == ref.recordID }
    }

    /// The record, fresh from the manager; the listed copy in the demo.
    func fetchItem(_ ref: ItemRef) async throws -> InventoryItem {
        if isDemo, let item = item(ref) { return item }
        guard let client = managerAPI else { throw NyxAPIError.unauthorized }
        return try await client.get("/api/c/\(ref.kind.collection)/\(ref.recordID)")
    }

    /// The record's page on the manager, as its label's QR code holds it.
    func webURL(_ ref: ItemRef) -> URL? {
        guard !managerServer.isEmpty else { return nil }
        return URL(string: "\(managerServer)/\(ref.kind.webPath)/\(ref.recordID)")
    }

    /// Opens a scanned label or a `nyx://` link; false when it names no record.
    @discardableResult
    func open(_ url: URL) -> Bool {
        guard let ref = NyxLink.item(from: url) else { return false }
        openedItem = ref
        return true
    }

    /// The monitored host that is this record, by name or hostname, when the servers are linked.
    func host(for item: InventoryItem) -> Host? {
        let names = [item["name"], item["hostname"]].map { $0.lowercased() }.filter { !$0.isEmpty }
        return hosts.first { names.contains($0.name.lowercased()) }
    }

    /// The guests that run on a device, by the name in their "Runs on" field.
    func guests(of item: InventoryItem) -> [InventoryItem] {
        let name = item["name"].lowercased()
        return virtuals.filter { $0["parent"].lowercased() == name }
    }

    func device(named name: String) -> InventoryItem? {
        hardware.first { $0["name"].lowercased() == name.lowercased() }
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

    func checkUpdates(_ host: Host) async {
        if isDemo { return }
        guard let api else { return }
        _ = try? await api.send("/api/hosts/\(host.id)/command", method: "POST", json: ["action": "check_updates"])
        await fetchHost(host.id)
    }

    func updateHost(_ host: Host) async {
        if isDemo { return }
        guard let api else { return }
        // A host may ask for a sudo password, which only the web interface seals: the server says so.
        do {
            _ = try await api.send("/api/hosts/\(host.id)/command", method: "POST", json: ["action": "update_system"])
        } catch {
            errorMessage = error.localizedDescription
        }
        await fetchHost(host.id)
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
        hardware = Demo.hardware
        virtuals = Demo.virtuals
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
