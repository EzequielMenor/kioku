import SwiftUI
import UIKit

/// Orquesta la captura natural: Kio en línea; si el Mac no puede atenderla antes de empezar o no hay conexión,
/// la cola literal guarda el texto íntegro sin perderlo ni duplicarlo.
@MainActor
final class CaptureModel: ObservableObject {
    enum Consent: Equatable { case once, session }

    enum Outcome: Equatable {
        case kio(String)
        case queued
        case needsConsent(KioEngine)
        case cancelled
    }

    @Published private(set) var busy = false
    @Published private(set) var error: String?
    @Published private(set) var pendingConsent: KioEngine?

    static let maxLength = OutboxModel.maxCaptureLength

    private let loadEngine: @MainActor () async throws -> KioEngine
    private let ask: @MainActor (String) async throws -> KioReply
    /// Proveedor externo aprobado durante esta presentación de la captura.
    private var approved: KioEngine?

    init(loadEngine: @escaping @MainActor () async throws -> KioEngine,
         ask: @escaping @MainActor (String) async throws -> KioReply) {
        self.loadEngine = loadEngine
        self.ask = ask
    }

    func cancelConsent() { pendingConsent = nil }

    func submit(_ raw: String, offline: Bool, consent: Consent? = nil,
                queueLiteral: @MainActor (String) async -> Bool) async -> Outcome? {
        guard !busy else { return nil }
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else {
            error = "Escribe algo para guardar."
            return nil
        }
        guard text.count <= Self.maxLength else {
            error = "La captura admite hasta \(Self.maxLength) caracteres."
            return nil
        }
        error = nil
        busy = true
        defer { busy = false }

        if offline { return await queue(text, using: queueLiteral) }

        let engine: KioEngine
        do {
            engine = try await loadEngine()
        } catch is CancellationError {
            return .cancelled
        } catch let issue as KiokuError where issue == .revoked {
            return .cancelled
        } catch let issue as KiokuError where issue == .unreachable || issue == .secureConnection {
            // Comprobar el motor no envió el texto: guardarlo tal cual es seguro.
            return await queue(text, using: queueLiteral)
        } catch {
            self.error = "No se pudo comprobar Kio. El texto sigue aquí; inténtalo de nuevo."
            return nil
        }

        if !engine.knownLocal && approved != engine {
            if consent == nil || pendingConsent != engine {
                pendingConsent = engine
                return .needsConsent(engine)
            }
            if consent == .session, engine.identified { approved = engine }
            pendingConsent = nil
        } else {
            pendingConsent = nil
        }

        do {
            let reply = try await ask(text)
            return .kio(reply.answer)
        } catch is CancellationError {
            return .cancelled
        } catch let failure as CaptureAskFailure {
            switch failure {
            case .offline, .captureUnavailable:
                // Definitivamente antes de iniciar el turno (red no alcanzada o 503 con code capture_unavailable).
                return await queue(text, using: queueLiteral)
            case .revoked:
                return .cancelled
            case .privacyChanged:
                error = "La privacidad de la bóveda cambió durante la consulta. El texto sigue aquí; vuelve a intentarlo."
            case .timedOut:
                error = "Se agotó la espera. Kio podría haber actuado; comprueba el resultado antes de reintentar. El texto sigue aquí."
            case .messageTooLarge:
                error = "El texto es demasiado grande para Kio."
            case .redirected:
                error = KiokuError.redirected.message
            case .invalid:
                error = "Revisa el texto: Kio no lo ha aceptado."
            case .rejected(let message):
                error = message
            case .unavailable:
                error = "Kio no está disponible ahora. El texto sigue aquí."
            case .uncertain:
                error = "Kio no confirmó el resultado. Comprueba si ya se guardó o cambió algo antes de reintentar. El texto sigue aquí."
            }
            return nil
        } catch {
            self.error = "Kio no confirmó el resultado. Comprueba si ya se guardó o cambió algo antes de reintentar. El texto sigue aquí."
            return nil
        }
    }

    private func queue(_ text: String, using queueLiteral: @MainActor (String) async -> Bool) async -> Outcome? {
        if await queueLiteral(text) { return .queued }
        error = "No se pudo guardar la captura en este iPhone. El texto sigue aquí."
        return nil
    }
}

/// Captura rápida natural única: un solo campo de texto que entiende Kio. Sin tipos ni formularios de tarea.
struct CaptureSheet: View {
    @EnvironmentObject private var outbox: OutboxModel
    @Environment(\.dismiss) private var dismiss
    @StateObject private var model: CaptureModel
    @State private var text = ""
    @State private var reply: String?
    @State private var confirmDiscard = false
    @FocusState private var focused: Bool
    private let onFinished: () -> Void

    init(connection: ConnectionModel, onFinished: @escaping () -> Void) {
        let thread = UUID().uuidString.lowercased() // las respuestas de esta hoja siguen el mismo hilo
        _model = StateObject(wrappedValue: CaptureModel(
            loadEngine: { try await connection.read(.assistantEngine, as: KioEngine.self) },
            ask: { try await connection.askCapture(message: $0, conversation: thread) }
        ))
        self.onFinished = onFinished
    }

    private var trimmedText: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var lengthWarning: String? {
        trimmedText.count <= CaptureModel.maxLength ? nil : "La captura admite hasta \(CaptureModel.maxLength) caracteres."
    }
    private var canSave: Bool {
        !model.busy && model.pendingConsent == nil && !trimmedText.isEmpty && lengthWarning == nil
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    HStack(alignment: .top, spacing: 12) {
                        KioMark().frame(width: 30, height: 30)
                        Text("Cuéntaselo a Kio con tus palabras: lo guarda o lo cambia donde toca.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityElement(children: .combine)
                    }
                    if let reply {
                        Text(reply)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(14)
                            .background(Color.kiokuInk.opacity(0.08), in: RoundedRectangle(cornerRadius: 14))
                            .accessibilityLabel("Respuesta de Kio: \(reply)")
                    }
                    editor
                }
                .padding(.horizontal, 22)
                .padding(.vertical, 16)
                .disabled(model.busy)
            }
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom, spacing: 0) { status }
            .background(Color.kiokuPage.ignoresSafeArea())
            .navigationTitle("Captura rápida")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(reply == nil ? "Cancelar" : "Listo") {
                        if trimmedText.isEmpty { dismiss() }
                        else { confirmDiscard = true }
                    }
                    .disabled(model.busy)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(model.busy ? "Enviando…" : reply == nil ? "Guardar" : "Responder") { Task { await save() } }
                        .fontWeight(.semibold)
                        .disabled(!canSave)
                }
            }
            .confirmationDialog("¿Descartar el borrador?", isPresented: $confirmDiscard, titleVisibility: .visible) {
                Button("Descartar", role: .destructive) { dismiss() }
                Button("Seguir escribiendo", role: .cancel) {}
            }
            .confirmationDialog("Compartir con un proveedor externo", isPresented: consentBinding, titleVisibility: .visible) {
                if let engine = model.pendingConsent {
                    Button("Enviar solo esta vez") { Task { await save(consent: .once) } }
                    if engine.identified {
                        Button("Permitir en esta sesión y enviar") { Task { await save(consent: .session) } }
                    }
                }
                Button("Cancelar", role: .cancel) { model.cancelConsent() }
            } message: {
                Text(consentMessage)
            }
        }
        .task {
            do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
            focused = true
        }
    }

    private var consentBinding: Binding<Bool> {
        Binding(get: { model.pendingConsent != nil },
                set: { if !$0 { model.cancelConsent() } })
    }

    private var consentMessage: String {
        let origin = model.pendingConsent?.origin?.replacingOccurrences(of: "https://", with: "")
            .replacingOccurrences(of: "http://", with: "") ?? ""
        let provider = origin.isEmpty ? "un proveedor externo no identificado" : "un proveedor externo (\(origin))"
        return "Kio usa \(provider). El texto de la captura se enviará a ese proveedor; las notas que lea siguen el filtro de privacidad del iPhone."
    }

    private var editor: some View {
        ZStack(alignment: .topLeading) {
            TextEditor(text: $text)
                .focused($focused)
                .font(.body)
                .scrollContentBackground(.hidden)
                .frame(minHeight: reply == nil ? 220 : 120)
                .accessibilityLabel("Texto de la captura rápida")
            if text.isEmpty {
                Text(reply == nil ? "Una idea, una tarea, una cita, un cambio…" : "Sigue hablando con Kio…")
                    .foregroundStyle(.secondary)
                    .padding(.top, 8)
                    .padding(.leading, 5)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
    }

    /// Avisos y pista al pie, junto al teclado.
    @ViewBuilder private var status: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let warning = lengthWarning {
                Text(warning).font(.footnote).foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            } else if let error = model.error {
                Text(error).font(.footnote).foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text(outbox.isOnline
                     ? "Kio lo entiende y lo guarda o cambia donde toca. Si no está disponible, se guarda tal cual."
                     : "Sin conexión: se guarda tal cual en el iPhone y se enviará cuando vuelva la conexión.")
                    .font(.footnote).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 22)
        .padding(.vertical, 10)
        .background(Color.kiokuPage)
        .disabled(model.busy)
    }

    private func save(consent: CaptureModel.Consent? = nil) async {
        guard !model.busy, !trimmedText.isEmpty, lengthWarning == nil else { return }
        focused = false
        let outcome = await model.submit(text, offline: !outbox.isOnline, consent: consent) { [outbox] value in
            await outbox.capture(value)
        }
        switch outcome {
        case .kio(let answer)?:
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            // La hoja sigue abierta: Kio puede haber preguntado algo.
            reply = answer.isEmpty ? "Hecho." : answer
            text = ""
            onFinished()
            UIAccessibility.post(notification: .announcement, argument: reply)
        case .queued?:
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            finish()
        case .needsConsent?:
            break
        case .cancelled?:
            break
        case nil:
            UINotificationFeedbackGenerator().notificationOccurred(.error)
        }
    }

    private func finish() {
        text = ""
        onFinished()
        dismiss()
    }
}

/// Nota manual real: el único alta manual que conserva el iPhone. Necesita conexión y no pasa por la cola.
struct NoteCreateSheet: View {
    @Environment(\.dismiss) private var dismiss
    private let creator: CreationClient
    private let onCreated: (String) -> Void

    @State private var title = ""
    @State private var bodyText = ""
    @State private var saving = false
    @State private var unknownDraft: String?
    @State private var error: String?
    @State private var confirmDiscard = false
    @FocusState private var focused: Field?

    private enum Field: Hashable { case title, body }

    init(creator: CreationClient, onCreated: @escaping (String) -> Void) {
        self.creator = creator
        self.onCreated = onCreated
    }

    private var trimmedTitle: String { title.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var hasDraft: Bool { !trimmedTitle.isEmpty || !bodyText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var currentDraft: String { title + "\u{0}" + bodyText }
    private var lengthWarning: String? {
        if trimmedTitle.count > CreationClient.maxTitleLength {
            return "El título admite hasta \(CreationClient.maxTitleLength) caracteres."
        }
        if bodyText.count > CreationClient.maxBodyLength {
            return "La nota admite hasta \(CreationClient.maxBodyLength) caracteres."
        }
        return nil
    }
    private var canSave: Bool {
        !saving && unknownDraft != currentDraft && lengthWarning == nil && !trimmedTitle.isEmpty
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    TextField("Título de la nota", text: $title)
                        .font(.system(.title2, design: .serif, weight: .semibold))
                        .padding(.vertical, 8)
                        .focused($focused, equals: .title)
                        .submitLabel(.next)
                        .onSubmit { focused = .body }
                    Divider()
                    ZStack(alignment: .topLeading) {
                        TextEditor(text: $bodyText)
                            .focused($focused, equals: .body)
                            .font(.body)
                            .scrollContentBackground(.hidden)
                            .frame(minHeight: 210)
                            .accessibilityLabel("Texto de la nota")
                        if bodyText.isEmpty {
                            Text("Escribe aquí (opcional)")
                                .foregroundStyle(.secondary)
                                .padding(.top, 8)
                                .padding(.leading, 5)
                                .allowsHitTesting(false)
                                .accessibilityHidden(true)
                        }
                    }
                }
                .padding(.horizontal, 22)
                .padding(.vertical, 16)
                .disabled(saving)
            }
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom, spacing: 0) { status }
            .background(Color.kiokuPage.ignoresSafeArea())
            .navigationTitle("Nueva nota")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancelar") {
                        if !hasDraft { dismiss() }
                        else { confirmDiscard = true }
                    }
                    .disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "Guardando…" : "Guardar") { Task { await save() } }
                        .fontWeight(.semibold)
                        .disabled(!canSave)
                }
            }
            .confirmationDialog("¿Descartar el borrador?", isPresented: $confirmDiscard, titleVisibility: .visible) {
                Button("Descartar", role: .destructive) { dismiss() }
                Button("Seguir escribiendo", role: .cancel) {}
            }
        }
        .task {
            do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
            focused = .title
        }
    }

    @ViewBuilder private var status: some View {
        VStack(alignment: .leading, spacing: 6) {
            if unknownDraft == currentDraft {
                Text(CreationClient.Failure.outcomeUnknown.message).font(.footnote)
                Button("He comprobado que no se creó. Permitir otro intento") {
                    unknownDraft = nil
                    error = nil
                }
                .font(.subheadline)
            } else if let error = lengthWarning ?? error {
                Text(error).font(.footnote).foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text("Se guarda en el Mac. Necesitas conexión.")
                    .font(.footnote).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 22)
        .padding(.vertical, 10)
        .background(Color.kiokuPage)
        .disabled(saving)
    }

    private func save() async {
        guard canSave else { return }
        saving = true
        defer { saving = false }
        do {
            let path = try await creator.createNote(title: trimmedTitle, body: bodyText)
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            onCreated(path)
            title = ""
            bodyText = ""
            dismiss()
        } catch let failure as CreationClient.Failure {
            error = failure.message
            if failure == .outcomeUnknown { unknownDraft = currentDraft }
            UINotificationFeedbackGenerator().notificationOccurred(.error)
        } catch {
            self.error = "No se pudo crear. El borrador sigue aquí."
            UINotificationFeedbackGenerator().notificationOccurred(.error)
        }
    }
}
