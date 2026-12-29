import SwiftUI
import UIKit

enum PrivacyPreference {
    static let hideAppPreview = "hideAppPreview"
}

private struct PrivacyShield: ViewModifier {
    @AppStorage(PrivacyPreference.hideAppPreview) private var hidesPreview = true

    func body(content: Content) -> some View {
        content.overlay {
            PreviewCover(enabled: hidesPreview)
                .ignoresSafeArea()
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }
}

private struct PreviewCover: UIViewRepresentable {
    let enabled: Bool

    func makeUIView(context: Context) -> Cover { Cover(frame: .zero) }
    func updateUIView(_ view: Cover, context: Context) {
        view.enabled = enabled
        view.updateVisibility()
    }

    final class Cover: UIView {
        var enabled = true

        override init(frame: CGRect) {
            super.init(frame: frame)
            isHidden = true
            backgroundColor = .systemBackground
            let center = NotificationCenter.default
            center.addObserver(self, selector: #selector(hideIfNeeded(_:)), name: UIScene.didEnterBackgroundNotification, object: nil)
            center.addObserver(self, selector: #selector(showContent(_:)), name: UIScene.willEnterForegroundNotification, object: nil)
            center.addObserver(self, selector: #selector(showContent(_:)), name: UIScene.didActivateNotification, object: nil)
            if UIDevice.current.userInterfaceIdiom != .pad {
                center.addObserver(self, selector: #selector(hideIfNeeded(_:)), name: UIScene.willDeactivateNotification, object: nil)
            }
        }

        required init?(coder: NSCoder) { return nil }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            updateVisibility()
        }

        func updateVisibility() {
            let state = window?.windowScene?.activationState
            isHidden = !enabled || !(state == .background ||
                (UIDevice.current.userInterfaceIdiom != .pad && state == .foregroundInactive))
        }

        // La cubierta se aplica en el aviso de UIKit, antes de que el sistema tome la vista previa.
        // En iPad cambiar el foco a otra ventana visible no cuenta como salir de Kioku.
        @objc private func hideIfNeeded(_ notification: Notification) {
            if let scene = notification.object as? UIScene, scene === window?.windowScene { isHidden = !enabled }
        }

        @objc private func showContent(_ notification: Notification) {
            if let scene = notification.object as? UIScene, scene === window?.windowScene { isHidden = true }
        }
    }
}

extension View {
    func privacyShield() -> some View { modifier(PrivacyShield()) }
}
