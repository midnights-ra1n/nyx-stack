import SwiftUI

enum HostFilter: String, CaseIterable, Identifiable {
    case all, physical, proxmox, vm, ct, vps

    var id: String { rawValue }

    var label: String {
        switch self {
        case .all: return String(localized: "Tous")
        case .physical: return String(localized: "Physiques")
        case .proxmox: return String(localized: "Proxmox")
        case .vm: return String(localized: "VM")
        case .ct: return String(localized: "Conteneurs")
        case .vps: return String(localized: "VPS")
        }
    }

    func matches(_ host: Host) -> Bool {
        switch self {
        case .all: return true
        case .physical: return host.kind == "physical"
        case .proxmox: return host.kind == "proxmox"
        case .vm: return host.displayKind == "vm"
        case .ct: return host.displayKind == "ct"
        case .vps: return host.kind == "vps"
        }
    }
}

enum HostSort: String, CaseIterable {
    case name, state, cpu

    var label: String {
        switch self {
        case .name: return String(localized: "Nom")
        case .state: return String(localized: "État")
        case .cpu: return String(localized: "CPU")
        }
    }
}

struct HostsView: View {
    @Environment(NyxStore.self) private var store
    @State private var query = ""
    @State private var filter: HostFilter = .all
    @State private var sort: HostSort = .name
    @State private var collapsed: Set<String> = []

    private struct TreeRow: Identifiable {
        var host: Host
        var depth: Int
        var hasChildren: Bool
        var id: String { host.id }
    }

    private var flatSearch: Bool { !query.isEmpty || filter != .all }

    private var matched: [Host] {
        let needle = query.trimmingCharacters(in: .whitespaces).lowercased()
        return store.hosts.filter { host in
            guard filter.matches(host) else { return false }
            guard !needle.isEmpty else { return true }
            return host.name.lowercased().contains(needle)
                || host.ip.contains(needle)
                || host.hostname.lowercased().contains(needle)
                || host.os.lowercased().contains(needle)
                || host.tagList.contains { $0.lowercased().contains(needle) }
        }
    }

    private var rows: [TreeRow] {
        if flatSearch {
            return sorted(matched).map { TreeRow(host: $0, depth: 0, hasChildren: false) }
        }
        var output: [TreeRow] = []
        func visit(_ host: Host, _ depth: Int) {
            let children = store.children(of: host)
            output.append(TreeRow(host: host, depth: depth, hasChildren: !children.isEmpty))
            if !collapsed.contains(host.id) {
                children.forEach { visit($0, depth + 1) }
            }
        }
        sorted(store.hostsTreeRoot).forEach { visit($0, 0) }
        return output
    }

    private func sorted(_ list: [Host]) -> [Host] {
        switch sort {
        case .name:
            return list.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        case .state:
            let rank: [NyxLevel: Int] = [.crit: 0, .warn: 1, .off: 2, .info: 3, .ok: 4]
            return list.sorted {
                if rank[$0.level, default: 5] != rank[$1.level, default: 5] {
                    return rank[$0.level, default: 5] < rank[$1.level, default: 5]
                }
                return $0.name.localizedStandardCompare($1.name) == .orderedAscending
            }
        case .cpu:
            return list.sorted { ($0.cpu ?? -1) > ($1.cpu ?? -1) }
        }
    }

    private var online: Int { store.hosts.filter(\.isOnline).count }
    private var attention: Int { store.hosts.filter { $0.level == .warn || $0.level == .crit }.count }
    private var offline: Int { store.hosts.filter { $0.level == .off }.count }

    @State private var showMap = false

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
                    if flatSearch && rows.isEmpty {
                        EmptyNote(icon: "magnifyingglass", text: String(localized: "Aucun hôte ne correspond."))
                            .padding(.horizontal, 4)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, NyxMetrics.bottomInset)
            }
            .scrollIndicators(.hidden)
            .background(NyxBackdrop())
            .navigationTitle("Hôtes")
            .nyxTitle(inline: false)
            .nyxSearchable(text: $query, prompt: String(localized: "Nom, adresse, tag"))
            .refreshable { await store.refresh() }
            .toolbar {
                ToolbarItem(placement: .nyxTrailing) {
                    Menu {
                        Picker("Trier par", selection: $sort) {
                            ForEach(HostSort.allCases, id: \.self) { option in
                                Text(option.label).tag(option)
                            }
                        }
                        Divider()
                        Button {
                            collapsed.removeAll()
                        } label: {
                            Label("Tout déplier", systemImage: "chevron.down")
                        }
                        Button {
                            collapsed = Set(store.hosts.filter { !store.children(of: $0).isEmpty }.map(\.id))
                        } label: {
                            Label("Tout replier", systemImage: "chevron.right")
                        }
                    } label: {
                        Image(systemName: "arrow.up.arrow.down")
                            .scaledFont(size: 13, weight: .semibold)
                    }
                    .accessibilityLabel("Trier et replier")
                }
                // With the manager alongside, the map has no tab of its own.
                if store.showsManager {
                    ToolbarItem(placement: .nyxTrailing) {
                        Button { showMap = true } label: {
                            Image(systemName: "point.3.connected.trianglepath.dotted")
                        }
                        .accessibilityLabel("Carte du réseau")
                    }
                }
                SettingsToolbar(isPresented: $store.showSettings)
            }
            .navigationDestination(for: String.self) { id in
                HostDetailView(hostID: id)
            }
            .fullScreenCover(isPresented: $showMap) {
                MapView(onClose: { showMap = false })
            }
        }
    }

    private var summary: some View {
        Card() {
            HStack(spacing: 0) {
                summaryCell(value: "\(online)", label: String(localized: "en ligne"), color: NyxColor.ok, icon: "checkmark.circle.fill")
                divider
                summaryCell(value: "\(attention)", label: String(localized: "à surveiller"), color: NyxColor.warn, icon: "exclamationmark.triangle.fill")
                divider
                summaryCell(value: "\(offline)", label: String(localized: "hors ligne"), color: NyxColor.crit, icon: "xmark.circle.fill")
            }
        }
    }

    private var divider: some View {
        Rectangle().fill(Color.white.opacity(0.07)).frame(width: 1, height: 34)
    }

    private func summaryCell(value: String, label: String, color: Color, icon: String) -> some View {
        VStack(spacing: 3) {
            HStack(spacing: 5) {
                Image(systemName: icon)
                    .scaledFont(size: 9)
                    .foregroundStyle(color)
                Text(value)
                    .scaledFont(size: 21, weight: .semibold, design: .rounded)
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
                ForEach(HostFilter.allCases) { option in
                    let selected = option == filter
                    Button {
                        withAnimation(.snappy(duration: 0.24)) { filter = option }
                    } label: {
                        Text(option.label)
                            .scaledFont(size: 11.5, weight: .semibold)
                            .foregroundStyle(selected ? NyxColor.accentInk : NyxColor.fg2)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 7)
                            .background {
                                if selected {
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
                ForEach(rows) { row in
                    HostTreeRow(
                        host: row.host,
                        depth: row.depth,
                        hasChildren: row.hasChildren,
                        expanded: !collapsed.contains(row.host.id),
                        childCount: store.children(of: row.host).count,
                        toggle: {
                            withAnimation(.snappy(duration: 0.26)) {
                                if collapsed.contains(row.host.id) {
                                    collapsed.remove(row.host.id)
                                } else {
                                    collapsed.insert(row.host.id)
                                }
                            }
                        }
                    )
                    if row.id != rows.last?.id {
                        Rectangle()
                            .fill(Color.white.opacity(0.055))
                            .frame(height: 1)
                            .padding(.leading, 62 + CGFloat(row.depth) * 16)
                    }
                }
                if rows.isEmpty {
                    EmptyNote(icon: "server.rack", text: store.isDemo ? String(localized: "Aucun hôte.") : String(localized: "Ajoutez un hôte depuis l'interface web."))
                        .padding(18)
                }
            }
        }
    }
}

private struct HostTreeRow: View {
    var host: Host
    var depth: Int
    var hasChildren: Bool
    var expanded: Bool
    var childCount: Int
    var toggle: () -> Void

    var body: some View {
        HStack(spacing: 0) {
            if hasChildren {
                Button(action: toggle) {
                    Image(systemName: "chevron.right")
                        .scaledFont(size: 10, weight: .bold)
                        .foregroundStyle(NyxColor.fg3)
                        .rotationEffect(.degrees(expanded ? 90 : 0))
                        .frame(width: 26, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.leading, 6 + CGFloat(depth) * 16)
            } else {
                Spacer()
                    .frame(width: 20 + CGFloat(depth) * 16)
            }

            NavigationLink(value: host.id) {
                HStack(spacing: 11) {
                    IconBadge(systemName: HostGlyph.icon(host.displayKind), tint: HostGlyph.tint(host.displayKind), size: 35)
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) {
                            Text(host.name)
                                .scaledFont(size: 13.5, weight: .semibold)
                                .foregroundStyle(NyxColor.fg)
                                .lineLimit(1)
                            if hasChildren {
                                Text("\(childCount)")
                                    .scaledFont(size: 9, weight: .semibold, design: .rounded)
                                    .foregroundStyle(NyxColor.fg3)
                                    .padding(.horizontal, 5)
                                    .padding(.vertical, 1)
                                    .background(Color.white.opacity(0.06), in: Capsule())
                            }
                            if host.muted {
                                Image(systemName: "bell.slash.fill")
                                    .scaledFont(size: 8)
                                    .foregroundStyle(NyxColor.fg3)
                            }
                            if host.agentOutdated {
                                Image(systemName: "arrow.triangle.2.circlepath")
                                    .scaledFont(size: 8)
                                    .foregroundStyle(NyxColor.warn)
                            }
                        }
                        HStack(spacing: 5) {
                            Text(host.ip.isEmpty ? HostGlyph.label(host.displayKind) : host.ip)
                                .scaledFont(size: 10.5, design: .monospaced)
                                .foregroundStyle(NyxColor.fg3)
                                .lineLimit(1)
                            if host.vmid > 0 {
                                Text(host.displayKind == "ct" ? String(localized: "CT \(host.vmid)") : String(localized: "VM \(host.vmid)"))
                                    .scaledFont(size: 9, design: .monospaced)
                                    .foregroundStyle(NyxColor.fg3.opacity(0.8))
                            }
                        }
                    }
                    Spacer(minLength: 6)
                    VStack(alignment: .trailing, spacing: 4) {
                        HStack(spacing: 4) {
                            Text("C")
                                .scaledFont(size: 8, weight: .bold)
                                .foregroundStyle(NyxColor.fg3)
                            Text(Fmt.pct(host.cpu))
                                .scaledFont(size: 10, design: .monospaced)
                                .foregroundStyle(NyxColor.fg2)
                                .frame(width: 38, alignment: .trailing)
                            Text("M")
                                .scaledFont(size: 8, weight: .bold)
                                .foregroundStyle(NyxColor.fg3)
                            Text(Fmt.pct(host.mem))
                                .scaledFont(size: 10, design: .monospaced)
                                .foregroundStyle(NyxColor.fg2)
                                .frame(width: 38, alignment: .trailing)
                        }
                        UsageBar(value: host.level == .off ? nil : host.cpu, height: 3)
                            .frame(width: 104)
                    }
                    StatusDot(level: host.level, size: 7)
                        .padding(.leading, 2)
                }
                .padding(.trailing, 16)
                .padding(.vertical, 11)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }
}
