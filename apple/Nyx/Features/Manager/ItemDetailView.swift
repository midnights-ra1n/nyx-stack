import SwiftUI

/// One record of the inventory, as its label's QR code opens it: what it is, where it sits,
/// its specifications and warranty, the guests it runs and, with the monitor alongside,
/// how the host is doing right now.
struct ItemDetailView: View {
    @Environment(NyxStore.self) private var store
    var ref: ItemRef

    @State private var item: InventoryItem?
    @State private var failure: String?

    var body: some View {
        ScrollView {
            VStack(spacing: 14) {
                if let item {
                    header(item)
                    if let host = store.host(for: item) {
                        monitoring(host)
                    }
                    ForEach(sections(item), id: \.title) { section in
                        Card(title: section.title, icon: section.icon, tint: section.tint) {
                            VStack(spacing: 10) {
                                ForEach(section.rows, id: \.label) { row in
                                    InfoRow(label: row.label, value: row.value, mono: row.mono)
                                        .accessibilityElement(children: .combine)
                                }
                            }
                        }
                    }
                    if ref.kind == .hardware {
                        guests(item)
                    } else if let parent = store.device(named: item["parent"]) {
                        runsOn(parent)
                    }
                    if !item["notes"].isEmpty {
                        Card(title: String(localized: "Notes"), icon: "note.text", tint: NyxColor.fg3) {
                            Text(item["notes"])
                                .scaledFont(size: 13.5)
                                .foregroundStyle(NyxColor.fg2)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .textSelection(.enabled)
                        }
                    }
                    actions
                } else if let failure {
                    Card {
                        VStack(alignment: .leading, spacing: 10) {
                            Label("Fiche introuvable", systemImage: "questionmark.folder")
                                .scaledFont(size: 15, weight: .semibold)
                                .foregroundStyle(NyxColor.fg)
                            Text(failure)
                                .scaledFont(size: 13)
                                .foregroundStyle(NyxColor.fg3)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    if !store.hasManager && !store.isDemo {
                        LinkServerRow(role: .manager)
                    }
                } else {
                    ProgressView()
                        .tint(NyxColor.accent)
                        .padding(.top, 60)
                        .accessibilityLabel("Chargement de la fiche")
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, NyxMetrics.bottomInset)
        }
        .scrollIndicators(.hidden)
        .background(NyxBackdrop())
        .navigationTitle(item?.name ?? (ref.kind == .hardware ? String(localized: "Appareil") : String(localized: "Invité")))
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task(id: ref) { await load() }
    }

    private func load() async {
        if item == nil { item = store.item(ref) }
        do {
            item = try await store.fetchItem(ref)
            failure = nil
        } catch NyxAPIError.unauthorized {
            if item == nil { failure = store.managerServer.isEmpty ? String(localized: "Aucun manager n'est relié à l'app : reliez-le pour ouvrir ses fiches.") : String(localized: "Connectez-vous au manager pour ouvrir cette fiche.") }
        } catch {
            if item == nil { failure = String(localized: "Le manager ne connaît pas cette fiche, ou ne répond pas. L'étiquette vient peut-être d'une autre instance.") }
        }
    }

    // MARK: Parts

    private func header(_ item: InventoryItem) -> some View {
        Card(padding: NyxMetrics.heroPadding) {
            HStack(spacing: 14) {
                IconBadge(systemName: InventoryText.icon(item, ref.kind), tint: InventoryText.tint(ref.kind), size: 52)
                VStack(alignment: .leading, spacing: 4) {
                    Text(item.name)
                        .scaledFont(size: 22, weight: .bold, design: .rounded)
                        .foregroundStyle(NyxColor.fg)
                        .accessibilityAddTraits(.isHeader)
                    Text(ref.kind == .hardware ? InventoryText.category(item["category"]) : InventoryText.virtualType(item["type"]))
                        .scaledFont(size: 13)
                        .foregroundStyle(NyxColor.fg3)
                    HStack(spacing: 6) {
                        if let (label, level) = InventoryText.status(item["status"]) {
                            StatusPill(level: level, text: label)
                        }
                        ForEach(item.tags.prefix(3), id: \.self) { tag in
                            TagPill(text: tag)
                        }
                    }
                    .padding(.top, 2)
                }
                Spacer(minLength: 0)
            }
        }
    }

    private func monitoring(_ host: Host) -> some View {
        NavigationLink {
            HostDetailView(hostID: host.id)
        } label: {
            HStack(spacing: 12) {
                IconBadge(systemName: "waveform.path.ecg", tint: host.level.color, size: 36)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        StatusDot(level: host.level, size: 7)
                        Text(host.isOnline ? String(localized: "Supervisé, en ligne") : String(localized: "Supervisé, hors ligne"))
                            .scaledFont(size: 14, weight: .semibold)
                            .foregroundStyle(NyxColor.fg)
                    }
                    Text("CPU \(Fmt.pct(host.cpu)) · mémoire \(Fmt.pct(host.mem)) · disque \(Fmt.pct(host.disk))")
                        .scaledFont(size: 12)
                        .foregroundStyle(NyxColor.fg3)
                }
                Spacer(minLength: 8)
                Image(systemName: "chevron.right")
                    .scaledFont(size: 11, weight: .semibold)
                    .foregroundStyle(NyxColor.fg3)
                    .accessibilityHidden(true)
            }
            .padding(16)
            .surface()
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Ouvre l'hôte dans le monitoring")
    }

    @ViewBuilder private func guests(_ item: InventoryItem) -> some View {
        let list = store.guests(of: item)
        if !list.isEmpty {
            Card(title: String(localized: "Fait tourner"), icon: "square.stack.3d.up.fill", tint: NyxColor.accent, padding: 0) {
                VStack(spacing: 0) {
                    ForEach(list) { guest in
                        NavigationLink {
                            ItemDetailView(ref: ItemRef(kind: .virtual, recordID: guest.id))
                        } label: {
                            InventoryRow(item: guest, kind: .virtual)
                        }
                        .buttonStyle(.plain)
                        if guest.id != list.last?.id { RowDivider() }
                    }
                }
                .padding(.bottom, 4)
            }
        }
    }

    private func runsOn(_ device: InventoryItem) -> some View {
        Card(title: String(localized: "Tourne sur"), icon: "server.rack", tint: NyxColor.info, padding: 0) {
            NavigationLink {
                ItemDetailView(ref: ItemRef(kind: .hardware, recordID: device.id))
            } label: {
                InventoryRow(item: device, kind: .hardware)
            }
            .buttonStyle(.plain)
            .padding(.bottom, 4)
        }
    }

    @ViewBuilder private var actions: some View {
        if let url = store.webURL(ref) {
            HStack(spacing: 10) {
                Button {
                    NyxPlatform.open(url)
                } label: {
                    Label("Ouvrir dans le manager", systemImage: "safari")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.nyxSecondary)
                ShareLink(item: url) {
                    Label("Partager", systemImage: "square.and.arrow.up")
                        .labelStyle(.iconOnly)
                        .frame(width: 20)
                }
                .buttonStyle(.nyxSecondary)
                .accessibilityLabel("Partager le lien de la fiche")
            }
        }
    }

    // MARK: Fields

    private struct Row { var label: String; var value: String; var mono = false }
    private struct Section { var title: String; var icon: String; var tint: Color; var rows: [Row] }

    private func sections(_ item: InventoryItem) -> [Section] {
        func rows(_ list: [(String, String, Bool)]) -> [Row] {
            list.compactMap { key, label, mono in
                let value = format(key, item[key])
                return value.isEmpty ? nil : Row(label: label, value: value, mono: mono)
            }
        }
        var out: [Section] = []
        func add(_ title: String, _ icon: String, _ tint: Color, _ list: [(String, String, Bool)]) {
            let r = rows(list)
            if !r.isEmpty { out.append(Section(title: title, icon: icon, tint: tint, rows: r)) }
        }
        if ref.kind == .hardware {
            add(String(localized: "Identité"), "tag.fill", NyxColor.info, [("manufacturer", String(localized: "Fabricant"), false), ("model", String(localized: "Modèle"), false), ("serial", String(localized: "N° de série"), true)])
            add(String(localized: "Emplacement"), "mappin.and.ellipse", NyxColor.ok, [("location", String(localized: "Lieu"), false), ("rack_u", String(localized: "Position"), false), ("rack_units", String(localized: "Hauteur (U)"), false)])
            add(String(localized: "Caractéristiques"), "cpu", NyxColor.accent, [
                ("cpu", String(localized: "Processeur"), false), ("ram", String(localized: "Mémoire"), false), ("storage", String(localized: "Stockage"), false),
                ("ports", String(localized: "Ports réseau"), false), ("wifi", String(localized: "Wi-Fi"), false), ("power", String(localized: "Alimentation"), false),
                ("firmware", String(localized: "Système"), false), ("mgmt_ip", String(localized: "Administration"), true), ("battery_at", String(localized: "Batterie changée"), false),
            ])
            add(String(localized: "Achat et garantie"), "cart.fill", NyxColor.warn, [
                ("supplier", String(localized: "Fournisseur"), false), ("price", String(localized: "Prix"), false), ("order_number", String(localized: "Commande"), true),
                ("invoice_number", String(localized: "Facture"), true), ("purchased_at", String(localized: "Acheté le"), false),
                ("in_service_at", String(localized: "En service depuis"), false), ("warranty_until", String(localized: "Garantie"), false),
            ])
            add(String(localized: "Énergie"), "bolt.fill", NyxColor.warn, [("power_w", String(localized: "Consommation moyenne"), false), ("plug", String(localized: "Prise Meross"), false)])
        } else {
            add(String(localized: "Identité"), "tag.fill", NyxColor.info, [("hostname", String(localized: "Nom d'hôte"), true), ("ip", String(localized: "Adresse"), true), ("image", String(localized: "Image"), true), ("parent", String(localized: "Tourne sur"), false)])
            add(String(localized: "Ressources"), "gauge.with.dots.needle.33percent", NyxColor.accent, [("vcpu", String(localized: "vCPU"), false), ("ram_mb", String(localized: "Mémoire"), false), ("disk_gb", String(localized: "Disque"), false)])
            add(String(localized: "Proxmox"), "square.stack.3d.up.fill", NyxColor.accent, [("vmid", String(localized: "VMID"), true), ("pve_node", String(localized: "Nœud"), false)])
        }
        return out
    }

    private func format(_ key: String, _ raw: String) -> String {
        guard !raw.isEmpty else { return "" }
        switch key {
        case "purchased_at", "in_service_at", "battery_at":
            return Fmt.date(raw).map { $0.formatted(date: .long, time: .omitted) } ?? raw
        case "warranty_until":
            guard let date = Fmt.date(raw) else { return raw }
            let day = date.formatted(date: .long, time: .omitted)
            return date < Date() ? String(localized: "expirée le \(day)") : String(localized: "jusqu'au \(day)")
        case "ram_mb":
            guard let mb = Double(raw) else { return raw }
            return mb >= 1024 ? String(localized: "\(Fmt.number(mb / 1024)) Go") : String(localized: "\(raw) Mo")
        case "disk_gb": return String(localized: "\(raw) Go")
        case "power_w": return String(localized: "\(raw) W")
        case "rack_u": return String(localized: "U\(raw)")
        default: return raw
        }
    }
}
