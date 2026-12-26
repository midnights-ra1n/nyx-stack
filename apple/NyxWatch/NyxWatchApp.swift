import SwiftUI
import WatchConnectivity

@main
struct NyxWatchApp: App {
    @State private var link = PhoneLink()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            WatchView(link: link)
                .tint(NyxColor.accent)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await link.refresh() } }
        }
    }
}

/// The iPhone holds the session and the address; the watch only shows what it sends.
@Observable
final class PhoneLink: NSObject, WCSessionDelegate {
    var snapshot: WidgetSnapshot?
    var unreachable = false

    override init() {
        super.init()
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    @MainActor
    func refresh() async {
        // Before activation, `activationDidCompleteWith` asks instead.
        guard WCSession.default.activationState == .activated else { return }
        unreachable = await withCheckedContinuation { done in
            WCSession.default.sendMessage([:], replyHandler: { _ in done.resume(returning: false) },
                                          errorHandler: { _ in done.resume(returning: true) })
        }
    }

    func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
        // The system keeps the last context received, across launches.
        show(session.receivedApplicationContext)
        Task { await refresh() }
    }

    func session(_ session: WCSession, didReceiveApplicationContext context: [String: Any]) {
        show(context)
    }

    private func show(_ context: [String: Any]) {
        let fresh = (context[WidgetSnapshot.key] as? Data).flatMap { try? JSONDecoder().decode(WidgetSnapshot.self, from: $0) }
        Task { @MainActor in snapshot = fresh }
    }
}
