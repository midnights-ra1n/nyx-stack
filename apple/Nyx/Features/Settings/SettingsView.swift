import SwiftUI

struct SettingsView: View {
    @Environment(NyxStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    @State private var server = ""
    @State private var manager = ""
    @State private var saving = false
    @State private var confirmSignOut = false

    private var refreshChoices: [Choice<Int>] {
        [Choice(id: 5, label: String(localized: "5 s")), Choice(id: 15, label: String(localized: "15 s")), Choice(id: 30, label: String(localized: "30 s")), Choice(id: 60, label: String(localized: "1 min")), Choice(id: 0, label: String(localized: "Arrêt"))]
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    identity
                    connection
                    refresh
                    language
                    demoCard
                    about
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 40)
            }
            .scrollIndicators(.hidden)
            .background(NyxBackdrop())
            .navigationTitle("Réglages")
            .nyxTitle(inline: true)
            .toolbar {
                ToolbarItem(placement: .nyxTrailing) {
                    Button("Terminé") { dismiss() }
                        .fontWeight(.semibold)
                }
            }
            .onAppear {
                server = store.server
                manager = store.managerServer
            }
            .alert("Se déconnecter ?", isPresented: $confirmSignOut) {
                Button("Annuler", role: .cancel) {}
                Button("Se déconnecter", role: .destructive) {
                    dismiss()
                    Task { await store.signOut() }
                }
            } message: {
                Text("La session sera fermée sur cet appareil.")
            }
        }
    }

    private var identity: some View {
        Card(padding: NyxMetrics.heroPadding) {
            HStack(spacing: 14) {
                NyxMark(size: 54)
                VStack(alignment: .leading, spacing: 4) {
                    Text("Nyx")
                        .scaledFont(size: 20, weight: .bold, design: .rounded)
                        .foregroundStyle(NyxColor.fg)
                    Text(store.email ?? String(localized: "Non connecté"))
                        .scaledFont(size: 11.5)
                        .foregroundStyle(NyxColor.fg3)
                        .lineLimit(1)
                }
                Spacer()
                StatusPill(
                    level: store.isDemo ? .info : store.phase == .ready ? .ok : .off,
                    text: store.isDemo ? String(localized: "Démo") : store.phase == .ready ? String(localized: "Connecté") : String(localized: "Hors ligne")
                )
            }
        }
    }

    private var connection: some View {
        Card(title: String(localized: "Connexion"), icon: "network", tint: NyxColor.info) {
            VStack(alignment: .leading, spacing: 12) {
                field(.monitor, placeholder: String(localized: "http://192.168.1.10:8081"), text: $server)
                field(.manager, placeholder: String(localized: "http://192.168.1.10:8082"), text: $manager)
                Text("L'un, l'autre ou les deux. Une adresse saisie dans le mauvais champ est remise à sa place.")
                    .scaledFont(size: 11.5)
                    .foregroundStyle(NyxColor.fg3)
                    .fixedSize(horizontal: false, vertical: true)

                Button {
                    saving = true
                    Task {
                        await store.saveConnection(server: server, manager: manager)
                        saving = false
                        if store.phase == .ready { dismiss() }
                    }
                } label: {
                    HStack(spacing: 7) {
                        if saving { ProgressView().controlSize(.small).tint(NyxColor.accentInk) }
                        Text("Enregistrer et reconnecter")
                            .scaledFont(size: 13, weight: .semibold)
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.nyxPrimary)
                .tint(NyxColor.accent)
                .disabled(saving || (server + manager).trimmingCharacters(in: .whitespaces).isEmpty)

                if let error = store.errorMessage {
                    ErrorNote(text: error)
                }

                Button(role: .destructive) {
                    confirmSignOut = true
                } label: {
                    Label("Se déconnecter", systemImage: "rectangle.portrait.and.arrow.right")
                        .scaledFont(size: 12.5, weight: .medium)
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.nyxSecondary)
                .controlSize(.large)
            }
        }
    }

    private func state(_ role: ServerRole) -> (NyxLevel, String)? {
        if store.isDemo || store.address(role).isEmpty { return nil }
        return store.signedOut.contains(role) ? (.warn, "À reconnecter") : (.ok, "Connecté")
    }

    private func field(_ role: ServerRole, placeholder: String, text: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                SectionLabel(text: role == .monitor ? String(localized: "Monitoring") : String(localized: "Manager"))
                Spacer()
                if let (level, label) = state(role) {
                    StatusPill(level: level, text: label)
                }
            }
            HStack(spacing: 9) {
                Image(systemName: "link")
                    .scaledFont(size: 11)
                    .foregroundStyle(NyxColor.accent)
                TextField(placeholder, text: text)
                    .scaledFont(size: 12.5, design: .monospaced)
                    .nyxKeyboard(.url)
                    .foregroundStyle(NyxColor.fg)
            }
            .padding(.horizontal, 11)
            .padding(.vertical, 11)
            .background(NyxColor.bgDeep.opacity(0.3), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(NyxColor.line, lineWidth: 1))
        }
    }

    private var refresh: some View {
        Card(title: String(localized: "Actualisation"), icon: "arrow.clockwise", tint: NyxColor.ok) {
            VStack(alignment: .leading, spacing: 9) {
                Segmented(
                    choices: refreshChoices,
                    selection: Binding(
                        get: { store.refreshSeconds },
                        set: { store.setRefresh($0) }
                    ),
                    compact: true
                )
                Text("L'app se met en pause quand elle est en arrière-plan.")
                    .scaledFont(size: 10.5)
                    .foregroundStyle(NyxColor.fg3)
            }
        }
    }

    /// iOS keeps each app's language in its own Settings page: the device's by default.
    private var language: some View {
        Card(title: String(localized: "Langue"), icon: "globe", tint: NyxColor.info) {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text(Locale.current.localizedString(forLanguageCode: Bundle.main.preferredLocalizations.first ?? "fr")?.capitalized ?? "")
                        .scaledFont(size: 14, weight: .medium)
                        .foregroundStyle(NyxColor.fg)
                    Spacer()
                    Button("Changer") {
                        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                    }
                    .scaledFont(size: 13, weight: .semibold)
                    .foregroundStyle(NyxColor.accent)
                }
                Text("Par défaut, celle de l'appareil. Elle se change dans les Réglages d'iOS, page de Nyx.")
                    .scaledFont(size: 10.5)
                    .foregroundStyle(NyxColor.fg3)
            }
        }
    }

    private var demoCard: some View {
        Card(title: String(localized: "Démo"), icon: "sparkles", tint: NyxColor.accent) {
            VStack(alignment: .leading, spacing: 10) {
                Text(store.isDemo
                     ? String(localized: "Vous parcourez des données inventées. Quittez la démo pour retrouver votre instance.")
                     : String(localized: "Des données inventées pour parcourir l'interface sans serveur."))
                    .scaledFont(size: 12)
                    .foregroundStyle(NyxColor.fg2)
                    .fixedSize(horizontal: false, vertical: true)
                Button {
                    dismiss()
                    if store.isDemo {
                        Task { await store.leaveDemo() }
                    } else {
                        store.enterDemo()
                    }
                } label: {
                    Label(store.isDemo ? String(localized: "Quitter la démo") : String(localized: "Explorer la démo"),
                          systemImage: store.isDemo ? "arrow.uturn.backward" : "sparkles")
                        .scaledFont(size: 12.5, weight: .semibold)
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.nyxSecondary)
                .controlSize(.large)
            }
        }
    }

    private var about: some View {
        NavigationLink {
            AboutView()
        } label: {
            Card(padding: 16) {
                HStack(spacing: 12) {
                    NyxMark(size: 34)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("À propos de Nyx")
                            .scaledFont(size: 13.5, weight: .semibold)
                            .foregroundStyle(NyxColor.fg)
                        Text("Version \(NyxPlatform.version) · serveurs, liens, vie privée")
                            .scaledFont(size: 11.5)
                            .foregroundStyle(NyxColor.fg3)
                    }
                    Spacer()
                    Image(systemName: "chevron.right")
                        .scaledFont(size: 12, weight: .semibold)
                        .foregroundStyle(NyxColor.fg3)
                }
            }
        }
        .buttonStyle(.plain)
    }
}
