import SwiftUI

#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// The measurements shared by the screens.
enum NyxMetrics {
    /// The room under the last card. The tab bar of iOS floats over the content and already
    /// insets it; the Mac has no bar at all, so a screen just ends a little above the edge.
    static var bottomInset: CGFloat {
        #if os(iOS)
        32
        #else
        28
        #endif
    }
}

/// The kinds of software keyboard that matter here, without naming a UIKit type in shared code.
enum NyxKeyboard {
    case standard, email, url
}

/// A sheet height that iOS can size; macOS sheets keep their own size.
enum NyxSheetSize {
    case medium, large
}

extension View {
    /// The large or inline navigation title, on the platforms that have one.
    @ViewBuilder
    func nyxTitle(inline: Bool) -> some View {
        #if os(iOS)
        navigationBarTitleDisplayMode(inline ? .inline : .large)
        #else
        self
        #endif
    }

    /// A search field in the navigation bar on iOS, in the toolbar on macOS.
    @ViewBuilder
    func nyxSearchable(text: Binding<String>, prompt: String) -> some View {
        #if os(iOS)
        searchable(text: text, placement: .navigationBarDrawer(displayMode: .always), prompt: prompt)
        #else
        searchable(text: text, prompt: prompt)
        #endif
    }

    /// Keyboard that suits a field, where there is a software keyboard.
    @ViewBuilder
    func nyxKeyboard(_ kind: NyxKeyboard = .standard) -> some View {
        #if os(iOS)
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
        #else
        self
        #endif
    }

    @ViewBuilder
    func nyxDismissKeyboardOnScroll() -> some View {
        #if os(iOS)
        scrollDismissesKeyboard(.interactively)
        #else
        self
        #endif
    }

    @ViewBuilder
    func nyxDetents(_ size: NyxSheetSize) -> some View {
        #if os(iOS)
        switch size {
        case .medium: presentationDetents([.medium])
        case .large: presentationDetents([.large])
        }
        #else
        self
        #endif
    }
}

extension ToolbarItemPlacement {
    /// The trailing edge of the bar: the top bar on iOS, the primary action on the Mac.
    static var nyxTrailing: ToolbarItemPlacement {
        #if os(iOS)
        .topBarTrailing
        #else
        .primaryAction
        #endif
    }
}

extension Scene {
    /// A comfortable window on the Mac; the phone keeps the system's sizing.
    @SceneBuilder
    func nyxDesktopWindow() -> some Scene {
        #if os(macOS)
        defaultSize(width: 1180, height: 820)
        #else
        self
        #endif
    }
}

/// Clipboard and browser, without importing UIKit or AppKit in every screen.
enum NyxPlatform {
    static func copy(_ text: String) {
        #if os(iOS)
        UIPasteboard.general.string = text
        #elseif os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        #endif
    }

    static func open(_ url: URL) {
        #if os(iOS)
        UIApplication.shared.open(url)
        #elseif os(macOS)
        NSWorkspace.shared.open(url)
        #endif
    }
}
