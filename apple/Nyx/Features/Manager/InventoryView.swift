import SwiftUI

/// The Inventaire tab: devices and guests, searchable, each opening its record. With the
/// monitor alongside, the network (IPAM) is a third part of the same tab.
struct InventoryView: View {
    @Environment(NyxStore.self) private var store
    @State private var part: Part = .hardware
    @State private var query = ""
    @State private var scanning = false

    enum Part: Hashable { case hardware, virtual, network }

    private var parts: [Choice<Part>] {
        var list = [Choice(id: Part.hardware, label: String(localized: "Matériel")), Choice(id: .virtual, label: String(localized: "Virtuel"))]
        if store.showsMonitor { list.append(Choice(id: .network, label: String(localized: "Réseau"))) }
        return list
    }

    private var kind: InventoryKind { part == .virtual ? .virtual : .hardware }

    private var shown: [InventoryItem] {
        let needle = query.trimmingCharacters(in: .whitespaces).lowercased()
        let all = store.items(kind)
        guard !needle.isEmpty else { return all }
        let keys = ["name", "model", "manufacturer", "serial", "mgmt_ip", "ip", "hostname", "parent", "tags", "location", "category", "type"]
        return all.filter { item in keys.contains { item[$0].lowercased().contains(needle) } }
    }

    var body: some View {
        @Bindable var store = store
        NavigationStack {
            ScrollView {
                LazyVStack(spacing: 14) {
                    if !store.hasManager && !store.isDemo {
                        LinkServerRow(role: .manager)
                    }
                    Segmented(choices: parts, selection: $part)
                    switch part {
                    case .network:
                        NetworkContent()
                    case .hardware, .virtual:
                        summary
                        list
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, NyxMetrics.bottomInset)
            }
            .scrollIndicators(.hidden)
            .background(NyxBackdrop())
            .navigationTitle("Inventaire")
            .nyxTitle(inline: false)
            .nyxSearchable(text: $query, prompt: String(localized: "Nom, modèle, adresse, tag"))
            .refreshable { await store.refresh() }
            .toolbar {
                ToolbarItem(placement: .nyxTrailing) {
                    Button { scanning = true } label: {
                        Image(systemName: "qrcode.viewfinder")
                    }
                    .accessibilityLabel("Scanner une étiquette")
                }
                SettingsToolbar(isPresented: $store.showSettings)
            }
            .navigationDestination(for: ItemRef.self) { ref in
                ItemDetailView(ref: ref)
            }
            .sheet(isPresented: $scanning) {
                ScannerSheet()
            }
            .onChange(of: store.showsMonitor) { _, shows in
                if !shows && part == .network { part = .hardware }
            }
        }
    }

    // MARK: Parts

    /// How many records, and how many need a look.
    private var summary: some View {
        let all = store.items(kind)
        let levels = all.compactMap { InventoryText.status($0["status"])?.1 }
        let attention = levels.filter { $0 == .crit || $0 == .warn }.count
        let ok = levels.filter { $0 == .ok }.count
        return HStack(spacing: 0) {
            figure("\(all.count)", kind == .hardware ? "appareils" : String(localized: "invités"))
            divider
            figure("\(ok)", kind == .hardware ? String(localized: "en service") : String(localized: "en marche"))
            divider
            figure("\(attention)", String(localized: "à surveiller"), level: attention > 0 ? .warn : nil)
        }
        .padding(.vertical, 14)
        .surface()
    }

    private func figure(_ value: String, _ label: String, level: NyxLevel? = nil) -> some View {
        VStack(spacing: 2) {
            Text(value)
                .scaledFont(size: 20, weight: .semibold, design: .rounded)
                .foregroundStyle(level?.color ?? NyxColor.fg)
                .monospacedDigit()
            Text(label)
                .scaledFont(size: 11.5)
                .foregroundStyle(NyxColor.fg3)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    private var divider: some View {
        Rectangle().fill(NyxColor.line).frame(width: 1, height: 30)
    }

    @ViewBuilder private var list: some View {
        let items = shown
        if items.isEmpty {
            Card {
                EmptyNote(
                    icon: query.isEmpty ? "shippingbox" : "magnifyingglass",
                    text: !query.isEmpty ? String(localized: "Aucune fiche ne correspond.")
                        : store.manager == nil && !store.isDemo ? String(localized: "Chargement de l'inventaire…")
                        : kind == .hardware ? String(localized: "Aucun appareil. Ajoutez-en depuis le manager.") : String(localized: "Aucune machine virtuelle ni conteneur.")
                )
            }
        } else {
            LazyVStack(spacing: 0) {
                ForEach(items) { item in
                    NavigationLink(value: ItemRef(kind: kind, recordID: item.id)) {
                        InventoryRow(item: item, kind: kind)
                    }
                    .buttonStyle(.plain)
                    if item.id != items.last?.id {
                        RowDivider()
                    }
                }
            }
            .surface()
        }
    }
}
