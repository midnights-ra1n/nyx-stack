import SwiftUI
import UIKit

/// The measurements shared by the screens.
enum NyxMetrics {
    /// The room under the last card: the floating tab bar already insets the content.
    static let bottomInset: CGFloat = 32
    /// Every card, tile and list on a page; boxes inside a card use 12.
    static let radius: CGFloat = 22
    /// The first card of a page, which leads it.
    static let heroPadding: CGFloat = 20
}

/// The kinds of software keyboard that matter here, without naming a UIKit type in the screens.
enum NyxKeyboard {
    case standard, email, url
}

enum NyxSheetSize {
    case medium, large
}

extension View {
    func nyxTitle(inline: Bool) -> some View {
        navigationBarTitleDisplayMode(inline ? .inline : .large)
    }

    func nyxSearchable(text: Binding<String>, prompt: String) -> some View {
        searchable(text: text, placement: .navigationBarDrawer(displayMode: .always), prompt: prompt)
    }

    @ViewBuilder
    func nyxKeyboard(_ kind: NyxKeyboard = .standard) -> some View {
        switch kind {
        case .standard:
            self
        case .email:
            keyboardType(.emailAddress)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
        case .url:
            keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
        }
    }

    func nyxDismissKeyboardOnScroll() -> some View {
        scrollDismissesKeyboard(.interactively)
    }

    func nyxDetents(_ size: NyxSheetSize) -> some View {
        presentationDetents([size == .medium ? .medium : .large])
    }

    /// A horizontal scroller inside a screen's 16 pt margin that still runs to the edges of
    /// the screen, so its last item slides under the edge instead of being cut by the margin.
    func nyxBleed(_ margin: CGFloat = 16) -> some View {
        contentMargins(.horizontal, margin, for: .scrollContent)
            .padding(.horizontal, -margin)
    }
}

extension ToolbarItemPlacement {
    static var nyxTrailing: ToolbarItemPlacement { .topBarTrailing }
}

/// Clipboard and browser, without importing UIKit in every screen.
enum NyxPlatform {
    /// `1.4.0`, from the bundle, so no screen repeats a number that goes stale.
    static let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "—"
    static let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "—"

    static func copy(_ text: String) {
        UIPasteboard.general.string = text
    }

    static func open(_ url: URL) {
        UIApplication.shared.open(url)
    }
}
