import Foundation

/// Lo que ve la interfaz de la cola de cambios: el estado de cada cambio, el aviso breve y los disparadores de envío
/// (al encolar, al volver a primer plano, al recuperar la red y, tras un fallo, con espera creciente).
@MainActor
final class OutboxModel: ObservableObject {
    struct Toast: Equatable, Identifiable {
        let id = UUID()
        let text: String
        let isProblem: Bool
        /// «Deshacer» en los avisos de marcar una tarea.
        var actionTitle: String?
        var action: (@MainActor () -> Void)?
        /// «Bandeja»: el aviso se ve en todas las ventanas y la abre aquella donde se pulse.
        var opensInbox = false

        static func == (lhs: Toast, rhs: Toast) -> Bool { lhs.id == rhs.id }
    }

    enum StorageNotice: Equatable { case recovered, unavailable }

    nonisolated static let maxCaptureLength = 10_000

    @Published private(set) var changes: [PendingChange] = []
    @Published private(set) var isSending = false
    @Published private(set) var isOnline = true
    @Published private(set) var storageNotice: StorageNotice?
    @Published private(set) var toast: Toast?
    /// Sube cada vez que el Mac confirma algo: las pantallas recargan para ver el estado real.
    @Published private(set) var appliedCount = 0
    /// Algo cambió en el Mac fuera de la cola (una restauración): las pantallas recargan igual que tras un envío.
    func reloadScreens() { appliedCount += 1 }
    /// Sube cuando una fila debe volver a pintarse porque la copia de su nota cambió desde que se mostró.
    @Published private(set) var rowRefresh = 0
    /// Sube cuando termina la recarga pedida por `rowRefresh`: las filas vuelven a registrar la copia con la que se pintan.
    @Published private(set) var repaintGeneration = 0

    private let queue: ChangeQueue
    private let replica: ReplicaStore?
    private let drafts: DraftStore?
    private let monitor: any NetworkMonitoring
    private let onUnauthorized: @MainActor () -> Void
    private let retryDelay: (Int) -> Duration
    private let noteBase: @MainActor (String) async -> NoteBase?
    private let session: SessionToken
    /// Hash de la copia de cada nota con la que se pintó su fila (vacío: no había copia).
    private var seenBases: [String: String] = [:]
    /// Filas cuya copia cambió: no admiten otra pulsación hasta haberse repintado.
    private var awaitingRepaint: Set<String> = []
    private let settleWindow: TimeInterval
    private var retryTask: Task<Void, Never>?
    private var toastTask: Task<Void, Never>?
    private var noteSendTask: Task<Void, Never>?
    private var drainingNotes = false
    private var noteWriteFailures: Set<String> = []
    private let editors = NSMapTable<NSString, NoteEditSession>.strongToWeakObjects()
    private let newEditors = NSMapTable<NSString, MarkdownEditorController>.strongToWeakObjects()
    private var attempt = 0
    private var lastHandledRun = 0
    private var started = false
    /// La cola ya se leyó al arrancar (con sus conflictos anteriores, que no se vuelven a anunciar).
    private var restored = false
    private var stopped = false
    private var sendingCount = 0
    private var notified: Set<String> = []
    /// Último aviso de marcar una tarea: si el envío no llega al Mac, el mismo aviso pasa a decir que se enviará al volver.
    private var lastToggle: ToggleNotice?
    private struct ToggleNotice {
        let opId: String
        let label: String
        let actionTitle: String?
        let action: (@MainActor () -> Void)?
    }

    init(queue: ChangeQueue, replica: ReplicaStore? = nil, drafts: DraftStore? = nil,
         monitor: any NetworkMonitoring = PathNetworkMonitor(),
         settleWindow: TimeInterval = 60,
         retryDelay: @escaping (Int) -> Duration = { .seconds(min(30, 1 << min($0, 5))) },
         session: SessionToken = SessionToken(),
         noteBase: @escaping @MainActor (String) async -> NoteBase? = { _ in nil },
         onUnauthorized: @escaping @MainActor () -> Void) {
        self.queue = queue
        self.noteBase = noteBase
        self.session = session
        self.replica = replica
        self.drafts = drafts
        self.monitor = monitor
        self.settleWindow = settleWindow
        self.retryDelay = retryDelay
        self.onUnauthorized = onUnauthorized
    }

    // MARK: ciclo de vida

    /// La llama cada ventana al abrirse. La cola se arranca una vez; una ventana posterior solo reintenta lo pendiente
    /// (si hay un envío en marcha, la cola comparte la tanda: no sale dos veces).
    func start() async {
        guard !stopped else { return }
        guard !started else {
            if restored { await flush() }
            return
        }
        started = true
        monitor.start { [weak self] online in
            Task { @MainActor in self?.networkChanged(online) }
        }
        await refresh(announce: false)
        await updateReplicaFromReceipts()
        restored = true
        await flush()
    }

    /// Para el envío y suelta la cola: lo que esté en vuelo se cancela y no sale nada más. Es idempotente.
    func stop() {
        session.invalidate() // síncrono, antes de cualquier await: ninguna petición más llega a crearse
        guard !stopped else { return }
        stopped = true
        retryTask?.cancel()
        toastTask?.cancel()
        noteSendTask?.cancel()
        monitor.stop()
        Task { await queue.retire() }
    }

    private func networkChanged(_ online: Bool) {
        guard !stopped else { return }
        isOnline = online
        if online { Task { await flush() } }
    }

    /// La app vuelve a primer plano.
    func appBecameActive() {
        guard started, !stopped else { return }
        Task { await flush() }
    }

    // MARK: derivados

    var unsentCount: Int {
        let queued = changes.filter(\.isUnsent)
        let writers = Set(queued.compactMap(\.noteWriter))
        return queued.count + (drafts?.noteWrites.filter { !writers.contains($0.id) }.count ?? 0)
    }
    /// Conflictos y rechazos: lo que el usuario debe mirar.
    var attentionCount: Int { changes.filter { $0.state == .failed || $0.state == .conflict || $0.state == .stale }.count }
    var hasPending: Bool { changes.contains { $0.state == .pending } }
    /// Notas con un cambio de tarea que todavía no ha llegado al Mac.
    var pendingTaskPaths: Set<String> { Set(changes.compactMap { $0.kind == .task && $0.state == .pending ? $0.path : nil }) }
    /// Notas que se moverán a la papelera cuando vuelva la conexión: las listas dejan de ofrecerlas mientras tanto.
    var pendingDeletePaths: Set<String> { Set(changes.compactMap { $0.kind == .delete && $0.state == .pending ? $0.path : nil }) }
    var pendingCaptures: [PendingChange] { changes.filter { $0.kind == .capture && $0.isUnsent } }
    var visibleChanges: [PendingChange] { changes.reversed() }

    var newNotes: [NoteWrite] { drafts?.noteWrites.filter { $0.path == nil } ?? [] }

    func stagedNote(path: String) -> NoteWrite? {
        drafts?.noteWrites.first { $0.path == path }
    }

    func isEditingNote(_ path: String) -> Bool { editors.object(forKey: path as NSString) != nil }

    func registerEditor(_ editor: NoteEditSession) {
        editors.setObject(editor, forKey: editor.path as NSString)
    }

    func releaseEditor(_ editor: NoteEditSession) {
        guard editors.object(forKey: editor.path as NSString) === editor else { return }
        editors.removeObject(forKey: editor.path as NSString)
    }

    func claimNewEditor(_ id: String, editor: MarkdownEditorController) -> Bool {
        if let owner = newEditors.object(forKey: id as NSString), owner !== editor { return false }
        newEditors.setObject(editor, forKey: id as NSString)
        return true
    }

    func releaseNewEditor(_ id: String, editor: MarkdownEditorController) {
        guard newEditors.object(forKey: id as NSString) === editor else { return }
        newEditors.removeObject(forKey: id as NSString)
    }

    func createdNote(_ id: String) -> ChangeReceipt? {
        changes.first { $0.kind == .create && $0.opId == id && $0.state == .applied }?.receipt
    }

    func noteCreationFailure(_ id: String) -> String? {
        changes.first { $0.kind == .create && $0.opId == id && $0.state == .failed }?.failure
    }

    /// La escritura local termina antes de volver al editor. Solo se retrasa el envío.
    func stageNote(_ write: NoteWrite, replacing legacyKey: String? = nil) throws {
        guard session.isValid, !stopped, let drafts else { throw ChangeQueue.QueueError.storage }
        let isFirstWrite = !drafts.hasNoteWrite(write.id)
        try drafts.saveNote(write, replacing: legacyKey)
        if isFirstWrite { objectWillChange.send() }
        noteSendTask?.cancel()
        noteSendTask = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(650)) } catch { return }
            await self?.flush()
        }
    }

    func sendNotesSoon() {
        noteSendTask?.cancel()
        noteSendTask = nil
        Task { await flush() }
    }

    @discardableResult
    private func drainNoteWrites() async -> Bool {
        guard !drainingNotes, let drafts, !stopped else { return false }
        drainingNotes = true
        defer { drainingNotes = false }
        var handedOff = false
        for write in drafts.noteWrites.reversed() {
            guard !stopped else { break }
            do {
                if try await queue.enqueueNoteWrite(write) {
                    try drafts.finishNote(write)
                    handedOff = true
                    objectWillChange.send()
                }
                noteWriteFailures.remove(write.id)
            } catch {
                if !stopped, noteWriteFailures.insert(write.id).inserted {
                    show("Tu texto está guardado en este dispositivo. Aún no se ha podido enviar.", isProblem: true)
                }
            }
        }
        if handedOff { await refresh(announce: false) }
        return handedOff
    }

    /// El estado que debe verse para cada tarea con un cambio en camino. Un conflicto o un rechazo lo quita: la pantalla vuelve a lo que dice el Mac.
    func statusOverrides(now: Date = Date()) -> [String: TaskStatus] {
        var result: [String: TaskStatus] = [:]
        for change in changes where change.kind == .task {
            guard let path = change.path, let state = change.status else { continue }
            switch change.state {
            case .pending:
                // Detrás de una cadena parada no hay nada en camino: la pantalla enseña lo que dice el Mac.
                result[path] = ChangeChain.blocked(containing: change.opId, in: changes) == nil ? state.status : nil
            case .applied: result[path] = now.timeIntervalSince(change.updatedAt) < settleWindow ? state.status : nil
            case .conflict, .failed, .stale: result[path] = nil
            }
        }
        return result
    }

    func hasDependents(_ change: PendingChange) -> Bool {
        changes.contains { $0.predecessor == change.opId }
    }

    /// Un cambio pendiente que espera a otro anterior de la misma nota.
    func isWaiting(_ change: PendingChange) -> Bool {
        guard change.state == .pending, let before = change.predecessor, let prior = changes.first(where: { $0.opId == before }) else { return false }
        return prior.state != .applied
    }

    /// Si el cambio está en una cadena parada (él mismo o uno anterior de la nota en error o en conflicto): cuántos cambios hay que descartar
    /// para salir de ahí (el que la para y los que esperan detrás). `nil` si la cadena no está parada.
    func blockedChainSize(_ change: PendingChange) -> Int? {
        ChangeChain.blocked(containing: change.opId, in: changes)?.count
    }

    // MARK: altas

    /// Guarda una captura en el iPhone y la manda en cuanto se pueda. `false` si no se pudo guardar.
    @discardableResult
    func capture(_ text: String, quickID: String? = nil, offerInbox: Bool = false) async -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !stopped, !trimmed.isEmpty, trimmed.count <= Self.maxCaptureLength else { return false }
        do { try await queue.enqueueCapture(trimmed, quickID: quickID) } catch {
            show("No se ha podido guardar la captura en este dispositivo. Desbloquéalo e inténtalo de nuevo.", isProblem: true)
            return false
        }
        await refresh(announce: false)
        show(isOnline ? "Captura guardada" : "Guardada sin conexión · se enviará sola", isProblem: false,
             actionTitle: offerInbox ? "Bandeja" : nil, opensInbox: offerInbox)
        Task { await flush() }
        return true
    }

    /// Una fila de tareas se ha pintado: se anota el hash de la copia de su nota para comprobar, al pulsar, que sigue siendo la misma.
    func rowAppeared(_ task: TaskItem) async {
        seenBases[task.path] = await noteBase(task.path)?.hash ?? ""
        awaitingRepaint.remove(task.path)
    }

    /// La vista avisa de que terminó la recarga: las filas que esperaban se registran de nuevo al repintarse.
    func rowsRepainted() { repaintGeneration += 1 }

    /// Marca una tarea como hecha, o por hacer si ya lo estaba. Devuelve el estado pedido, o `nil` si no se pudo guardar.
    /// Si la copia de la nota ya no es la que se vio al pintar la fila, no se encola: se refresca la fila y se pide repetir la acción.
    @discardableResult
    func toggle(_ task: TaskItem) async -> TaskState? {
        let current = statusOverrides()[task.path] ?? task.status
        let target: TaskState = current == .done || current == .dropped ? .todo : .done
        guard !awaitingRepaint.contains(task.path) else {
            show("Actualizando la tarea… Vuelve a marcarla en un momento.", isProblem: true)
            return nil
        }
        let base = await noteBase(task.path)
        // La fila que se ve tiene que coincidir con la copia sobre la que se va a encolar: si la lista sigue mostrando una versión
        // anterior (p. ej. una recarga sin conexión que no trajo nada nuevo), el estado pintado no es el de la nota y no se encola.
        let rowMatchesBase = statusOverrides()[task.path] != nil || base == nil
            || TaskMaterializer.status(of: base!.text)?.rawValue == current.rawValue
        if let seen = seenBases[task.path], seen != (base?.hash ?? "") || !rowMatchesBase {
            awaitingRepaint.insert(task.path)
            rowRefresh += 1
            show("Esta nota ha cambiado desde que viste la tarea. Compruébala y vuelve a marcarla.", isProblem: true)
            return nil
        }
        let undoTo = TaskState(current) ?? .todo
        let already = target == .done ? "Ya estaba hecha en el Mac" : "Ya estaba por hacer en el Mac"
        return await enqueueTask(path: task.path, title: task.title, status: target, base: base, undoTo: undoTo, alreadyMessage: already) ? target : nil
    }

    @discardableResult
    func setTask(path: String, title: String, to status: TaskState) async -> Bool {
        // La base del cambio es la copia de la nota que el usuario tenía; sin copia, la cola la pide al Mac (como la web).
        await enqueueTask(path: path, title: title, status: status, base: await noteBase(path), undoTo: nil,
                          alreadyMessage: "Ya estaba en ese estado en el Mac")
    }

    /// Encola la nota completa contra la copia exacta y el hash que se mostraron en el editor.
    func enqueueEdit(path: String, title: String, text: String, baseHash: String,
                     expectedPendingID: String?) async throws {
        guard !stopped else { throw CancellationError() }
        try await queue.enqueueEdit(path: path, title: title, text: text, baseHash: baseHash,
                                    expectedPendingID: expectedPendingID)
        await refresh(announce: false)
        Task { await flush() }
    }

    /// Mueve una nota a la papelera de Kioku (cola offline; el Mac comprueba el hash y no crea copias de conflicto).
    @discardableResult
    func trash(path: String, title: String) async -> Bool {
        guard !stopped else { return false }
        let base = await noteBase(path)
        do { try await queue.enqueueDelete(path: path, title: title, base: base) } catch {
            switch error {
            case ChangeQueue.QueueError.noBase:
                show("Sin conexión y sin copia de esta nota. Ábrela una vez con conexión para poder borrarla.", isProblem: true)
            case ChangeQueue.QueueError.refused(let message):
                show(message, isProblem: true)
            case ChangeQueue.QueueError.unauthorized:
                if !stopped { onUnauthorized() }
            default:
                show("No se ha podido guardar el cambio en este dispositivo. Desbloquéalo e inténtalo de nuevo.", isProblem: true)
            }
            return false
        }
        await refresh(announce: false)
        // Hasta que el Mac confirme el borrado, el aviso no promete que ya esté hecho (aunque el iPhone tenga Wi‑Fi).
        let opId = changes.last { $0.kind == .delete && $0.path == path && $0.state == .pending }?.opId
        show("Se moverá a la papelera cuando vuelva la conexión", isProblem: false)
        Task { [weak self] in
            guard let self else { return }
            await self.flush()
            if let opId, self.changes.first(where: { $0.opId == opId })?.state == .applied {
                self.show("Movida a la papelera", isProblem: false)
            }
        }
        return true
    }

    private func enqueueTask(path: String, title: String, status: TaskState, base: NoteBase?, undoTo: TaskState?,
                             alreadyMessage: String) async -> Bool {
        guard !stopped else { return false }
        let change: PendingChange
        do { change = try await queue.enqueueTask(path: path, title: title, status: status, base: base) } catch {
            switch error {
            case ChangeQueue.QueueError.noBase:
                show("Sin conexión y sin copia de esta nota. Ábrela una vez con conexión para poder marcarla.", isProblem: true)
            case ChangeQueue.QueueError.unsupported:
                show("Esta nota no se puede cambiar desde este dispositivo. Hazlo en el Mac.", isProblem: true)
            case ChangeQueue.QueueError.alreadyInState:
                // El Mac ya tenía la tarea como se pedía: se recarga la fila y no se encola ninguna copia.
                rowRefresh += 1
                show(alreadyMessage, isProblem: false)
                return false
            case ChangeQueue.QueueError.refused(let message):
                show(message, isProblem: true)
            case ChangeQueue.QueueError.unauthorized:
                if !stopped { onUnauthorized() }
            default:
                show("No se ha podido guardar el cambio en este dispositivo. Desbloquéalo e inténtalo de nuevo.", isProblem: true)
            }
            return false
        }
        await refresh(announce: false)
        let label = Self.taskLabel(status)
        let action: (@MainActor () -> Void)? = undoTo.map { previous in
            { [weak self] in
                Task { @MainActor [weak self] in
                    _ = await self?.setTask(path: path, title: title, to: previous)
                }
            }
        }
        let actionTitle = action == nil ? nil : "Deshacer"
        lastToggle = ToggleNotice(opId: change.opId, label: label, actionTitle: actionTitle, action: action)
        show(change.verifiedBase == true ? label : "\(label) sin conexión · se enviará al volver",
             isProblem: false, actionTitle: actionTitle, action: action)
        Task { await flush() }
        return true
    }

    private static func taskLabel(_ status: TaskState) -> String {
        status.label
    }

    // MARK: envío

    func flush() async {
        guard started, !stopped else { return }
        await drainNoteWrites()
        guard !stopped else { return }
        sendingCount += 1
        isSending = true
        let report = await queue.flush()
        sendingCount -= 1
        if sendingCount == 0 { isSending = false }
        guard !stopped, !report.retired else { return }
        await refresh(announce: true)
        // Quienes comparten una tanda reciben el mismo informe: solo el primero lo procesa (el retroceso cuenta envíos, no llamadas).
        guard report.runId > lastHandledRun else { return }
        lastHandledRun = report.runId
        if report.unauthorized {
            retryTask?.cancel()
            onUnauthorized()
            return
        }
        if report.applied > 0 {
            await updateReplicaFromReceipts()
            if await drainNoteWrites() { Task { await flush() } }
            appliedCount += 1
            attempt = 0
            let window = settleWindow
            Task { // cuando acaba el margen, las pantallas dejan de forzar el estado y se ven los datos recargados
                try? await Task.sleep(for: .seconds(window + 1))
                self.objectWillChange.send()
            }
        }
        if report.stopped || report.storageFailed {
            if let last = lastToggle, let change = changes.first(where: { $0.opId == last.opId }),
               change.state == .pending, toast?.action != nil {
                show("\(last.label) sin conexión · se enviará al volver", isProblem: false,
                     actionTitle: last.actionTitle, action: last.action)
            }
            scheduleRetry(realAttempt: report.attempts > 0)
        } else {
            retryTask?.cancel()
            attempt = 0
        }
    }

    private func updateReplicaFromReceipts() async {
        guard let replica else { return }
        for change in changes where change.state == .applied && change.kind == .edit {
            guard !stopped, let receipt = change.receipt else { continue }
            await replica.storeEditedNote(receipt, replacing: change.baseHash, at: change.updatedAt)
        }
    }

    /// El retroceso crece con los envíos reales al Mac: una tanda que no llegó a enviar nada (p. ej. porque no se pudo guardar) reintenta
    /// con la misma espera, sin aumentarla.
    private func scheduleRetry(realAttempt: Bool) {
        retryTask?.cancel()
        let delay = retryDelay(attempt)
        if realAttempt { attempt += 1 }
        retryTask = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            await self?.flush()
        }
    }

    // MARK: acciones del usuario sobre un cambio

    func retry(_ change: PendingChange) async {
        try? await queue.retry(change.opId)
        await refresh(announce: false)
        await flush()
    }

    func discard(_ change: PendingChange) async {
        do { try await queue.discard(change.opId) } catch ChangeQueue.QueueError.hasDependents {
            show("Hay cambios posteriores que dependen de este. Descártalos primero.", isProblem: true)
        } catch ChangeQueue.QueueError.inFlight {
            show("Se está enviando ahora mismo. Espera un momento.", isProblem: true)
        } catch {
            show("No se ha podido descartar el cambio.", isProblem: true)
        }
        await refresh(announce: false)
    }

    /// Descarta la cadena parada de una nota: el cambio en error o en conflicto y los que esperan detrás.
    func discardBlockedChain(_ change: PendingChange) async {
        do { try await queue.discardBlockedChain(containing: change.opId) } catch ChangeQueue.QueueError.inFlight {
            show("Se está enviando ahora mismo. Espera un momento.", isProblem: true)
        } catch {
            show("No se han podido descartar los cambios.", isProblem: true)
        }
        await refresh(announce: false)
    }

    func dismissStorageNotice() { storageNotice = nil }

    // MARK: estado

    private func refresh(announce: Bool) async {
        let snapshot = await queue.snapshot()
        changes = snapshot.changes
        if let problem = snapshot.problem {
            storageNotice = problem.kind == .recovered ? .recovered : .unavailable
        } else if let replica, await replica.takeRecoveredFlag() {
            storageNotice = .recovered
        }
        let needAttention = snapshot.changes.filter { $0.state == .failed || $0.state == .conflict || $0.state == .stale }
        if announce {
            for change in needAttention where !notified.contains(change.opId) {
                switch change.state {
                case .conflict: show("«\(change.title)» cambió en el Mac; se guardó tu versión como copia de conflicto.", isProblem: true)
                case .stale: show("«\(change.title)» no se envió: la nota cambió en el Mac. Vuelve a marcarla.", isProblem: true)
                default: show("No se pudo enviar «\(change.title)». Míralo en Ajustes.", isProblem: true)
                }
            }
        }
        notified.formUnion(needAttention.map(\.opId))
    }

    private func show(_ text: String, isProblem: Bool, actionTitle: String? = nil, action: (@MainActor () -> Void)? = nil,
                      opensInbox: Bool = false) {
        toastTask?.cancel()
        toast = Toast(text: text, isProblem: isProblem, actionTitle: actionTitle, action: action, opensInbox: opensInbox)
        let seconds: TimeInterval = isProblem ? 5 : (actionTitle != nil ? 4.5 : 2.5)
        toastTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled else { return }
            self?.toast = nil
        }
    }

    /// Aviso breve que no viene de la cola (por ejemplo, una captura convertida).
    func showNotice(_ text: String) { show(text, isProblem: false) }

    /// Ejecuta la acción del aviso («Deshacer») y lo cierra.
    func performToastAction() {
        guard let action = toast?.action else { return }
        dismissToast()
        action()
    }

    func dismissToast() { toast = nil }
}

// MARK: texto en lenguaje llano

extension PendingChange {
    /// Copia que guardó el Mac con tu versión cuando hubo conflicto, si la ruta es válida y no es la propia nota.
    var conflictCopyPath: String? {
        guard state == .conflict, let path = receipt?.path, path != self.path,
              KiokuEndpoint.isValidNotePath(path) else { return nil }
        return path
    }

    var summary: String {
        switch kind {
        case .capture: return "Captura: «\(title)»"
        case .create: return "Nueva nota: «\(title)»"
        case .edit: return "Cambios en «\(title)»"
        case .delete: return "Mover a la papelera: «\(title)»"
        case .task:
            switch status {
            case .done?: return "Marcar como hecha: «\(title)»"
            case .doing?: return "Marcar en curso: «\(title)»"
            case .dropped?: return "Descartar la tarea: «\(title)»"
            default: return "Marcar por hacer: «\(title)»"
            }
        }
    }

    var stateText: String {
        switch state {
        case .pending: return "Pendiente de enviar"
        case .applied: return "Enviado"
        case .conflict: return "La nota cambió en el Mac; se guardó tu versión como copia de conflicto."
        case .stale: return failure ?? Self.staleMessage
        case .failed: return "El Mac no lo ha aceptado: \(failure ?? "motivo desconocido")"
        }
    }

    var stateSymbol: String {
        switch state {
        case .pending: return "clock"
        case .applied: return "checkmark.circle.fill"
        case .conflict: return "exclamationmark.triangle.fill"
        case .stale: return "arrow.triangle.2.circlepath"
        case .failed: return "xmark.octagon.fill"
        }
    }
}
