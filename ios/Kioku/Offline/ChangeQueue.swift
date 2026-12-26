import Foundation

/// Cola de cambios del iPhone. Un `actor`: un único envío a la vez y un solo escritor del archivo.
///
/// - Cada cambio se guarda en disco **antes** de enviarse y lleva un `opId` estable.
/// - Un cambio de tarea se materializa al encolar, sobre la copia de la nota que veía el usuario (la misma semántica que la web móvil).
/// - Antes del primer envío se congela el cuerpo exacto (`attempted`) y se escribe en disco; si esa escritura falla, no se envía nada.
///   Un cambio congelado no se recalcula ni se vuelve a leer la nota: un reintento, también tras reiniciar, manda los mismos bytes con el mismo id.
/// - Los cambios de una misma nota se encadenan: el siguiente parte del `hash` que devolvió el servidor al aplicar el anterior.
/// - Un conflicto o un rechazo detiene la cadena de esa nota (y un cambio nuevo ya no se encadena detrás); un fallo de red deja el cambio pendiente.
/// - Antes de cada llamada al transporte se comprueba que la sesión sigue vigente: tras borrar los datos locales no sale nada más.
actor ChangeQueue {
    struct StorageProblem: Equatable, Sendable {
        enum Kind: Equatable, Sendable { case recovered, unavailable }
        let kind: Kind
    }

    struct Snapshot: Equatable, Sendable {
        var changes: [PendingChange]
        var problem: StorageProblem?
    }

    struct FlushReport: Equatable, Sendable {
        var applied = 0
        var conflicts = 0
        var rejected = 0
        /// Cambios que no se enviaron porque la nota había cambiado en el Mac.
        var stale = 0
        /// Se paró por un fallo de red o del servidor: queda trabajo pendiente para reintentar.
        var stopped = false
        var unauthorized = false
        var storageFailed = false
        /// Envíos reales al Mac en esta tanda (el retroceso se cuenta con esto, no con las llamadas a `flush`).
        var attempts = 0
        /// Identifica la tanda: quienes comparten una tanda en marcha reciben el mismo informe y no deben contarla dos veces.
        var runId = 0
        /// La sesión terminó durante la tanda: no hay nada que reintentar.
        var retired = false
    }

    enum QueueError: Error, Equatable {
        case storage
        case invalid
        case notFound
        case hasDependents
        case inFlight
        case notDiscardable
        /// No hay copia local de la nota y no se pudo leer del Mac ahora.
        case noBase
        /// La nota del Mac ya está en el estado pedido: no hay nada que cambiar.
        case alreadyInState
        /// La nota no admite el cambio desde el iPhone (no es una tarea o su frontmatter no se puede editar con seguridad).
        case unsupported
        case unauthorized
        case refused(String)
    }

    struct QueueFile: Codable {
        var version = 1
        var changes: [PendingChange]
    }

    static let fileName = "queue.json"
    static let keptApplied = 10

    private let files: SecureFiles
    private let session: SessionToken?
    private let transport: any ChangeTransport
    private let newID: @Sendable () -> String
    private let now: @Sendable () -> Date
    /// Guarda en la réplica la versión del Mac que se acaba de leer (para que la próxima vez sin red parta de ella).
    private let noteStore: (@Sendable (String, NoteSnapshot) async -> Void)?
    private let createdNoteStore: (@Sendable (ChangeReceipt, String, Date) async -> Void)?

    private var changes: [PendingChange] = []
    private var loaded = false
    private var problem: StorageProblem?
    private var flushTask: Task<FlushReport, Never>?
    private var inFlight: String?
    private var retired = false
    private var runCounter = 0

    init(files: SecureFiles, transport: any ChangeTransport, session: SessionToken? = nil,
         newID: @escaping @Sendable () -> String = { UUID().uuidString.lowercased() },
         now: @escaping @Sendable () -> Date = { Date() },
         noteStore: (@Sendable (String, NoteSnapshot) async -> Void)? = nil,
         createdNoteStore: (@Sendable (ChangeReceipt, String, Date) async -> Void)? = nil) {
        self.files = files
        self.session = session
        self.transport = transport
        self.newID = newID
        self.now = now
        self.noteStore = noteStore
        self.createdNoteStore = createdNoteStore
    }

    // MARK: lectura

    func snapshot() -> Snapshot {
        ensureLoaded()
        return Snapshot(changes: changes, problem: problem)
    }

    // MARK: alta

    @discardableResult
    func enqueueCapture(_ text: String, quickID: String? = nil) throws -> PendingChange {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw QueueError.invalid }
        if let quickID, let existing = snapshot().changes.first(where: { $0.opId == quickID && $0.quickCapture == true }) {
            return existing
        }
        return try append(PendingChange(opId: quickID ?? newID(), kind: .capture, createdAt: now(), path: nil, title: Self.preview(trimmed),
                                        status: nil, text: trimmed, baseHash: nil, predecessor: nil, attempted: false,
                                        state: .pending, receipt: nil, failure: nil, updatedAt: now(), quickCapture: quickID == nil ? nil : true))
    }

    /// Cambia el estado de una tarea. El texto se materializa ya, sobre la copia que veía el usuario: `base` (la de la réplica local), el
    /// resultado de un cambio anterior de esa nota o, si no hay copia, la nota leída del Mac en este momento (como hace la web).
    /// Si no hay copia local y no hay conexión, falla con `.noBase`.
    @discardableResult
    func enqueueTask(path: String, title: String, status: TaskState, base: NoteBase? = nil) async throws -> PendingChange {
        guard KiokuEndpoint.isValidNotePath(path) else { throw QueueError.invalid }
        try requireWritable()
        var start = try await startingPoint(for: path, local: base, refresh: true)
        if start.predecessor == nil, let chained = chainablePredecessor(at: path), let text = chained.text, let hash = chained.baseHash {
            // mientras se leía la nota se encoló otro cambio de esta nota: se encadena detrás
            start = (chained, text, hash, live: false, verified: chained.verifiedBase == true)
        }
        // Una casilla sobre una nota que el Mac ya tiene en el estado pedido no encola nada ni crea copias de conflicto.
        if start.live, start.predecessor == nil, TaskMaterializer.status(of: start.text) == status {
            throw QueueError.alreadyInState
        }
        let text: String
        do { text = try TaskMaterializer.materialize(start.text, status: status) } catch { throw QueueError.unsupported }
        return try append(PendingChange(opId: newID(), kind: .task, createdAt: now(), path: path, title: title, status: status,
                                        text: text, baseHash: start.hash, predecessor: start.predecessor?.opId, attempted: false,
                                        state: .pending, receipt: nil, failure: nil, updatedAt: now(), verifiedBase: start.verified))
    }

    /// Encola mover una nota a la papelera. El servidor comprueba el `baseHash` y no crea copia de conflicto: si la nota cambió, falla y se reintenta a mano.
    @discardableResult
    func enqueueDelete(path: String, title: String, base: NoteBase? = nil) async throws -> PendingChange {
        guard KiokuEndpoint.isValidNotePath(path) else { throw QueueError.invalid }
        try requireWritable()
        let start: Start
        do {
            var found = try await startingPoint(for: path, local: base, refresh: false)
            if found.predecessor == nil, let chained = chainablePredecessor(at: path), let hash = chained.baseHash {
                found = (chained, "", hash, live: false, verified: chained.verifiedBase == true)
            }
            start = found
        } catch ChangeQueue.QueueError.noBase {
            // Sin copia local y sin conexión: se encola igual y la versión del Mac se lee al reconectar, antes de borrar.
            return try append(PendingChange(opId: newID(), kind: .delete, createdAt: now(), path: path, title: title, status: nil,
                                            text: "", baseHash: nil, predecessor: nil, attempted: false,
                                            state: .pending, receipt: nil, failure: nil, updatedAt: now(), verifiedBase: false))
        }
        return try append(PendingChange(opId: newID(), kind: .delete, createdAt: now(), path: path, title: title, status: nil,
                                        text: "", baseHash: start.hash, predecessor: start.predecessor?.opId, attempted: false,
                                        state: .pending, receipt: nil, failure: nil, updatedAt: now(), verifiedBase: start.verified))
    }

    /// La edición debe partir de la misma versión que estaba visible al abrir el editor.
    @discardableResult
    func enqueueEdit(path: String, title: String, text: String, baseHash: String,
                     expectedPendingID: String? = nil, revision: String? = nil, writer: String? = nil) throws -> PendingChange {
        guard KiokuEndpoint.isValidNotePath(path), Self.isHash(baseHash) else { throw QueueError.invalid }
        try requireWritable()
        let predecessor = chainablePredecessor(at: path)
        var hash = baseHash
        if predecessor?.opId != expectedPendingID {
            // Si volvió la red mientras escribías, solo vale el recibo de aquella misma edición.
            guard let expectedPendingID, let last = changes.last(where: { $0.path == path }),
                  last.opId == expectedPendingID, last.kind == .edit, last.state == .applied,
                  let receipt = last.receipt, receipt.path == path, Self.isHash(receipt.hash) else {
                throw QueueError.refused("La nota tiene cambios pendientes distintos de los que abriste. Vuelve a abrirla antes de guardar.")
            }
            hash = receipt.hash
        } else if let predecessor {
            guard predecessor.kind != .task else {
                throw QueueError.refused("Esta nota tiene un cambio pendiente en una tarea. Espera a que se envíe antes de editarla.")
            }
            guard predecessor.kind != .delete else {
                throw QueueError.refused("Esta nota está pendiente de moverse a la papelera.")
            }
            guard predecessor.baseHash == baseHash else {
                throw QueueError.refused("La nota cambió desde que abriste el editor. Recárgala antes de guardar.")
            }
        }
        return try append(PendingChange(opId: revision ?? newID(), kind: .edit, createdAt: now(), path: path, title: title, status: nil,
                                        text: text, baseHash: hash, predecessor: predecessor?.opId, attempted: false,
                                        state: .pending, receipt: nil, failure: nil, updatedAt: now(), noteWriter: writer))
    }

    /// Devuelve si la cola ya conserva todo el texto de esta revisión.
    func enqueueNoteWrite(_ write: NoteWrite) throws -> Bool {
        try requireWritable()
        if let path = write.path, let hash = write.baseHash {
            return try enqueueNoteRevision(write, path: path, hash: hash, text: write.text, from: write.pendingID)
        }
        guard write.path == nil, UUID(uuidString: write.id) != nil else { throw QueueError.invalid }

        guard let creation = changes.first(where: { $0.opId == write.id && $0.kind == .create }) else {
            _ = try append(PendingChange(opId: write.id, kind: .create, createdAt: now(), path: nil, title: write.title,
                                     status: nil, text: write.text, baseHash: nil, predecessor: nil, attempted: false,
                                     state: .pending, receipt: nil, failure: nil, updatedAt: now(), noteWriter: write.id))
            return false
        }
        if creation.state == .pending, !creation.attempted, creation.opId != inFlight,
           creation.text != write.text || creation.title != write.title {
            var updated = creation
            updated.text = write.text
            updated.title = write.title
            updated.updatedAt = now()
            let before = changes
            replace(updated)
            try persistOrThrow(restoring: before)
        }
        guard creation.state == .applied, let receipt = creation.receipt, let canonical = receipt.text else { return false }
        let hasRevisions = changes.contains { $0.kind == .edit && $0.noteWriter == write.id }
        if !hasRevisions, NoteEditor.body(of: canonical) == write.text || creation.text == write.text { return true }
        let text = NoteEditor.completeText(original: canonical, body: write.text)
        return try enqueueNoteRevision(write, path: receipt.path, hash: receipt.hash, text: text, from: nil)
    }

    private func enqueueNoteRevision(_ write: NoteWrite, path: String, hash: String, text: String,
                                     from pendingID: String?) throws -> Bool {
        guard KiokuEndpoint.isValidNotePath(path), Self.isHash(hash) else { throw QueueError.invalid }
        if changes.contains(where: { $0.opId == write.revision }) { return true }
        let latest = changes.last { $0.path == path && $0.kind != .create }
        if latest?.kind == .delete, latest?.state == .pending {
            throw QueueError.refused("La nota está pendiente de moverse a la papelera. Tu texto sigue en este dispositivo.")
        }
        if let latest, latest.noteWriter == write.id {
            if latest.text == text || (latest.state == .applied && latest.receipt?.text == text) { return true }
            if ChangeChain.blocked(containing: latest.opId, in: changes) != nil { return false }
            if latest.state == .pending, !latest.attempted, latest.opId != inFlight {
                var updated = latest
                updated.text = text
                updated.updatedAt = now()
                let before = changes
                replace(updated)
                try persistOrThrow(restoring: before)
                return true
            }
        }
        let own = latest.flatMap { $0.noteWriter == write.id && [.pending, .applied].contains($0.state) ? $0 : nil }
        try enqueueEdit(path: path, title: write.title, text: text, baseHash: own?.baseHash ?? hash,
                        expectedPendingID: own?.opId ?? pendingID, revision: write.revision, writer: write.id)
        return true
    }

    private func requireWritable() throws {
        guard !retired else { throw QueueError.storage }
        ensureLoaded()
        guard loaded else { throw QueueError.storage } // no se escribe encima de lo que no se ha podido leer
    }

    /// Un cambio nuevo solo se encadena detrás del último de la nota si aún puede aplicarse; tras un rechazo, un conflicto o dentro de una
    /// cadena parada, es un cambio nuevo (si se encadenara, esperaría para siempre).
    private func chainablePredecessor(at path: String) -> PendingChange? {
        guard let last = changes.last(where: { $0.path == path && $0.kind != .capture }), last.kind != .delete, last.state == .pending,
              ChangeChain.blocked(containing: last.opId, in: changes) == nil else { return nil }
        return last
    }

    private typealias Start = (predecessor: PendingChange?, text: String, hash: String, live: Bool, verified: Bool)

    /// Punto de partida de un cambio. Para una casilla (`refresh`) se lee primero la nota del Mac: si se puede, manda esa versión
    /// (o se usa la copia local si es idéntica); si no hay conexión, se parte de la copia guardada. `live` dice si se leyó del Mac
    /// ahora mismo y `verified` si la base es de fiar para no tener que releerla antes de enviar.
    private func startingPoint(for path: String, local: NoteBase?, refresh: Bool) async throws -> Start {
        if let chained = chainablePredecessor(at: path), let text = chained.text, let hash = chained.baseHash {
            return (chained, text, hash, false, chained.verifiedBase == true)
        }
        if refresh {
            guard live else { throw QueueError.storage }
            do {
                let note = try await transport.fetchNote(path: path)
                await noteStore?(path, note)
                if let local, local.hash == note.hash { return (nil, local.text, local.hash, true, true) }
                return (nil, note.text, note.hash, true, true)
            } catch ChangeFailure.unauthorized {
                throw QueueError.unauthorized
            } catch ChangeFailure.rejected(let message) {
                throw QueueError.refused(message)
            } catch {
                // Sin conexión o el Mac no responde: se intenta con la copia local; si no hay, error `noBase`.
            }
        }
        var candidates: [NoteBase] = []
        if let local { candidates.append(local) }
        // Lo último que el Mac devolvió para esta nota tras un cambio de este iPhone puede ser más nuevo que la copia guardada.
        if let applied = changes.last(where: { $0.path == path && $0.kind != .capture && $0.kind != .delete && $0.state == .applied }),
           let receipt = applied.receipt, let text = receipt.text {
            candidates.append(NoteBase(text: text, hash: receipt.hash, asOf: applied.updatedAt))
        }
        if let best = candidates.max(by: { ($0.asOf ?? .distantPast) < ($1.asOf ?? .distantPast) }) { return (nil, best.text, best.hash, false, false) }
        if refresh { throw QueueError.noBase }
        guard live else { throw QueueError.storage }
        do {
            let note = try await transport.fetchNote(path: path)
            await noteStore?(path, note)
            return (nil, note.text, note.hash, true, true)
        } catch ChangeFailure.unauthorized {
            throw QueueError.unauthorized
        } catch ChangeFailure.rejected(let message) {
            throw QueueError.refused(message)
        } catch {
            throw QueueError.noBase
        }
    }

    private func append(_ change: PendingChange) throws -> PendingChange {
        try requireWritable()
        guard !changes.contains(where: { $0.opId == change.opId }) else { throw QueueError.invalid }
        changes.append(change)
        do { try persist() } catch {
            changes.removeAll { $0.opId == change.opId }
            throw QueueError.storage
        }
        return change
    }

    // MARK: envío

    /// La sesión sigue vigente: la cola no se ha retirado, no se han borrado los datos locales desde que se creó y el token de sesión
    /// (que se invalida de forma síncrona al parar o retirar el acceso) sigue siendo válido.
    private var live: Bool { !retired && files.isCurrent && (session?.isValid ?? true) }

    func flush() async -> FlushReport {
        if let running = flushTask { return await running.value }
        runCounter += 1
        let id = runCounter
        let task = Task { await self.runFlush(id) }
        flushTask = task
        return await task.value
    }

    private func runFlush(_ id: Int) async -> FlushReport {
        var report = FlushReport()
        report.runId = id
        ensureLoaded()
        if !loaded { report.storageFailed = true }
        var conflictRecovery: [String: Int] = [:]
        while loaded, live, !Task.isCancelled, let next = nextSendable() {
            if await send(next, report: &report, conflictRecovery: &conflictRecovery) == nil { break }
        }
        report.retired = !live
        flushTask = nil
        return report
    }

    /// El primer cambio pendiente cuyo anterior (si lo hay) ya se aplicó.
    private func nextSendable() -> PendingChange? {
        changes.first { change in
            guard change.state == .pending else { return false }
            guard let before = change.predecessor, let prior = changes.first(where: { $0.opId == before }) else { return true }
            return prior.state == .applied
        }
    }

    /// Cambio de una cadena que ya no parte de lo que el Mac devolvió: no se envía.
    private enum Diverged: Error { case note }

    /// Devuelve `nil` si hay que parar el envío.
    private func send(_ stored: PendingChange, report: inout FlushReport, conflictRecovery: inout [String: Int]) async -> Bool? {
        guard live else { return nil }
        inFlight = stored.opId
        defer { inFlight = nil }

        var change = stored
        if !change.attempted {
            // Un borrado encolado sin copia local (sin red) pide la versión del Mac antes de enviar el hash que exige el servidor.
            if change.kind == .delete, change.predecessor == nil, !Self.isHash(change.baseHash ?? ""), let path = change.path {
                do {
                    let fresh = try await transport.fetchNote(path: path)
                    guard live else { return nil }
                    await noteStore?(path, fresh)
                    change.baseHash = fresh.hash
                    change.verifiedBase = true
                } catch let failure as ChangeFailure {
                    return handle(failure, for: change, report: &report)
                } catch {
                    report.stopped = true
                    return nil
                }
            }
            // Una casilla de tarea relee la nota del Mac antes de enviar: si ya está en el estado pedido no se envía nada; si no,
            // el cambio se aplica sobre la versión nueva del Mac. Así nunca se manda una base vieja que cree una copia de conflicto.
            if change.kind == .task, change.predecessor == nil, let path = change.path, let desired = change.status {
                do {
                    let fresh = try await transport.fetchNote(path: path)
                    guard live else { return nil }
                    await noteStore?(path, fresh)
                    if TaskMaterializer.status(of: fresh.text) == desired {
                        var applied = change
                        applied.state = .applied
                        applied.receipt = ChangeReceipt(path: path, hash: fresh.hash, text: fresh.text)
                        applied.updatedAt = now()
                        guard live else { return nil }
                        replace(applied)
                        compact()
                        report.applied += 1
                        do { try persist() } catch { report.storageFailed = true; return nil }
                        return true
                    }
                    do { change.text = try TaskMaterializer.materialize(fresh.text, status: desired) }
                    catch {
                        var failed = change
                        failed.state = .failed
                        failed.failure = "Esa nota no se puede cambiar desde este dispositivo."
                        failed.updatedAt = now()
                        guard live else { return nil }
                        replace(failed)
                        report.rejected += 1
                        do { try persist() } catch { report.storageFailed = true; return nil }
                        return true
                    }
                    change.baseHash = fresh.hash
                    change.verifiedBase = true
                } catch let failure as ChangeFailure {
                    return handle(failure, for: change, report: &report)
                } catch {
                    report.stopped = true
                    return nil
                }
            }
            let frozen: PendingChange
            do { frozen = try await freeze(change) }
            catch let failure as ChangeFailure { return handle(failure, for: change, report: &report) }
            catch is Diverged {
                // No es un conflicto: no se envió nada y no existe ninguna copia en el Mac. Para volver a hacerlo hay que repetir la acción.
                var stopped = change
                stopped.state = .stale
                stopped.failure = PendingChange.staleMessage
                stopped.updatedAt = now()
                guard live else { return nil }
                replace(stopped)
                report.stale += 1
                do { try persist() } catch { report.storageFailed = true; return nil }
                return true
            } catch { report.stopped = true; return nil }
            guard live, changes.first(where: { $0.opId == stored.opId })?.state == .pending else { return live ? true : nil }
            // El cuerpo congelado se guarda ANTES de llamar al transporte. Si no se puede guardar, no se envía y la memoria vuelve a
            // coincidir con el disco (el cambio sigue sin congelar): nunca se envía algo que un reinicio no pueda repetir idéntico.
            replace(frozen)
            do { try persist() } catch {
                replace(stored)
                report.storageFailed = true
                return nil
            }
            change = frozen
        }
        guard live else { return nil }

        report.attempts += 1
        do {
            switch change.kind {
            case .capture:
                if change.quickCapture == true {
                    try await transport.quickCapture(text: change.text ?? "", opId: change.opId)
                } else {
                    try await transport.capture(text: change.text ?? "", opId: change.opId)
                }
                change.state = .applied
                change.text = nil
                report.applied += 1
            case .create:
                let receipt = try await transport.createNote(title: change.title, body: change.text ?? "", opId: change.opId)
                guard live else { return nil }
                await createdNoteStore?(receipt, change.title, now())
                change.state = .applied
                change.receipt = receipt
                report.applied += 1
            case .task, .edit, .delete:
                let body = MobileOperationBody(opId: change.opId, kind: change.kind.rawValue, path: change.path ?? "",
                                               baseHash: change.baseHash ?? "", text: change.text ?? "", status: change.status?.rawValue)
                switch try await transport.send(body) {
                case .applied(let receipt):
                    change.state = .applied
                    change.receipt = receipt
                    report.applied += 1
                case .conflict(let receipt):
                    if change.kind == .task, let path = change.path, let desired = change.status,
                       (conflictRecovery[path] ?? 0) < 1 {
                        // Una casilla nunca se queda en conflicto: se relee la tarea del Mac y se decide sola.
                        do {
                            let fresh = try await transport.fetchNote(path: path)
                            guard live else { return nil }
                            await noteStore?(path, fresh)
                            if TaskMaterializer.status(of: fresh.text) == desired {
                                var applied = change
                                applied.state = .applied
                                applied.receipt = ChangeReceipt(path: path, hash: fresh.hash, text: fresh.text)
                                applied.updatedAt = now()
                                guard live else { return nil }
                                replace(applied)
                                compact()
                                report.applied += 1
                                do { try persist() } catch { report.storageFailed = true; return nil }
                                return true
                            }
                            let text: String
                            do { text = try TaskMaterializer.materialize(fresh.text, status: desired) }
                            catch { return handle(.rejected("Esa nota no se puede cambiar desde este dispositivo."), for: change, report: &report) }
                            conflictRecovery[path] = (conflictRecovery[path] ?? 0) + 1
                            let oldId = change.opId
                            var rebased = PendingChange(opId: newID(), kind: .task, createdAt: now(), path: path, title: change.title, status: desired,
                                                         text: text, baseHash: fresh.hash, predecessor: nil, attempted: false,
                                                         state: .pending, receipt: nil, failure: nil, updatedAt: now(), verifiedBase: true)
                            rebased.verifiedBase = true
                            for index in changes.indices where changes[index].predecessor == oldId {
                                changes[index].predecessor = rebased.opId
                            }
                            guard let index = changes.firstIndex(where: { $0.opId == oldId }) else { return nil }
                            changes[index] = rebased
                            guard live else { return nil }
                            do { try persist() } catch { report.storageFailed = true; return nil }
                            return true
                        } catch let failure as ChangeFailure {
                            switch failure {
                            case .retryLater:
                                report.stopped = true
                                return nil
                            case .unauthorized:
                                report.unauthorized = true
                                return nil
                            case .rejected(let message):
                                return handle(.rejected(message), for: change, report: &report)
                            }
                        } catch {
                            report.stopped = true
                            return nil
                        }
                    }
                    change.state = .conflict
                    change.receipt = ChangeReceipt(path: receipt.path, hash: receipt.hash, text: nil)
                    report.conflicts += 1
                }
            }
        } catch let failure as ChangeFailure {
            return handle(failure, for: change, report: &report)
        } catch {
            report.stopped = true
            return nil
        }
        change.updatedAt = now()
        guard live else { return nil }
        replace(change)
        compact()
        do { try persist() } catch { report.storageFailed = true; return nil }
        return true
    }

    private func handle(_ failure: ChangeFailure, for change: PendingChange, report: inout FlushReport) -> Bool? {
        switch failure {
        case .retryLater:
            report.stopped = true
            return nil
        case .unauthorized:
            report.unauthorized = true
            return nil
        case .rejected(let message):
            var failed = change
            failed.state = .failed
            failed.failure = message
            failed.updatedAt = now()
            guard live else { return nil }
            replace(failed)
            report.rejected += 1
            do { try persist() } catch { report.storageFailed = true; return nil }
            return true
        }
    }

    /// Fija el cuerpo que se va a enviar. A partir de aquí no cambia aunque se reintente.
    /// Un cambio detrás de otro ya aplicado parte del `hash` que devolvió el Mac; si ese recibo no trae el texto canónico, se lee la nota
    /// y solo se sigue si su hash es justo el devuelto (si no, otra persona la cambió y el cambio no se envía).
    private func freeze(_ change: PendingChange) async throws -> PendingChange {
        var frozen = change
        if change.kind == .delete {
            if let before = change.predecessor,
               let prior = changes.first(where: { $0.opId == before }), prior.state == .applied, let receipt = prior.receipt {
                frozen.baseHash = receipt.hash
            }
        } else if change.kind != .capture, let before = change.predecessor,
                  let prior = changes.first(where: { $0.opId == before }), prior.state == .applied, let receipt = prior.receipt {
            var canonical = receipt.text
            if canonical == nil {
                guard live else { throw CancellationError() }
                let note = try await transport.fetchNote(path: change.path ?? "")
                guard note.hash == receipt.hash else { throw Diverged.note }
                canonical = note.text
            }
            frozen.baseHash = receipt.hash
            if let canonical {
                if change.kind == .task, let desired = change.status {
                    // La casilla enlazada parte de lo que el Mac guardó (no del cuerpo viejo del iPhone) y aplica su estado encima.
                    do { frozen.text = try TaskMaterializer.materialize(canonical, status: desired) }
                    catch { throw ChangeFailure.rejected("Esa nota no se puede cambiar desde este dispositivo.") }
                } else if let text = change.text {
                    frozen.text = TaskMaterializer.reconcile(text, acknowledgedBy: canonical, status: change.status ?? .done)
                }
            }
        }
        frozen.attempted = true
        return frozen
    }

    // MARK: acciones del usuario

    /// «Reintentar» un rechazo definitivo: el mismo cuerpo y el mismo `opId`.
    func retry(_ opId: String) throws {
        ensureLoaded()
        guard let index = changes.firstIndex(where: { $0.opId == opId }) else { throw QueueError.notFound }
        guard changes[index].state == .failed else { return }
        let before = changes
        changes[index].state = .pending
        changes[index].failure = nil
        try persistOrThrow(restoring: before)
    }

    /// «Descartar» un cambio que no se aplicó. No se puede si otros cambios dependen de él o si se está enviando.
    func discard(_ opId: String) throws {
        ensureLoaded()
        guard let change = changes.first(where: { $0.opId == opId }) else { throw QueueError.notFound }
        guard inFlight != opId else { throw QueueError.inFlight }
        // Se descarta lo que no se aplicó: un rechazo, un conflicto o un cambio que espera detrás de otro que se quedó parado.
        guard change.state == .failed || change.state == .conflict || change.state == .stale || ChangeChain.blocked(containing: opId, in: changes) != nil else { throw QueueError.notDiscardable }
        guard !changes.contains(where: { $0.predecessor == opId }) else { throw QueueError.hasDependents }
        let before = changes
        changes.removeAll { $0.opId == opId }
        try persistOrThrow(restoring: before)
    }

    /// Descarta la cadena parada a la que pertenece el cambio: el que la detuvo (rechazo o conflicto) y todos los que esperan detrás.
    /// Nunca se enviaron; no se toca la copia de conflicto que haya en el Mac. Devuelve cuántos cambios se descartaron.
    @discardableResult
    func discardBlockedChain(containing opId: String) throws -> Int {
        ensureLoaded()
        guard changes.contains(where: { $0.opId == opId }) else { throw QueueError.notFound }
        guard let doomed = ChangeChain.blocked(containing: opId, in: changes) else { throw QueueError.notDiscardable }
        let ids = Set(doomed.map(\.opId))
        guard inFlight.map(ids.contains) != true else { throw QueueError.inFlight }
        let before = changes
        changes.removeAll { ids.contains($0.opId) }
        try persistOrThrow(restoring: before)
        return ids.count
    }

    /// Tras desconectar: no se envía ni se escribe nada más, y lo que esté en vuelo se cancela.
    func retire() {
        retired = true
        changes = []
        flushTask?.cancel()
    }

    // MARK: persistencia

    private func ensureLoaded() {
        guard !loaded, !retired else { return }
        switch files.load(QueueFile.self, from: Self.fileName) {
        case .missing:
            loaded = true
        case .loaded(let file):
            changes = file.changes
            loaded = true
            // Un cambio «enviándose» nunca se guarda así, pero un archivo antiguo no debe dejar nada a medias.
            compact()
        case .recovered:
            problem = StorageProblem(kind: .recovered)
            loaded = true
        case .unavailable:
            problem = StorageProblem(kind: .unavailable)
        }
    }

    private func persist() throws {
        guard !retired else { throw SecureFilesError.retired }
        try files.save(QueueFile(changes: changes), as: Self.fileName)
    }

    private func persistOrThrow(restoring before: [PendingChange]) throws {
        do { try persist() } catch {
            changes = before // la memoria no se adelanta al disco
            throw QueueError.storage
        }
    }

    private func replace(_ change: PendingChange) {
        if let index = changes.firstIndex(where: { $0.opId == change.opId }) { changes[index] = change }
    }

    /// Los cambios ya aplicados solo se conservan si otro depende de ellos o entre los últimos, para poder enseñarlos como «enviados».
    /// De cada nota se guarda además lo último que devolvió el Mac: es la base más reciente para el siguiente cambio de esa nota.
    private func compact() {
        let needed = Set(changes.compactMap { $0.state == .pending ? $0.predecessor : nil })
        var latestPerNote: Set<String> = []
        var seenNotes: Set<String> = []
        for change in changes.reversed() where change.state == .applied && change.kind != .capture && change.kind != .delete {
            if let path = change.path, seenNotes.insert(path).inserted { latestPerNote.insert(change.opId) }
        }
        var kept = 0
        var drop: Set<String> = []
        for change in changes.reversed() where change.state == .applied {
            if needed.contains(change.opId) { continue }
            kept += 1
            if kept > Self.keptApplied { drop.insert(change.opId) }
        }
        changes.removeAll { drop.contains($0.opId) }
        for index in changes.indices where changes[index].state == .applied && changes[index].kind != .create
            && !needed.contains(changes[index].opId) {
            changes[index].text = nil              // ya no hace falta el contenido, solo el aviso de que se envió
            if !latestPerNote.contains(changes[index].opId) { changes[index].receipt?.text = nil }
        }
    }

    // MARK: utilidades

    static func preview(_ text: String) -> String {
        let line = text.split(whereSeparator: \.isNewline).first.map(String.init) ?? text
        return line.count > 80 ? String(line.prefix(80)) + "…" : line
    }

    static func isHash(_ value: String) -> Bool {
        value.utf8.count == 40 && value.utf8.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 97 && $0 <= 102) }
    }
}
