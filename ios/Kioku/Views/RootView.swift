import SwiftUI

struct RootView: View {
    @ObservedObject var model: ConnectionModel

    var body: some View {
        Group {
            switch model.phase {
            case .welcome:
                NavigationStack { WelcomeView(model: model) }
            case .naming(let link):
                NavigationStack { NameDeviceView(model: model, link: link) }
            case .connected(let connection):
                MainTabView(model: model, connection: connection)
            }
        }
        .privacyShield()
        .task { model.start() }
    }
}

/// Bloque de error con el qué y el siguiente paso.
struct ProblemView: View {
    let message: String
    let advice: String

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(message, systemImage: "exclamationmark.triangle.fill")
                .font(.headline)
                .foregroundStyle(.orange)
            Text(advice).font(.subheadline)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}
