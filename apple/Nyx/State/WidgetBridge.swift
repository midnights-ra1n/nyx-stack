import Foundation

#if os(iOS)
import WidgetKit
#endif

/// Turns the app's state into the small snapshot the widgets read. Kept out of the store so
/// the mapping lives in one place, and a no-op on the platforms without Home Screen widgets.
enum WidgetBridge {
    static func update(overview: Overview?, hosts: [Host], alerts: [AlertRecord], probes: [Probe]) {
        #if os(iOS)
        guard let overview else { return }
        let lines = hosts
            .filter(\.isOnline)
            .sorted { ($0.cpu ?? 0) > ($1.cpu ?? 0) }
            .prefix(6)
            .map {
                WidgetSnapshot.HostLine(
                    id: $0.id,
                    name: $0.name,
                    cpu: $0.cpu ?? 0,
                    mem: $0.mem ?? 0,
                    level: $0.status,
                    guest: $0.kind != "physical" && $0.kind != "proxmox"
                )
            }
        let alertLines = alerts
            .filter { $0.level == .crit || $0.level == .warn }
            .prefix(4)
            .map { WidgetSnapshot.AlertLine(id: $0.id, message: $0.message, level: $0.severity, host: $0.host) }
        WidgetSnapshot(
            updated: Date(),
            hostsOnline: overview.hostsOnline,
            hostsTotal: overview.hostsTotal,
            alerts: overview.alerts,
            alertsCrit: overview.alertsCrit,
            containersRunning: overview.containersRunning,
            containersTotal: overview.containersTotal,
            cpu: overview.cpu,
            mem: overview.mem,
            probesDown: probes.filter { $0.up == false }.count,
            probesTotal: probes.count,
            hosts: Array(lines),
            alertLines: Array(alertLines)
        ).save()
        // Without this the widget keeps what it read at its last timeline refresh, up to 15 minutes old.
        WidgetCenter.shared.reloadAllTimelines()
        WatchBridge.shared.push()
        #endif
    }

    static func clear() {
        #if os(iOS)
        WidgetSnapshot.clear()
        WidgetCenter.shared.reloadAllTimelines()
        WatchBridge.shared.push()
        #endif
    }
}
