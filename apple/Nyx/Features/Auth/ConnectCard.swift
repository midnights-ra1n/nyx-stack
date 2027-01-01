import SwiftUI

/// Links the server that is missing, or signs in to it again. The address starts with the
/// one the app found on the network (the manager's link, the other default port), and the
/// account with the one already in use: on one nyx-db both servers share it.
struct ConnectCard: View {
    @Environment(NyxStore.self) private var store
    var role: ServerRole

    @State private var address = ""
    @State private var email = ""
    @State private var password = ""
    @State private var code = ""

    private var expired: Bool { store.signedOut.contains(role) }
    private var found: Bool { !address.isEmpty && store.suggested[role] == address }

    private var title: String {
        expired ? String(localized: "Reconnecter le \(role.label)") : String(localized: "Relier le \(role.label)")
    }

    private var blurb: String {
        if expired { return String(localized: "La session a expiré, ou le serveur ne répond plus.") }
        if found { return String(localized: "Trouvé sur votre réseau. Connectez-vous pour le relier.") }
        return role == .monitor
            ? String(localized: "Le monitoring suit les hôtes, les sondes et les alertes. Port par défaut : 8081.")
            : String(localized: "Le manager tient l'inventaire, l'IPAM et les tâches. Port par défaut : 8082.")
    }

    var body: some View {
        Card(title: title, icon: "link", tint: NyxColor.info) {
            VStack(alignment: .leading, spacing: 12) {
                Text(blurb)
                    .scaledFont(size: 12.5)
                    .foregroundStyle(found ? NyxColor.ok : NyxColor.fg2)
                    .fixedSize(horizontal: false, vertical: true)
                LoginField(icon: "network", placeholder: role == .monitor ? "http://192.168.1.10:8081" : "http://192.168.1.10:8082", text: $address, keyboard: .url)
                LoginField(icon: "envelope.fill", placeholder: "vous@homelab.local", text: $email, keyboard: .email)
                LoginField(icon: "lock.fill", placeholder: String(localized: "Mot de passe"), text: $password, secure: true)
                    .onSubmit(submit)
                if store.codeAsked {
                    LoginField(icon: "key.fill", placeholder: String(localized: "Code à 6 chiffres"), text: $code)
                        .onSubmit(submit)
                }
                if let error = store.linkError {
                    ErrorNote(text: error)
                }
                Button(action: submit) {
                    HStack(spacing: 8) {
                        if store.isBusy { ProgressView().controlSize(.small).tint(NyxColor.accentInk) }
                        Text(expired ? String(localized: "Se reconnecter") : String(localized: "Relier"))
                            .scaledFont(size: 14, weight: .semibold)
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.nyxPrimary)
                .tint(NyxColor.accent)
                .controlSize(.large)
                .disabled(store.isBusy)
                Text(role == .manager ? String(localized: "Sans manager, le monitoring reste pleinement utilisable.") : String(localized: "Sans monitoring, le manager reste pleinement utilisable."))
                    .scaledFont(size: 11)
                    .foregroundStyle(NyxColor.fg3)
            }
        }
        .onAppear {
            if address.isEmpty { address = store.suggested[role] ?? store.address(role) }
            if email.isEmpty { email = store.email ?? "" }
        }
    }

    private func submit() {
        Task { await store.link(role, address: address, email: email, password: password, code: code) }
    }
}
