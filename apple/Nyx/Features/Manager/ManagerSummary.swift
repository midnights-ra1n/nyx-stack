import SwiftUI

/// The manager's part of the overview. On its own it leads the page; beside the monitor it
/// follows the monitor's figures under an "Inventaire" heading.
struct ManagerSummary: View {
    @Environment(NyxStore.self) private var store
    var standalone: Bool
    /// One card of a customized overview, instead of the whole summary.
    var part: DashCard? = nil

    private var manager: ManagerOverview? { store.manager }
    private var open: [NyxTask] { TaskOrder.open(store.tasks) }
    private var late: Int { open.filter { $0.level == .crit }.count }
    private var conflicts: [IpamConflict] { manager?.conflicts ?? [] }

    var body: some View {
        if let part { card(part) } else { whole }
    }

    @ViewBuilder
    private func card(_ part: DashCard) -> some View {
        switch part {
        case .managerHero: hero
        case .managerTiles: tiles
        case .tasks: tasksCard
        case .conflicts: if !conflicts.isEmpty { ConflictsCard(conflicts: conflicts) }
        case .deployments: DeploymentsCard(deployments: manager?.deployments ?? [], limit: 4)
        case .categories: categories
        default: EmptyView()
        }
    }

    private var whole: some View {
        VStack(spacing: 14) {
            if standalone {
                hero
            } else {
                SectionHeader(title: String(localized: "Inventaire"), action: (label: String(localized: "Tout voir"), run: { store.tab = .inventory }))
            }
            if manager == nil && !store.isDemo {
                Card {
                    if store.signedOut.contains(.manager) {
                        EmptyNote(icon: "lock", text: String(localized: "Reconnectez le manager pour voir l'inventaire."))
                    } else {
                        HStack(spacing: 10) {
                            ProgressView().tint(NyxColor.accent)
                            Text("Chargement du manager…").scaledFont(size: 13).foregroundStyle(NyxColor.fg3)
                        }
                    }
                }
            } else {
                tiles
                tasksCard
                if !conflicts.isEmpty { ConflictsCard(conflicts: conflicts) }
                DeploymentsCard(deployments: manager?.deployments ?? [], limit: 4)
                if standalone { categories }
            }
        }
    }

    // MARK: Parts

    private var headline: String {
        if conflicts.contains(where: { $0.level == .crit }) { return String(localized: "Un conflit d'adresse à régler") }
        if late > 0 { return String(localized: "\(late) tâche\(late > 1 ? "s" : "") en retard") }
        if !open.isEmpty { return String(localized: "\(open.count) tâche\(open.count > 1 ? "s" : "") à faire") }
        return String(localized: "Tout est en ordre")
    }

    private var hero: some View {
        Card(padding: NyxMetrics.heroPadding) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    if store.isDemo { TagPill(text: String(localized: "Démo"), tint: NyxColor.accent) }
                    StatusPill(level: store.showsMonitor ? .ok : .info,
                               text: store.showsMonitor || manager?.linked == true ? String(localized: "Relié au monitoring") : String(localized: "Manager seul"))
                }
                Text(headline)
                    .scaledFont(size: 24, weight: .semibold, design: .rounded)
                    .foregroundStyle(NyxColor.fg)
                    .fixedSize(horizontal: false, vertical: true)
                Text("\(manager?.hardware ?? 0) appareils · \(manager?.virtual ?? 0) invités · \(manager?.addresses ?? 0) adresses")
                    .scaledFont(size: 13)
                    .foregroundStyle(NyxColor.fg3)
            }
        }
    }

    private var tiles: some View {
        LazyVGrid(columns: [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)], spacing: 12) {
            tile(.inventory, StatTile(label: String(localized: "Matériel"), value: "\(store.hardware.count)", sub: inService, icon: "server.rack", level: store.hardware.isEmpty ? .off : .ok, tint: NyxColor.info))
            tile(.inventory, StatTile(label: String(localized: "Virtuel"), value: "\(store.virtuals.count)", sub: running, icon: "square.stack.3d.up.fill", level: store.virtuals.isEmpty ? .off : .ok, tint: NyxColor.accent))
            tile(store.showsMonitor ? .inventory : .network, StatTile(label: String(localized: "Adresses IP"), value: "\(manager?.addresses ?? 0)", sub: String(localized: "\(manager?.subnets.count ?? 0) sous-réseaux"), icon: "network", level: conflicts.isEmpty ? .ok : .warn, tint: NyxColor.ok))
            tile(.work, StatTile(label: String(localized: "Tâches ouvertes"), value: "\(open.count)", sub: late > 0 ? String(localized: "\(late) en retard") : String(localized: "\(manager?.openInterventions ?? 0) interventions"), icon: "checklist", level: late > 0 ? .crit : open.isEmpty ? .ok : .warn, tint: NyxColor.warn))
        }
    }

    private var inService: String {
        let n = store.hardware.filter { $0["status"] == "In service" }.count
        return store.hardware.isEmpty ? String(localized: "Aucun appareil") : String(localized: "\(n) en service")
    }

    private var running: String {
        let n = store.virtuals.filter { $0["status"] == "running" }.count
        return store.virtuals.isEmpty ? String(localized: "Aucun invité") : String(localized: "\(n) en marche")
    }

    private func tile(_ tab: AppTab, _ content: StatTile) -> some View {
        Button { store.tab = tab } label: { content }
            .buttonStyle(.plain)
            .accessibilityHint("Ouvre l'onglet \(tab.title)")
    }

    private var tasksCard: some View {
        Card(title: String(localized: "À faire"), icon: "checklist", tint: NyxColor.warn, padding: 0,
             trailing: AnyView(
                Button("Tout voir") { store.tab = .work }
                    .scaledFont(size: 13, weight: .semibold)
                    .foregroundStyle(NyxColor.accent)
             )) {
            TaskList(tasks: Array(open.prefix(3)), empty: String(localized: "Rien à faire. Profitez-en."))
        }
    }

    private var categories: some View {
        Card(title: String(localized: "Parc par catégorie"), icon: "chart.bar.fill", tint: NyxColor.info) {
            if let list = manager?.categories, !list.isEmpty {
                VStack(spacing: 12) {
                    ForEach(list) { item in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Label(InventoryText.category(item.name), systemImage: InventoryText.categoryIcon(item.name))
                                    .scaledFont(size: 13, weight: .medium)
                                    .foregroundStyle(NyxColor.fg)
                                Spacer()
                                Text("\(item.inService) en service sur \(item.total)")
                                    .scaledFont(size: 12)
                                    .foregroundStyle(NyxColor.fg3)
                            }
                            UsageBar(value: item.total > 0 ? Double(item.inService) / Double(item.total) * 100 : 0, tint: NyxColor.ok, height: 6)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
            } else {
                EmptyNote(icon: "shippingbox", text: String(localized: "Aucun appareil pour l'instant."))
            }
        }
    }
}
