import SwiftUI

struct ConnectedView: View {
    @ObservedObject var model: ConnectionModel
    @EnvironmentObject private var outbox: OutboxModel
    let connection: StoredConnection
    @State private var confirmDisconnect = false
    @State private var confirmDiscardChain: PendingChange?
    @State private var captureEngine: KioEngine?
    @State private var capturePermissionError: String?
    @State private var updatingCapturePermission = false
    @State private var confirmCapturePermission = false
    /// Hasta completar la comprobación al abrir Ajustes no se pinta «Conectado» en verde aunque el estado anterior dijera que sí.
    @State private var verified = false
    @AppStorage(TutorialOffer.decidedKey) private var tutorialDecided = false
    @State private var showTutorial = false
    @AppStorage(PrivacyPreference.hideAppPreview) private var hidesPreview = true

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
                LabeledContent("Este dispositivo", value: connection.deviceName)
            } header: {
                Text("Conexión")
            } footer: {
                Text("Las notas, capturas y casillas de tareas se guardan en este dispositivo y se sincronizan cuando el Mac está disponible. Crear tareas, consultar la agenda y hablar con Kio necesitan conexión.")
            }

            pendingSection
            capturePermissionSection

            Section {
                NavigationLink {
                    TrashView(connection: model, restored: { outbox.reloadScreens() })
                } label: {
                    Label("Papelera", systemImage: "trash")
                }
            } footer: {
                Text("Restaura en su carpeta original lo que hayas borrado.")
            }

            Section {
                Button {
                    showTutorial = true
                } label: {
                    Label("Tutorial rápido", systemImage: "graduationcap")
                }
            } header: {
                Text("Ayuda")
            }

            Section {
                Toggle("Ocultar la vista previa de Kioku", isOn: $hidesPreview)
            } header: {
                Text("Privacidad")
            } footer: {
                Text("Oculta el contenido al salir de la app. Si lo desactivas, tus notas pueden verse en el selector de apps.")
            }

            Section {
                Button("Desconectar este dispositivo", role: .destructive) { confirmDisconnect = true }
                    .accessibilityHint("Borra el acceso guardado en este dispositivo")
            }

            Section {
                Link("Política de privacidad", destination: PrivacyPolicy.url)
            } footer: {
                Text("Kioku no usa analítica, publicidad ni rastreadores. Este dispositivo solo se conecta a tu Mac, que puede compartir contenido con el modelo externo que autorices.")
            }
        }
        .navigationTitle("Ajustes")
        .task {
            await model.checkConnection()
            verified = true
            await loadCaptureEngine()
        }
        .onChange(of: outbox.isOnline) { _, online in
            if !online {
                verified = false
                Task {
                    await model.checkConnection()
                    verified = true
                }
            }
        }
        .confirmationDialog(outbox.unsentCount > 0 ? "Hay cambios sin enviar" : "¿Desconectar este dispositivo?", isPresented: $confirmDisconnect, titleVisibility: .visible) {
            Button(outbox.unsentCount > 0 ? "Desconectar y perder \(plural(outbox.unsentCount, "cambio", "cambios"))" : "Desconectar", role: .destructive) { model.disconnect() }
            Button("Cancelar", role: .cancel) {}
        } message: {
            Text(disconnectMessage)
        }
        .confirmationDialog(chainDialogTitle, isPresented: Binding(get: { confirmDiscardChain != nil }, set: { if !$0 { confirmDiscardChain = nil } }), titleVisibility: .visible) {
            if let change = confirmDiscardChain {
                Button("Descartar", role: .destructive) { Task { await outbox.discardBlockedChain(change) } }
            }
            Button("Cancelar", role: .cancel) {}
        } message: {
            Text("Si hubo un conflicto, la copia que se guardó en el Mac se queda donde está; solo se olvida lo que tenías pendiente de esa nota en este dispositivo.")
        }
        .confirmationDialog("¿Permitir este modelo externo?", isPresented: $confirmCapturePermission, titleVisibility: .visible) {
            Button("Permitir siempre a este modelo") {
                guard let id = captureEngine?.captureModel else { return }
                Task { await changeCapturePermission(to: id) }
            }
            Button("Cancelar", role: .cancel) {}
        } message: {
            Text("\(captureEngine?.origin ?? "El proveedor") recibirá tus mensajes y capturas, además del contenido que Kio consulte para organizarlos. El permiso solo vale para este modelo.")
        }
        .sheet(isPresented: $showTutorial, onDismiss: { tutorialDecided = true }) {
            QuickTutorialView(origin: .settings)
        }
    }

    private var capturePermissionSection: some View {
        Section {
            if let engine = captureEngine {
                if engine.captureConsentSaved == true {
                    Button("Retirar permiso del modelo externo", role: .destructive) {
                        Task { await changeCapturePermission(to: nil) }
                    }
                }
                if engine.captureAllowed != true, engine.captureModel != nil {
                    Button("Permitir este modelo externo…") { confirmCapturePermission = true }
                }
                if engine.captureOrganizer == true, engine.knownLocal {
                    Text("Kio organiza las capturas con el modelo del Mac.")
                } else if engine.captureOrganizer != true {
                    Text("El Mac no tiene activo el ordenado automático.")
                } else if engine.captureAllowed != true {
                    Text("Las capturas se quedan en Bandeja hasta que haya un modelo autorizado.")
                }
                if let name = engine.model, let origin = engine.origin {
                    LabeledContent(name, value: origin)
                }
            }
            if let error = capturePermissionError {
                Text(error).font(.footnote).foregroundStyle(.secondary)
                Button("Consultar de nuevo") { Task { await loadCaptureEngine() } }
            }
        } header: {
            Text("Kio y Captura rápida")
        } footer: {
            Text("Puedes seguir guardando capturas aunque Kio no esté disponible.")
        }
        .disabled(updatingCapturePermission)
    }

    private func loadCaptureEngine() async {
        do {
            captureEngine = try await model.read(.assistantEngine, as: KioEngine.self)
            capturePermissionError = nil
        } catch {
            capturePermissionError = "No se pudo consultar el modelo de Kio."
        }
    }

    private func changeCapturePermission(to id: String?) async {
        updatingCapturePermission = true
        defer { updatingCapturePermission = false }
        do {
            try await model.setCaptureConsent(model: id)
            await loadCaptureEngine()
        } catch {
            await loadCaptureEngine()
            capturePermissionError = "No se pudo cambiar el permiso. Comprueba el modelo actual y vuelve a intentarlo."
        }
    }

    private var chainDialogTitle: String {
        guard let change = confirmDiscardChain, let size = outbox.blockedChainSize(change) else { return "¿Descartar los cambios de esta nota?" }
        return "¿Descartar \(plural(size, "cambio", "cambios")) de esta nota?"
    }

    private var disconnectMessage: String {
        let base = "Se borrará el acceso y las copias guardadas en este dispositivo. Para que quede retirado del todo, entra también en el Mac, en Conexiones y sincronización, y elimina este dispositivo de la lista."
        guard outbox.unsentCount > 0 else { return base }
        return "Tienes \(plural(outbox.unsentCount, "cambio", "cambios")) sin enviar al Mac y se perderán. Espera a que se envíen, o desconecta igualmente. " + base
    }

    // MARK: cambios pendientes

    @ViewBuilder
    private var pendingSection: some View {
        let pending = PendingChangesCopy.listed(outbox.changes)
        Section {
            if let notice = outbox.storageNotice { storageNotice(notice) }
            if pending.isEmpty {
                Label(PendingChangesCopy.empty, systemImage: "checkmark.circle")
                    .foregroundStyle(.secondary)
            } else {
                ForEach(pending) { change in
                    PendingChangeRow(change: change, waiting: outbox.isWaiting(change), chainSize: outbox.blockedChainSize(change), hasDependents: outbox.hasDependents(change),
                                     retry: { Task { await outbox.retry(change) } },
                                     discard: { Task { await outbox.discard(change) } },
                                     discardChain: { confirmDiscardChain = change })
                }
            }
            if outbox.hasPending {
                Button {
                    Task { await outbox.flush() }
                } label: {
                    Label("Enviar ahora", systemImage: "arrow.up.circle")
                }
                .disabled(outbox.isSending)
            }
        } header: {
            Text("Cambios pendientes")
        } footer: {
            if !pending.isEmpty {
                Text(PendingChangesCopy.footer)
            }
        }
    }

    @ViewBuilder
    private func storageNotice(_ notice: OutboxModel.StorageNotice) -> some View {
        switch notice {
        case .recovered:
            VStack(alignment: .leading, spacing: 8) {
                ProblemView(message: "Una copia guardada en este dispositivo estaba dañada.",
                            advice: "Se ha apartado sin borrarla y Kioku sigue con una copia nueva. Si te falta algún cambio de antes, vuelve a hacerlo.")
                Button("Entendido") { outbox.dismissStorageNotice() }.buttonStyle(.bordered)
            }
        case .unavailable:
            VStack(alignment: .leading, spacing: 8) {
                ProblemView(message: "No se pueden leer los cambios guardados.",
                            advice: "Desbloquea el dispositivo y vuelve a abrir Kioku. No se ha borrado nada.")
                Button("Entendido") { outbox.dismissStorageNotice() }.buttonStyle(.bordered)
            }
        }
    }

    @ViewBuilder
    private var statusRow: some View {
        if !verified, model.health == .connected {
            HStack(spacing: 10) {
                ProgressView()
                Text("Comprobando la conexión…")
            }
            .accessibilityElement(children: .combine)
        } else {
            healthRow
        }
    }

    @ViewBuilder
    private var healthRow: some View {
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
            Label("Falta borrar el acceso de este dispositivo", systemImage: "lock.trianglebadge.exclamationmark").foregroundStyle(.orange)
        case .unreachable:
            Label("Tu Mac no responde", systemImage: "wifi.exclamationmark").foregroundStyle(.orange)
        }
    }
}

/// Un cambio pendiente, enviado, en conflicto o rechazado, con sus acciones.
private struct PendingChangeRow: View {
    let change: PendingChange
    let waiting: Bool
    /// Cuántos cambios hay que descartar para desbloquear la nota, si este cambio está en una cadena parada.
    let chainSize: Int?
    let hasDependents: Bool
    let retry: () -> Void
    let discard: () -> Void
    let discardChain: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(change.summary).font(.body).lineLimit(3)
            Label(stateText, systemImage: change.stateSymbol).font(.subheadline).foregroundStyle(tint)
            actions
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .contain)
    }

    private var stateText: String {
        if waiting { return "Primero tiene que enviarse otro cambio de esta nota" }
        return change.stateText
    }

    private var tint: Color {
        switch change.state {
        case .pending: return .secondary
        case .applied: return .green
        case .conflict, .stale: return .orange
        case .failed: return .red
        }
    }

    @ViewBuilder
    private var actions: some View {
        switch change.state {
        case .failed:
            HStack(spacing: 12) {
                Button("Reintentar", action: retry).buttonStyle(.bordered)
                Button("Descartar", role: .destructive, action: discard).buttonStyle(.bordered).disabled(hasDependents)
            }
        case .conflict, .stale:
            Button("Descartar", role: .destructive, action: discard).buttonStyle(.bordered).disabled(hasDependents)
        case .pending, .applied:
            EmptyView()
        }
        // Desde cualquier cambio de una cadena parada se puede salir de ella; el botón de un solo cambio ya cubre el caso de uno solo.
        if let size = chainSize, size > 1 || change.state == .pending {
            Button("Descartar \(size == 1 ? "el cambio" : "los \(size) cambios") de esta nota", role: .destructive, action: discardChain)
                .buttonStyle(.bordered)
        }
    }
}

/// Lo que enseña Ajustes en «Cambios pendientes»: solo lo que aún no está en el Mac y textos sin tecnicismos.
enum PendingChangesCopy {
    static let empty = "No hay cambios pendientes: todo lo que has hecho en este dispositivo ya está en tu Mac."
    static let footer = "Estos cambios aún no han llegado al Mac. Se enviarán solos cuando vuelva la conexión; puedes pulsar «Enviar ahora» para intentarlo al momento."

    /// Los ya enviados no se listan; los conflictos y rechazos sí, porque hay que decidir qué hacer con ellos.
    static func listed(_ changes: [PendingChange]) -> [PendingChange] {
        changes.reversed().filter { $0.state != .applied }
    }
}
