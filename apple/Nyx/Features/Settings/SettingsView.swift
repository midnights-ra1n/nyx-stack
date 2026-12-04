import SwiftUI

struct SettingsView: View {
    @Environment(NyxStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    @State private var server = ""
    @State private var manager = ""
    @State private var saving = false
    @State private var confirmSignOut = false

    private var refreshChoices: [Choice<Int>] {
        [Choice(id: 5, label: "5 s"), Choice(id: 15, label: "15 s"), Choice(id: 30, label: "30 s"), Choice(id: 60, label: "1 min"), Choice(id: 0, label: "Arrêt")]
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    identity
                    connection
                    refresh
                    if !store.isDemo {
                        demoCard
                    } else {
                        demoNotice
                    }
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
        GlassPanel(padding: 18, radius: 28) {
            HStack(spacing: 14) {
                NyxMark(size: 54, showsGlow: false)
                VStack(alignment: .leading, spacing: 4) {
                    Text("Nyx")
                        .font(.system(size: 20, weight: .bold, design: .rounded))
                        .foregroundStyle(NyxColor.fg)
                    Text(store.email ?? "Non connecté")
                        .font(.system(size: 11.5))
                        .foregroundStyle(NyxColor.fg3)
                        .lineLimit(1)
                }
                Spacer()
                StatusPill(
                    level: store.isDemo ? .info : store.phase == .ready ? .ok : .off,
                    text: store.isDemo ? "Démo" : store.phase == .ready ? "Connecté" : "Hors ligne"
                )
            }
        }
    }

    private var connection: some View {
        GlassPanel(title: "Connexion", icon: "network", tint: NyxColor.info) {
            VStack(alignment: .leading, spacing: 12) {
                field(title: "Monitoring", placeholder: "http://192.168.1.10:8081", text: $server)
                field(title: "Manager (optionnel)", placeholder: "http://192.168.1.10:8082", text: $manager)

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
                            .font(.system(size: 13, weight: .semibold))
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.glassProminent)
                .tint(NyxColor.accent)
                .disabled(saving || server.trimmingCharacters(in: .whitespaces).isEmpty)

                if let error = store.errorMessage {
                    ErrorNote(text: error)
                }

                Button(role: .destructive) {
                    confirmSignOut = true
                } label: {
                    Label("Se déconnecter", systemImage: "rectangle.portrait.and.arrow.right")
                        .font(.system(size: 12.5, weight: .medium))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.glass)
                .controlSize(.large)
            }
        }
    }

    private func field(title: String, placeholder: String, text: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            SectionLabel(text: title)
            HStack(spacing: 9) {
                Image(systemName: "link")
                    .font(.system(size: 11))
                    .foregroundStyle(NyxColor.accent)
                TextField(placeholder, text: text)
                    .font(.system(size: 12.5, design: .monospaced))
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
        GlassPanel(title: "Actualisation", icon: "arrow.clockwise", tint: NyxColor.ok) {
            VStack(alignment: .leading, spacing: 9) {
                GlassSegmented(
                    choices: refreshChoices,
                    selection: Binding(
                        get: { store.refreshSeconds },
                        set: { store.setRefresh($0) }
                    ),
                    compact: true
                )
                Text("L'app se met en pause quand elle est en arrière-plan.")
                    .font(.system(size: 10.5))
                    .foregroundStyle(NyxColor.fg3)
            }
        }
    }

    private var demoCard: some View {
        GlassPanel(title: "Démo", icon: "sparkles", tint: NyxColor.accent) {
            VStack(alignment: .leading, spacing: 10) {
                Text("Des données inventées pour parcourir l'interface sans serveur.")
                    .font(.system(size: 11.5))
                    .foregroundStyle(NyxColor.fg2)
                Button {
                    Task {
                        await store.leaveDemo()
                        dismiss()
                    }
                } label: {
                    Label("Quitter la démo", systemImage: "arrow.uturn.backward")
                        .font(.system(size: 12.5, weight: .semibold))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.glass)
                .controlSize(.large)
            }
        }
    }

    private var demoNotice: some View {
        GlassPanel(title: "Démo", icon: "sparkles", tint: NyxColor.accent) {
            Text("Vous parcourez des données de démonstration. Renseignez l'adresse du monitoring ci-dessus pour vous connecter à votre instance.")
                .font(.system(size: 11.5))
                .foregroundStyle(NyxColor.fg2)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var about: some View {
        GlassPanel(title: "À propos", icon: "info.circle", tint: NyxColor.fg3) {
            VStack(spacing: 10) {
                NxyGridLikeRows(rows: [
                    ("Version", "1.4.0 (1)"),
                    ("Licence", "GPL-3.0-or-later"),
                    ("Données", "auto-hébergées"),
                ])
                Divider().overlay(Color.white.opacity(0.08))
                Button {
                    openURL(URL(string: "https://github.com/midnights-ra1n/nyx-stack")!)
                } label: {
                    HStack {
                        Label("Code source et documentation", systemImage: "chevron.left.forwardslash.chevron.right")
                            .font(.system(size: 12, weight: .medium))
                        Spacer()
                        Image(systemName: "arrow.up.right")
                            .font(.system(size: 10, weight: .semibold))
                    }
                    .foregroundStyle(NyxColor.fg2)
                    .padding(.vertical, 2)
                }
                .buttonStyle(.plain)
                Text("Aucun CDN, aucune police distante, aucune télémétrie. Toutes les données restent sur votre réseau.")
                    .font(.system(size: 10.5))
                    .foregroundStyle(NyxColor.fg3)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }
}
