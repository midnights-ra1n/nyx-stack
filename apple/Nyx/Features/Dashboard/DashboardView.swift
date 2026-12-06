import SwiftUI

struct DashboardView: View {
    @Environment(NyxStore.self) private var store
    @AppStorage(DashboardLayout.key) private var layoutData = Data()
    @State private var customizing = false

    private var layout: [DashItem] { DashboardLayout.load(layoutData, monitor: store.showsMonitor) }

    private var online: Int { overview?.hostsOnline ?? hostsOnlineFallback }
    private var total: Int { overview?.hostsTotal ?? store.hosts.count }
    private var offline: Int { max(0, total - online) }

    private var hostsOnlineFallback: Int { store.hosts.filter(\.isOnline).count }

    private var overview: Overview? { store.overview }

    private var criticalCount: Int {
        store.alerts.filter { $0.level == .crit }.count
    }

    private var headline: String {
        if offline > 0 { return String(localized: "\(offline) hôte\(offline > 1 ? "s" : "") hors ligne") }
        if criticalCount > 0 { return String(localized: "\(criticalCount) alerte\(criticalCount > 1 ? "s" : "") critique\(criticalCount > 1 ? "s" : "")") }
        if !store.alerts.isEmpty { return String(localized: "Rien de critique") }
        return String(localized: "Tout est calme")
    }

    private var headlineLevel: NyxLevel {
        if offline > 0 { return .warn }
        if criticalCount > 0 { return .crit }
        if !store.alerts.isEmpty { return .warn }
        return .ok
    }

    var body: some View {
        @Bindable var store = store
        NavigationStack {
            ScrollView {
                LazyVStack(spacing: 14) {
                    if let error = store.errorMessage, !store.isDemo {
                        ErrorNote(text: error)
                    }
                    if store.showsMonitor && store.signedOut.contains(.monitor) {
                        LinkServerRow(role: .monitor)
                    }
                    if store.showsManager && store.signedOut.contains(.manager) {
                        LinkServerRow(role: .manager)
                    }
                    // Until the manager answers, its place holds one loading card.
                    if store.showsManager && store.manager == nil && !store.isDemo {
                        ManagerSummary(standalone: !store.showsMonitor)
                    }
                    ForEach(layout.filter(\.visible)) { item in
                        card(item)
                    }
                    if !store.showsMonitor {
                        LinkServerRow(role: .monitor)
                    } else if !store.showsManager {
                        LinkServerRow(role: .manager)
                    }
                    footer
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, NyxMetrics.bottomInset)
            }
            .scrollIndicators(.hidden)
            .background(NyxBackdrop())
            .navigationTitle("Aperçu")
            .nyxTitle(inline: false)
            .refreshable { await store.refresh() }
            .toolbar {
                ToolbarItem(placement: .nyxTrailing) {
                    Button { customizing = true } label: {
                        Image(systemName: "slider.horizontal.3").scaledFont(size: 14, weight: .semibold)
                    }
                    .accessibilityLabel("Personnaliser l'aperçu")
                }
                SettingsToolbar(isPresented: $store.showSettings)
            }
            .sheet(isPresented: $customizing) {
                DashboardCustomizeView(items: layout, monitor: store.showsMonitor) { layoutData = DashboardLayout.save($0) } reset: { layoutData = Data() }
            }
            .navigationDestination(for: String.self) { id in
                HostDetailView(hostID: id)
            }
        }
    }

    // MARK: Cards

    @ViewBuilder
    private func card(_ item: DashItem) -> some View {
        let manager = store.showsManager && (store.manager != nil || store.isDemo)
        switch item.card {
        case .note:
            if !item.text.isEmpty {
                Card(title: String(localized: "Note"), icon: "note.text", tint: NyxColor.accent) {
                    Text(item.text)
                        .scaledFont(size: 14)
                        .foregroundStyle(NyxColor.fg2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .textSelection(.enabled)
                }
            }
        case let part where part.fromManager:
            if manager { ManagerSummary(standalone: !store.showsMonitor, part: part) }
        default:
            if store.showsMonitor { monitorCard(item.card) }
        }
    }

    @ViewBuilder
    private func monitorCard(_ card: DashCard) -> some View {
        switch card {
        case .hero: hero
        case .stats: stats
        case .alerts: alertsPanel
        case .load: loadPanel
        case .breakdown: breakdownPanel
        case .storage: storagePanel
        case .hosts: if !store.hosts.isEmpty { hostsPanel }
        default: EmptyView()
        }
    }

    // MARK: Hero

    private var hero: some View {
        Card(padding: NyxMetrics.heroPadding) {
            VStack(alignment: .leading, spacing: 18) {
                HStack(alignment: .top, spacing: 16) {
                    VStack(alignment: .leading, spacing: 7) {
                        if store.isDemo {
                            TagPill(text: String(localized: "Démo"), tint: NyxColor.accent)
                        }
                        Text(headline)
                            .scaledFont(size: 25, weight: .semibold, design: .rounded)
                            .foregroundStyle(NyxColor.fg)
                            .fixedSize(horizontal: false, vertical: true)
                        HStack(spacing: 7) {
                            StatusDot(level: total == 0 ? .off : headlineLevel, size: 7)
                            Text("\(online) / \(total) hôtes en ligne")
                                .scaledFont(size: 12)
                                .foregroundStyle(NyxColor.fg2)
                            if store.lastUpdated != nil {
                                Text("·")
                                    .foregroundStyle(NyxColor.fg3)
                                Text("à \(Fmt.clock(store.lastUpdated))")
                                    .scaledFont(size: 11.5)
                                    .foregroundStyle(NyxColor.fg3)
                            }
                        }
                    }
                    Spacer(minLength: 0)
                    availabilityRing
                }

                if let ribbon = ribbonValues, !ribbon.isEmpty {
                    FleetRibbon(values: ribbon, height: 38)
                        .padding(.top, -4)
                }

                HStack(spacing: 0) {
                    heroMini(icon: "server.rack", value: "\(store.hosts.count)", label: String(localized: "hôtes"))
                    heroDivider
                    heroMini(icon: "shippingbox.fill", value: "\(containersUp) / \(containersAll)", label: String(localized: "conteneurs"))
                    heroDivider
                    heroMini(icon: "dot.radiowaves.left.and.right", value: "\(store.probes.count)", label: String(localized: "sondes"))
                }
            }
        }
    }

    private var availabilityRing: some View {
        let value = overview?.availability7D
        let level: NyxLevel = value == nil ? .off : (value! >= 99.5 ? .ok : value! >= 98 ? .warn : .crit)
        return ZStack {
            Circle()
                .stroke(Color.white.opacity(0.07), lineWidth: 5)
            if let value {
                Circle()
                    .trim(from: 0, to: min(max(value / 100, 0), 1))
                    .stroke(level.color, style: StrokeStyle(lineWidth: 5, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            }
            VStack(spacing: 0) {
                Text(value.map { Fmt.number($0, digits: 2) } ?? "—")
                    .scaledFont(size: 13.5, weight: .semibold, design: .rounded)
                    .foregroundStyle(NyxColor.fg)
                    .monospacedDigit()
                Text("7 j")
                    .scaledFont(size: 8, weight: .medium)
                    .foregroundStyle(NyxColor.fg3)
            }
        }
        .frame(width: 62, height: 62)
    }

    private var ribbonValues: [Double]? {
        let values = store.fleetSeries.compactMap(\.cpu)
        guard !values.isEmpty else { return nil }
        let stride = max(values.count / 40, 1)
        return values.enumerated().filter { $0.offset % stride == 0 }.map(\.element)
    }

    private var heroDivider: some View {
        Rectangle()
            .fill(Color.white.opacity(0.07))
            .frame(width: 1, height: 26)
    }

    private func heroMini(icon: String, value: String, label: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: icon)
                .scaledFont(size: 11, weight: .medium)
                .foregroundStyle(NyxColor.fg3)
            VStack(alignment: .leading, spacing: 0) {
                Text(value)
                    .scaledFont(size: 14, weight: .semibold, design: .rounded)
                    .foregroundStyle(NyxColor.fg)
                Text(label)
                    .scaledFont(size: 9.5)
                    .foregroundStyle(NyxColor.fg3)
            }
        }
        .frame(maxWidth: .infinity, alignment: .center)
    }

    // MARK: Stats

    private var stats: some View {
        LazyVGrid(columns: [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)], spacing: 12) {
            StatTile(
                label: String(localized: "Hôtes en ligne"),
                value: "\(online) / \(total)",
                sub: total == 0 ? String(localized: "Aucun hôte") : offline > 0 ? String(localized: "\(offline) hors ligne") : String(localized: "Tous joignables"),
                icon: "server.rack",
                level: total == 0 ? .off : offline > 0 ? .warn : .ok,
                tint: NyxColor.info
            )
            StatTile(
                label: String(localized: "Alertes"),
                value: "\(store.alerts.count)",
                sub: criticalCount > 0 ? String(localized: "\(criticalCount) critique\(criticalCount > 1 ? "s" : "")") : String(localized: "Aucune critique"),
                icon: "bell.badge.fill",
                level: criticalCount > 0 ? .crit : store.alerts.isEmpty ? .ok : .warn
            )
            StatTile(
                label: String(localized: "Conteneurs"),
                value: "\(containersUp) / \(containersAll)",
                sub: containersAll == 0 ? String(localized: "Aucun conteneur") : containersDown > 0 ? String(localized: "\(containersDown) arrêté\(containersDown > 1 ? "s" : "")") : String(localized: "Tous démarrés"),
                icon: "shippingbox.fill",
                level: containersAll == 0 ? .off : containersDown > 0 ? .warn : .ok,
                tint: NyxColor.ok
            )
            StatTile(
                label: String(localized: "Disponibilité 7 j"),
                value: overview?.availability7D.map { "\(Fmt.number($0, digits: 2)) %" } ?? "—",
                sub: overview?.availability7D == nil ? String(localized: "Aucune sonde") : String(localized: "Toutes sondes"),
                icon: "waveform.path.ecg",
                level: overview?.availability7D.map { $0 >= 99.5 ? .ok : .warn } ?? .off,
                tint: NyxColor.accent
            )
        }
    }

    private var containersUp: Int { overview?.containersRunning ?? store.hosts.reduce(0) { $0 + $1.containersRunning } }
    private var containersAll: Int { overview?.containersTotal ?? store.hosts.reduce(0) { $0 + $1.containersTotal } }
    private var containersDown: Int { max(0, containersAll - containersUp) }

    // MARK: Load

    private var loadPanel: some View {
        Card(
            title: String(localized: "Charge de la flotte"),
            icon: "chart.line.uptrend.xyaxis",
            trailing: AnyView(
                Menu {
                    ForEach(RangeChoice.allCases, id: \.self) { range in
                        Button {
                            store.setRange(range)
                        } label: {
                            if store.selectedRange == range {
                                Label(range.label, systemImage: "checkmark")
                            } else {
                                Text(range.label)
                            }
                        }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text(store.selectedRange.label)
                            .scaledFont(size: 11, weight: .semibold)
                        Image(systemName: "chevron.down")
                            .scaledFont(size: 8, weight: .bold)
                    }
                    .foregroundStyle(NyxColor.fg2)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                }
                .buttonStyle(.nyxSecondary)
                .controlSize(.mini)
            )
        ) {
            VStack(alignment: .leading, spacing: 14) {
                if store.fleetSeries.isEmpty {
                    EmptyNote(icon: "chart.bar", text: String(localized: "Pas encore d'historique."))
                } else {
                    LoadChart(points: store.fleetSeries)
                    legendRow
                }
            }
        }
    }

    private var legendRow: some View {
        HStack(spacing: 18) {
            legend(color: NyxColor.accent, label: String(localized: "CPU"), value: latest(\.cpu))
            legend(color: NyxColor.info, label: String(localized: "Mémoire"), value: latest(\.mem))
            Spacer()
            if let capacity = overview?.cpu {
                Text("moyenne \(Fmt.pct(capacity))")
                    .scaledFont(size: 10.5)
                    .foregroundStyle(NyxColor.fg3)
            }
        }
    }

    private func latest(_ key: KeyPath<SeriesPoint, Double?>) -> String {
        guard let value = store.fleetSeries.compactMap({ $0[keyPath: key] }).last else { return "—" }
        return Fmt.pct(value)
    }

    private func legend(color: Color, label: String, value: String) -> some View {
        HStack(spacing: 6) {
            Circle().fill(color).frame(width: 7, height: 7)
            Text(label)
                .scaledFont(size: 11.5)
                .foregroundStyle(NyxColor.fg2)
            Text(value)
                .scaledFont(size: 11.5, weight: .semibold, design: .rounded)
                .foregroundStyle(NyxColor.fg)
                .monospacedDigit()
        }
    }

    // MARK: Breakdown

    private var breakdownPanel: some View {
        Card(title: String(localized: "Répartition"), icon: "chart.pie.fill", tint: NyxColor.info) {
            if store.hostKinds.isEmpty {
                EmptyNote(icon: "server.rack", text: String(localized: "Aucun hôte pour l'instant."))
            } else {
                HStack(spacing: 18) {
                    KindDonut(kinds: store.hostKinds, size: 126)
                    VStack(alignment: .leading, spacing: 9) {
                        ForEach(store.hostKinds) { item in
                            HStack(spacing: 8) {
                                RoundedRectangle(cornerRadius: 2)
                                    .fill(HostGlyph.tint(item.kind))
                                    .frame(width: 8, height: 8)
                                Text(HostGlyph.label(item.kind))
                                    .scaledFont(size: 12)
                                    .foregroundStyle(NyxColor.fg2)
                                Spacer(minLength: 6)
                                Text("\(item.count)")
                                    .scaledFont(size: 12, weight: .semibold, design: .rounded)
                                    .foregroundStyle(NyxColor.fg)
                            }
                        }
                    }
                }
            }
        }
    }

    // MARK: Alerts

    private var alertsPanel: some View {
        Card(
            title: String(localized: "Alertes ouvertes"),
            icon: "bell.badge.fill",
            tint: NyxColor.crit,
            trailing: AnyView(
                Text("\(store.alerts.count)")
                    .scaledFont(size: 11, weight: .semibold, design: .rounded)
                    .foregroundStyle(store.alerts.isEmpty ? NyxColor.fg3 : NyxColor.crit)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background((store.alerts.isEmpty ? NyxColor.fg3 : NyxColor.crit).opacity(0.14), in: Capsule())
            )
        ) {
            if store.alerts.isEmpty {
                EmptyNote(icon: "checkmark.seal.fill", text: String(localized: "Aucune alerte ouverte."))
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(store.alerts.prefix(4))) { alert in
                        HStack(alignment: .top, spacing: 10) {
                            StatusDot(level: alert.level, size: 7)
                                .padding(.top, 5)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(alert.message)
                                    .scaledFont(size: 12.5)
                                    .foregroundStyle(NyxColor.fg)
                                    .fixedSize(horizontal: false, vertical: true)
                                Text("\(alert.level.label) · \(Fmt.ago(alert.created))\(alert.host.isEmpty ? "" : " · \(alert.host)")")
                                    .scaledFont(size: 10.5)
                                    .foregroundStyle(NyxColor.fg3)
                            }
                            Spacer(minLength: 0)
                        }
                        .padding(.vertical, 9)
                        if alert.id != Array(store.alerts.prefix(4)).last?.id {
                            Rectangle().fill(Color.white.opacity(0.06)).frame(height: 1)
                        }
                    }
                }
            }
        }
    }

    // MARK: Storage

    private var storagePanel: some View {
        Card(title: String(localized: "Stockage"), icon: "internaldrive.fill", tint: NyxColor.ok) {
            let disks = (overview?.storage ?? []).sorted { $0.pct > $1.pct }.prefix(3)
            if disks.isEmpty {
                EmptyNote(icon: "internaldrive", text: String(localized: "Aucun système de fichiers rapporté."))
            } else {
                VStack(spacing: 12) {
                    ForEach(Array(disks)) { disk in
                        VStack(spacing: 6) {
                            HStack(spacing: 8) {
                                Text(disk.mount)
                                    .scaledFont(size: 12, weight: .medium, design: .monospaced)
                                    .foregroundStyle(NyxColor.fg)
                                Text(disk.host)
                                    .scaledFont(size: 10.5)
                                    .foregroundStyle(NyxColor.fg3)
                                Spacer()
                                Text("\(Fmt.pct(disk.pct)) · \(Fmt.bytes(disk.used)) / \(Fmt.bytes(disk.total))")
                                    .scaledFont(size: 10.5, design: .monospaced)
                                    .foregroundStyle(disk.pct >= 90 ? NyxColor.crit : disk.pct >= 75 ? NyxColor.warn : NyxColor.fg3)
                            }
                            UsageBar(value: disk.pct, height: 5)
                        }
                    }
                }
            }
        }
    }

    // MARK: Hosts

    private var hostsPanel: some View {
        Card(title: String(localized: "Hôtes"), icon: "server.rack", tint: NyxColor.info) {
            VStack(spacing: 0) {
                let ordered = store.hosts.sorted {
                    let lhs = severity($0.level), rhs = severity($1.level)
                    if lhs != rhs { return lhs < rhs }
                    return $0.name.localizedStandardCompare($1.name) == .orderedAscending
                }
                ForEach(Array(ordered.prefix(5))) { host in
                    NavigationLink(value: host.id) {
                        DashboardHostRow(host: host)
                    }
                    .buttonStyle(.plain)
                    if host.id != Array(ordered.prefix(5)).last?.id {
                        Rectangle().fill(NyxColor.line).frame(height: 1).padding(.leading, 46)
                    }
                }
            }
        }
    }

    private func severity(_ level: NyxLevel) -> Int {
        switch level {
        case .crit: return 0
        case .warn: return 1
        case .off: return 2
        case .info: return 3
        case .ok: return 4
        }
    }

    private var footer: some View {
        HStack(spacing: 6) {
            Image(systemName: "lock.shield.fill")
                .scaledFont(size: 9)
            Text("Nyx \(store.isDemo ? "démo" : NyxPlatform.version) · \(store.isDemo ? "sans serveur" : store.server.isEmpty ? store.managerServer : store.server)")
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .scaledFont(size: 9.5, design: .monospaced)
        .foregroundStyle(NyxColor.fg3.opacity(0.7))
        .padding(.top, 4)
    }
}

private struct DashboardHostRow: View {
    var host: Host

    var body: some View {
        HStack(spacing: 12) {
            IconBadge(systemName: HostGlyph.icon(host.displayKind), tint: HostGlyph.tint(host.displayKind), size: 34)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    Text(host.name)
                        .scaledFont(size: 13.5, weight: .medium)
                        .foregroundStyle(NyxColor.fg)
                        .lineLimit(1)
                    if host.muted {
                        Image(systemName: "bell.slash.fill")
                            .scaledFont(size: 8)
                            .foregroundStyle(NyxColor.fg3)
                    }
                }
                Text(host.ip.isEmpty ? HostGlyph.label(host.displayKind) : host.ip)
                    .scaledFont(size: 10.5, design: .monospaced)
                    .foregroundStyle(NyxColor.fg3)
            }
            Spacer(minLength: 6)
            VStack(alignment: .trailing, spacing: 4) {
                Text("\(Fmt.pct(host.cpu)) · \(Fmt.pct(host.mem))")
                    .scaledFont(size: 10.5, design: .monospaced)
                    .foregroundStyle(NyxColor.fg2)
                Text(Fmt.uptime(host.uptimeS))
                    .scaledFont(size: 9.5)
                    .foregroundStyle(NyxColor.fg3)
            }
            StatusDot(level: host.level, size: 7)
        }
        .padding(.vertical, 10)
        .contentShape(Rectangle())
    }
}
