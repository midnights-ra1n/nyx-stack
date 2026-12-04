import SwiftUI

struct LoginView: View {
    @Environment(NyxStore.self) private var store
    @State private var server = ""
    @State private var email = ""
    @State private var password = ""

    private var canSubmit: Bool {
        !server.trimmingCharacters(in: .whitespaces).isEmpty
            && !email.trimmingCharacters(in: .whitespaces).isEmpty
            && !password.isEmpty
            && !store.isBusy
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                VStack(spacing: 14) {
                    NyxMark(size: 82)
                    VStack(spacing: 6) {
                        Text("Nyx")
                            .font(.system(size: 40, weight: .bold, design: .rounded))
                            .foregroundStyle(NyxColor.fg)
                        Text("Votre homelab, en un coup d'œil.")
                            .font(.system(size: 13.5))
                            .foregroundStyle(NyxColor.fg3)
                    }
                }
                .padding(.top, 34)

                GlassPanel(padding: 18) {
                    VStack(spacing: 14) {
                        LoginField(icon: "network", placeholder: "http://192.168.1.10:8081", text: $server, keyboard: .url)
                        LoginField(icon: "envelope.fill", placeholder: "vous@homelab.local", text: $email, keyboard: .email)
                        LoginField(icon: "lock.fill", placeholder: "Mot de passe", text: $password, secure: true)
                            .onSubmit(submit)

                        if let error = store.errorMessage {
                            ErrorNote(text: error)
                        }

                        if store.needsSetup {
                            Text("Aucun compte n'existe encore. Créez le premier compte dans l'interface web, puis revenez ici.")
                                .font(.system(size: 12))
                                .foregroundStyle(NyxColor.warn)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }

                        Button(action: submit) {
                            HStack(spacing: 8) {
                                if store.isBusy {
                                    ProgressView().tint(NyxColor.accentInk).controlSize(.small)
                                } else {
                                    Image(systemName: "arrow.right.to.line.compact")
                                        .font(.system(size: 13, weight: .bold))
                                }
                                Text(store.isBusy ? "Connexion…" : "Se connecter")
                                    .font(.system(size: 14, weight: .semibold))
                            }
                            .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.glassProminent)
                        .tint(NyxColor.accent)
                        .controlSize(.large)
                        .disabled(!canSubmit)
                    }
                }

                Button {
                    store.enterDemo()
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "sparkles")
                        Text("Explorer en mode démo")
                    }
                    .font(.system(size: 13.5, weight: .semibold))
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.glass)
                .controlSize(.large)

                VStack(spacing: 6) {
                    Text("Auto-hébergé. Aucun CDN, aucun traqueur.")
                        .font(.system(size: 11.5))
                        .foregroundStyle(NyxColor.fg3)
                    Text("Nyx 1.4.0")
                        .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                        .foregroundStyle(NyxColor.fg3.opacity(0.7))
                }
                .padding(.bottom, 28)
            }
            .padding(.horizontal, 22)
            .frame(maxWidth: 520)
            .frame(maxWidth: .infinity)
        }
        .nyxDismissKeyboardOnScroll()
        .scrollIndicators(.hidden)
        .onAppear {
            if server.isEmpty { server = store.server }
            email = store.email ?? email
        }
    }

    private func submit() {
        guard canSubmit else { return }
        Task {
            await store.signIn(server: server, email: email, password: password)
        }
    }
}

private struct LoginField: View {
    var icon: String
    var placeholder: String
    @Binding var text: String
    var secure = false
    var keyboard: NyxKeyboard = .standard

    var body: some View {
        HStack(spacing: 11) {
            Image(systemName: icon)
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(NyxColor.accent)
                .frame(width: 20)
            Group {
                if secure {
                    SecureField(placeholder, text: $text)
                } else {
                    TextField(placeholder, text: $text)
                        .nyxKeyboard(keyboard)
                }
            }
            .font(.system(size: 14))
            .foregroundStyle(NyxColor.fg)
            .tint(NyxColor.accent)
        }
        .padding(.horizontal, 13)
        .padding(.vertical, 13)
        .background(NyxColor.bgDeep.opacity(0.35), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(NyxColor.line, lineWidth: 1)
        )
    }
}
