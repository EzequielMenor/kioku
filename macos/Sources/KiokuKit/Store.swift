import Foundation

/// Textos y estados del personaje: mismos que `companion/overlay/store.py` y la web.
public enum KioText {
    public static let name = "Kio"
    public static let state: [String: String] = [
        "idle": "Listo", "listening": "Te escucho", "thinking": "Pensando…", "responding": "Respondiendo…",
        "awaiting_confirmation": "Espera tu decisión", "success": "Hecho", "error": "Algo falló", "quiet": "En concentración",
    ]
    public static let peekStates: Set<String> = ["awaiting_confirmation", "error", "thinking", "responding"]
}

public struct Agent: Equatable {
    public var state = "idle"
    public var label: String? = nil
    public var busy = false
    public var awaiting: [String] = []
    /// A qué se dedica mientras trabaja (search, web, read, write): mueve su gesto.
    public var activity: String? = nil
    public init() {}
    public init(_ j: JSON) {
        state = j["state"].string ?? "idle"
        label = j["label"].string
        busy = j["busy"].bool
        activity = j["activity"].string
        awaiting = j["awaiting"].array.compactMap { $0.string }
    }
}

public struct CompanionView: Equatable {
    public var mode = "active"
    public var appearance = "classic"
    public var animation = true
    public var size = "medium"
    /// Forma y color del bot de pelo (el Clásico).
    public var furShape = "sphere"
    public var furColor = "#1183FF"
    public var conversation = ""
    public var overlay: (x: Int, y: Int)? = nil
    public var quiet = false
    public var focusSession = false
    public var webForeground = false
    public init() {}
    public init(_ j: JSON) {
        mode = j["mode"].string ?? "active"
        appearance = j["appearance"].string ?? "classic"
        animation = j["animation"].isNull || j["animation"].bool
        size = j["size"].string ?? "medium"
        furShape = j["furShape"].string ?? "sphere"
        furColor = j["furColor"].string ?? "#1183FF"
        conversation = j["conversation"].string ?? ""
        if let x = j["overlay"]["x"].int, let y = j["overlay"]["y"].int { overlay = (x, y) }
        quiet = j["quiet"].bool
        focusSession = j["focusSession"].bool
        webForeground = j["webForeground"].bool
    }
    public static func == (a: CompanionView, b: CompanionView) -> Bool {
        a.mode == b.mode && a.appearance == b.appearance && a.animation == b.animation && a.size == b.size
            && a.furShape == b.furShape && a.furColor == b.furColor && a.conversation == b.conversation && a.overlay?.x == b.overlay?.x && a.overlay?.y == b.overlay?.y
            && a.quiet == b.quiet && a.focusSession == b.focusSession && a.webForeground == b.webForeground
    }
}

public struct EngineInfo: Equatable {
    public var provider: String?
    public var model: String?
    public var local: Bool
    public init?(_ j: JSON) {
        guard j.object != nil else { return nil }
        provider = j["provider"].string
        model = j["model"].string
        local = j["local"].bool
    }
}

public struct ActionRecord: Equatable, Identifiable {
    public let id: String
    public let summary: String
    public let undone: Bool
    public let sessionId: String?
}

public struct ProposalOp: Equatable {
    public let raw: JSON
    public var text: String { Proposals.opText(raw) }
}

/// Opción tocable de una respuesta de Kio. El texto de la respuesta conserva la lista numerada como alternativa.
public struct KioChoice: Equatable {
    public let number: Int
    public let label: String
    init?(_ j: JSON) {
        guard let label = j["label"].string, !label.isEmpty else { return nil }
        number = j["number"].int ?? 0
        self.label = label
    }
}

public struct Proposal: Equatable, Identifiable {
    public let id: String
    public let title: String
    public let rationale: String
    public let status: String
    public let ops: [ProposalOp]
    public var pending: Bool { status == "pending" }
    public var risky: Bool { ops.contains { Proposals.riskyOps.contains($0.raw["op"].string ?? "") } }
}

public struct Message: Equatable, Identifiable {
    public let id: String
    public let role: String
    public let text: String
    public let error: Bool
    public let reads: [String]
    public let actions: [ActionRecord]
    public let proposals: [Proposal]
    public let steps: [Step]
    public let thinking: String?
    public let usage: Usage?
    public let model: String?
    public let ms: Int?
    public let attachments: [Attachment]
    public let choices: [KioChoice]

    public init(_ j: JSON) {
        steps = j["steps"].array.compactMap(Step.init)
        choices = j["choices"].array.compactMap(KioChoice.init)
        thinking = j["thinking"].string
        usage = Usage(j["usage"])
        model = j["model"].string
        ms = j["ms"].int
        attachments = j["attachments"].array.compactMap(Attachment.init)
        id = j["id"].string ?? UUID().uuidString
        role = j["role"].string == "assistant" ? "assistant" : "user"
        text = j["text"].string ?? ""
        error = j["error"].bool
        reads = j["reads"].array.compactMap { $0.string }
        actions = j["actions"].array.compactMap { a in
            a["id"].string.map { ActionRecord(id: $0, summary: a["summary"].string ?? "", undone: a["undone"].string != nil || a["undone"].bool, sessionId: a["sessionId"].string) }
        }
        proposals = j["proposals"].array.compactMap { p in
            p["id"].string.map { Proposal(id: $0, title: p["title"].string ?? "", rationale: p["rationale"].string ?? "",
                                          status: p["status"].string ?? "", ops: p["ops"].array.map { ProposalOp(raw: $0) }) }
        }
    }

    /// Trabajo que se puede deshacer de una vez: dos o más cambios vivos de la misma consulta.
    public var undoableJob: (session: String, count: Int)? {
        let live = actions.filter { !$0.undone }
        guard live.count > 1, let s = live[0].sessionId, live.allSatisfy({ $0.sessionId == s }) else { return nil }
        return (s, live.count)
    }

    /// Resumen plegado de los cambios con Deshacer (una línea): «3 cambios · Ver detalle y deshacer», «2 cambios · deshechos».
    public var changesSummary: String? {
        guard !actions.isEmpty else { return nil }
        let n = actions.count, undone = actions.filter(\.undone).count
        let what = n == 1 ? "1 cambio" : "\(n) cambios"
        if undone == n { return "\(what) · \(n == 1 ? "deshecho" : "deshechos")" }
        if undone > 0 { return "\(what) · \(undone) \(undone == 1 ? "deshecho" : "deshechos") · Ver detalle" }
        return "\(what) · Ver detalle y deshacer"
    }

    /// «Leyó 2 notas: A, B»
    public var readsText: String? {
        guard !reads.isEmpty else { return nil }
        let names = reads.prefix(3).map { (($0 as NSString).lastPathComponent as NSString).deletingPathExtension }.joined(separator: ", ")
        return "Leyó \(reads.count) \(reads.count == 1 ? "nota" : "notas"): \(names)\(reads.count > 3 ? "…" : "")"
    }
}

public enum Proposals {
    /// Borrar, mover o reemplazar contenido pide una segunda confirmación antes de aplicar.
    public static let riskyOps: Set<String> = ["trash", "move", "update"]

    public static func opText(_ op: JSON) -> String {
        let path = op["path"].string ?? ""
        switch op["op"].string ?? "" {
        case "create": return "Crear \(path)"
        case "update": return "Reemplazar el contenido de \(path)"
        case "move": return "Mover \(op["from"].string ?? "") → \(op["to"].string ?? "")"
        case "trash": return "Mover a la papelera \(path)"
        case "setProp":
            let props = (op["props"].object ?? [:]).sorted { $0.key < $1.key }
                .map { "\($0.key) → \($0.value.isNull ? "(quitar)" : $0.value.compact)" }.joined(separator: ", ")
            return "Cambiar propiedades de \(path): \(props)"
        case let other: return other
        }
    }

    public static func statusText(_ status: String) -> String {
        ["pending": "Necesita tu confirmación", "applied": "Aplicada", "rejected": "Descartada"][status] ?? "No se pudo aplicar"
    }
}

/// Estado que pinta el personaje: el del agente, salvo en concentración o sin daemon, donde descansa.
public func faceState(agent: Agent, quiet: Bool, connected: Bool = true) -> String {
    if !connected { return "quiet" }
    if quiet && ["idle", "success", "listening"].contains(agent.state) { return "quiet" }
    return agent.state
}

/// Un archivo o una selección añadidos al mensaje que aún no se ha enviado.
public struct PendingAttachment: Equatable, Identifiable {
    public let id: UUID
    public let name: String
    public let selection: Bool
    /// Identificador en el daemon; nil mientras se lee.
    public var ref: Attachment?
}

/// Una conversación guardada en el daemon, tal como la devuelve `GET /api/assistant/conversations`.
public struct ConversationSummary: Identifiable, Equatable {
    public let id: String
    public let title: String
    public let updatedAt: String
    public let count: Int

    init?(_ j: JSON) {
        guard let id = j["id"].string, !id.isEmpty else { return nil }
        self.id = id
        title = j["title"].string ?? "Conversación"
        updatedAt = j["updatedAt"].string ?? ""
        count = j["count"].int ?? 0
    }
}

/// Espejo de lo que tiene el daemon, sin nada propio: mismo contrato que `web/src/companion-store.ts` y
/// `companion/overlay/store.py` (carga por HTTP y cambios por el flujo de eventos `assistant.*`).
@MainActor
public final class CompanionStore {
    public private(set) var ready = false
    public private(set) var connected = false
    public private(set) var agent = Agent()
    public private(set) var companion = CompanionView()
    public private(set) var engine: EngineInfo? = nil
    /// Disponibilidad del asistente: ok y motivo.
    public private(set) var status: (ok: Bool, reason: String?)? = nil
    public private(set) var conversation = ""
    public private(set) var messages: [Message] = []
    /// Conversaciones guardadas en el daemon, de la más reciente a la más antigua.
    public private(set) var conversations: [ConversationSummary] = []
    public private(set) var streaming = ""
    private var messageEpoch = 0
    /// Trabajo en curso: pasos, razonamiento y uso que van llegando.
    public private(set) var steps: [Step] = []
    public private(set) var thinking = ""
    public private(set) var usage: Usage? = nil
    public private(set) var startedAt: Date? = nil
    public private(set) var pending: [PendingAttachment] = []
    public private(set) var models: ModelOptions? = nil
    public private(set) var loadingModels = false
    /// Cambio a un modelo remoto que espera tu visto bueno.
    public private(set) var confirmRemote: ModelOptions.Choice? = nil
    public private(set) var sending = false
    public private(set) var problem: String? = nil

    private let api: KiokuAPI
    public var onChange: () -> Void = {}
    /// Otras órdenes del daemon que interesan a la app (p. ej. `navigate`, para abrir la ventana de Kioku).
    public var onOtherEvent: (JSON) -> Void = { _ in }

    public init(api: KiokuAPI) { self.api = api }

    private func changed() { onChange() }

    public var faceState: String { KiokuKit.faceState(agent: agent, quiet: companion.quiet, connected: connected) }
    public var busy: Bool { agent.busy || sending }
    /// Lo que ocupa la conversación: lo de ahora o, si no, lo de la última respuesta que lo dijo.
    public var currentUsage: Usage? { usage ?? messages.last(where: { $0.role == "assistant" })?.usage }
    public var reading: Bool { pending.contains { $0.ref == nil } }

    private func clearLive() { streaming = ""; steps = []; thinking = ""; usage = nil; startedAt = nil }

    private func adoptLive(_ j: JSON) {
        guard !j.isNull, j["conversation"].string == conversation else { return }
        steps = j["steps"].array.compactMap(Step.init)
        thinking = j["thinking"].string ?? ""
        usage = Usage(j["usage"])
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        startedAt = j["startedAt"].string.flatMap { f.date(from: $0) }
    }

    // ───────── carga ─────────

    private func loadConversation(_ done: @escaping (Bool) -> Void = { _ in }) {
        let epoch = messageEpoch
        api.get("/api/assistant/conversation") { [weak self] r in
            guard let self else { return }
            // Si mientras tanto llegó un mensaje por eventos, esta copia ya es vieja: se vuelve a pedir.
            if epoch != self.messageEpoch { self.loadConversation(done); return }
            if case .success(let c) = r {
                let id = c["id"].string ?? ""
                if id != self.conversation { self.clearLive() }
                self.conversation = id
                self.messages = c["messages"].array.map(Message.init)
                self.streaming = ""
                self.changed()
                done(true)
            } else { done(false) }
        }
    }

    /// Estado completo desde el daemon (sin daemon o sin permiso, el personaje descansa).
    public func load(_ done: @escaping (Bool) -> Void = { _ in }) {
        api.get("/api/assistant/state") { [weak self] r in
            guard let self else { return }
            switch r {
            case .failure(let e):
                self.problem = e.message
                self.changed()
                done(false)
            case .success(let s):
                self.loadConversation { ok in
                    guard ok else { done(false); return }
                    self.listConversations()
                    self.api.get("/api/assistant/status") { st in
                        if case .success(let j) = st { self.status = (j["ok"].bool, j["reason"].string) } else { self.status = nil }
                        self.ready = true
                        self.agent = s["agent"].isNull ? Agent() : Agent(s["agent"])
                        self.companion = s["companion"].isNull ? CompanionView() : CompanionView(s["companion"])
                        self.engine = EngineInfo(s["engine"])
                        self.clearLive()
                        self.adoptLive(s["live"])
                        self.problem = nil
                        self.changed()
                        done(true)
                    }
                }
            }
        }
    }

    // ───────── flujo de eventos ─────────

    /// Conexión o corte del flujo. Al (re)conectar se recarga todo: pudo cambiar mientras no se oía.
    public func onStatus(_ isConnected: Bool) {
        let was = connected
        if isConnected {
            connected = true
            changed()
            load()
        } else if was || !ready {
            // Sin daemon no hay consulta en curso que valga: nada de «Pensando…» colgado.
            connected = false
            clearLive()
            sending = false
            agent.busy = false
            agent.state = "idle"
            agent.label = nil
            changed()
        }
    }

    public func onEvent(_ e: JSON) {
        switch e["kind"].string ?? "" {
        case "assistant.state":
            guard !e["agent"].isNull else { return }
            agent = Agent(e["agent"])
            if !agent.busy { clearLive() } else if startedAt == nil { startedAt = Date() }
            changed()
        case "assistant.companion":
            guard !e["companion"].isNull else { return }
            companion = CompanionView(e["companion"])
            changed()
            if companion.conversation != conversation { loadConversation() }
        case "assistant.delta":
            guard e["conversation"].string == conversation else { return }
            streaming = e["reset"].bool ? "" : streaming + (e["text"].string ?? "")
            changed()
        case "assistant.step":
            guard e["conversation"].string == conversation, let s = Step(e["step"]) else { return }
            if let i = steps.firstIndex(where: { $0.id == s.id }) { steps[i] = s } else { steps.append(s) }
            // Lo que dijo antes de usar una herramienta era un comentario de paso, no la respuesta.
            if s.status == "running" { streaming = "" }
            changed()
        case "assistant.thinking":
            guard e["conversation"].string == conversation else { return }
            thinking = String((thinking + (e["text"].string ?? "")).suffix(20_000))
            changed()
        case "assistant.usage":
            guard e["conversation"].string == conversation else { return }
            usage = Usage(e["usage"])
            changed()
        case "assistant.engine":
            engine = EngineInfo(e["engine"])
            models = nil
            changed()
        case "assistant.message":
            guard e["conversation"].string == conversation, !e["message"].isNull else { return }
            let m = Message(e["message"])
            if messages.contains(where: { $0.id == m.id }) { return }
            messages.append(m)
            messageEpoch += 1
            if m.role == "assistant" { clearLive() } else { sending = false; startedAt = Date() }
            changed()
        case "proposals", "note", "delete":
            // Una propuesta se resolvió o una acción se deshizo: los botones de los mensajes deben reflejarlo.
            if messages.contains(where: { !$0.proposals.isEmpty || !$0.actions.isEmpty }) { loadConversation() }
        default:
            onOtherEvent(e)
        }
    }

    // ───────── acciones ─────────

    private func attempt(_ method: String, _ path: String, _ body: [String: Any]? = nil, timeout: TimeInterval = 15,
                         then: @escaping (JSON) -> Void = { _ in }) {
        api.request(method, path, body: method == "GET" ? nil : (body ?? [:]), timeout: timeout) { [weak self] r in
            switch r {
            case .success(let j): then(j)
            case .failure(let e): self?.problem = e.message; self?.changed()
            }
        }
    }

    public func send(_ text: String) {
        let m = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let files = pending.compactMap { $0.ref?.id }
        guard !m.isEmpty || !files.isEmpty, !sending, !reading else { return }
        let sent = pending
        pending = []
        sending = true
        problem = nil
        changed()
        // Una consulta puede tardar minutos (modelo local): el progreso llega por eventos, no por esta respuesta.
        // Kio puede trabajar hasta 20 min en un encargo: el cliente espera un poco más que el daemon.
        api.post("/api/assistant/ask", ["message": m, "surface": "desktop", "attachments": files], timeout: 1260) { [weak self] r in
            guard let self else { return }
            if case .failure(let e) = r {
                // Los fallos de una consulta ya abierta llegan como mensaje de la conversación; aquí solo los previos.
                if !self.messages.contains(where: { $0.error && $0.text == e.message }) {
                    self.problem = e.message
                    self.pending = sent + self.pending  // no llegó a salir: los adjuntos no se pierden
                }
            }
            self.sending = false
            self.changed()
        }
    }

    public func cancel() { attempt("POST", "/api/assistant/cancel") }
    public func newConversation() {
        attempt("POST", "/api/assistant/conversation/new") { [weak self] _ in
            self?.loadConversation()
            self?.listConversations()
        }
    }

    /// Pide al daemon las últimas conversaciones guardadas (las que tienen algún mensaje).
    public func listConversations() {
        api.get("/api/assistant/conversations") { [weak self] r in
            guard let self else { return }
            if case .success(let j) = r {
                self.conversations = j.array.compactMap(ConversationSummary.init)
                self.changed()
            }
        }
    }

    /// Cambia la conversación activa del daemon: es la misma que ven el panel, la web y el escritorio.
    public func selectConversation(_ id: String) {
        guard !id.isEmpty, id != conversation, !busy else { return }
        attempt("POST", "/api/assistant/conversation/select", ["id": id]) { [weak self] _ in self?.loadConversation() }
    }

    public func setMode(_ mode: String) {
        attempt("POST", "/api/assistant/companion", ["mode": mode]) { [weak self] v in
            guard let self, v.object != nil else { return }
            self.companion = CompanionView(v)
            self.changed()
        }
    }

    public func setOverlay(x: Int, y: Int) {
        attempt("POST", "/api/assistant/companion", ["overlay": ["x": x, "y": y]]) { [weak self] v in
            guard let self, v.object != nil else { return }
            self.companion = CompanionView(v)
            self.changed()
        }
    }

    public func listening(_ active: Bool) {
        api.post("/api/assistant/listening", ["active": active], timeout: 5) { _ in }
    }

    public func undo(_ actionId: String) { attempt("POST", "/api/assistant/undo", ["id": actionId]) { [weak self] _ in self?.loadConversation() } }

    /// Deshace de una vez todo lo que cambió una respuesta.
    public func undoJob(_ session: String) { attempt("POST", "/api/assistant/undo-job", ["sessionId": session]) { [weak self] _ in self?.loadConversation() } }

    // ───────── pasarle información ─────────

    public static let maxAttachments = 6

    public func attach(_ data: Data, name: String, selection: Bool = false) {
        // Una selección nueva sustituye a la anterior.
        if selection, let old = pending.first(where: \.selection) { detach(old.id) }
        guard pending.count < Self.maxAttachments else { report("Como mucho \(Self.maxAttachments) adjuntos por mensaje"); return }
        guard data.count <= 20_000_000 else { report("«\(name)» es demasiado grande (máximo 20 MB)"); return }
        let item = PendingAttachment(id: UUID(), name: name, selection: selection, ref: nil)
        pending.append(item)
        problem = nil
        changed()
        var headers = ["x-file-name": name.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""]
        if selection { headers["x-kind"] = "selection" }
        api.upload("/api/assistant/attachments", data: data, headers: headers) { [weak self] r in
            guard let self else { return }
            let at = self.pending.firstIndex { $0.id == item.id }
            switch r {
            case .success(let j):
                guard let ref = Attachment(j) else { return }
                if let at { self.pending[at].ref = ref } else { self.discard(ref.id) }  // quitado mientras se leía
            case .failure(let e):
                if let at { self.pending.remove(at: at); self.problem = "«\(name)»: \(e.message)" }
            }
            self.changed()
        }
    }

    public func detach(_ id: UUID) {
        guard let i = pending.firstIndex(where: { $0.id == id }) else { return }
        let gone = pending.remove(at: i)
        if let ref = gone.ref { discard(ref.id) }
        changed()
    }

    /// Una selección que no llegaste a enviar no se queda esperando a la próxima vez.
    public func dropSelection() { if let s = pending.first(where: \.selection) { detach(s.id) } }

    private func discard(_ id: String) { api.post("/api/assistant/attachments/discard", ["id": id]) { _ in } }

    // ───────── modelo ─────────

    public func loadModels() {
        guard !loadingModels else { return }
        loadingModels = true
        changed()
        api.get("/api/assistant/model/options", timeout: 30) { [weak self] r in
            guard let self else { return }
            self.loadingModels = false
            switch r {
            case .success(let j): self.models = ModelOptions(j)
            case .failure(let e): self.problem = e.message
            }
            self.changed()
        }
    }

    /// Cambia el modelo de los próximos mensajes. De tu equipo a uno remoto, el daemon pide confirmarlo antes.
    public func selectModel(_ c: ModelOptions.Choice, confirmed: Bool = false) {
        attempt("POST", "/api/assistant/model/select", ["provider": c.provider, "model": c.model, "confirmRemote": confirmed]) { [weak self] j in
            guard let self else { return }
            self.confirmRemote = j["needsConfirm"].bool ? c : nil
            if !j["needsConfirm"].bool { self.engine = EngineInfo(j["engine"]) ?? self.engine; self.models = nil }
            self.changed()
        }
    }

    public func cancelRemote() { confirmRemote = nil; changed() }

    /// Aplica o descarta una propuesta (`what`: apply | reject).
    public func decide(_ proposalId: String, _ what: String) {
        guard what == "apply" || what == "reject" else { return }
        attempt("POST", "/api/proposals/\(proposalId)/\(what)") { [weak self] r in
            guard let self else { return }
            if r["status"].string == "failed" { self.problem = r["error"].string ?? "No se pudo aplicar la propuesta."; self.changed() }
            self.loadConversation()
        }
    }

    public func openKioku(route: String = "/asistente") { attempt("POST", "/api/desktop/open", ["route": route]) }
    public func dismissProblem() { problem = nil; changed() }
    public func report(_ text: String?) { problem = text; changed() }
}
