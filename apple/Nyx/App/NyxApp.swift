import SwiftUI

@main
struct NyxApp: App {
    @State private var store = NyxStore()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(store)
                .preferredColorScheme(.dark)
                .tint(NyxColor.accent)
        }
        .nyxDesktopWindow()
    }
}
