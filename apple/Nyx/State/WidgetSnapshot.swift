import Foundation

/// What the Home Screen widgets show. The app writes it after every refresh into the shared
/// app group; the widgets only read it, so they never need the session or the network.
/// `WatchBridge` sends the same one to the Apple Watch.
struct WidgetSnapshot: Codable {
    struct HostLine: Codable, Identifiable {
        var id: String
        var name: String
        var cpu: Double
        var mem: Double
        var level: String
        var guest: Bool
    }

    struct AlertLine: Codable, Identifiable {
        var id: String
        var message: String
        var level: String
        var host: String
    }

    var updated: Date
    var hostsOnline: Int
    var hostsTotal: Int
    var alerts: Int
    var alertsCrit: Int
    var containersRunning: Int
    var containersTotal: Int
    var cpu: Double
    var mem: Double
    var probesDown: Int
    var probesTotal: Int
    var hosts: [HostLine]
    var alertLines: [AlertLine]

    static let suiteName = "group.fr.ngrt.nyx"
    static let key = "nyx.widget.snapshot"

    static func data() -> Data? {
        UserDefaults(suiteName: suiteName)?.data(forKey: key)
    }

    static func load() -> WidgetSnapshot? {
        data().flatMap { try? JSONDecoder().decode(WidgetSnapshot.self, from: $0) }
    }

    func save() {
        guard let data = try? JSONEncoder().encode(self) else { return }
        UserDefaults(suiteName: Self.suiteName)?.set(data, forKey: Self.key)
    }

    static func clear() {
        UserDefaults(suiteName: suiteName)?.removeObject(forKey: key)
    }

    /// A believable one, only for the widget gallery before the app has run.
    static var placeholder: WidgetSnapshot {
        WidgetSnapshot(
            updated: Date(),
            hostsOnline: 9, hostsTotal: 11, alerts: 2, alertsCrit: 0,
            containersRunning: 24, containersTotal: 27, cpu: 38, mem: 54,
            probesDown: 0, probesTotal: 6,
            hosts: [
                HostLine(id: "pve", name: "pve-01", cpu: 62, mem: 71, level: "ok", guest: false),
                HostLine(id: "nas", name: "nas", cpu: 41, mem: 58, level: "ok", guest: false),
                HostLine(id: "web", name: "web-01", cpu: 28, mem: 34, level: "warn", guest: true),
            ],
            alertLines: [
                AlertLine(id: "a", message: String(localized: "Température élevée sur pve-01"), level: "warn", host: "pve-01"),
            ]
        )
    }
}
