import SwiftUI

/// Qué pantalla corresponde a cada fase. Mientras se retira el acceso solo existe la de reintento: la vista conectada se desmonta.
enum RootScreen: Equatable {
    case welcome, naming, connected, retiring

    init(_ phase: ConnectionModel.Phase) {
        switch phase {
        case .welcome: self = .welcome
        case .naming: self = .naming
        case .connected: self = .connected
        case .retiring: self = .retiring
        }
    }
}

struct RootView: View {
    @ObservedObject var model: ConnectionModel
    let sessions: SessionRegistry
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            switch model.phase {
            case .welcome:
                NavigationStack { WelcomeView(model: model) }
            case .naming(let link):
                NavigationStack { NameDeviceView(model: model, link: link) }
            case .connected(let connection):
                MainTabView(model: model, connection: connection,
                            services: sessions.services(for: connection, model: model))
                    .id(connection.storageID)
            case .retiring:
                RetiringView(model: model)
            }
        }
        .tint(.kiokuInk)
        .privacyShield()
        .task { model.start() }
        // Mientras haya conexión, se comprueba la sesión de vez en cuando: si la retiran en el Mac, se sale a la bienvenida sin tocar nada.
        // Cada minuto y solo con la app delante; al volver a primer plano ya se comprueba aparte.
        .task(id: scenePhase == .active) { if scenePhase == .active { await model.watchSession() } }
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

/// Pantalla única mientras se termina de retirar el acceso de este iPhone.
struct RetiringView: View {
    @ObservedObject var model: ConnectionModel

    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: "lock.trianglebadge.exclamationmark")
                .font(.system(size: 44))
                .foregroundStyle(.orange)
                .accessibilityHidden(true)
            Text("Falta terminar de desconectar este dispositivo")
                .font(.title3.weight(.semibold))
                .multilineTextAlignment(.center)
            Text("No se pudo borrar del todo lo guardado en este dispositivo o el acceso. Mientras tanto Kioku no muestra nada guardado. Desbloquea el dispositivo e inténtalo de nuevo.")
                .font(.subheadline)
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)
            Button("Reintentar") { model.retryDisconnect() }
                .buttonStyle(.borderedProminent)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
