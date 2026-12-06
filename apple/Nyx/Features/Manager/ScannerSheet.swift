import SwiftUI
import VisionKit

/// Scans a label's QR code and opens its record. The phone's own Camera app works too: the
/// manager's page then offers to open the record here, through `nyx://`.
struct ScannerSheet: View {
    @Environment(NyxStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var notice: String?

    private var available: Bool {
        DataScannerViewController.isSupported && DataScannerViewController.isAvailable
    }

    var body: some View {
        NavigationStack {
            ZStack(alignment: .bottom) {
                if available {
                    QRScanner { payload in found(payload) }
                        .ignoresSafeArea()
                        .accessibilityLabel("Aperçu de l'appareil photo")
                } else {
                    VStack(spacing: 12) {
                        Image(systemName: "camera.fill")
                            .scaledFont(size: 34)
                            .foregroundStyle(NyxColor.fg3)
                        Text("L'appareil photo n'est pas disponible.")
                            .scaledFont(size: 15, weight: .semibold)
                            .foregroundStyle(NyxColor.fg)
                        Text("Autorisez Nyx à l'utiliser dans Réglages, Confidentialité, Appareil photo. L'app Appareil photo d'iOS lit aussi les étiquettes.")
                            .scaledFont(size: 13)
                            .foregroundStyle(NyxColor.fg3)
                            .multilineTextAlignment(.center)
                    }
                    .padding(32)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(NyxBackdrop())
                }
                Text(notice ?? String(localized: "Visez le QR code d'une étiquette du manager."))
                    .scaledFont(size: 13, weight: .medium)
                    .foregroundStyle(notice == nil ? NyxColor.fg : NyxColor.warn)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .background(NyxColor.bgDeep.opacity(0.85), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .padding(24)
                    .accessibilityAddTraits(.updatesFrequently)
            }
            .navigationTitle("Scanner une étiquette")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Fermer") { dismiss() }
                }
            }
        }
    }

    private func found(_ payload: String) {
        if let url = URL(string: payload.trimmingCharacters(in: .whitespacesAndNewlines)), NyxLink.item(from: url) != nil {
            dismiss()
            // After the sheet is gone: the record opens above the tabs.
            Task {
                try? await Task.sleep(for: .milliseconds(350))
                store.open(url)
            }
        } else {
            notice = String(localized: "Ce code n'ouvre pas une fiche Nyx.")
        }
    }
}

/// VisionKit's live scanner, limited to QR codes.
private struct QRScanner: UIViewControllerRepresentable {
    var onCode: (String) -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])],
            qualityLevel: .fast,
            recognizesMultipleItems: false,
            isHighFrameRateTrackingEnabled: false,
            isHighlightingEnabled: true
        )
        scanner.delegate = context.coordinator
        try? scanner.startScanning()
        return scanner
    }

    func updateUIViewController(_ controller: DataScannerViewController, context: Context) {}

    static func dismantleUIViewController(_ controller: DataScannerViewController, coordinator: Coordinator) {
        controller.stopScanning()
    }

    func makeCoordinator() -> Coordinator { Coordinator(onCode: onCode) }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let onCode: (String) -> Void
        private var last = ""

        init(onCode: @escaping (String) -> Void) { self.onCode = onCode }

        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
            for item in items {
                // The same code stays in view for a while: read it once.
                if case let .barcode(code) = item, let text = code.payloadStringValue, text != last {
                    last = text
                    UINotificationFeedbackGenerator().notificationOccurred(.success)
                    onCode(text)
                    return
                }
            }
        }
    }
}
