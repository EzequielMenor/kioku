import XCTest
@testable import Kioku

final class FakeNetworkMonitor: NetworkMonitoring, @unchecked Sendable {
    private var handler: (@Sendable (Bool) -> Void)?
    private(set) var started = false
    private(set) var stopped = false
    func start(_ onChange: @escaping @Sendable (Bool) -> Void) { handler = onChange; started = true }
    func stop() { stopped = true }
    func emit(_ online: Bool) { handler?(online) }
}

@MainActor
final class OutboxModelTests: XCTestCase {
    private var store: LocalDataStore!
    private var transport: FakeChangeTransport!
    private var monitor: FakeNetworkMonitor!
    private var unauthorizedCalls = 0

    override func setUp() {
        store = Fixture.tempStore()
        transport = FakeChangeTransport()
        monitor = FakeNetworkMonitor()
        unauthorizedCalls = 0
    }

    override func tearDown() { try? FileManager.default.removeItem(at: store.root) }

    private func makeModel(retry: Duration = .seconds(60), settle: TimeInterval = 60, delays: DelayLog? = nil,
                           base: NoteBase? = Fixture.baseA, queue: ChangeQueue? = nil, session: SessionToken = SessionToken(),
                           noteBase: (@MainActor (String) async -> NoteBase?)? = nil) -> OutboxModel {
        let queue = queue ?? ChangeQueue(files: store.makeFiles(), transport: transport)
        return OutboxModel(queue: queue, monitor: monitor, settleWindow: settle,
                           retryDelay: { attempt in delays?.record(attempt); return retry },
                           session: session,
                           noteBase: noteBase ?? { _ in base },
                           onUnauthorized: { [unowned self] in unauthorizedCalls += 1 })
    }

    final class DelayLog: @unchecked Sendable {
        private let lock = NSLock()
        private var values: [Int] = []
        func record(_ value: Int) { lock.withLock { values.append(value) } }
        var all: [Int] { lock.withLock { values } }
    }

    private func eventually(_ message: String = "", timeout: Double = 3, _ condition: () -> Bool) async {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition(), Date() < deadline { try? await Task.sleep(for: .milliseconds(15)) }
        XCTAssertTrue(condition(), message)
    }

    func testNoticeShowsBriefNonProblemToast() async {
        let model = makeModel()
        await model.start()
        model.showNotice("Captura convertida en tarea")
        XCTAssertEqual(model.toast?.text, "Captura convertida en tarea")
        XCTAssertEqual(model.toast?.isProblem, false)
    }

    func testCaptureIsQueuedConfirmedAndSentOnItsOwn() async {
        let model = makeModel()
        await model.start()
        let saved = await model.capture("  Llamar a Marta ")
        XCTAssertTrue(saved)
        XCTAssertEqual(model.toast?.text, "Captura guardada")
        await eventually { model.changes.first?.state == .applied }
        XCTAssertEqual(transport.captures.map(\.text), ["Llamar a Marta"])
        XCTAssertEqual(model.unsentCount, 0)
        XCTAssertEqual(model.appliedCount, 1)
    }

    func testOfflineCaptureStaysPendingAndSaysSo() async {
        transport.captureHandler = { _, _ in throw ChangeFailure.retryLater }
        let model = makeModel()
        await model.start()
        monitor.emit(false)
        await eventually { !model.isOnline }
        let id = UUID().uuidString.lowercased()
        let saved = await model.capture("idea", quickID: id)
        XCTAssertTrue(saved)
        XCTAssertEqual(model.toast?.text, "Guardada sin conexión · se enviará sola")
        await eventually { !model.isSending && transport.captures.count >= 1 }
        XCTAssertEqual(model.pendingCaptures.map(\.title), ["idea"])
        XCTAssertEqual(model.pendingCaptures.first?.opId, id)
        XCTAssertEqual(model.pendingCaptures.first?.quickCapture, true)
        XCTAssertEqual(model.unsentCount, 1)
    }

    func testRecoveringTheNetworkFlushesPendingChanges() async {
        transport.captureHandler = { _, _ in throw ChangeFailure.retryLater }
        let model = makeModel()
        await model.start()
        await model.capture("idea")
        await eventually { transport.captures.count == 1 }
        transport.captureHandler = { _, _ in }
        monitor.emit(true)
        await eventually { model.changes.first?.state == .applied }
        XCTAssertEqual(transport.captures.count, 2)
        XCTAssertEqual(transport.captures[0].opId, transport.captures[1].opId)
    }

    func testFailedSendIsRetriedAutomaticallyWithBackoff() async {
        nonisolated(unsafe) var attempts = 0
        transport.captureHandler = { _, _ in
            attempts += 1
            if attempts == 1 { throw ChangeFailure.retryLater }
        }
        let model = makeModel(retry: .milliseconds(30))
        await model.start()
        await model.capture("idea")
        await eventually { model.changes.first?.state == .applied }
        XCTAssertEqual(attempts, 2)
    }

    func testReturningToForegroundTriggersASend() async {
        transport.captureHandler = { _, _ in throw ChangeFailure.retryLater }
        let model = makeModel()
        await model.start()
        await model.capture("idea")
        await eventually { transport.captures.count == 1 }
        transport.captureHandler = { _, _ in }
        model.appBecameActive()
        await eventually { model.changes.first?.state == .applied }
    }

    func testUnauthorizedNotifiesOnce() async {
        transport.captureHandler = { _, _ in throw ChangeFailure.unauthorized }
        let model = makeModel()
        await model.start()
        await model.capture("idea")
        await eventually { unauthorizedCalls >= 1 }
        XCTAssertEqual(unauthorizedCalls, 1)
    }

    func testToggleUsesTheEffectiveStatusAndShowsItImmediately() async {
        transport.fetchHandler = { _ in NoteSnapshot(text: Fixture.todoNote, hash: Fixture.hashA) }
        transport.sendHandler = { _ in throw ChangeFailure.retryLater }
        let model = makeModel()
        await model.start()
        let task = TaskItem(path: Fixture.path, title: "Pagar", status: .todo)

        let first = await model.toggle(task)
        XCTAssertEqual(first, .done)
        XCTAssertEqual(model.statusOverrides()[Fixture.path], .done)
        XCTAssertEqual(model.pendingTaskPaths, [Fixture.path])

        let second = await model.toggle(task)   // la pantalla aún tiene «todo», pero lo efectivo es «hecha»
        XCTAssertEqual(second, .todo)
        XCTAssertEqual(model.statusOverrides()[Fixture.path], .todo)
        await eventually { !model.isSending }
    }

    func testConflictAndRejectionRevertTheOptimisticStatusAndWarn() async {
        transport.fetchHandler = { _ in NoteSnapshot(text: Fixture.todoNote, hash: Fixture.hashA) }
        transport.sendHandler = { body in .conflict(ChangeReceipt(path: "Tareas/Pagar (conflicto móvil x).md", hash: Fixture.hashC, text: nil)) }
        let model = makeModel()
        await model.start()
        await model.toggle(TaskItem(path: Fixture.path, title: "Pagar", status: .todo))
        await eventually { model.changes.first?.state == .conflict }
        XCTAssertNil(model.statusOverrides()[Fixture.path])
        XCTAssertEqual(model.attentionCount, 1)
        await eventually { model.toast?.isProblem == true }
        XCTAssertEqual(model.toast?.text, "«Pagar» cambió en el Mac; se guardó tu versión como copia de conflicto.")
        XCTAssertEqual(model.changes.first?.stateText, "La nota cambió en el Mac; se guardó tu versión como copia de conflicto.")
    }

    func testRejectedChangeOffersRetryAndDiscard() async {
        transport.fetchHandler = { _ in NoteSnapshot(text: Fixture.todoNote, hash: Fixture.hashA) }
        transport.sendHandler = { _ in throw ChangeFailure.rejected("Esa carpeta es privada") }
        let model = makeModel()
        await model.start()
        await model.toggle(TaskItem(path: Fixture.path, title: "Pagar", status: .todo))
        await eventually { model.changes.first?.state == .failed }
        XCTAssertNil(model.statusOverrides()[Fixture.path])
        let failed = model.changes[0]
        XCTAssertEqual(failed.stateText, "El Mac no lo ha aceptado: Esa carpeta es privada")

        transport.sendHandler = { body in .applied(ChangeReceipt(path: body.path, hash: Fixture.hashB, text: Fixture.doneNote)) }
        await model.retry(failed)
        await eventually { model.changes.first?.state == .applied }
        XCTAssertEqual(transport.operations.count, 2)
        XCTAssertEqual(transport.operations[0], transport.operations[1])
    }

    func testDiscardWithDependentsExplainsWhy() async {
        transport.fetchHandler = { _ in NoteSnapshot(text: Fixture.todoNote, hash: Fixture.hashA) }
        transport.sendHandler = { _ in throw ChangeFailure.rejected("No es una tarea") }
        let model = makeModel()
        await model.start()
        let task = TaskItem(path: Fixture.path, title: "Pagar", status: .todo)
        // Dos cambios seguidos: el segundo espera al primero.
        transport.sendHandler = { _ in try await Task.sleep(for: .milliseconds(200)); throw ChangeFailure.rejected("No es una tarea") }
        await model.toggle(task)
        await model.toggle(task)
        await eventually { model.changes.first?.state == .failed }
        let first = model.changes[0]
        XCTAssertTrue(model.hasDependents(first))
        XCTAssertEqual(model.blockedChainSize(model.changes[1]), 2)
        await model.discard(first)
        XCTAssertEqual(model.toast?.text, "Hay cambios posteriores que dependen de este. Descártalos primero.")
        XCTAssertEqual(model.changes.count, 2)
    }

    /// Punto 5, desde la interfaz: A → B → C con A rechazado; cualquier elemento ofrece descartar los 3 y el estado optimista no engaña.
    func testBlockedChainIsShownAsStuckAndCanBeDiscardedFromAnyItem() async {
        transport.sendHandler = { _ in throw ChangeFailure.rejected("Esa nota es privada") }
        let model = makeModel()
        await model.start()
        let task = TaskItem(path: Fixture.path, title: "Pagar", status: .todo)
        transport.sendHandler = { _ in try await Task.sleep(for: .milliseconds(150)); throw ChangeFailure.rejected("Esa nota es privada") }
        await model.toggle(task); await model.toggle(task); await model.toggle(task)
        await eventually { model.changes.first?.state == .failed }
        XCTAssertEqual(model.changes.map(\.state), [.failed, .pending, .pending])
        XCTAssertEqual(model.changes.map { model.blockedChainSize($0) }, [3, 3, 3])
        XCTAssertNil(model.statusOverrides()[Fixture.path], "detrás de una cadena parada no hay nada en camino")

        await model.discardBlockedChain(model.changes[2])
        XCTAssertTrue(model.changes.isEmpty)
        XCTAssertEqual(model.unsentCount, 0)
    }

    func testSettingATaskWithoutALocalCopyAndOfflineExplainsWhy() async {
        transport.fetchHandler = { _ in throw ChangeFailure.retryLater }
        let model = makeModel(base: nil)
        await model.start()
        let ok = await model.setTask(path: Fixture.path, title: "Pagar", to: .done)
        XCTAssertFalse(ok)
        XCTAssertEqual(model.toast?.text, "Sin conexión y sin copia de esta nota. Ábrela una vez con conexión para poder marcarla.")
        XCTAssertTrue(model.changes.isEmpty)
    }

    /// Punto 10: llamadas simultáneas a `flush` comparten una tanda y cuentan un solo intento.
    func testBackoffCountsRealSendAttemptsNotFlushCalls() async {
        transport.captureHandler = { _, _ in try await Task.sleep(for: .milliseconds(120)); throw ChangeFailure.retryLater }
        let delays = DelayLog()
        let model = makeModel(delays: delays)
        await model.start()
        await model.capture("idea")
        async let a: Void = model.flush()
        async let b: Void = model.flush()
        async let c: Void = model.flush()
        _ = await (a, b, c)
        await eventually { delays.all.count >= 1 }
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(delays.all, [0], "cuatro llamadas, una sola tanda, un solo intento")
        await model.flush()
        XCTAssertEqual(delays.all, [0, 1])
    }

    func testStopCancelsTheSendInFlightAndNothingIsSentAfterwards() async {
        transport.captureHandler = { _, _ in try await Task.sleep(for: .seconds(10)) }
        let model = makeModel()
        await model.start()
        await model.capture("uno")
        await eventually { transport.captures.count == 1 }
        let began = Date()
        model.stop()
        model.stop()   // idempotente
        await eventually("el envío en vuelo se cancela") { !model.isSending }
        XCTAssertLessThan(Date().timeIntervalSince(began), 3)
        XCTAssertTrue(monitor.stopped)
        model.appBecameActive()
        await model.flush()
        XCTAssertEqual(transport.captures.count, 1)
    }

    func testAppliedStatusStaysVisibleOnlyDuringTheSettleWindow() async {
        transport.fetchHandler = { _ in NoteSnapshot(text: Fixture.todoNote, hash: Fixture.hashA) }
        transport.sendHandler = { body in .applied(ChangeReceipt(path: body.path, hash: Fixture.hashB, text: Fixture.doneNote)) }
        let model = makeModel(settle: 60)
        await model.start()
        await model.toggle(TaskItem(path: Fixture.path, title: "Pagar", status: .todo))
        await eventually { model.changes.first?.state == .applied }
        XCTAssertEqual(model.statusOverrides()[Fixture.path], .done)
        XCTAssertNil(model.statusOverrides(now: Date().addingTimeInterval(120))[Fixture.path])
    }

    func testSetTaskToDoingOfflineUsesTheSameQueueAndExplainsItWillBeSent() async {
        transport.fetchHandler = { _ in throw ChangeFailure.retryLater }
        let model = makeModel()
        await model.start()
        let ok = await model.setTask(path: Fixture.path, title: "Pagar", to: .doing)
        XCTAssertTrue(ok)
        XCTAssertEqual(model.statusOverrides()[Fixture.path], .doing)
        XCTAssertEqual(model.pendingTaskPaths, [Fixture.path])
        XCTAssertEqual(model.toast?.text, "En curso sin conexión · se enviará al volver")
        await eventually { !model.isSending }
        XCTAssertEqual(model.changes.first?.status, .doing)
        XCTAssertEqual(model.changes.first?.state, .pending)
    }

    func testPlainLanguageSummaries() {
        XCTAssertEqual(TaskState.allCases.map(\.label), ["Por hacer", "En curso", "Hecha", "Descartada"])
        let base = PendingChange(opId: "x", kind: .task, createdAt: Date(), path: "A.md", title: "Pagar", status: .done, text: nil, baseHash: nil,
                                 predecessor: nil, attempted: false, state: .pending, receipt: nil, failure: nil, updatedAt: Date())
        XCTAssertEqual(base.summary, "Marcar como hecha: «Pagar»")
        XCTAssertEqual(base.stateText, "Pendiente de enviar")
        var other = base; other.status = .todo
        XCTAssertEqual(other.summary, "Marcar por hacer: «Pagar»")
        let capture = PendingChange(opId: "y", kind: .capture, createdAt: Date(), path: nil, title: "Idea", status: nil, text: "Idea", baseHash: nil,
                                    predecessor: nil, attempted: false, state: .pending, receipt: nil, failure: nil, updatedAt: Date())
        XCTAssertEqual(capture.summary, "Captura: «Idea»")
        XCTAssertFalse(String(describing: base).contains("Pagar"), "la descripción no lleva contenido de la nota")
    }

    // MARK: lectura con copia y estado optimista

    func testTasksModelShowsCopyDateAndAppliesOptimisticStatuses() async {
        @MainActor final class Reader: KiokuReader {
            var cachedAt: Date? = Date(timeIntervalSince1970: 100)
            func read<T: Decodable>(_ endpoint: KiokuEndpoint, as type: T.Type) async throws -> T { try await readSnapshot(endpoint, as: type).value }
            func readSnapshot<T: Decodable>(_ endpoint: KiokuEndpoint, as type: T.Type) async throws -> ReadSnapshot<T> {
                let json = #"[{"path":"T/A.md","title":"A","status":"todo"},{"path":"T/B.md","title":"B","status":"doing"}]"#
                return ReadSnapshot(value: try JSONDecoder().decode(T.self, from: Data(json.utf8)), cachedAt: cachedAt)
            }
        }
        let reader = Reader()
        let model = TasksModel(reader: reader, today: { "2026-11-20" })
        await model.load()
        XCTAssertEqual(model.cachedAt, Date(timeIntervalSince1970: 100))
        XCTAssertEqual(model.groups.flatMap(\.tasks).map(\.title), ["B", "A"])

        let done = model.groups(overrides: ["T/A.md": .done])
        XCTAssertEqual(done.flatMap(\.tasks).map(\.title), ["B"], "la tarea marcada como hecha sale de pendientes al instante")
        model.showCompleted = true
        let shown = model.groups(overrides: ["T/A.md": .done])
        XCTAssertEqual(shown.first { $0.kind == .completed }?.tasks.map(\.title), ["A"])

        reader.cachedAt = nil
        await model.load()
        XCTAssertNil(model.cachedAt)
    }

    func testTodayModelKeepsTheCopyDateOfTheLastRead() async {
        @MainActor final class Reader: KiokuReader {
            var cachedAt: Date? = Date(timeIntervalSince1970: 50)
            func read<T: Decodable>(_ endpoint: KiokuEndpoint, as type: T.Type) async throws -> T { try await readSnapshot(endpoint, as: type).value }
            func readSnapshot<T: Decodable>(_ endpoint: KiokuEndpoint, as type: T.Type) async throws -> ReadSnapshot<T> {
                ReadSnapshot(value: try JSONDecoder().decode(T.self, from: Data(#"{"date":"2026-11-20"}"#.utf8)), cachedAt: cachedAt)
            }
        }
        let reader = Reader()
        let model = TodayModel(reader: reader)
        await model.load()
        XCTAssertEqual(model.cachedAt, Date(timeIntervalSince1970: 50))
        XCTAssertNil(model.error)
        reader.cachedAt = nil
        await model.load()
        XCTAssertNil(model.cachedAt)
    }

    // MARK: ronda 2

    /// Ronda 3: tras una recarga que no repinta la fila con datos nuevos, el estado pintado no coincide con la copia y no se encola.
    func testARepaintWithTheOldRowStillDoesNotQueueOnTheNewCopy() async {
        nonisolated(unsafe) var current = Fixture.baseA
        let model = makeModel(noteBase: { _ in current })
        transport.fetchHandler = { _ in NoteSnapshot(text: current.text, hash: current.hash) }
        await model.start()
        let shown = TaskItem(path: Fixture.path, title: "Pagar", status: .todo)   // la lista sigue enseñando «por hacer»
        await model.rowAppeared(shown)
        current = NoteBase(text: "---\ntype: task\nstatus: done\n---\nPagar\n", hash: Fixture.hashB, asOf: Date())   // en el Mac ya está hecha

        let first = await model.toggle(shown)
        XCTAssertNil(first)
        await model.rowAppeared(shown)                                  // «repintado» con la fila antigua (recarga sin conexión)
        let second = await model.toggle(shown)
        XCTAssertNil(second, "la fila pintada dice «por hacer» y la copia «hecha»: no se encola sobre ella")
        XCTAssertTrue(model.changes.isEmpty)

        let fresh = TaskItem(path: Fixture.path, title: "Pagar", status: .done)  // la recarga trae por fin la fila nueva
        await model.rowAppeared(fresh)
        let third = await model.toggle(fresh)
        XCTAssertEqual(third, .todo)
        XCTAssertEqual(model.changes.first?.baseHash, Fixture.hashB)
        await eventually { !model.isSending }
    }

    /// Punto 6: la base es la copia con la que se pintó la fila; si cambió, no se encola sobre otra.
    func testTappingARowWhoseNoteCopyChangedSinceItWasPaintedAsksToRepeat() async {
        nonisolated(unsafe) var current = Fixture.baseA
        let model = makeModel(noteBase: { _ in current })
        transport.fetchHandler = { _ in NoteSnapshot(text: current.text, hash: current.hash) }
        await model.start()
        let task = TaskItem(path: Fixture.path, title: "Pagar", status: .todo)
        await model.rowAppeared(task)                                   // la fila se pintó con la copia A
        current = NoteBase(text: "---\ntype: task\nstatus: todo\n---\notra versión\n", hash: Fixture.hashB, asOf: Date())

        let first = await model.toggle(task)
        XCTAssertNil(first)
        XCTAssertTrue(model.changes.isEmpty, "no se encola sobre otra base")
        XCTAssertEqual(model.toast?.text, "Esta nota ha cambiado desde que viste la tarea. Compruébala y vuelve a marcarla.")
        XCTAssertEqual(model.rowRefresh, 1, "la fila se refresca")

        let early = await model.toggle(task)                             // la fila aún no se ha repintado
        XCTAssertNil(early, "sin repintar no se admite otra pulsación")
        XCTAssertTrue(model.changes.isEmpty)
        await model.rowAppeared(task)                                    // la recarga terminó y la fila se pintó con la copia B

        let second = await model.toggle(task)                            // ya con la copia nueva a la vista
        XCTAssertEqual(second, .done)
        XCTAssertEqual(model.changes.first?.baseHash, Fixture.hashB)
        await eventually { !model.isSending }
    }

    /// Punto 8: una tanda sin ningún envío real no aumenta el retroceso.
    func testABatchThatSentNothingDoesNotIncreaseTheBackoff() async throws {
        let files = store.makeFiles()
        let queue = ChangeQueue(files: files, transport: transport)
        try await queue.enqueueCapture("idea")
        let delays = DelayLog()
        let model = makeModel(delays: delays, queue: queue)
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: files.directory.path)   // no se podrá guardar el cuerpo
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: files.directory.path) }
        await model.start()
        await model.flush()
        await model.flush()
        XCTAssertTrue(transport.captures.isEmpty, "no se envió nada")
        XCTAssertEqual(delays.all, [0, 0, 0], "tres tandas sin envío real: el retroceso no sube")
    }

    func testStopInvalidatesTheSessionSynchronously() async {
        let session = SessionToken()
        let model = makeModel(session: session)
        await model.start()
        model.stop()
        XCTAssertFalse(session.isValid, "nada más volver de stop(), antes de cualquier await")
    }

    // MARK: casilla de tarea: sin copias de conflicto, aviso con Deshacer y copia guardada al cargar listas

    /// Punto 1: si el Mac ya la marcó como hecha, tocar la casilla solo actualiza la fila; no encola ni crea copias de conflicto.
    func testTogglingATaskAlreadyDoneOnTheMacOnlyRefreshesTheRow() async {
        transport.fetchHandler = { _ in NoteSnapshot(text: Fixture.doneNote, hash: Fixture.hashB) }
        let model = makeModel()
        await model.start()
        let task = TaskItem(path: Fixture.path, title: "Pagar", status: .todo)
        await model.rowAppeared(task)

        let result = await model.toggle(task)

        XCTAssertNil(result)
        XCTAssertTrue(model.changes.isEmpty)
        XCTAssertTrue(transport.operations.isEmpty)
        XCTAssertEqual(model.attentionCount, 0)
        XCTAssertEqual(model.toast?.text, "Ya estaba hecha en el Mac")
        XCTAssertEqual(model.rowRefresh, 1, "la lista se recarga para mostrar la fila como hecha")
    }

    /// Punto 1: si el Mac cambió la nota pero no el estado pedido, el cambio se aplica sobre la versión nueva sin conflicto.
    func testTogglingATaskAppliesTheChangeOnTheFreshMacVersion() async {
        let changed = "---\ntype: task\nstatus: todo\ntitle: Pagar\n---\nOtro cuerpo del Mac\n"
        transport.fetchHandler = { _ in NoteSnapshot(text: changed, hash: Fixture.hashC) }
        transport.sendHandler = { body in .applied(ChangeReceipt(path: body.path, hash: Fixture.hashB, text: Fixture.doneNote)) }
        let model = makeModel()
        await model.start()

        let result = await model.toggle(TaskItem(path: Fixture.path, title: "Pagar", status: .todo))
        XCTAssertEqual(result, .done)
        await eventually { model.changes.first?.state == .applied }
        XCTAssertEqual(transport.operations.count, 1)
        XCTAssertEqual(transport.operations[0].baseHash, Fixture.hashC)
        XCTAssertTrue(transport.operations[0].text.contains("Otro cuerpo del Mac"))
        XCTAssertEqual(model.attentionCount, 0)
    }

    /// Puntos 2 y 3: marcar sin red una tarea cuya nota nunca se abrió funciona con la copia guardada al cargar Tareas, y avisa de que se enviará al volver.
    func testOfflineToggleWorksWithTheTaskBaseSavedWithTheListAndExplainsItWillBeSent() async {
        let replica = ReplicaStore(files: store.makeFiles())
        await replica.storeBase(path: Fixture.path, text: Fixture.todoNote, hash: Fixture.hashA)
        transport.fetchHandler = { _ in throw ChangeFailure.retryLater }
        let queue = ChangeQueue(files: store.makeFiles(), transport: transport)
        let model = OutboxModel(queue: queue, replica: replica, monitor: monitor, settleWindow: 60,
                                retryDelay: { _ in .seconds(60) }, session: SessionToken(),
                                noteBase: { path in await replica.noteBase(path: path) },
                                onUnauthorized: {})
        await model.start()

        let result = await model.toggle(TaskItem(path: Fixture.path, title: "Pagar", status: .todo))

        XCTAssertEqual(result, .done)
        XCTAssertEqual(model.toast?.text, "Hecha sin conexión · se enviará al volver")
        XCTAssertEqual(model.toast?.actionTitle, "Deshacer")
        XCTAssertEqual(model.toast?.isProblem, false)
        XCTAssertEqual(model.pendingTaskPaths, [Fixture.path])
        XCTAssertTrue(transport.operations.isEmpty)
        await eventually { !model.isSending }
        XCTAssertEqual(model.changes.first?.state, .pending)
    }

    /// Punto 3: al marcar con red se ve un aviso breve con «Deshacer» y deshacer devuelve la tarea a su estado anterior.
    func testToggleShowsUndoAndUndoingRestoresThePreviousState() async {
        nonisolated(unsafe) var doneOnMac = false
        transport.fetchHandler = { _ in
            doneOnMac ? NoteSnapshot(text: Fixture.doneNote, hash: Fixture.hashB) : NoteSnapshot(text: Fixture.todoNote, hash: Fixture.hashA)
        }
        transport.sendHandler = { body in
            doneOnMac = body.status == "done"
            return .applied(ChangeReceipt(path: body.path, hash: doneOnMac ? Fixture.hashB : Fixture.hashA,
                                          text: doneOnMac ? Fixture.doneNote : Fixture.todoNote))
        }
        let model = makeModel()
        await model.start()

        let result = await model.toggle(TaskItem(path: Fixture.path, title: "Pagar", status: .todo))
        XCTAssertEqual(result, .done)
        XCTAssertEqual(model.toast?.text, "Hecha")
        XCTAssertEqual(model.toast?.actionTitle, "Deshacer")
        await eventually { model.changes.first?.state == .applied }

        model.performToastAction()
        await eventually { model.changes.count >= 2 && model.changes.last?.status == .todo }
        await eventually { model.changes.last?.state == .applied }
        XCTAssertEqual(model.statusOverrides()[Fixture.path], .todo)
        XCTAssertEqual(model.toast?.text, "Por hacer")
    }

    /// Punto 3: si el envío no llega al Mac, el aviso cambia a que se enviará al volver.
    func testOnlineToggleWhoseSendFailsSaysItWillBeSentWhenTheMacIsBack() async {
        transport.fetchHandler = { _ in NoteSnapshot(text: Fixture.todoNote, hash: Fixture.hashA) }
        transport.sendHandler = { _ in throw ChangeFailure.retryLater }
        let model = makeModel()
        await model.start()

        let result = await model.toggle(TaskItem(path: Fixture.path, title: "Pagar", status: .todo))
        XCTAssertEqual(result, .done)
        await eventually { model.toast?.text == "Hecha sin conexión · se enviará al volver" }
        XCTAssertEqual(model.toast?.actionTitle, "Deshacer")
        XCTAssertEqual(model.changes.first?.state, .pending)
    }

    /// Punto 6: sin red el borrado queda en cola, el aviso no promete que ya está hecho y la nota desaparece de las listas.
    func testOfflineTrashQueuesTheDeleteAndHidesTheNoteUntilTheMacConfirms() async {
        transport.fetchHandler = { _ in throw ChangeFailure.retryLater }
        transport.sendHandler = { _ in throw ChangeFailure.retryLater }
        let model = makeModel(base: nil)
        await model.start()

        let ok = await model.trash(path: Fixture.path, title: "Pagar")

        XCTAssertTrue(ok)
        XCTAssertEqual(model.toast?.text, "Se moverá a la papelera cuando vuelva la conexión")
        XCTAssertEqual(model.pendingDeletePaths, [Fixture.path])
        await eventually { !model.isSending }
        XCTAssertEqual(model.changes.first?.state, .pending)
    }

    func testOnlineTrashConfirmsWhenTheMacAppliesTheDelete() async {
        transport.sendHandler = { body in .applied(ChangeReceipt(path: body.path, hash: Fixture.hashA, text: nil)) }
        let model = makeModel()
        await model.start()

        let ok = await model.trash(path: Fixture.path, title: "Pagar")

        XCTAssertTrue(ok)
        await eventually { model.toast?.text == "Movida a la papelera" }
        XCTAssertTrue(model.pendingDeletePaths.isEmpty)
    }

    func testAStaleChangeIsExplainedAndNeedsAttention() async {
        let queue = ChangeQueue(files: store.makeFiles(), transport: transport)
        let model = makeModel(queue: queue)
        await model.start()
        nonisolated(unsafe) var firstSent = false
        transport.sendHandler = { _ in
            firstSent = true
            try await Task.sleep(for: .milliseconds(80))
            return .applied(ChangeReceipt(path: Fixture.path, hash: Fixture.hashB, text: nil))
        }
        transport.fetchHandler = { _ in
            firstSent ? NoteSnapshot(text: Fixture.doneNote, hash: Fixture.hashC) : NoteSnapshot(text: Fixture.todoNote, hash: Fixture.hashA)
        }
        let task = TaskItem(path: Fixture.path, title: "Pagar", status: .todo)
        await model.toggle(task); await model.toggle(task)
        await eventually { model.changes.last?.state == .stale }
        XCTAssertEqual(model.changes.count, 2)
        XCTAssertEqual(model.changes.last?.stateText, "No se envió: la nota cambió en el Mac. Vuelve a marcarla.")
        XCTAssertNotEqual(model.changes.last?.stateText, PendingChange(opId: "x", kind: .task, createdAt: Date(), path: nil, title: "", status: nil, text: nil, baseHash: nil, predecessor: nil, attempted: false, state: .conflict, receipt: nil, failure: nil, updatedAt: Date()).stateText)
        XCTAssertEqual(model.attentionCount, 1)
        XCTAssertEqual(model.unsentCount, 1)
        XCTAssertNil(model.statusOverrides()[Fixture.path])
        XCTAssertEqual(model.blockedChainSize(model.changes[1]), 1)
    }
}
