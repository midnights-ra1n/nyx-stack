import SwiftUI

enum ProbeFilter: String, CaseIterable, Identifiable {
    case all, up, down, cert

    var id: String { rawValue }

    var label: String {
        switch self {
        case .all: return String(localized: "Toutes")
        case .up: return String(localized: "En ligne")
        case .down: return String(localized: "HS")
        case .cert: return String(localized: "Certificats")
        }
    }

    func matches(_ probe: Probe) -> Bool {
        switch self {
        case .all: return true
        case .up: return probe.up == true
        case .down: return probe.up == false
        case .cert: return probe.type == "cert"
        }
    }
}

struct ProbesView: View {
    @Environment(NyxStore.self) private var store
    @State private var filter: ProbeFilter = .all
    @State private var selected: Probe?

    private var upCount: Int { store.probes.filter { $0.up == true }.count }
    private var downCount: Int { store.probes.filter { $0.up == false }.count }
    private var averageLatency: Double? {
        let values = store.probes.filter { $0.up == true }.map(\.latencyMs)
        return values.isEmpty ? nil : values.reduce(0, +) / Double(values.count)
    }

    private var visible: [Probe] {
        let filtered = store.probes.filter { filter.matches($0) }
        return filtered.sorted {
            let lhs = $0.up == false ? 0 : 1
            let rhs = $1.up == false ? 0 : 1
            if lhs != rhs { return lhs < rhs }
            return $0.name.localizedStandardCompare($1.name) == .orderedAscending
        }
    }

    var body: some View {
        @Bindable var store = store
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    if store.signedOut.contains(.monitor) {
                        LinkServerRow(role: .monitor)
                    }
                    summary
                    chips
                    list
                    latencyPanel
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, NyxMetrics.bottomInset)
            }
            .scrollIndicators(.hidden)
            .background(NyxBackdrop())
            .navigationTitle("Sondes")
            .nyxTitle(inline: false)
            .refreshable { await store.refresh() }
            .toolbar { SettingsToolbar(isPresented: $store.showSettings) }
            .sheet(item: $selected) { probe in
                ProbeDetailSheet(probe: probe)
                    .nyxDetents(.large)
                    .presentationDragIndicator(.visible)
                    .presentationBackground { NyxColor.bgDeep }
            }
        }
    }

    private var summary: some View {
        Card() {
            HStack(spacing: 0) {
                cell(value: "\(upCount)", label: String(localized: "en ligne"), color: NyxColor.ok, icon: "checkmark.circle.fill")
                divider
                cell(value: "\(downCount)", label: String(localized: "HS"), color: NyxColor.crit, icon: "xmark.circle.fill")
                divider
                cell(value: averageLatency.map { String(localized: "\(Fmt.number($0, digits: 0)) ms") } ?? "—", label: String(localized: "latence moy."), color: NyxColor.info, icon: "speedometer")
            }
        }
    }

    private var divider: some View {
        Rectangle().fill(Color.white.opacity(0.07)).frame(width: 1, height: 34)
    }

    private func cell(value: String, label: String, color: Color, icon: String) -> some View {
        VStack(spacing: 3) {
            HStack(spacing: 5) {
                Image(systemName: icon)
                    .scaledFont(size: 9)
                    .foregroundStyle(color)
                Text(value)
                    .scaledFont(size: 19, weight: .semibold, design: .rounded)
                    .foregroundStyle(NyxColor.fg)
                    .monospacedDigit()
            }
            Text(label)
                .scaledFont(size: 9.5)
                .foregroundStyle(NyxColor.fg3)
        }
        .frame(maxWidth: .infinity)
    }

    private var chips: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(ProbeFilter.allCases) { option in
                    let active = option == filter
                    Button {
                        withAnimation(.snappy(duration: 0.24)) { filter = option }
                    } label: {
                        Text(option.label)
                            .scaledFont(size: 11.5, weight: .semibold)
                            .foregroundStyle(active ? NyxColor.accentInk : NyxColor.fg2)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 7)
                            .background {
                                if active {
                                    Capsule().fill(NyxColor.accent)
                                } else {
                                    Capsule().fill(Color.white.opacity(0.05))
                                        .overlay(Capsule().strokeBorder(Color.white.opacity(0.08), lineWidth: 1))
                                }
                            }
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.vertical, 2)
        }
        .scrollIndicators(.hidden)
        .nyxBleed()
    }

    private var list: some View {
        Card(padding: 0) {
            VStack(spacing: 0) {
                ForEach(visible) { probe in
                    Button {
                        selected = probe
                    } label: {
                        ProbeRow(probe: probe)
                    }
                    .buttonStyle(.plain)
                    if probe.id != visible.last?.id {
                        Rectangle().fill(Color.white.opacity(0.055)).frame(height: 1).padding(.leading, 58)
                    }
                }
                if visible.isEmpty {
                    EmptyNote(icon: "dot.radiowaves.left.and.right", text: String(localized: "Aucune sonde dans ce filtre."))
                        .padding(18)
                }
            }
        }
    }

    private var latencyPanel: some View {
        Card(title: String(localized: "Répartition par type"), icon: "chart.bar.fill", tint: NyxColor.info) {
            let counts = Dictionary(grouping: store.probes, by: \.typeLabel)
                .map { (label: $0.key, count: $0.value.count) }
                .sorted { $0.count > $1.count }
            if counts.isEmpty {
                EmptyNote(text: String(localized: "Aucune sonde configurée."))
            } else {
                HStack(spacing: 10) {
                    ForEach(counts, id: \.label) { item in
                        VStack(spacing: 3) {
                            Text("\(item.count)")
                                .scaledFont(size: 17, weight: .semibold, design: .rounded)
                                .foregroundStyle(NyxColor.fg)
                            Text(item.label)
                                .scaledFont(size: 9, weight: .medium)
                                .foregroundStyle(NyxColor.fg3)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 9)
                        .background(Color.white.opacity(0.04), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                }
            }
        }
    }
}

private struct ProbeRow: View {
    var probe: Probe

    var body: some View {
        HStack(spacing: 11) {
            IconBadge(systemName: probe.typeIcon, tint: probe.level.color, size: 34)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(probe.name)
                        .scaledFont(size: 13, weight: .medium)
                        .foregroundStyle(NyxColor.fg)
                        .lineLimit(1)
                    if probe.muted {
                        Image(systemName: "bell.slash.fill")
                            .scaledFont(size: 8)
                            .foregroundStyle(NyxColor.fg3)
                    }
                }
                Text(probe.target)
                    .scaledFont(size: 10, design: .monospaced)
                    .foregroundStyle(NyxColor.fg3)
                    .lineLimit(1)
                if let history = probe.history, !history.isEmpty {
                    ProbeHistoryBars(history: history, height: 12)
                        .padding(.top, 2)
                }
            }
            Spacer(minLength: 6)
            VStack(alignment: .trailing, spacing: 4) {
                Text(trailingValue)
                    .scaledFont(size: 11.5, weight: .semibold, design: .rounded)
                    .foregroundStyle(probe.level == .ok ? NyxColor.fg : probe.level.color)
                    .monospacedDigit()
                Text(probe.up == nil ? String(localized: "en attente") : probe.up == false ? String(localized: "HS") : probe.typeLabel)
                    .scaledFont(size: 9.5)
                    .foregroundStyle(NyxColor.fg3)
            }
            Image(systemName: "chevron.right")
                .scaledFont(size: 9, weight: .semibold)
                .foregroundStyle(NyxColor.fg3.opacity(0.5))
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .contentShape(Rectangle())
    }

    private var trailingValue: String {
        if probe.up == false { return "—" }
        if probe.type == "cert", let days = probe.certDays, days <= probe.warnDays {
            return String(localized: "J-\(days)")
        }
        return String(localized: "\(Fmt.number(probe.latencyMs, digits: probe.latencyMs < 10 ? 1 : 0)) ms")
    }
}

struct ProbeDetailSheet: View {
    var probe: Probe
    @Environment(\.dismiss) private var dismiss

    private var uptime: Double? { probe.uptime90D }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    header
                    metrics
                    if probe.certDays != nil {
                        certificate
                    }
                    history
                    if let readings = probe.readings, !readings.isEmpty {
                        readingsPanel(readings)
                    }
                    target
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 40)
            }
            .scrollIndicators(.hidden)
            .background(NyxBackdrop())
            .navigationTitle(probe.name)
            .nyxTitle(inline: true)
            .toolbar {
                ToolbarItem(placement: .nyxTrailing) {
                    Button("Fermer") { dismiss() }
                }
            }
        }
    }

    private var header: some View {
        Card(padding: NyxMetrics.heroPadding) {
            VStack(spacing: 14) {
                HStack(spacing: 12) {
                    IconBadge(systemName: probe.typeIcon, tint: probe.level.color, size: 46)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(probe.name)
                            .scaledFont(size: 19, weight: .semibold, design: .rounded)
                            .foregroundStyle(NyxColor.fg)
                        Text("\(probe.typeLabel) · \(probe.target)")
                            .scaledFont(size: 10.5, design: .monospaced)
                            .foregroundStyle(NyxColor.fg3)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 0)
                    StatusPill(level: probe.level, text: probe.up == false ? String(localized: "HS") : probe.up == nil ? String(localized: "Attente") : String(localized: "En ligne"))
                }
                if !probe.message.isEmpty {
                    Text(probe.message)
                        .scaledFont(size: 12)
                        .foregroundStyle(NyxColor.fg2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(10)
                        .background(Color.white.opacity(0.04), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
            }
        }
    }

    private var metrics: some View {
        Card(padding: 16) {
            HStack(spacing: 0) {
                figure(value: String(localized: "\(Fmt.number(probe.latencyMs, digits: 1)) ms"), label: String(localized: "latence"))
                divider
                figure(value: uptime.map { "\(Fmt.number($0, digits: 2)) %" } ?? "—", label: String(localized: "90 jours"))
                divider
                figure(value: String(localized: "\(probe.intervalS ?? 60) s"), label: String(localized: "intervalle"))
            }
        }
    }

    private var divider: some View {
        Rectangle().fill(Color.white.opacity(0.07)).frame(width: 1, height: 32)
    }

    private func figure(value: String, label: String) -> some View {
        VStack(spacing: 3) {
            Text(value)
                .scaledFont(size: 16, weight: .semibold, design: .rounded)
                .foregroundStyle(NyxColor.fg)
                .monospacedDigit()
            Text(label)
                .scaledFont(size: 9.5)
                .foregroundStyle(NyxColor.fg3)
        }
        .frame(maxWidth: .infinity)
    }

    private var certificate: some View {
        Card(title: String(localized: "Certificat"), icon: "lock.shield.fill", tint: NyxColor.info) {
            if let days = probe.certDays {
                HStack(spacing: 18) {
                    ZStack {
                        Circle().stroke(Color.white.opacity(0.07), lineWidth: 7)
                        Circle()
                            .trim(from: 0, to: min(max(Double(days) / 90, 0), 1))
                            .stroke(days <= 7 ? NyxColor.crit : days <= probe.warnDays ? NyxColor.warn : NyxColor.ok,
                                    style: StrokeStyle(lineWidth: 7, lineCap: .round))
                            .rotationEffect(.degrees(-90))
                        VStack(spacing: 0) {
                            Text("\(days)")
                                .scaledFont(size: 22, weight: .semibold, design: .rounded)
                                .foregroundStyle(NyxColor.fg)
                            Text("jours")
                                .scaledFont(size: 9)
                                .foregroundStyle(NyxColor.fg3)
                        }
                    }
                    .frame(width: 92, height: 92)

                    VStack(alignment: .leading, spacing: 6) {
                        Text(days <= 7 ? String(localized: "Renouvellement urgent") : days <= probe.warnDays ? String(localized: "À renouveler bientôt") : String(localized: "Certificat sain"))
                            .scaledFont(size: 13.5, weight: .semibold)
                            .foregroundStyle(days <= 7 ? NyxColor.crit : days <= probe.warnDays ? NyxColor.warn : NyxColor.ok)
                        Text("Le seuil d'alerte de cette sonde est de \(probe.warnDays) jours.")
                            .scaledFont(size: 11.5)
                            .foregroundStyle(NyxColor.fg3)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 0)
                }
            } else {
                EmptyNote(text: String(localized: "Aucune date d'expiration rapportée."))
            }
        }
    }

    private var history: some View {
        Card(title: String(localized: "Derniers contrôles"), icon: "waveform.path.ecg", tint: NyxColor.ok) {
            if let history = probe.history, !history.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    ProbeHistoryBars(history: history, height: 30)
                    HStack {
                        Text("\(history.filter { $0 }.count) / \(history.count) réussis")
                            .scaledFont(size: 10.5)
                            .foregroundStyle(NyxColor.fg3)
                        Spacer()
                        Text("fenêtre récente")
                            .scaledFont(size: 10.5)
                            .foregroundStyle(NyxColor.fg3)
                    }
                }
            } else {
                EmptyNote(text: String(localized: "Pas encore d'historique."))
            }
        }
    }

    private func readingsPanel(_ readings: [ProbeReading]) -> some View {
        Card(title: String(localized: "Valeurs SNMP"), icon: "point.3.connected.trianglepath.dotted", tint: NyxColor.info) {
            VStack(spacing: 9) {
                ForEach(readings) { reading in
                    HStack {
                        Text(reading.label)
                            .scaledFont(size: 12)
                            .foregroundStyle(NyxColor.fg3)
                        Spacer()
                        Text("\(reading.value.map { Fmt.number($0, digits: 0) } ?? "—") \(reading.unit)")
                            .scaledFont(size: 12.5, weight: .medium, design: .rounded)
                            .foregroundStyle(NyxLevel(reading.level).color)
                    }
                }
            }
        }
    }

    private var target: some View {
        Card(title: String(localized: "Cible"), icon: "scope") {
            Text(probe.target)
                .scaledFont(size: 12, design: .monospaced)
                .foregroundStyle(NyxColor.fg2)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}
