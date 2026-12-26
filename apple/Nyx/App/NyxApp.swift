import SwiftUI

@main
struct NyxApp: App {
    @State private var store: NyxStore

    init() {
        let store = NyxStore()
        _store = State(initialValue: store)
        // Here and not in a view: woken by the watch, the app may show no window.
        WatchBridge.shared.start(store)
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(store)
                .preferredColorScheme(.dark)
                .tint(NyxColor.accent)
        }
    }
}
