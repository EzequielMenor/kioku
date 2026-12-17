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

    /// Fase en la que el Mac lleva 25 s sin responder.
    enum Stall: Equatable {
        /// Aún se comprobaba el motor: el texto no ha salido y se puede guardar tal cual.
        case checkingEngine
        /// La petición ya salió: no se reenvía ni se encola sola.
        case sending
    }

    /// Qué hacer cuando el Mac no responde.
    enum StallChoice: Equatable {
        case saveForLater
        case keepWaiting
        case stopWaiting
    }

    struct DraftSnapshot: Equatable {
        let text: String
        let uncertain: Bool
    }

    @Published private(set) var busy = false
    @Published private(set) var error: String?
    @Published private(set) var pendingConsent: KioEngine?
    /// El Mac lleva mucho tiempo sin responder en esta fase.
    @Published private(set) var stall: Stall?
    /// Aviso al recuperar un borrador que se estaba enviando al cerrarse la app.
    @Published private(set) var draftWarning: String?

    static let maxLength = OutboxModel.maxCaptureLength
    /// Marca que dice que la captura estaba en manos del Mac cuando se guardó el borrador.
    static let sendingContext = ["state": "sending"]
    static let uncertainDraftMessage = "No sabemos si esto llegó a Kio. Revisa antes de volver a enviarlo."

    private let loadEngine: @MainActor () async throws -> KioEngine
    private let ask: @MainActor (String) async throws -> KioReply
    private let stallAfter: Duration
    private var drafts: DraftStore?
    /// Proveedor externo aprobado durante esta presentación de la captura.
    private var approved: KioEngine?
    /// Motor que se ofreció en el aviso de permiso; sobrevive al cierre del diálogo.
    private var consentEngine: KioEngine?
    private var abort: Abort?
    private var userCancelled = false
    private var workFinished = false
    private var cancelActiveWork: (() -> Void)?
    private var stallContinuation: CheckedContinuation<StallChoice, Never>?

    private enum Abort { case saveForLater, stopWaiting }

    init(loadEngine: @escaping @MainActor () async throws -> KioEngine,
         ask: @escaping @MainActor (String) async throws -> KioReply,
         drafts: DraftStore? = nil,
         stallAfter: Duration = .seconds(25)) {
        self.loadEngine = loadEngine
        self.ask = ask
        self.drafts = drafts
        self.stallAfter = stallAfter
    }

    /// La hoja entrega al modelo el almacén de borradores del entorno.
    func attachDrafts(_ store: DraftStore?) {
        if drafts == nil { drafts = store }
    }

    /// Cierra el permiso sin aceptarlo: la próxima vez se vuelve a preguntar.
    func cancelConsent() {
        pendingConsent = nil
        consentEngine = nil
    }

    // MARK: borrador

    /// Recupera lo escrito; si quedó a mitad de envío lo dice y no reenvía solo.
    func restoreDraft() -> DraftSnapshot {
        guard let draft = drafts?.draft(DraftStore.Key.capture) else {
            return DraftSnapshot(text: "", uncertain: false)
        }
        let uncertain = draft.context["state"] == "sending"
        if uncertain { draftWarning = Self.uncertainDraftMessage }
        return DraftSnapshot(text: draft.text, uncertain: uncertain)
    }

    /// Guarda el texto mientras se escribe, sin marca de envío.
    func draftChanged(_ text: String) {
        saveDraftPlain(text)
    }

    func discardDraft() {
        drafts?.clear(DraftStore.Key.capture)
        draftWarning = nil
    }

    private func saveDraftPlain(_ text: String) {
        guard let drafts else { return }
        if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            drafts.clear(DraftStore.Key.capture)
        } else {
            drafts.save(text, for: DraftStore.Key.capture)
        }
    }

    private func markSending(_ text: String) {
        drafts?.save(text, for: DraftStore.Key.capture, context: Self.sendingContext)
    }

    private func clearDraft() {
        drafts?.clear(DraftStore.Key.capture)
        draftWarning = nil
    }

    // MARK: aviso de espera

    /// Responde al aviso «El Mac no responde».
    func resolveStall(_ choice: StallChoice) {
        guard let continuation = stallContinuation else { return }
        stallContinuation = nil
        continuation.resume(returning: choice)
    }

    /// «Cancelar» mientras se envía: corta la petición de red.
    func cancelSending() {
        guard busy else { return }
        userCancelled = true
        if let continuation = stallContinuation {
            stallContinuation = nil
            continuation.resume(returning: .keepWaiting)
        }
        stall = nil
        cancelActiveWork?()
    }

    /// Ejecuta una operación con aviso si tarda más de `stallAfter`. La tarea hija es una `Task` de Swift:
    /// al cancelarla se cancela también la petición de red en curso.
    private enum Staged<T> {
        case finished(Result<T, Error>)
        case savedForLater
        case stopped
        case cancelled
    }

    private func runStaged<T>(_ stage: Stall,
                              _ operation: @escaping @MainActor () async throws -> T) async -> Staged<T> {
        abort = nil
        userCancelled = false
        workFinished = false
        let work = Task { @MainActor () -> Result<T, Error> in
            do { return .success(try await operation()) }
            catch { return .failure(error) }
        }
        cancelActiveWork = { work.cancel() }
        let delay = stallAfter
        let timer = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: delay) } catch { return }
                guard let self, !Task.isCancelled, !self.workFinished, self.abort == nil, !self.userCancelled else { return }
                self.stall = stage
                let choice = await withCheckedContinuation { (continuation: CheckedContinuation<StallChoice, Never>) in
                    self.stallContinuation = continuation
                }
                self.stall = nil
                guard !Task.isCancelled, !self.workFinished, self.abort == nil, !self.userCancelled else { return }
                switch choice {
                case .keepWaiting:
                    continue
                case .saveForLater:
                    self.abort = .saveForLater
                    self.cancelActiveWork?()
                    return
                case .stopWaiting:
                    self.abort = .stopWaiting
                    self.cancelActiveWork?()
                    return
                }
            }
        }
        let result = await work.value
        workFinished = true
        timer.cancel()
        if let continuation = stallContinuation {
            stallContinuation = nil
            continuation.resume(returning: .keepWaiting)
        }
        stall = nil
        cancelActiveWork = nil
        await timer.value
        if userCancelled { return .cancelled }
        switch abort {
        case .saveForLater: return .savedForLater
        case .stopWaiting: return .stopped
        case nil: break
        }
        return .finished(result)
    }

    // MARK: envío

    func submit(_ raw: String, offline: Bool, consent: Consent? = nil,
                queueLiteral: @escaping @MainActor (String) async -> Bool) async -> Outcome? {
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
        // El texto ya queda a salvo como borrador y sin ninguna marca anterior.
        saveDraftPlain(raw)

        if offline { return await queue(text, raw: raw, using: queueLiteral) }

        let engine: KioEngine
        switch await runStaged(.checkingEngine, loadEngine) {
        case .finished(.success(let value)):
            engine = value
        case .finished(.failure(let issue)):
            if issue is CancellationError { return .cancelled }
            if let kioku = issue as? KiokuError, kioku == .revoked { return .cancelled }
            if let kioku = issue as? KiokuError, kioku == .unreachable || kioku == .secureConnection {
                // Comprobar el motor no envió el texto: guardarlo tal cual es seguro.
                return await queue(text, raw: raw, using: queueLiteral)
            }
            error = "No se pudo comprobar Kio. El texto sigue aquí; inténtalo de nuevo."
            return nil
        case .savedForLater, .stopped, .cancelled:
            // La comprobación del motor no llegó a enviar el texto: es seguro encolarlo.
            return await queue(text, raw: raw, using: queueLiteral)
        }

        if !engine.knownLocal && approved != engine {
            if consent == nil || consentEngine != engine {
                pendingConsent = engine
                consentEngine = engine
                return .needsConsent(engine)
            }
            if consent == .session, engine.identified { approved = engine }
            pendingConsent = nil
            consentEngine = nil
        } else {
            pendingConsent = nil
            consentEngine = nil
        }

        // Antes de que salga la petición: si la app se cierra aquí, al reabrir se avisará.
        markSending(raw)
        switch await runStaged(.sending, { try await self.ask(text) }) {
        case .finished(.success(let reply)):
            clearDraft()
            return .kio(reply.answer)
        case .finished(.failure(let failure)):
            saveDraftPlain(raw) // conserva el texto y quita la marca de envío
            if failure is CancellationError { return .cancelled }
            guard let captureFailure = failure as? CaptureAskFailure else {
                error = "Kio no confirmó el resultado. Comprueba si ya se guardó o cambió algo antes de reintentar. El texto sigue aquí."
                return nil
            }
            switch captureFailure {
            case .offline, .captureUnavailable:
                // Definitivamente antes de iniciar el turno (red no alcanzada o 503 con code capture_unavailable).
                return await queue(text, raw: raw, using: queueLiteral)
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
        case .savedForLater, .stopped:
            // La petición ya salió: no se reenvía ni se encola sola.
            saveDraftPlain(raw)
            error = "El Mac no responde. Kio podría haber recibido el texto; no se volverá a enviar solo. Revisa antes de volver a intentarlo. El texto sigue aquí."
            return nil
        case .cancelled:
            saveDraftPlain(raw)
            error = "Se detuvo el envío. Kio podría haber recibido el texto; revisa antes de volver a intentarlo. El texto sigue aquí."
            return .cancelled
        }
    }

    private func queue(_ text: String, raw: String, using queueLiteral: @MainActor (String) async -> Bool) async -> Outcome? {
        if await queueLiteral(text) {
            clearDraft()
            return .queued
        }
        error = "No se pudo guardar la captura en este iPhone. El texto sigue aquí."
        saveDraftPlain(raw)
        return nil
    }
}

/// Captura rápida natural única: un solo campo de texto que entiende Kio. Sin tipos ni formularios de tarea.
struct CaptureSheet: View {
    @EnvironmentObject private var outbox: OutboxModel
    @Environment(\.drafts) private var drafts
    @Environment(\.dismiss) private var dismiss
    @StateObject private var model: CaptureModel
    @State private var text = ""
    @State private var reply: String?
    @State private var confirmDiscard = false
    @State private var showConsent = false
    @State private var showStall = false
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
                    if model.busy {
                        Button("Cancelar") { model.cancelSending() }
                    } else {
                        Button(reply == nil ? "Cancelar" : "Listo") {
                            if trimmedText.isEmpty { dismiss() }
                            else { confirmDiscard = true }
                        }
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(model.busy ? "Enviando…" : reply == nil ? "Guardar" : "Responder") { Task { await save() } }
                        .fontWeight(.semibold)
                        .disabled(!canSave)
                }
            }
            .alert("¿Descartar el borrador?", isPresented: $confirmDiscard) {
                Button("Descartar", role: .destructive) {
                    model.discardDraft()
                    text = ""
                    dismiss()
                }
                Button("Seguir escribiendo", role: .cancel) {}
            } message: {
                Text("Lo escrito se borrará de este iPhone.")
            }
            .alert("Compartir con un proveedor externo", isPresented: $showConsent) {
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
            .alert("El Mac no responde", isPresented: $showStall) {
                if model.stall == .checkingEngine {
                    Button("Guardar para enviar después") { model.resolveStall(.saveForLater) }
                } else {
                    Button("Dejar de esperar") { model.resolveStall(.stopWaiting) }
                }
                Button("Seguir esperando", role: .cancel) { model.resolveStall(.keepWaiting) }
            } message: {
                Text(stallMessage)
            }
        }
        .onAppear {
            showConsent = model.pendingConsent != nil
            showStall = model.stall != nil
        }
        .onChange(of: model.pendingConsent) { _, engine in
            // El alerta se cierra solo; el motor ofrecido sigue guardado hasta que se elija o se cancele.
            showConsent = engine != nil
        }
        .onChange(of: model.stall) { _, stall in
            showStall = stall != nil
        }
        .task {
            model.attachDrafts(drafts)
            let restored = model.restoreDraft()
            if text.isEmpty, !restored.text.isEmpty { text = restored.text }
            do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
            if model.draftWarning == nil { focused = true }
        }
    }

    private var stallMessage: String {
        if model.stall == .checkingEngine {
            return "Kio no ha contestado todavía. Puedes guardar la captura en el iPhone para enviarla más tarde o seguir esperando."
        }
        return "Kio podría haber recibido ya tu texto. Si dejas de esperar, el texto se queda aquí y no se enviará solo; revisa Kio antes de volver a enviarlo."
    }

    private var consentMessage: String {
        let origin = model.pendingConsent?.origin?.replacingOccurrences(of: "https://", with: "")
            .replacingOccurrences(of: "http://", with: "") ?? ""
        let provider = origin.isEmpty ? "un proveedor externo no identificado" : "un proveedor externo (\(origin))"
        return "Kio usa \(provider). El texto de la captura se enviará a ese proveedor; las notas que lea siguen el filtro de privacidad del iPhone."
    }

    private var editor: some View {
        ZStack(alignment: .topLeading) {
            TextEditor(text: Binding(get: { text }, set: { value in
                text = value
                model.draftChanged(value)
            }))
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
            } else if let warning = model.draftWarning {
                Text(warning).font(.footnote).foregroundStyle(.orange)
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
