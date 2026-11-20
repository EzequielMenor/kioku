import SwiftUI

/// Tapa el contenido cuando la escena no está activa, para que el selector de apps no muestre nada.
private struct PrivacyShield: ViewModifier {
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content.overlay {
            if scenePhase != .active {
                ZStack {
                    Color(.systemBackground).ignoresSafeArea()
                    VStack(spacing: 12) {
                        Image(systemName: "lock.fill").font(.largeTitle)
                        Text("Kioku").font(.title2.bold())
                    }
                    .foregroundStyle(.secondary)
                }
                .accessibilityHidden(true)
            }
        }
    }
}

extension View {
    func privacyShield() -> some View { modifier(PrivacyShield()) }
}
