import SwiftUI

struct ConnectedView: View {
    @ObservedObject var model: ConnectionModel
    let connection: StoredConnection
    @State private var confirmDisconnect = false
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        List {
            Section {
                statusRow
                if case .unreachable(let error) = model.health {
                    ProblemView(message: error.message, advice: error.advice)
                }
                Button {
                    Task { await model.checkConnection() }
                } label: {
                    Label("Volver a comprobar", systemImage: "arrow.clockwise")
                }
                .disabled(model.health == .checking)
            } header: {
                Text("Estado")
            }

            Section {
                LabeledContent("Mac", value: connection.origin.host)
                LabeledContent("Este iPhone", value: connection.deviceName)
            } header: {
                Text("Conexión")
            } footer: {
                Text("Las notas y el asistente llegarán en próximas versiones. De momento, esta app solo conecta de forma segura tu iPhone con tu Mac.")
            }

            Section {
                Button("Desconectar este iPhone", role: .destructive) { confirmDisconnect = true }
                    .accessibilityHint("Borra el acceso guardado en este iPhone")
            }
        }
        .navigationTitle("Kioku")
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.checkConnection() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await model.checkConnection() } }
        }
        .confirmationDialog("¿Desconectar este iPhone?", isPresented: $confirmDisconnect, titleVisibility: .visible) {
            Button("Desconectar", role: .destructive) { model.disconnect() }
            Button("Cancelar", role: .cancel) {}
        } message: {
            Text("Se borrará el acceso guardado en este iPhone. Para que quede retirado del todo, entra también en el Mac, en Conexiones y sincronización, y elimina este dispositivo de la lista.")
        }
        .alert("No se ha podido desconectar", isPresented: Binding(get: { model.disconnectFailed }, set: { if !$0 { model.dismissDisconnectError() } })) {
            Button("Entendido", role: .cancel) {}
        } message: {
            Text("No se pudo borrar el acceso guardado. Desbloquea el iPhone e inténtalo de nuevo.")
        }
    }

    @ViewBuilder
    private var statusRow: some View {
        switch model.health {
        case .checking:
            HStack(spacing: 10) {
                ProgressView()
                Text("Comprobando la conexión…")
            }
            .accessibilityElement(children: .combine)
        case .connected:
            Label("Conectado a tu Mac", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
        case .unreachable(.storage):
            Label("Falta borrar el acceso de este iPhone", systemImage: "lock.trianglebadge.exclamationmark").foregroundStyle(.orange)
        case .unreachable:
            Label("Tu Mac no responde", systemImage: "wifi.exclamationmark").foregroundStyle(.orange)
        }
    }
}
