import AVFoundation
import SwiftUI
import UIKit
import VisionKit

/// Pantalla completa con la cámara. El contenido del QR no se guarda ni se registra.
struct ScanScreen: View {
    @ObservedObject var model: ConnectionModel
    @Binding var isPresented: Bool
    @State private var access: Access = .checking

    enum Access { case checking, ready, unsupported, denied }

    var body: some View {
        NavigationStack {
            ZStack(alignment: .bottom) {
                switch access {
                case .checking:
                    ProgressView("Preparando la cámara…")
                case .ready:
                    QRScannerView { text in model.accept(linkText: text) }
                        .ignoresSafeArea()
                        .accessibilityLabel("Cámara para escanear el código QR del Mac")
                    hint
                case .unsupported:
                    fallback(title: "Este dispositivo no puede escanear códigos aquí",
                             detail: "Vuelve atrás y usa «Pegar enlace»: copia el enlace en el Mac y pégalo en Kioku.",
                             systemImage: "camera.metering.unknown", showSettings: false)
                case .denied:
                    fallback(title: "Kioku no tiene permiso para usar la cámara",
                             detail: "Actívalo en Ajustes → Kioku → Cámara, o vuelve atrás y usa «Pegar enlace».",
                             systemImage: "camera.fill", showSettings: true)
                }
            }
            .navigationTitle("Escanear código")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancelar") { isPresented = false }
                }
            }
        }
        .privacyShield()
        .task { await prepare() }
    }

    private var hint: some View {
        VStack(spacing: 8) {
            if let problem = model.linkProblem {
                Label(problem.message, systemImage: "xmark.octagon.fill").font(.headline)
                Text(problem.advice).font(.footnote)
            } else {
                Text("Apunta la cámara al código QR que aparece en el Mac.").font(.headline)
            }
        }
        .multilineTextAlignment(.center)
        .padding()
        .frame(maxWidth: .infinity)
        .background(.regularMaterial)
    }

    private func fallback(title: String, detail: String, systemImage: String, showSettings: Bool) -> some View {
        ContentUnavailableView {
            Label(title, systemImage: systemImage)
        } description: {
            Text(detail)
        } actions: {
            if showSettings {
                Button("Abrir Ajustes") {
                    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                }
                .buttonStyle(.borderedProminent)
            }
            Button("Volver") { isPresented = false }
        }
    }

    private func prepare() async {
        guard DataScannerViewController.isSupported else { access = .unsupported; return }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .notDetermined:
            let granted = await AVCaptureDevice.requestAccess(for: .video)
            access = granted ? .ready : .denied
        case .authorized:
            access = DataScannerViewController.isAvailable ? .ready : .unsupported
        default:
            access = .denied
        }
    }
}

/// Envoltorio de `DataScannerViewController` limitado a códigos QR.
struct QRScannerView: UIViewControllerRepresentable {
    /// Devuelve `true` si el texto era un enlace válido (entonces se detiene el escaneo).
    let onCode: (String) -> Bool

    func makeCoordinator() -> Coordinator { Coordinator(onCode: onCode) }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])],
            qualityLevel: .balanced,
            recognizesMultipleItems: false,
            isHighFrameRateTrackingEnabled: false,
            isPinchToZoomEnabled: true,
            isGuidanceEnabled: true,
            isHighlightingEnabled: true
        )
        scanner.delegate = context.coordinator
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {
        context.coordinator.onCode = onCode
        if !scanner.isScanning { try? scanner.startScanning() }
    }

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) {
        scanner.stopScanning()
    }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        var onCode: (String) -> Bool
        private var lastAttempt = Date.distantPast

        init(onCode: @escaping (String) -> Bool) { self.onCode = onCode }

        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            handle(addedItems, in: dataScanner)
        }

        func dataScanner(_ dataScanner: DataScannerViewController, didTapOn item: RecognizedItem) {
            handle([item], in: dataScanner)
        }

        private func handle(_ items: [RecognizedItem], in scanner: DataScannerViewController) {
            // Evita reintentar el mismo código inválido en bucle.
            guard Date().timeIntervalSince(lastAttempt) > 1.5 else { return }
            for case .barcode(let barcode) in items {
                guard let text = barcode.payloadStringValue else { continue }
                lastAttempt = Date()
                if onCode(text) { scanner.stopScanning() }
                return
            }
        }
    }
}
