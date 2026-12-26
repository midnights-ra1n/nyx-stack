import Foundation
import WatchConnectivity

/// Sends the widgets' snapshot to the Apple Watch, and reads the monitor again when the watch
/// asks: its message wakes the app in the background, so the session stays on the iPhone.
final class WatchBridge: NSObject, WCSessionDelegate {
    static let shared = WatchBridge()
    private var store: NyxStore?

    func start(_ store: NyxStore) {
        guard WCSession.isSupported() else { return }
        self.store = store
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    /// An empty context, after a sign-out, empties the watch too.
    func push() {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        guard session.activationState == .activated, session.isWatchAppInstalled else { return }
        try? session.updateApplicationContext(WidgetSnapshot.data().map { [WidgetSnapshot.key: $0] } ?? [:])
    }

    func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
        push()
    }

    func sessionWatchStateDidChange(_ session: WCSession) {
        push()
    }

    func sessionDidBecomeInactive(_ session: WCSession) {}

    func sessionDidDeactivate(_ session: WCSession) {
        session.activate()
    }

    func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
        Task { @MainActor in
            await store?.refreshForWatch()
            push()
            replyHandler([:])
        }
    }
}
