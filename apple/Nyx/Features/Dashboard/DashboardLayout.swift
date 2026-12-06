import Foundation

/// A card of the overview. The monitor's come first by default, then the manager's.
enum DashCard: String, Codable, CaseIterable {
    case hero, stats, alerts, load, breakdown, storage, hosts
    case managerHero, managerTiles, tasks, conflicts, deployments, categories
    case note

    var title: String {
        switch self {
        case .hero: String(localized: "Résumé du parc")
        case .stats: String(localized: "Chiffres clés")
        case .alerts: String(localized: "Alertes ouvertes")
        case .load: String(localized: "Charge du parc")
        case .breakdown: String(localized: "Répartition des hôtes")
        case .storage: String(localized: "Stockage")
        case .hosts: String(localized: "Hôtes")
        case .managerHero: String(localized: "Résumé du manager")
        case .managerTiles: String(localized: "Chiffres de l'inventaire")
        case .tasks: String(localized: "À faire")
        case .conflicts: String(localized: "Conflits d'adresses")
        case .deployments: String(localized: "Déploiements")
        case .categories: String(localized: "Parc par catégorie")
        case .note: String(localized: "Note")
        }
    }

    var icon: String {
        switch self {
        case .hero, .managerHero: "sparkles"
        case .stats, .managerTiles: "square.grid.2x2.fill"
        case .alerts: "bell.badge.fill"
        case .load: "waveform.path.ecg"
        case .breakdown: "chart.pie.fill"
        case .storage: "internaldrive.fill"
        case .hosts: "server.rack"
        case .tasks: "checklist"
        case .conflicts: "exclamationmark.triangle.fill"
        case .deployments: "shippingbox.and.arrow.backward.fill"
        case .categories: "chart.bar.fill"
        case .note: "note.text"
        }
    }

    var fromManager: Bool { [.managerHero, .managerTiles, .tasks, .conflicts, .deployments, .categories].contains(self) }
}

/// One card on the page: which, whether it shows, and a note's text.
struct DashItem: Codable, Identifiable, Hashable {
    var id: String
    var card: DashCard
    var visible = true
    var text = ""
}

/// The order and choice of the overview's cards, kept on the device.
enum DashboardLayout {
    static let key = "dashboard.layout"

    /// The first layout: the overview as it was before it could be changed. The manager's
    /// summary and categories lead only when there is no monitor.
    static func defaults(monitor: Bool) -> [DashItem] {
        DashCard.allCases.filter { $0 != .note }.map {
            DashItem(id: $0.rawValue, card: $0, visible: !monitor || ![.managerHero, .categories].contains($0))
        }
    }

    /// The saved layout, or the first one. A card added in a later version joins at the end.
    static func load(_ data: Data, monitor: Bool) -> [DashItem] {
        guard !data.isEmpty, let saved = try? JSONDecoder().decode([DashItem].self, from: data) else { return defaults(monitor: monitor) }
        var seen = Set<String>()
        var items = saved.filter { seen.insert($0.id).inserted }
        for card in DashCard.allCases where card != .note && !items.contains(where: { $0.card == card }) {
            items.append(DashItem(id: card.rawValue, card: card))
        }
        return items
    }

    static func save(_ items: [DashItem]) -> Data {
        (try? JSONEncoder().encode(items)) ?? Data()
    }

    static func newNote() -> DashItem {
        DashItem(id: "note-\(UUID().uuidString.prefix(8))", card: .note, text: "")
    }
}
