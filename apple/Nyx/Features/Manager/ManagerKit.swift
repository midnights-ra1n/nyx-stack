import SwiftUI

// MARK: - Words and icons of the inventory

/// The manager stores English values (as the web interface does); the app shows them in French.
enum InventoryText {
    static func category(_ raw: String) -> String {
        switch raw {
        case "Server": return String(localized: "Serveur")
        case "Switch": return String(localized: "Switch")
        case "Router": return String(localized: "Routeur")
        case "Firewall": return String(localized: "Pare-feu")
        case "NAS": return String(localized: "NAS")
        case "UPS": return String(localized: "Onduleur")
        case "Access point": return String(localized: "Point d'accès")
        case "Patch panel": return String(localized: "Panneau de brassage")
        case "PDU": return String(localized: "PDU")
        case "Printer": return String(localized: "Imprimante")
        case "", "Other": return String(localized: "Autre")
        default: return raw
        }
    }

    static func categoryIcon(_ raw: String) -> String {
        switch raw {
        case "Server": return "server.rack"
        case "Switch": return "arrow.left.arrow.right"
        case "Router": return "wifi.router"
        case "Firewall": return "shield.lefthalf.filled"
        case "NAS": return "externaldrive.fill"
        case "UPS": return "bolt.fill"
        case "Access point": return "wifi"
        case "Patch panel": return "rectangle.split.3x1"
        case "PDU": return "powerplug.fill"
        case "Printer": return "printer.fill"
        default: return "cube.fill"
        }
    }

    static func virtualType(_ raw: String) -> String {
        switch raw {
        case "vm": return String(localized: "Machine virtuelle")
        case "container": return String(localized: "Conteneur LXC")
        case "docker": return String(localized: "Docker")
        default: return raw.isEmpty ? String(localized: "Virtuel") : raw
        }
    }

    static func virtualIcon(_ raw: String) -> String {
        switch raw {
        case "vm": return "desktopcomputer"
        case "container": return "shippingbox.fill"
        case "docker": return "shippingbox.and.arrow.backward.fill"
        default: return "square.stack.3d.up.fill"
        }
    }

    /// A device's or a guest's status, in words and as a level.
    static func status(_ raw: String) -> (String, NyxLevel)? {
        switch raw {
        case "": return nil
        case "In service": return (String(localized: "En service"), .ok)
        case "Spare": return (String(localized: "En réserve"), .info)
        case "Broken": return (String(localized: "En panne"), .crit)
        case "Retired": return (String(localized: "Retiré"), .off)
        case "running": return (String(localized: "En marche"), .ok)
        case "stopped": return (String(localized: "Arrêté"), .off)
        case "paused": return (String(localized: "En pause"), .warn)
        case "template": return (String(localized: "Modèle"), .info)
        default: return (raw, .info)
        }
    }

    static func icon(_ item: InventoryItem, _ kind: InventoryKind) -> String {
        kind == .hardware ? categoryIcon(item["category"]) : virtualIcon(item["type"])
    }

    static func tint(_ kind: InventoryKind) -> Color {
        kind == .hardware ? NyxColor.info : NyxColor.accent
    }

    /// The line under a record's name: what it is, and where to reach it.
    static func subtitle(_ item: InventoryItem, _ kind: InventoryKind) -> String {
        let parts: [String]
        if kind == .hardware {
            parts = [[item["manufacturer"], item["model"]].filter { !$0.isEmpty }.joined(separator: " "), item["mgmt_ip"]]
        } else {
            parts = [virtualType(item["type"]), item["parent"].isEmpty ? "" : String(localized: "sur \(item["parent"])"), item["ip"]]
        }
        let text = parts.filter { !$0.isEmpty }.joined(separator: " · ")
        return text.isEmpty ? (kind == .hardware ? category(item["category"]) : virtualType(item["type"])) : text
    }
}

extension Deployment {
    /// The status in words; the manager stores it as typed or as a keyword.
    var statusLabel: String {
        switch status.lowercased() {
        case "", "planned", "todo": return String(localized: "Planifié")
        case "running", "doing", "in progress": return String(localized: "En cours")
        case "done", "ok", "success", "deployed": return String(localized: "Terminé")
        case "failed", "error": return String(localized: "Échec")
        case "cancelled", "canceled": return String(localized: "Annulé")
        default: return status
        }
    }

    var statusLevel: NyxLevel {
        switch status.lowercased() {
        case "running", "doing", "in progress": return .info
        case "done", "ok", "success", "deployed": return .ok
        case "failed", "error": return .crit
        case "cancelled", "canceled": return .off
        default: return .warn
        }
    }
}

// MARK: - Row

/// One record in a list: its icon, name, what it is, and its status.
struct InventoryRow: View {
    var item: InventoryItem
    var kind: InventoryKind

    var body: some View {
        HStack(spacing: 12) {
            IconBadge(systemName: InventoryText.icon(item, kind), tint: InventoryText.tint(kind), size: 36)
            VStack(alignment: .leading, spacing: 2) {
                Text(item.name)
                    .scaledFont(size: 14, weight: .semibold)
                    .foregroundStyle(NyxColor.fg)
                    .lineLimit(1)
                Text(InventoryText.subtitle(item, kind))
                    .scaledFont(size: 12)
                    .foregroundStyle(NyxColor.fg3)
                    .lineLimit(1)
            }
            Spacer(minLength: 8)
            if let (label, level) = InventoryText.status(item["status"]) {
                StatusPill(level: level, text: label)
            }
            Image(systemName: "chevron.right")
                .scaledFont(size: 11, weight: .semibold)
                .foregroundStyle(NyxColor.fg3)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .frame(minHeight: 56)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// A divider between the rows of a card, starting under their text (16 + icon 36 + 12).
struct RowDivider: View {
    var leading: CGFloat = 64

    var body: some View {
        Rectangle().fill(NyxColor.line).frame(height: 1).padding(.leading, leading)
    }
}

/// The heading of a part of a page, above its cards.
struct SectionHeader: View {
    var title: String
    var action: (label: String, run: () -> Void)?

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title)
                .scaledFont(size: 20, weight: .bold, design: .rounded)
                .foregroundStyle(NyxColor.fg)
                .accessibilityAddTraits(.isHeader)
            Spacer()
            if let action {
                Button(action.label, action: action.run)
                    .scaledFont(size: 13, weight: .semibold)
                    .foregroundStyle(NyxColor.accent)
            }
        }
        .padding(.top, 10)
        .padding(.horizontal, 4)
    }
}

// MARK: - Linking a server

/// A one-line card that links the missing server, or signs in to it again: the form opens
/// in a sheet, so a page is never taken over by it.
struct LinkServerRow: View {
    @Environment(NyxStore.self) private var store
    var role: ServerRole
    @State private var open = false

    private var expired: Bool { store.signedOut.contains(role) }
    private var found: Bool { store.suggested[role] != nil }

    var body: some View {
        Button { open = true } label: {
            HStack(spacing: 12) {
                IconBadge(systemName: expired ? "exclamationmark.arrow.triangle.2.circlepath" : "link",
                          tint: expired ? NyxColor.warn : NyxColor.info, size: 36)
                VStack(alignment: .leading, spacing: 2) {
                    Text(expired ? String(localized: "Reconnecter le \(role.label)") : String(localized: "Relier le \(role.label)"))
                        .scaledFont(size: 14, weight: .semibold)
                        .foregroundStyle(NyxColor.fg)
                    Text(expired ? String(localized: "La session a expiré, ou le serveur ne répond plus.")
                         : found ? String(localized: "Trouvé sur votre réseau : il ne reste qu'à vous connecter.")
                         : role == .monitor ? String(localized: "Hôtes, sondes, alertes et carte, à côté de l'inventaire.")
                         : String(localized: "Inventaire, IPAM et tâches, à côté de la supervision."))
                        .scaledFont(size: 12)
                        .foregroundStyle(found && !expired ? NyxColor.ok : NyxColor.fg3)
                        .fixedSize(horizontal: false, vertical: true)
                        .multilineTextAlignment(.leading)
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
        .accessibilityHint("Ouvre le formulaire de connexion")
        .sheet(isPresented: $open) {
            NavigationStack {
                ScrollView {
                    ConnectCard(role: role)
                        .padding(16)
                }
                .background(NyxBackdrop())
                .navigationTitle(role == .monitor ? String(localized: "Monitoring") : String(localized: "Manager"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Fermer") { open = false }
                    }
                }
            }
            .presentationDetents([.large])
            .presentationBackground(NyxColor.bgDeep)
        }
        // Linked or signed in again: the sheet has done its job.
        .onChange(of: store.address(role) + (store.signedOut.contains(role) ? "-" : "+")) { _, now in
            if now.hasSuffix("+"), !store.address(role).isEmpty { open = false }
        }
    }
}
