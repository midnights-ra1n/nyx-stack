import SwiftUI

/// The Réseau tab of a manager on its own; with the monitor alongside, the same content is a
/// part of the Inventaire tab.
struct NetworkView: View {
    @Environment(NyxStore.self) private var store

    var body: some View {
        @Bindable var store = store
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    if !store.hasManager && !store.isDemo {
                        LinkServerRow(role: .manager)
                    }
                    NetworkContent()
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, NyxMetrics.bottomInset)
            }
            .scrollIndicators(.hidden)
            .background(NyxBackdrop())
            .navigationTitle("Réseau")
            .nyxTitle(inline: false)
            .refreshable { await store.refresh() }
            .toolbar { SettingsToolbar(isPresented: $store.showSettings) }
        }
    }
}

/// Subnets with their fill, the conflicts the manager found, and the figures of the IPAM.
struct NetworkContent: View {
    @Environment(NyxStore.self) private var store

    private var manager: ManagerOverview? { store.manager }

    var body: some View {
        VStack(spacing: 14) {
            HStack(spacing: 12) {
                StatTile(label: String(localized: "Sous-réseaux"), value: "\(manager?.subnets.count ?? 0)", sub: String(localized: "\(manager?.vlans ?? 0) VLAN"), icon: "network", level: .ok, tint: NyxColor.info)
                StatTile(label: String(localized: "Adresses"), value: "\(manager?.addresses ?? 0)", sub: conflictsText, icon: "number", level: conflictLevel, tint: NyxColor.ok)
            }
            subnets
            ConflictsCard(conflicts: manager?.conflicts ?? [])
        }
    }

    private var conflictsText: String {
        let n = manager?.conflicts.count ?? 0
        return n == 0 ? String(localized: "Aucun conflit") : String(localized: "\(n) conflit\(n > 1 ? "s" : "")")
    }

    private var conflictLevel: NyxLevel {
        let all = manager?.conflicts ?? []
        if all.contains(where: { $0.level == .crit }) { return .crit }
        return all.isEmpty ? .ok : .warn
    }

    private var subnets: some View {
        Card(title: String(localized: "Sous-réseaux"), icon: "point.3.connected.trianglepath.dotted", tint: NyxColor.info) {
            if let list = manager?.subnets, !list.isEmpty {
                VStack(spacing: 16) {
                    ForEach(list) { subnet in
                        SubnetRow(subnet: subnet)
                    }
                }
            } else {
                EmptyNote(icon: "network", text: String(localized: "Aucun sous-réseau enregistré."))
            }
        }
    }
}

struct SubnetRow: View {
    var subnet: Subnet

    private var level: NyxLevel {
        let threshold = subnet.threshold > 0 ? subnet.threshold : 80
        return subnet.pct >= threshold ? .crit : subnet.pct >= threshold - 15 ? .warn : .ok
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(subnet.name.isEmpty ? subnet.cidr : subnet.name)
                    .scaledFont(size: 14, weight: .semibold)
                    .foregroundStyle(NyxColor.fg)
                    .lineLimit(1)
                Spacer(minLength: 6)
                if let vlan = subnet.vlan, vlan > 0 {
                    TagPill(text: String(localized: "VLAN \(vlan)"), tint: NyxColor.info)
                }
            }
            HStack {
                Text(subnet.cidr)
                    .scaledFont(size: 12, design: .monospaced)
                    .foregroundStyle(NyxColor.fg3)
                Spacer()
                Text("\(subnet.used) / \(subnet.capacity)")
                    .scaledFont(size: 12, design: .monospaced)
                    .foregroundStyle(NyxColor.fg2)
            }
            UsageBar(value: subnet.pct, tint: level.color, height: 6)
            HStack {
                Text(subnet.gateway.isEmpty ? String(localized: "Sans passerelle") : String(localized: "Passerelle \(subnet.gateway)"))
                    .scaledFont(size: 11.5, design: .monospaced)
                    .foregroundStyle(NyxColor.fg3)
                Spacer()
                Text(Fmt.pct(subnet.pct))
                    .scaledFont(size: 11.5, weight: .medium, design: .rounded)
                    .foregroundStyle(level == .ok ? NyxColor.fg3 : level.color)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(subnet.name.isEmpty ? subnet.cidr : subnet.name), \(subnet.cidr), \(subnet.used) adresses utilisées sur \(subnet.capacity), \(Fmt.pct(subnet.pct))")
    }
}

struct ConflictsCard: View {
    var conflicts: [IpamConflict]

    var body: some View {
        Card(title: String(localized: "Conflits"), icon: "exclamationmark.triangle.fill", tint: conflicts.isEmpty ? NyxColor.ok : NyxColor.crit) {
            if conflicts.isEmpty {
                EmptyNote(icon: "checkmark.seal.fill", text: String(localized: "Aucun conflit détecté."))
            } else {
                VStack(spacing: 0) {
                    ForEach(conflicts) { conflict in
                        HStack(alignment: .top, spacing: 10) {
                            StatusDot(level: conflict.level, size: 7).padding(.top, 6)
                            Text(conflict.message)
                                .scaledFont(size: 13)
                                .foregroundStyle(NyxColor.fg2)
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                        }
                        .padding(.vertical, 9)
                        .accessibilityElement(children: .combine)
                        if conflict.id != conflicts.last?.id {
                            Rectangle().fill(NyxColor.line).frame(height: 1)
                        }
                    }
                }
            }
        }
    }
}
