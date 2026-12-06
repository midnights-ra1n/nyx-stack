import SwiftUI
import UIKit

/// About Nyx: the app, the servers it talks to and their versions, the links a bug report
/// or a curious reader needs, and what the app does not do with your data.
struct AboutView: View {
    @Environment(NyxStore.self) private var store
    @State private var versions: [ServerRole: String] = [:]
    @State private var shown = false
    @State private var copied = false

    private static let repo = "https://github.com/midnights-ra1n/nyx-stack"

    var body: some View {
        ScrollView {
            VStack(spacing: 14) {
                hero
                servers
                links
                privacy
                Text("Logiciel libre, sous licence GPL-3.0-or-later.")
                    .scaledFont(size: 11)
                    .foregroundStyle(NyxColor.fg3)
                    .padding(.top, 4)
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 40)
        }
        .scrollIndicators(.hidden)
        .background(NyxBackdrop())
        .navigationTitle("À propos")
        .nyxTitle(inline: true)
        .task { await loadVersions() }
        // Once, when the page opens; nothing moves afterwards.
        .onAppear { withAnimation(.spring(duration: 0.7, bounce: 0.25)) { shown = true } }
    }

    private var hero: some View {
        Card(padding: NyxMetrics.heroPadding) {
            VStack(spacing: 10) {
                NyxMark(size: 76)
                    .scaleEffect(shown ? 1 : 0.7)
                    .rotationEffect(.degrees(shown ? 0 : -45))
                    .opacity(shown ? 1 : 0)
                Text("Nyx")
                    .scaledFont(size: 24, weight: .bold, design: .rounded)
                    .foregroundStyle(NyxColor.fg)
                Text("Monitoring et manager pour le homelab")
                    .scaledFont(size: 12.5)
                    .foregroundStyle(NyxColor.fg2)
                HStack(spacing: 6) {
                    TagPill(text: String(localized: "Version \(NyxPlatform.version)"), tint: NyxColor.accent)
                    TagPill(text: String(localized: "Build \(NyxPlatform.build)"), tint: NyxColor.fg3)
                }
                .padding(.top, 2)
                Button {
                    NyxPlatform.copy(details)
                    copied = true
                } label: {
                    Label(copied ? String(localized: "Copié") : String(localized: "Copier les informations"), systemImage: copied ? "checkmark" : "doc.on.doc")
                        .scaledFont(size: 12, weight: .semibold)
                }
                .buttonStyle(.nyxSecondary)
                .padding(.top, 4)
            }
            .frame(maxWidth: .infinity)
        }
    }

    private var servers: some View {
        Card(title: String(localized: "Serveurs"), icon: "server.rack", tint: NyxColor.info) {
            VStack(spacing: 12) {
                ForEach([ServerRole.monitor, .manager], id: \.self) { role in
                    HStack(spacing: 10) {
                        StatusDot(level: level(role), size: 7)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(role == .monitor ? String(localized: "Monitoring") : String(localized: "Manager"))
                                .scaledFont(size: 12.5, weight: .medium)
                                .foregroundStyle(NyxColor.fg)
                            Text(store.isDemo ? String(localized: "Démo") : store.address(role).isEmpty ? String(localized: "Non configuré") : store.address(role))
                                .scaledFont(size: 11)
                                .foregroundStyle(NyxColor.fg3)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                        Spacer(minLength: 8)
                        Text(versions[role] ?? "—")
                            .scaledFont(size: 12, weight: .semibold, design: .rounded)
                            .foregroundStyle(NyxColor.fg2)
                    }
                }
                if let mismatch {
                    Text(mismatch)
                        .scaledFont(size: 11)
                        .foregroundStyle(NyxColor.warn)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private var links: some View {
        Card(title: String(localized: "Liens"), icon: "link", tint: NyxColor.accent) {
            VStack(spacing: 0) {
                link(String(localized: "Code source"), icon: "chevron.left.forwardslash.chevron.right", path: "")
                link(String(localized: "Documentation de l'app"), icon: "book", path: "/blob/dev/apple/README.md")
                link(String(localized: "Nouveautés"), icon: "sparkles", path: "/releases")
                link(String(localized: "Signaler un problème"), icon: "exclamationmark.bubble", path: "/issues")
                link(String(localized: "Licence"), icon: "doc.text", path: "/blob/dev/LICENSE")
                link(String(localized: "Composants tiers"), icon: "shippingbox", path: "/blob/dev/THIRD-PARTY.md", last: true)
            }
        }
    }

    private var privacy: some View {
        Card(title: String(localized: "Vie privée"), icon: "lock.shield", tint: NyxColor.ok) {
            VStack(alignment: .leading, spacing: 8) {
                ForEach([
                    String(localized: "Aucune télémétrie, aucun compte Nyx, aucune publicité."),
                    String(localized: "Aucun CDN ni police distante : tout est dans l'app."),
                    String(localized: "L'app ne parle qu'à vos serveurs. Vos données restent sur votre réseau."),
                ], id: \.self) { line in
                    Label {
                        Text(line)
                            .scaledFont(size: 12)
                            .foregroundStyle(NyxColor.fg2)
                            .fixedSize(horizontal: false, vertical: true)
                    } icon: {
                        Image(systemName: "checkmark")
                            .scaledFont(size: 10, weight: .bold)
                            .foregroundStyle(NyxColor.ok)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func link(_ title: String, icon: String, path: String, last: Bool = false) -> some View {
        VStack(spacing: 0) {
            Button {
                NyxPlatform.open(URL(string: Self.repo + path)!)
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: icon)
                        .scaledFont(size: 13)
                        .foregroundStyle(NyxColor.fg3)
                        .frame(width: 22)
                    Text(title)
                        .scaledFont(size: 13)
                        .foregroundStyle(NyxColor.fg)
                    Spacer()
                    Image(systemName: "arrow.up.right")
                        .scaledFont(size: 10, weight: .semibold)
                        .foregroundStyle(NyxColor.fg3)
                }
                .padding(.vertical, 11)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if !last {
                Rectangle().fill(NyxColor.line).frame(height: 1).padding(.leading, 32)
            }
        }
    }

    private func level(_ role: ServerRole) -> NyxLevel {
        if store.isDemo { return .info }
        if store.address(role).isEmpty { return .off }
        if store.signedOut.contains(role) { return .warn }
        return versions[role] == nil ? .off : .ok
    }

    /// The app is built against one server version; a gap is the usual cause of odd screens.
    private var mismatch: String? {
        let gaps = versions.filter { $0.value != NyxPlatform.version }
        guard !gaps.isEmpty else { return nil }
        return String(localized: "Version différente de l'app (\(NyxPlatform.version)) : mettez à jour l'un ou l'autre si un écran semble incomplet.")
    }

    private var details: String {
        var lines = ["Nyx iOS \(NyxPlatform.version) (\(NyxPlatform.build))", "iOS \(UIDevice.current.systemVersion)"]
        for role in [ServerRole.monitor, .manager] where versions[role] != nil {
            lines.append("\(role == .monitor ? "Monitoring" : "Manager") \(versions[role]!)")
        }
        return lines.joined(separator: "\n")
    }

    private struct Version: Decodable { let version: String }

    private func loadVersions() async {
        guard !store.isDemo else { return }
        for (role, client) in [(ServerRole.monitor, store.api), (.manager, store.managerAPI)] {
            if let client, let v: Version = try? await client.get("/api/system/version") {
                versions[role] = v.version
            }
        }
    }
}
