import SwiftUI

struct DashboardView: View {
    @Environment(NyxStore.self) private var store

    private var online: Int { overview?.hostsOnline ?? hostsOnlineFallback }
    private var total: Int { overview?.hostsTotal ?? store.hosts.count }
    private var offline: Int { max(0, total - online) }

    private var hostsOnlineFallback: Int { store.hosts.filter(\.isOnline).count }

    private var overview: Overview? { store.overview }

    private var criticalCount: Int {
        store.alerts.filter { $0.level == .crit }.count
    }

    private var headline: String {
        if offline > 0 { return "\(offline) hôte\(offline > 1 ? "s" : "") hors ligne" }
        if criticalCount > 0 { return "\(criticalCount) alerte\(criticalCount > 1 ? "s" : "") critique\(criticalCount > 1 ? "s" : "")" }
        if !store.alerts.isEmpty { return "Rien de critique" }
        return "Tout est calme"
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
                VStack(spacing: 14) {
                    hero
                    if let error = store.errorMessage, !store.isDemo {
                        ErrorNote(text: error)
                    }
                    stats
                    loadPanel
                    breakdownPanel
                    alertsPanel
                    storagePanel
                    hostsPanel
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
            .toolbar { SettingsToolbar(isPresented: $store.showSettings) }
            .navigationDestination(for: String.self) { id in
                HostDetailView(hostID: id)
            }
        }
    }

    // MARK: Hero

    private var hero: some View {
        GlassPanel(padding: 20, radius: 30) {
            VStack(alignment: .leading, spacing: 18) {
                HStack(alignment: .top, spacing: 16) {
                    VStack(alignment: .leading, spacing: 7) {
                        HStack(spacing: 7) {
                            Text("HOMELAB")
                                .font(.system(size: 9.5, weight: .bold))
                                .tracking(1.4)
                                .foregroundStyle(NyxColor.fg3)
                            if store.isDemo {
                                Text("DÉMO")
                                    .font(.system(size: 8.5, weight: .bold))
                                    .tracking(0.8)
                                    .foregroundStyle(NyxColor.accent)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(NyxColor.accent.opacity(0.14), in: Capsule())
                            }
                        }
                        Text(headline)
                            .font(.system(size: 25, weight: .semibold, design: .rounded))
                            .foregroundStyle(NyxColor.fg)
                            .fixedSize(horizontal: false, vertical: true)
                        HStack(spacing: 7) {
                            StatusDot(level: headlineLevel, size: 7, pulsing: headlineLevel == .ok)
                            Text("\(online) / \(total) hôtes en ligne")
                                .font(.system(size: 12))
                                .foregroundStyle(NyxColor.fg2)
                            Text("·")
                                .foregroundStyle(NyxColor.fg3)
                            Text("maj \(Fmt.clock(store.lastUpdated))")
                                .font(.system(size: 11.5))
                                .foregroundStyle(NyxColor.fg3)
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
                    heroMini(icon: "server.rack", value: "\(store.hosts.count)", label: "hôtes")
                    heroDivider
                    heroMini(icon: "shippingbox.fill", value: "\(overview?.containersRunning ?? runningContainers)/\(overview?.containersTotal ?? totalContainers)", label: "conteneurs")
                    heroDivider
                    heroMini(icon: "dot.radiowaves.left.and.right", value: "\(store.probes.count)", label: "sondes")
                }
            }
        }
        .overlay(alignment: .topTrailing) {
            Circle()
                .fill(NyxColor.accent.opacity(0.12))
                .frame(width: 120, height: 120)
                .blur(radius: 40)
                .offset(x: 30, y: -30)
                .allowsHitTesting(false)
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
                    .font(.system(size: 13.5, weight: .semibold, design: .rounded))
                    .foregroundStyle(NyxColor.fg)
                    .monospacedDigit()
                Text("7 j")
                    .font(.system(size: 8, weight: .medium))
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
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(NyxColor.fg3)
            VStack(alignment: .leading, spacing: 0) {
                Text(value)
                    .font(.system(size: 14, weight: .semibold, design: .rounded))
                    .foregroundStyle(NyxColor.fg)
                Text(label)
                    .font(.system(size: 9.5))
                    .foregroundStyle(NyxColor.fg3)
            }
        }
        .frame(maxWidth: .infinity, alignment: .center)
    }

    // MARK: Stats

    private var stats: some View {
        LazyVGrid(columns: [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)], spacing: 12) {
            StatTile(
                label: "Hôtes en ligne",
                value: "\(online) / \(total)",
                sub: offline > 0 ? "\(offline) hors ligne" : "Tous joignables",
                icon: "server.rack",
                level: offline > 0 ? .warn : .ok,
                tint: NyxColor.info
            )
            StatTile(
                label: "Alertes",
                value: "\(store.alerts.count)",
                sub: criticalCount > 0 ? "\(criticalCount) critique\(criticalCount > 1 ? "s" : "")" : "Aucune critique",
                icon: "bell.badge.fill",
                level: criticalCount > 0 ? .crit : store.alerts.isEmpty ? .ok : .warn
            )
            StatTile(
                label: "Conteneurs",
                value: "\(overview?.containersRunning ?? runningContainers)/\(overview?.containersTotal ?? totalContainers)",
                sub: "\(max(0, totalContainers - runningContainers)) arrêté\(totalContainers - runningContainers > 1 ? "s" : "")",
                icon: "shippingbox.fill",
                level: totalContainers - runningContainers > 0 ? .warn : .ok,
                tint: NyxColor.ok
            )
            StatTile(
                label: "Disponibilité 7 j",
                value: overview?.availability7D.map { "\(Fmt.number($0, digits: 2)) %" } ?? "—",
                sub: "toutes sondes",
                icon: "waveform.path.ecg",
                level: (overview?.availability7D ?? 100) >= 99.5 ? .ok : .warn,
                tint: NyxColor.accent
            )
        }
    }

    private var runningContainers: Int { store.hosts.reduce(0) { $0 + $1.containersRunning } }
    private var totalContainers: Int { store.hosts.reduce(0) { $0 + $1.containersTotal } }

    // MARK: Load

    private var loadPanel: some View {
        GlassPanel(
            title: "Charge de la flotte",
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
                            .font(.system(size: 11, weight: .semibold))
                        Image(systemName: "chevron.down")
                            .font(.system(size: 8, weight: .bold))
                    }
                    .foregroundStyle(NyxColor.fg2)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                }
                .buttonStyle(.glass)
                .controlSize(.mini)
            )
        ) {
            VStack(alignment: .leading, spacing: 14) {
                if store.fleetSeries.isEmpty {
                    EmptyNote(icon: "chart.bar", text: "Pas encore d'historique.")
                        .frame(height: 150)
                } else {
                    LoadChart(points: store.fleetSeries)
                }
                HStack(spacing: 18) {
                    legend(color: NyxColor.accent, label: "CPU", value: latest(\.cpu))
                    legend(color: NyxColor.info, label: "Mémoire", value: latest(\.mem))
                    Spacer()
                    if let capacity = overview?.cpu {
                        Text("moyenne \(Fmt.pct(capacity))")
                            .font(.system(size: 10.5))
                            .foregroundStyle(NyxColor.fg3)
                    }
                }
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
                .font(.system(size: 11.5))
                .foregroundStyle(NyxColor.fg2)
            Text(value)
                .font(.system(size: 11.5, weight: .semibold, design: .rounded))
                .foregroundStyle(NyxColor.fg)
                .monospacedDigit()
        }
    }

    // MARK: Breakdown

    private var breakdownPanel: some View {
        GlassPanel(title: "Répartition", icon: "chart.pie.fill", tint: NyxColor.info) {
            HStack(spacing: 18) {
                KindDonut(kinds: store.hostKinds, size: 126)
                VStack(alignment: .leading, spacing: 9) {
                    ForEach(store.hostKinds) { item in
                        HStack(spacing: 8) {
                            RoundedRectangle(cornerRadius: 2)
                                .fill(HostGlyph.tint(item.kind))
                                .frame(width: 8, height: 8)
                            Text(HostGlyph.label(item.kind))
                                .font(.system(size: 12))
                                .foregroundStyle(NyxColor.fg2)
                            Spacer(minLength: 6)
                            Text("\(item.count)")
                                .font(.system(size: 12, weight: .semibold, design: .rounded))
                                .foregroundStyle(NyxColor.fg)
                        }
                    }
                }
            }
        }
    }

    // MARK: Alerts

    private var alertsPanel: some View {
        GlassPanel(
            title: "Alertes ouvertes",
            icon: "bell.badge.fill",
            tint: NyxColor.crit,
            trailing: AnyView(
                Text("\(store.alerts.count)")
                    .font(.system(size: 11, weight: .semibold, design: .rounded))
                    .foregroundStyle(NyxColor.crit)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(NyxColor.crit.opacity(0.14), in: Capsule())
            )
        ) {
            if store.alerts.isEmpty {
                EmptyNote(icon: "checkmark.seal.fill", text: "Aucune alerte ouverte.")
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(store.alerts.prefix(4))) { alert in
                        HStack(alignment: .top, spacing: 10) {
                            StatusDot(level: alert.level, size: 7)
                                .padding(.top, 5)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(alert.message)
                                    .font(.system(size: 12.5))
                                    .foregroundStyle(NyxColor.fg)
                                    .fixedSize(horizontal: false, vertical: true)
                                Text("\(alert.level.label) · \(Fmt.ago(alert.created))\(alert.host.isEmpty ? "" : " · \(alert.host)")")
                                    .font(.system(size: 10.5))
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
        GlassPanel(title: "Stockage", icon: "internaldrive.fill", tint: NyxColor.ok) {
            let disks = (overview?.storage ?? []).sorted { $0.pct > $1.pct }.prefix(3)
            if disks.isEmpty {
                EmptyNote(icon: "internaldrive", text: "Aucun système de fichiers rapporté.")
            } else {
                VStack(spacing: 12) {
                    ForEach(Array(disks)) { disk in
                        VStack(spacing: 6) {
                            HStack(spacing: 8) {
                                Text(disk.mount)
                                    .font(.system(size: 12, weight: .medium, design: .monospaced))
                                    .foregroundStyle(NyxColor.fg)
                                Text(disk.host)
                                    .font(.system(size: 10.5))
                                    .foregroundStyle(NyxColor.fg3)
                                Spacer()
                                Text("\(Fmt.pct(disk.pct)) · \(Fmt.bytes(disk.used)) / \(Fmt.bytes(disk.total))")
                                    .font(.system(size: 10.5, design: .monospaced))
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
        GlassPanel(
            title: "Hôtes",
            icon: "server.rack",
            tint: NyxColor.info,
            padding: 0
        ) {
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
                        Rectangle().fill(Color.white.opacity(0.06)).frame(height: 1).padding(.leading, 62)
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
                .font(.system(size: 9))
            Text("Nyx \(store.isDemo ? "démo" : "1.4.0") · \(store.server.isEmpty ? "sans serveur" : store.server)")
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .font(.system(size: 9.5, design: .monospaced))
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
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundStyle(NyxColor.fg)
                        .lineLimit(1)
                    if host.muted {
                        Image(systemName: "bell.slash.fill")
                            .font(.system(size: 8))
                            .foregroundStyle(NyxColor.fg3)
                    }
                }
                Text(host.ip.isEmpty ? HostGlyph.label(host.displayKind) : host.ip)
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundStyle(NyxColor.fg3)
            }
            Spacer(minLength: 6)
            VStack(alignment: .trailing, spacing: 4) {
                Text("\(Fmt.pct(host.cpu)) · \(Fmt.pct(host.mem))")
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundStyle(NyxColor.fg2)
                Text(Fmt.uptime(host.uptimeS))
                    .font(.system(size: 9.5))
                    .foregroundStyle(NyxColor.fg3)
            }
            StatusDot(level: host.level, size: 7)
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 12)
        .contentShape(Rectangle())
    }
}
