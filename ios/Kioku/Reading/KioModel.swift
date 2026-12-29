import Foundation

struct KioAction: Decodable, Identifiable, Equatable {
    let id: String
    let ts: String
    let summary: String
    let tool: String
    let undone: String?
    /// El turno al que pertenece. `jobUndo`: el Mac deja a este dispositivo deshacerlo entero (un Mac anterior no lo dice).
    var sessionId: String? = nil
    var jobUndo: Bool? = nil
    /// Las notas que tocó: el Mac solo manda sus rutas.
    var files: [KioFile]? = nil

    /// Si tocó dos o más notas distintas. Una nota movida de carpeta llega como dos rutas con el mismo nombre: es una.
    var coversSeveralNotes: Bool { Set((files ?? []).map { ($0.path as NSString).lastPathComponent }).count > 1 }
}

struct KioFile: Decodable, Equatable {
    let path: String
}

struct KioReply: Decodable {
    let answer: String
    let reads: [String]?
    let actions: [KioAction]?
}

/// Una conversación guardada en el Mac, tal como la lista el móvil (solo las suyas).
struct KioConversationSummary: Decodable, Identifiable, Equatable {
    let id: String
    let title: String
    let updatedAt: String
    let count: Int

    private enum CodingKeys: String, CodingKey { case id, title, updatedAt, count }

    init(id: String, title: String? = nil, updatedAt: String? = nil, count: Int? = nil) {
        self.id = id
        self.title = (title?.isEmpty ?? true) ? "Conversación" : title!
        self.updatedAt = updatedAt ?? ""
        self.count = count ?? 0
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(id: try c.decode(String.self, forKey: .id), title: c.lenient(.title),
                  updatedAt: c.lenient(.updatedAt), count: c.lenientInt(.count))
    }
}

/// Mensaje de una conversación guardada: quién lo escribió, su texto y las notas que leyó para responder.
struct KioStoredMessage: Decodable, Equatable {
    let id: String
    let role: String
    let text: String
    let reads: [String]
    let actions: [KioAction]
    let failed: Bool
    /// El usuario detuvo la respuesta: se conserva lo que llegó a hacer y su Deshacer.
    let stopped: Bool
    /// La consulta a la que pertenece, tal como la numeró el iPhone (`KioAsk.turn`).
    let turn: String?

    private enum CodingKeys: String, CodingKey { case id, role, text, reads, actions, turn, failed = "error", stopped }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = c.lenient(.id) ?? UUID().uuidString
        role = c.lenient(.role) ?? "assistant"
        text = c.lenient(.text) ?? ""
        reads = c.lenientList(.reads)
        actions = c.lenientList(.actions)
        failed = c.lenient(.failed) ?? false
        stopped = c.lenient(.stopped) ?? false
        turn = c.lenient(.turn)
    }
}

/// Recorte y saltos invisibles para mensajes enormes: SwiftUI maqueta mucho más rápido con palabras partidas y burbujas acotadas.
enum KioText {
    /// A partir de aquí un mensaje se enseña recortado con «Ver todo».
    static let collapseLimit = 6_000
    /// Por encima de esto no se activa la selección de texto en la burbuja.
    static let selectionLimit = 1_500
    /// Cada cuántos caracteres se ofrece un corte invisible dentro de una palabra sin espacios.
    static let softChunk = 48

    static func preview(_ text: String, limit: Int = collapseLimit) -> String {
        guard text.count > limit else { return text }
        return String(text.prefix(limit)) + "…"
    }

    /// Solo se parte una tirada de letras o números si supera este largo: no toca enlaces ni signos.
    static let softThreshold = 120

    /// Añade espacios de ancho cero cada `softChunk` caracteres a las tiradas larguísimas de letras o números:
    /// el texto se ve igual, pero se parte al maquetar.
    static func wrapped(_ text: String) -> String {
        var out = ""
        out.reserveCapacity(text.count + text.count / softChunk + 1)
        var run = ""
        func flush() {
            guard !run.isEmpty else { return }
            if run.count > softThreshold {
                var index = 0
                for character in run {
                    if index > 0 && index % softChunk == 0 { out.append("\u{200B}") }
                    out.append(character)
                    index += 1
                }
            } else {
                out += run
            }
            run = ""
        }
        for character in text {
            if character.isLetter || character.isNumber {
                run.append(character)
            } else {
                flush()
                out.append(character)
            }
        }
        flush()
        return out
    }

    static func allowsSelection(_ text: String) -> Bool { text.count <= selectionLimit }

    /// Nombre legible de una nota consultada: los eventos se guardan con un identificador como nombre de archivo.
    static func sourceTitle(_ path: String) -> String {
        let title = NoteName.title(fromPath: path)
        return UUID(uuidString: title) == nil ? title : "Evento del calendario"
    }
}

struct KioStoredConversation: Decodable {
    let id: String
    let messages: [KioStoredMessage]
    /// Kio sigue trabajando en ella. `nil`: un Mac anterior, que no lo dice (y que cancela al cortarse la conexión).
    let pending: Bool?

    private enum CodingKeys: String, CodingKey { case id, messages, pending }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.messages = c.lenientList(.messages)
        self.pending = c.lenient(.pending)
    }
}

enum KioPermissions: String, CaseIterable, Decodable, Equatable {
    case ask, auto, full
}

private struct KioStatus: Decodable {
    let ok: Bool
    let reason: String?
    let permissions: KioPermissions?

    private enum CodingKeys: String, CodingKey { case ok, reason, permissions }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ok = try c.decode(Bool.self, forKey: .ok)
        reason = c.lenient(.reason)
        permissions = c.lenient(.permissions)
    }
}

struct KioEngine: Decodable, Equatable {
    let model: String?
    let local: Bool
    let origin: String?
    let captureModel: String?
    let captureAllowed: Bool?
    let captureConsentSaved: Bool?
    let captureOrganizer: Bool?
    var knownLocal: Bool { local && model?.isEmpty == false }
    var identified: Bool { origin?.isEmpty == false && model?.isEmpty == false }

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.model == rhs.model && lhs.local == rhs.local && lhs.origin == rhs.origin && lhs.captureModel == rhs.captureModel
    }
}

private struct KioAsk: Encodable {
    let message: String
    let conversation: String
    let turn: String
    var captureAuthorization: String? = nil
}

private struct KioCancel: Encodable {
    let conversation: String
    let turn: String
}

/// Consulta enviada cuya respuesta no ha llegado aún. Se guarda (solo identificadores, nunca texto) para recogerla
/// aunque iOS cierre la app mientras Kio trabaja.
struct KioPendingTurn: Codable, Equatable {
    let conversation: String
    let turn: String
    let sentAt: Date
}

private struct KioUndo: Encodable {
    let id: String
}

private struct KioPermissionsReply: Decodable {
    let permissions: KioPermissions?

    private enum CodingKeys: String, CodingKey { case permissions }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        permissions = c.lenient(.permissions)
    }
}

@MainActor
final class KioModel: ObservableObject {
    enum Consent { case once, session, always }

    struct Draft {
        let text: String
        let notePath: String?
    }

    struct Message: Identifiable {
        let id: String
        let text: String
        let fromAssistant: Bool
        /// Nota adjunta a la pregunta: se enseña como etiqueta, nunca como ruta en el texto.
        var notePath: String?
        var blocks: [MarkdownBlock] = []
        var sources: [String] = []
        var actions: [KioAction] = []
        var recoverableDraft: Draft?
        /// Kio respondía y el usuario pulsó «Detener».
        var stopped = false

        init(id: String = UUID().uuidString, text: String, fromAssistant: Bool, notePath: String? = nil,
             blocks: [MarkdownBlock] = [], sources: [String] = [], actions: [KioAction] = [],
             recoverableDraft: Draft? = nil, stopped: Bool = false) {
            self.id = id
            self.text = text
            self.fromAssistant = fromAssistant
            self.notePath = notePath
            self.blocks = blocks
            self.sources = sources
            self.actions = actions
            self.recoverableDraft = recoverableDraft
            self.stopped = stopped
        }
    }

    @Published private(set) var messages: [Message] = []
    /// Conversaciones que el Mac guarda de este iPhone, de la más reciente a la más antigua.
    @Published private(set) var conversations: [KioConversationSummary] = []
    @Published private(set) var revision = 0
    @Published private(set) var busy = false
    @Published private(set) var awaitingReply = false
    @Published private(set) var stopping = false
    @Published private(set) var liveText = ""
    @Published private(set) var liveStatus = ""
    @Published private(set) var liveActivity: String?
    var replyStartedAt: Date? { pendingTurn?.sentAt }
    @Published private(set) var available: Bool?
    @Published private(set) var availabilityReason: String?
    @Published private(set) var permissions: KioPermissions?
    @Published private(set) var savingPermissions = false
    @Published private var engine: KioEngine?
    private var consentEngine: KioEngine?
    @Published private var approvedEngine: KioEngine?
    var modelName: String? { engine?.model }
    var metadataLoaded: Bool { engine != nil }
    @Published var requiresExternalConsent = false
    @Published private(set) var actions: [KioAction] = []
    @Published private(set) var error: String?
    @Published var draft = "" { didSet { persistDraft() } }
    @Published private(set) var attachedPath: String? { didSet { persistDraft() } }

    private let connection: ConnectionModel
    private var refreshGeneration = 0
    private var conversation = UUID().uuidString.lowercased()
    /// La conversación en la que se escribe ahora (la que se continúa al reabrir una guardada).
    var conversationID: String { conversation }
    private var task: Task<Void, Never>?
    private var undoing: Set<String> = []
    private static let pendingKey = "kioPendingTurn"
    /// Solo el identificador de la conversación actual: el texto y la nota adjunta viven en `DraftStore`.
    private static let conversationKey = "kioCurrentConversation"
    private let defaults: UserDefaults
    private let recoveryPause: Duration
    private let recoveryWindow: TimeInterval
    private weak var draftStore: DraftStore?
    private var draftRestored = false
    private var restoredConversation = false
    private var pendingTurn: KioPendingTurn? {
        didSet {
            if let pendingTurn, let data = try? JSONEncoder().encode(pendingTurn) { defaults.set(data, forKey: Self.pendingKey) }
            else { defaults.removeObject(forKey: Self.pendingKey) }
        }
    }

    /// `recoveryPause` y `recoveryWindow`: cada cuánto y durante cuánto se busca en el Mac una respuesta que se quedó a medias.
    init(connection: ConnectionModel, defaults: UserDefaults = .standard, recoveryPause: Duration = .seconds(2),
         recoveryWindow: TimeInterval = KiokuClient.assistantResponseTimeout) {
        self.connection = connection
        self.defaults = defaults
        self.recoveryPause = recoveryPause
        self.recoveryWindow = recoveryWindow
        pendingTurn = defaults.data(forKey: Self.pendingKey).flatMap { try? JSONDecoder().decode(KioPendingTurn.self, from: $0) }
    }

    /// Conecta el borrador seguro de la app: al arrancar se recupera lo escrito y la nota adjunta (una sola vez).
    func useDraftStore(_ store: DraftStore?) {
        guard let store else { return }
        draftStore = store
        guard !draftRestored else { return }
        draftRestored = true
        guard draft.isEmpty, attachedPath == nil, let saved = store.draft(DraftStore.Key.kio) else { return }
        draft = saved.text
        if let path = saved.context["notePath"] { attach(path: path) }
    }

    private func persistDraft() {
        draftStore?.save(draft, for: DraftStore.Key.kio, context: attachedPath.map { ["notePath": $0] } ?? [:])
    }

    private func rememberConversation() {
        defaults.set(conversation, forKey: Self.conversationKey)
    }

    func attach(path: String) {
        guard KiokuEndpoint.isValidNotePath(path) else { return }
        attachedPath = path
    }

    func clearAttachment() { attachedPath = nil }

    var canRestoreDraft: Bool { !busy && draft.isEmpty && attachedPath == nil }

    func restore(_ previous: Draft) {
        guard canRestoreDraft else { return }
        draft = previous.text
        if let path = previous.notePath { attach(path: path) }
    }

    func stop() {
        refreshGeneration += 1
        task?.cancel()
        pendingTurn = nil
        finishWork()
        stopping = false
        messages = []
        conversations = []
        actions = []
        draftStore?.clear(DraftStore.Key.kio)
        defaults.removeObject(forKey: Self.conversationKey)
        draft = ""
        attachedPath = nil
        available = false
        availabilityReason = nil
        permissions = nil
        savingPermissions = false
        engine = nil
        consentEngine = nil
        approvedEngine = nil
        error = nil
        requiresExternalConsent = false
    }

    /// Kio es de todas las ventanas: cerrar la que pidió la consulta no la corta ni deja a las demás sin estado.
    func refresh() async {
        await Task { await performRefresh() }.value
    }

    private func performRefresh() async {
        guard !busy else { return }
        refreshGeneration += 1
        let current = refreshGeneration
        let startingRevision = revision
        available = nil
        engine = nil
        do {
            let status = try await connection.read(.assistantStatus, as: KioStatus.self)
            guard current == refreshGeneration else { return }
            available = status.ok
            availabilityReason = status.reason
            permissions = status.permissions
            if status.ok {
                let engine = try await connection.read(.assistantEngine, as: KioEngine.self)
                guard current == refreshGeneration else { return }
                self.engine = engine
            }
            error = nil
            await refreshActions(generation: current, revision: startingRevision)
            if status.ok {
                await resumePendingTurn()
                await restoreLastConversation()
            }
        } catch is CancellationError {
        } catch {
            guard current == refreshGeneration else { return }
            showUnavailable(error)
        }
    }

    private func refreshActions(generation: Int, revision: Int) async {
        guard let recent = try? await connection.read(.assistantActions, as: [KioAction].self),
              generation == refreshGeneration, revision == self.revision else { return }
        actions = recent
    }

    /// Guarda el modo de permisos de este dispositivo. Solo se cambia cuando el Mac lo confirma.
    func setPermissions(_ mode: KioPermissions) async {
        guard !busy, !savingPermissions else { return }
        savingPermissions = true
        defer { savingPermissions = false }
        let generation = refreshGeneration
        do {
            let data = try await connection.setPermissions(mode)
            guard generation == refreshGeneration else { return }
            let reply = try JSONDecoder().decode(KioPermissionsReply.self, from: data)
            guard let confirmed = reply.permissions else { throw KiokuError.badResponse }
            permissions = confirmed
            error = nil
        } catch is CancellationError {
            // Cambió la conexión o la sesión: se descarta la respuesta.
        } catch let error as KiokuError where error == .revoked {
            // La sesión se retiró mientras se guardaba.
        } catch {
            self.error = "No se pudo guardar el permiso de Kio. Vuelve a intentarlo."
        }
    }

    func newConversation() {
        guard !busy else { return }
        conversation = UUID().uuidString.lowercased()
        defaults.removeObject(forKey: Self.conversationKey)
        restoredConversation = true
        messages = []
        error = nil
    }

    /// Las conversaciones que el Mac guarda de este iPhone. No es crítico: si falla, se reintenta al abrir la lista.
    func loadConversations() async {
        guard !busy else { return }
        do {
            conversations = try await connection.read(.assistantConversations, as: [KioConversationSummary].self)
        } catch is CancellationError {
        } catch { /* sin lista: la pantalla sigue con lo que ya había */ }
    }

    /// Abre una conversación guardada y sigue escribiendo en ella. El borrador que tengas escrito se conserva.
    func open(_ id: String) async {
        guard !busy, !id.isEmpty else { return }
        do {
            let stored = try await connection.read(.assistantConversation(id: id), as: KioStoredConversation.self)
            conversation = stored.id
            rememberConversation()
            restoredConversation = true
            messages = stored.messages.map(Self.message)
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = Self.errorMessage(error)
        }
    }

    private static let noteReference = "\n\nNota de referencia: "

    /// Separa la nota adjunta que viaja al Mac («Nota de referencia: …») del texto que se enseña al usuario.
    static func splitNoteReference(_ text: String) -> (text: String, notePath: String?) {
        guard let range = text.range(of: noteReference, options: .backwards) else { return (text, nil) }
        let path = String(text[range.upperBound...])
        guard KiokuEndpoint.isValidNotePath(path) else { return (text, nil) }
        return (String(text[..<range.lowerBound]), path)
    }

    private static func message(_ stored: KioStoredMessage) -> Message {
        let assistant = stored.role == "assistant"
        if assistant {
            return Message(id: stored.id, text: stored.text, fromAssistant: true, blocks: Markdown.parse(KioText.wrapped(stored.text)),
                           sources: stored.reads.filter(KiokuEndpoint.isValidNotePath), actions: stored.actions,
                           stopped: stored.stopped)
        }
        let split = splitNoteReference(stored.text)
        return Message(id: stored.id, text: split.text, fromAssistant: false, notePath: split.notePath, actions: stored.actions)
    }

    private func finishWork() {
        awaitingReply = false
        liveText = ""
        liveStatus = ""
        liveActivity = nil
        busy = false
        task = nil
    }

    private func register(_ done: [KioAction]) {
        guard !done.isEmpty else { return }
        actions = done + actions.filter { existing in !done.contains(where: { $0.id == existing.id }) }
    }

    /// La app se cerró con una respuesta a medias: se vuelve a esa conversación y se recoge.
    private func resumePendingTurn() async {
        guard !busy, messages.isEmpty, let pending = pendingTurn else { return }
        busy = true
        awaitingReply = true
        liveStatus = "Recuperando tu conversación…"
        task = Task { [weak self] in
            guard let self else { return }
            defer { self.finishWork() }
            do {
                let stored = try await self.connection.read(.assistantConversation(id: pending.conversation), as: KioStoredConversation.self)
                self.conversation = stored.id
                self.rememberConversation()
                self.restoredConversation = true
                self.messages = stored.messages.filter { !($0.role == "assistant" && $0.turn == pending.turn) }.map(Self.message)
                let storedUser = stored.messages.last { $0.role == "user" && $0.turn == pending.turn }?.text ?? ""
                let split = Self.splitNoteReference(storedUser)
                try await self.collect(pending, sent: Draft(text: split.text, notePath: split.notePath), after: KiokuError.unreachable)
            } catch KiokuError.notFound {
                self.pendingTurn = nil // el mensaje no llegó a guardarse, o cambió la privacidad
            } catch { /* sin conexión: se reintenta en la próxima comprobación */ }
        }
        await task?.value
    }

    /// Al reabrir la app vuelve a la conversación en la que estabas (solo se guardó su identificador).
    private func restoreLastConversation() async {
        guard !busy, messages.isEmpty, pendingTurn == nil, !restoredConversation,
              let saved = defaults.string(forKey: Self.conversationKey), !saved.isEmpty else { return }
        do {
            let stored = try await connection.read(.assistantConversation(id: saved), as: KioStoredConversation.self)
            guard !busy, messages.isEmpty, pendingTurn == nil else { return }
            conversation = stored.id
            rememberConversation()
            restoredConversation = true
            messages = stored.messages.map(Self.message)
            error = nil
        } catch is CancellationError {
        } catch let error as KiokuError where error == .notFound || error == .badResponse {
            restoredConversation = true // una conversación nueva que aún no tiene mensajes guardados
        } catch { /* sin conexión: se reintenta en la próxima comprobación */ }
    }

    /// Fallos que no dicen si Kio terminó: la respuesta puede estar en el Mac.
    private static func mayHaveContinued(_ error: Error) -> Bool {
        if let error = error as? KiokuError { return [.unreachable, .secureConnection, .badResponse, .serverError].contains(error) }
        return error as? KioClientError == .timedOut
    }

    /// Busca en el Mac la respuesta de una consulta cuya conexión se cortó. Solo lee: nunca reenvía el mensaje.
    private func collect(_ pending: KioPendingTurn, sent: Draft, after failure: Error) async throws {
        liveText = ""
        liveStatus = "Recuperando la respuesta…"
        var missing = 0
        var reason = Self.errorMessage(failure)
        while Date().timeIntervalSince(pending.sentAt) < recoveryWindow {
            try Task.checkCancellation()
            do {
                let stored = try await connection.read(.assistantConversation(id: pending.conversation), as: KioStoredConversation.self)
                available = true
                if let reply = stored.messages.last(where: { $0.role == "assistant" && $0.turn == pending.turn }) {
                    pendingTurn = nil
                    if reply.stopped {
                        // El usuario pulsó «Detener»: se queda lo que Kio llegó a responder, con lo hecho y su Deshacer.
                        messages.append(Message(id: reply.id, text: reply.text, fromAssistant: true, blocks: Markdown.parse(KioText.wrapped(reply.text)),
                                                sources: reply.reads.filter(KiokuEndpoint.isValidNotePath), actions: reply.actions, stopped: true))
                    } else if reply.failed {
                        let changes = reply.actions.isEmpty ? "" : "\n\nAntes de fallar, Kio hizo estos cambios:"
                        messages.append(Message(text: reply.text + changes, fromAssistant: true, actions: reply.actions, recoverableDraft: sent))
                    } else {
                        messages.append(Self.message(reply))
                    }
                    register(reply.actions)
                    revision += 1
                    return
                }
                guard let running = stored.pending else { break }
                if running {
                    missing = 0
                    liveStatus = "Kio sigue con tu respuesta…"
                } else {
                    missing += 1
                    if stored.messages.contains(where: { $0.turn == pending.turn }) {
                        reason = "Kioku se cerró en el Mac antes de terminar la respuesta. Recupera el texto si quieres volver a preguntar."
                    }
                }
            } catch let error as KiokuError where error == .notFound || error == .badResponse {
                missing += 1
            } catch let error as KiokuError where error == .revoked {
                throw CancellationError()
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                liveStatus = "Sin conexión con el Mac. La respuesta aparecerá aquí cuando vuelva."
            }
            // Margen por si la petición aún se estaba registrando en el Mac cuando se cortó.
            if missing >= 3 { break }
            try await Task.sleep(for: recoveryPause)
        }
        pendingTurn = nil
        if Self.connectionIssue(failure) != nil, missing == 0 { showUnavailable(failure) }
        messages.append(Message(text: reason, fromAssistant: true, recoverableDraft: sent))
        revision += 1
    }

    func send(consent: Consent? = nil) async {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !busy, !text.isEmpty, metadataLoaded, available == true else { return }
        let authorized = consent == nil ? nil : consentEngine
        consentEngine = nil
        requiresExternalConsent = false
        let path = attachedPath.flatMap { KiokuEndpoint.isValidNotePath($0) ? $0 : nil }
        let visibleText = text
        let sentText = path.map { "\(text)\n\nNota de referencia: \($0)" } ?? text
        let sent = Draft(text: draft, notePath: path)
        let turn = KioPendingTurn(conversation: conversation, turn: UUID().uuidString.lowercased(), sentAt: Date())
        let request = KioAsk(message: sentText, conversation: conversation, turn: turn.turn)
        guard let body = try? JSONEncoder().encode(request), body.count <= KiokuClient.maxAssistantRequestBytes else {
            error = Self.errorMessage(KioClientError.messageTooLarge)
            return
        }
        busy = true
        error = nil
        task = Task { [weak self] in
            guard let self else { return }
            defer { self.finishWork() }
            do {
                // El Mac puede cambiar de proveedor mientras se escribe. Comprobarlo sin enviar el borrador.
                let current = try await self.connection.read(.assistantEngine, as: KioEngine.self)
                try Task.checkCancellation()
                self.engine = current
                if self.approvedEngine != current { self.approvedEngine = nil }
                guard current.knownLocal || current.captureAllowed == true || authorized == current || self.approvedEngine == current else {
                    self.consentEngine = current
                    self.requiresExternalConsent = true
                    return
                }
                guard self.draft == sent.text, self.attachedPath == sent.notePath else { return }
                var outgoing = body
                if let id = current.captureModel, current.captureAllowed == true || consent == .always {
                    if consent == .always {
                        do {
                            try await self.connection.setCaptureConsent(model: id)
                            self.engine = try await self.connection.read(.assistantEngine, as: KioEngine.self)
                        } catch {
                            self.error = "No se pudo guardar el permiso. Comprueba el proveedor y vuelve a intentarlo."
                            return
                        }
                    }
                    var approvedRequest = request
                    approvedRequest.captureAuthorization = id
                    guard let encoded = try? JSONEncoder().encode(approvedRequest), encoded.count <= KiokuClient.maxAssistantRequestBytes else {
                        self.error = Self.errorMessage(KioClientError.messageTooLarge)
                        return
                    }
                    outgoing = encoded
                }
                try Task.checkCancellation()
                guard self.draft == sent.text, self.attachedPath == sent.notePath else { return }
                if consent == .session, authorized == current, current.identified { self.approvedEngine = current }
                self.rememberConversation()
                self.draft = ""
                self.clearAttachment()
                self.messages.append(Message(text: visibleText, fromAssistant: false, notePath: path))
                self.pendingTurn = turn
                self.awaitingReply = true
                let reply = try await self.connection.askAssistant(body: outgoing) { progress in
                    switch progress {
                    case .status(let status, let activity):
                        self.liveText = ""
                        self.liveStatus = status
                        self.liveActivity = activity
                    case .delta(let text):
                        if self.liveText.count < 64_000 { self.liveText += text }
                    }
                }
                try Task.checkCancellation()
                self.pendingTurn = nil
                let sources = (reply.reads ?? []).filter(KiokuEndpoint.isValidNotePath)
                let returnedActions = reply.actions ?? []
                self.liveText = ""
                self.liveStatus = ""
                self.messages.append(Message(text: reply.answer, fromAssistant: true, blocks: Markdown.parse(KioText.wrapped(reply.answer)),
                                             sources: sources, actions: returnedActions))
                self.register(returnedActions)
                self.revision += 1
            } catch is CancellationError {
            } catch {
                guard !Task.isCancelled else { return }
                if self.awaitingReply, Self.mayHaveContinued(error) {
                    try? await self.collect(turn, sent: sent, after: error)
                } else if self.awaitingReply {
                    self.pendingTurn = nil
                    if Self.connectionIssue(error) != nil || error as? KioClientError == .unavailable {
                        self.showUnavailable(error)
                    }
                    self.messages.append(Message(text: Self.errorMessage(error), fromAssistant: true, recoverableDraft: sent))
                    self.revision += 1
                } else {
                    self.showUnavailable(error)
                }
            }
        }
        await task?.value
    }

    /// «Detener»: avisa al Mac para que cancele solo esta consulta de este iPhone. La tarea en curso recoge la respuesta detenida con lo hecho y su Deshacer.
    func stopReply() async {
        guard busy, awaitingReply, !stopping, let pending = pendingTurn else { return }
        stopping = true
        defer { stopping = false }
        do {
            let body = try JSONEncoder().encode(KioCancel(conversation: pending.conversation, turn: pending.turn))
            _ = try await connection.assistantRequest(path: "/api/assistant/cancel-mobile", body: body, timeout: 15)
        } catch {
            guard awaitingReply else { return } // la respuesta terminó mientras tanto
            // Sin avisar al Mac no se puede detener: Kio sigue y su respuesta llegará igual. Decirlo, no fingir que paró.
            self.error = "No se pudo avisar al Mac para detener a Kio: sigue respondiendo. Vuelve a pulsar «Detener» cuando haya conexión."
        }
    }

    @discardableResult
    func undo(_ action: KioAction) async -> Bool {
        guard actions.contains(action), action.undone == nil, !undoing.contains(action.id) else { return false }
        undoing.insert(action.id)
        defer { undoing.remove(action.id) }
        do {
            let body = try JSONEncoder().encode(KioUndo(id: action.id))
            let data = try await connection.assistantRequest(path: "/api/assistant/undo", body: body, timeout: 15)
            let updated = try JSONDecoder().decode(KioAction.self, from: data)
            guard updated.id == action.id, updated.undone != nil else { throw KiokuError.badResponse }
            actions = actions.map { $0.id == updated.id ? updated : $0 }
            revision += 1
            error = nil
            return true
        } catch {
            self.error = "No se pudo deshacer el cambio. Comprueba si la nota se ha modificado en el Mac."
            return false
        }
    }

    /// Los cambios pendientes de ese mensaje si se pueden deshacer de una vez, según el Mac: dos o más del mismo turno,
    /// o uno solo que tocó varias notas.
    func undoableJob(in shown: [KioAction]) -> [KioAction] {
        let live = pending(in: shown)
        guard let first = live.first, let job = first.sessionId, live.count > 1 || first.coversSeveralNotes,
              live.allSatisfy({ $0.jobUndo == true && $0.sessionId == job }) else { return [] }
        return live
    }

    /// Los cambios con botón propio: los pendientes, salvo que «Deshacer todo» cubra exactamente ese mismo.
    func singleUndos(in shown: [KioAction]) -> Set<String> {
        undoableJob(in: shown).count == 1 ? [] : Set(pending(in: shown).map(\.id))
    }

    /// Los cambios de un mensaje que ya están deshechos. El mensaje guarda la copia de cuando llegó: manda lo último del Mac.
    func undone(in shown: [KioAction]) -> Set<String> {
        Set(shown.filter { action in (actions.first { $0.id == action.id } ?? action).undone != nil }.map(\.id))
    }

    private func pending(in shown: [KioAction]) -> [KioAction] {
        shown.compactMap { action in actions.first { $0.id == action.id && $0.undone == nil } }
    }

    @discardableResult
    func undoJob(_ job: [KioAction]) async -> Bool {
        let ids = Set(job.map(\.id))
        guard let session = job.first?.sessionId, undoing.isDisjoint(with: ids) else { return false }
        undoing.formUnion(ids)
        defer { undoing.subtract(ids) }
        do {
            let done = try await connection.perform { client, stored, token in
                try await client.undoJob(session, connection: stored, token: token)
            }
            actions = actions.map { action in done.first { $0.id == action.id } ?? action }
            revision += 1
            error = nil
            return true
        } catch is CancellationError {
            return false
        } catch let failure as RecoveryFailure {
            error = failure.message
            return false
        } catch {
            self.error = "No se pudo deshacer el turno."
            return false
        }
    }

    var shouldWarnAboutExternalData: Bool { available == true && engine?.knownLocal == false }
    var canRememberConsent: Bool { consentEngine?.identified == true }
    var canAllowAlways: Bool { consentEngine?.captureModel != nil }
    var hasPermanentConsent: Bool { engine?.captureAllowed == true }
    var consentOrigin: String? { consentEngine?.origin }
    var hasRememberedConsent: Bool { approvedEngine != nil && approvedEngine == engine }

    func forgetConsent() { approvedEngine = nil }

    private func showUnavailable(_ error: Error) {
        available = false
        if let issue = Self.connectionIssue(error) {
            availabilityReason = "\(issue.message) \(issue.advice)"
        } else if error as? KioClientError == .unavailable {
            availabilityReason = "Kio no está disponible ahora. Revisa el asistente en Kioku para Mac."
        } else {
            availabilityReason = "El Mac no pudo comprobar el estado de Kio. Revisa el asistente en Kioku para Mac."
        }
    }

    private static func connectionIssue(_ error: Error) -> KiokuError? {
        guard let issue = error as? KiokuError, issue == .unreachable || issue == .secureConnection else { return nil }
        return issue
    }

    static func errorMessage(_ error: Error) -> String {
        if let error = error as? KioClientError {
            switch error {
            case .privacyChanged: return "Cambió la privacidad de la bóveda o el permiso del modelo. Recupera el texto si quieres volver a preguntar."
            case .timedOut: return "Se agotó la espera de la respuesta. El Mac podría seguir trabajando. Comprueba el resultado antes de volver a enviar."
            case .messageTooLarge: return "El mensaje es demasiado grande. Divídelo en varias partes y envía una cada vez."
            case .unavailable: return "El Mac no pudo atender la consulta de Kio."
            }
        }
        if let e = error as? KiokuError {
            if e == .revoked { return "La sesión ya no está disponible." }
            if e == .unreachable || e == .secureConnection {
                return "Se interrumpió la conexión con el Mac. No sabemos si Kio recibió el mensaje. Comprueba el resultado antes de volver a enviar."
            }
            if e == .serverError { return "El asistente no pudo completar la consulta." }
        }
        return "No se pudo completar la consulta."
    }
}


/// Cómo dibuja el Mac a Kio: lo que se eligió en el escritorio (Ajustes → Kio). Lo que llega se valida antes de
/// pasarlo a la página que lo pinta: solo nombres cortos en minúsculas y un color `#RRGGBB`.
struct KioLook: Codable, Equatable {
    let appearance: String
    let animation: Bool
    let furShape: String
    let furColor: String

    static let fallback = KioLook(appearance: "classic", animation: true, furShape: "sphere", furColor: "#1183FF")

    init(appearance: String, animation: Bool, furShape: String, furColor: String) {
        func name(_ value: String, _ fallback: String) -> String {
            !value.isEmpty && value.count <= 24 && value.allSatisfy({ $0.isASCII && ($0.isLowercase || $0.isNumber) }) ? value : fallback
        }
        let color = furColor.range(of: #"\A#[0-9A-Fa-f]{6}\z"#, options: .regularExpression) != nil ? furColor.uppercased() : "#1183FF"
        self.appearance = name(appearance, "classic")
        self.animation = animation
        self.furShape = name(furShape, "sphere")
        self.furColor = color
    }

    private enum CodingKeys: String, CodingKey { case appearance, animation, furShape, furColor }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(appearance: c.lenient(.appearance) ?? "classic", animation: (try? c.decode(Bool.self, forKey: .animation)) ?? true,
                  furShape: c.lenient(.furShape) ?? "sphere", furColor: c.lenient(.furColor) ?? "#1183FF")
    }
}

/// El Kio que se ve en el iPhone: el mismo que el del escritorio. Se pinta con la página `kio-float.html` del propio Mac
/// emparejado (sin credenciales: es estática), así que cambia solo cuando cambias el diseño en el escritorio.
@MainActor
final class KioLookModel: ObservableObject {
    @Published private(set) var look: KioLook?
    private let connection: ConnectionModel
    private let origin: ServerOrigin

    private static let cacheKey = "kioLook"

    init(connection: ConnectionModel, origin: ServerOrigin) {
        self.connection = connection
        self.origin = origin
        // El último Kio conocido: al abrir la app se sabe ya cuál es, sin pasar antes por el sello ni por uno por defecto.
        if let data = UserDefaults.standard.data(forKey: Self.cacheKey), let saved = try? JSONDecoder().decode(KioLook.self, from: data) {
            look = saved
        }
    }

    /// La única página que se carga: HTTPS, el Mac emparejado y una ruta fija.
    var pageURL: URL? { URL(string: "https://\(origin.host)/kio-float.html") }

    func refresh() async {
        // Sin conexión (o con un Mac antiguo que no tiene la ruta) se queda con el sello de siempre.
        guard let next = try? await connection.read(.kioLook, as: KioLook.self), next != look else { return }
        look = next
        if let data = try? JSONEncoder().encode(next) { UserDefaults.standard.set(data, forKey: Self.cacheKey) }
    }
}
