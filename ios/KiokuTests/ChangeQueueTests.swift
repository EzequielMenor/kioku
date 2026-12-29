import XCTest
@testable import Kioku

/// Transporte falso de la cola: registra lo que se envía y responde con lo que decida cada prueba.
final class FakeChangeTransport: ChangeTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var _captures: [(text: String, opId: String)] = []
    private var _operations: [MobileOperationBody] = []
    private var _fetches: [String] = []
    private var active = 0
    private var _maxActive = 0

    var captureHandler: @Sendable (String, String) async throws -> Void = { _, _ in }
    var creationHandler: @Sendable (String, String, String) async throws -> ChangeReceipt = { _, _, _ in throw ChangeFailure.retryLater }
    var fetchHandler: @Sendable (String) async throws -> NoteSnapshot = { _ in NoteSnapshot(text: Fixture.todoNote, hash: Fixture.hashA) }
    var sendHandler: @Sendable (MobileOperationBody) async throws -> ChangeOutcome = { _ in throw ChangeFailure.retryLater }

    var captures: [(text: String, opId: String)] { lock.withLock { _captures } }
    var operations: [MobileOperationBody] { lock.withLock { _operations } }
    var fetches: [String] { lock.withLock { _fetches } }
    var maxActive: Int { lock.withLock { _maxActive } }

    private func enter() { lock.withLock { active += 1; _maxActive = max(_maxActive, active) } }
    private func leave() { lock.withLock { active -= 1 } }

    func capture(text: String, opId: String) async throws {
        lock.withLock { _captures.append((text, opId)) }
        enter(); defer { leave() }
        try await captureHandler(text, opId)
    }

    func quickCapture(text: String, opId: String) async throws {
        try await capture(text: text, opId: opId)
    }

    func createNote(title: String, body: String, opId: String) async throws -> ChangeReceipt {
        try await creationHandler(title, body, opId)
    }

    func fetchNote(path: String) async throws -> NoteSnapshot {
        lock.withLock { _fetches.append(path) }
        enter(); defer { leave() }
        return try await fetchHandler(path)
    }

    func send(_ body: MobileOperationBody) async throws -> ChangeOutcome {
        lock.withLock { _operations.append(body) }
        enter(); defer { leave() }
        return try await sendHandler(body)
    }
}

enum Fixture {
    static let hashA = String(repeating: "a", count: 40)
    static let hashB = String(repeating: "b", count: 40)
    static let hashC = String(repeating: "c", count: 40)
    static let path = "Tareas/Pagar.md"
    static let todoNote = "---\ntype: task\nstatus: todo\ntitle: Pagar\n---\nCuerpo de la nota\n"
    static let doneNote = "---\ntype: task\nstatus: done\ndone_at: 2026-11-20T10:00:00.000Z\ntitle: Pagar\n---\nCuerpo de la nota\n"
    /// La copia local que tenía el usuario cuando marcó la tarea.
    static let baseA = NoteBase(text: todoNote, hash: hashA, asOf: Date(timeIntervalSince1970: 1_000))

    static func tempStore() -> LocalDataStore {
        LocalDataStore(root: FileManager.default.temporaryDirectory.appendingPathComponent("kioku-tests-\(UUID().uuidString)", isDirectory: true))
    }
}

private final class IDs: @unchecked Sendable {
    private let lock = NSLock()
    private var n = 0
    func next() -> String { lock.withLock { n += 1; return String(format: "00000000-0000-0000-0000-%012d", n) } }
}

final class ChangeQueueTests: XCTestCase {
    private var store: LocalDataStore!
    private var files: SecureFiles!
    private var transport: FakeChangeTransport!

    override func setUp() {
        store = Fixture.tempStore()
        files = store.makeFiles()
        transport = FakeChangeTransport()
    }

    override func tearDown() { try? FileManager.default.removeItem(at: store.root) }

    private func makeQueue(files: SecureFiles? = nil) -> ChangeQueue {
        let ids = IDs()
        return ChangeQueue(files: files ?? self.files, transport: transport, newID: { ids.next() })
    }

    private func okTask(hash: String = Fixture.hashB, text: String? = Fixture.doneNote) -> @Sendable (MobileOperationBody) async throws -> ChangeOutcome {
        { body in .applied(ChangeReceipt(path: body.path, hash: hash, text: text)) }
    }

    // MARK: persistir antes de enviar

    func testCaptureIsPersistedBeforeItIsSent() async throws {
        let queue = makeQueue()
        let change = try await queue.enqueueCapture("  Comprar pan  ")
        let onDisk = try XCTUnwrap(try files.read(ChangeQueue.fileName))
        XCTAssertTrue(String(decoding: onDisk, as: UTF8.self).contains(change.opId))
        XCTAssertEqual(change.text, "Comprar pan")

        nonisolated(unsafe) var seenOnDiskWhileSending = false
        let files = self.files!
        transport.captureHandler = { _, opId in
            seenOnDiskWhileSending = (try? files.read(ChangeQueue.fileName)).map { String(decoding: $0, as: UTF8.self).contains(opId) } ?? false
        }
        let report = await queue.flush()
        XCTAssertTrue(seenOnDiskWhileSending)
        XCTAssertEqual(report.applied, 1)
        XCTAssertEqual(transport.captures.map(\.text), ["Comprar pan"])
    }

    func testEmptyCaptureIsRejected() async {
        let queue = makeQueue()
        do { _ = try await queue.enqueueCapture("   \n "); XCTFail("debía fallar") } catch { XCTAssertEqual(error as? ChangeQueue.QueueError, .invalid) }
    }

    func testQueueSurvivesRestartAndKeepsOrder() async throws {
        let first = makeQueue()
        try await first.enqueueCapture("uno")
        try await first.enqueueCapture("dos")
        let second = makeQueue()
        let snapshot = await second.snapshot()
        XCTAssertEqual(snapshot.changes.map(\.text), ["uno", "dos"])
        _ = await second.flush()
        XCTAssertEqual(transport.captures.map(\.text), ["uno", "dos"])
    }

    func testNewNoteReplaysFrozenCreationAndAppliesTextWrittenAfterwards() async throws {
        let id = UUID().uuidString.lowercased()
        let path = "Notas/Primera.md"
        let header = "---\ntype: note\nid: mac\n---\n"
        let original = NoteWrite(id: id, path: nil, title: "Primera", text: "Primera",
                                 baseHash: nil, pendingID: nil, revision: UUID().uuidString.lowercased())
        let updated = NoteWrite(id: id, path: nil, title: "Primera", text: "Primera\n- [x] Texto **nuevo**",
                                baseHash: nil, pendingID: nil, revision: UUID().uuidString.lowercased())
        transport.creationHandler = { title, body, opID in
            XCTAssertEqual(opID, id)
            XCTAssertEqual(body, original.text)
            XCTAssertEqual(title, original.title)
            throw ChangeFailure.retryLater
        }
        let queue = makeQueue()
        let created = try await queue.enqueueNoteWrite(original)
        XCTAssertFalse(created)
        let lost = await queue.flush()
        XCTAssertTrue(lost.stopped)
        let restarted = makeQueue()
        let waiting = try await restarted.enqueueNoteWrite(updated)
        XCTAssertFalse(waiting)

        transport.creationHandler = { _, body, opID in
            XCTAssertEqual(opID, id)
            XCTAssertEqual(body, original.text)
            return ChangeReceipt(path: path, hash: Fixture.hashA, text: header + body)
        }
        transport.sendHandler = { body in
            XCTAssertEqual(body.path, path)
            XCTAssertEqual(body.baseHash, Fixture.hashA)
            XCTAssertEqual(body.text, header + updated.text)
            return .applied(ChangeReceipt(path: path, hash: Fixture.hashB, text: body.text))
        }
        let first = await restarted.flush()
        XCTAssertEqual(first.applied, 1)
        let saved = try await restarted.enqueueNoteWrite(updated)
        XCTAssertTrue(saved)
        let second = await restarted.flush()
        XCTAssertEqual(second.applied, 1)
        let replay = try await restarted.enqueueNoteWrite(updated)
        XCTAssertTrue(replay)
        XCTAssertEqual(transport.operations.count, 1)
    }

    func testAutosavingExistingNoteCoalescesOnlyUnsentText() async throws {
        let queue = makeQueue()
        let writer = UUID().uuidString.lowercased()
        func revision(_ text: String) -> NoteWrite {
            NoteWrite(id: writer, path: Fixture.path, title: "Idea", text: text,
                      baseHash: Fixture.hashA, pendingID: nil, revision: UUID().uuidString.lowercased())
        }
        _ = try await queue.enqueueNoteWrite(revision("primero"))
        _ = try await queue.enqueueNoteWrite(revision("segundo"))
        let unsent = await queue.snapshot()
        XCTAssertEqual(unsent.changes.map(\.text), ["segundo"])
        _ = await queue.flush()
        _ = try await queue.enqueueNoteWrite(revision("tercero"))
        let frozen = await queue.snapshot()
        XCTAssertEqual(frozen.changes.map(\.text), ["segundo", "tercero"])
        XCTAssertEqual(frozen.changes.last?.predecessor, frozen.changes.first?.opId)
    }

    // MARK: reintentos

    func testRetryResendsSameOpIdAndSameBody() async throws {
        let queue = makeQueue()
        let change = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        transport.sendHandler = { _ in throw ChangeFailure.retryLater }

        let first = await queue.flush()
        XCTAssertTrue(first.stopped)
        let fetchesBefore = transport.fetches.count
        transport.sendHandler = okTask()
        // Aunque la app se reinicie, el cuerpo congelado es el mismo.
        let restarted = makeQueue()
        let second = await restarted.flush()

        XCTAssertEqual(second.applied, 1)
        XCTAssertEqual(transport.operations.count, 2)
        XCTAssertEqual(transport.operations[0], transport.operations[1])
        XCTAssertEqual(transport.operations[0].opId, change.opId)
        XCTAssertEqual(transport.fetches.count, fetchesBefore, "reintentar no vuelve a leer la nota: el cuerpo congelado se reenvía tal cual")
        XCTAssertEqual(try KiokuClientEncoding.encode(transport.operations[0]), try KiokuClientEncoding.encode(transport.operations[1]), "los mismos bytes")
        XCTAssertEqual(transport.operations[0].baseHash, Fixture.hashA)
        XCTAssertEqual(transport.operations[0].kind, "task")
        XCTAssertEqual(transport.operations[0].status, "done")
        XCTAssertTrue(transport.operations[0].text.contains("status: done"))
        XCTAssertTrue(transport.operations[0].text.contains("Cuerpo de la nota"))
    }

    func testCaptureRetryKeepsOpId() async throws {
        let queue = makeQueue()
        try await queue.enqueueCapture("idea")
        transport.captureHandler = { _, _ in throw ChangeFailure.retryLater }
        _ = await queue.flush()
        transport.captureHandler = { _, _ in }
        _ = await queue.flush()
        XCTAssertEqual(transport.captures.count, 2)
        XCTAssertEqual(transport.captures[0].opId, transport.captures[1].opId)
        XCTAssertEqual(transport.captures[0].text, transport.captures[1].text)
    }

    func testNetworkErrorKeepsTheChangePending() async throws {
        let queue = makeQueue()
        try await queue.enqueueCapture("idea")
        transport.captureHandler = { _, _ in throw ChangeFailure.retryLater }
        let report = await queue.flush()
        XCTAssertTrue(report.stopped)
        XCTAssertEqual(report.applied, 0)
        let changes = await queue.snapshot().changes
        XCTAssertEqual(changes.map(\.state), [.pending])
    }

    // MARK: cadenas

    func testNextChangeOfTheSameNoteStartsFromTheReturnedHash() async throws {
        let queue = makeQueue()
        try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        let second = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .todo, base: Fixture.baseA)
        XCTAssertNotNil(second.predecessor)
        transport.sendHandler = okTask(hash: Fixture.hashB, text: Fixture.doneNote)

        let report = await queue.flush()
        XCTAssertEqual(report.applied, 2)
        XCTAssertEqual(transport.fetches, [Fixture.path, Fixture.path], "la casilla lee la nota antes de encolar y antes de enviar")
        let next = transport.operations[1]
        XCTAssertEqual(next.baseHash, Fixture.hashB)
        XCTAssertEqual(next.status, "todo")
        XCTAssertTrue(next.text.contains("status: todo"))
        XCTAssertFalse(next.text.contains("done_at"), "al volver a «por hacer» se quita done_at")
        XCTAssertTrue(next.text.contains("Cuerpo de la nota"))
    }

    func testConflictStopsOnlyThatNotesChain() async throws {
        let queue = makeQueue()
        try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .todo, base: Fixture.baseA)
        try await queue.enqueueTask(path: "Tareas/Otra.md", title: "Otra", status: .done, base: Fixture.baseA)
        transport.sendHandler = { body in
            body.path == Fixture.path
                ? .conflict(ChangeReceipt(path: "Tareas/Pagar (conflicto móvil x).md", hash: Fixture.hashC, text: nil))
                : .applied(ChangeReceipt(path: body.path, hash: Fixture.hashB, text: Fixture.doneNote))
        }
        let report = await queue.flush()
        XCTAssertEqual(report.conflicts, 1)
        XCTAssertEqual(report.applied, 1)
        let changes = await queue.snapshot().changes
        XCTAssertEqual(changes.map(\.state), [.conflict, .pending, .applied])
        // La casilla en conflicto se resolvió sola una vez; al seguir en conflicto, quedó parada. El cambio que esperaba detrás no se envía.
        XCTAssertEqual(transport.operations.map(\.path), [Fixture.path, Fixture.path, "Tareas/Otra.md"])
    }

    func testChangeAfterAConflictIsAFreshChange() async throws {
        let queue = makeQueue()
        try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        transport.sendHandler = { body in .conflict(ChangeReceipt(path: body.path, hash: Fixture.hashC, text: nil)) }
        _ = await queue.flush()
        let again = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        XCTAssertNil(again.predecessor)
    }

    // MARK: rechazos

    func testRejectionMarksFailedAndRetryResendsTheSameBody() async throws {
        let queue = makeQueue()
        let change = try await queue.enqueueCapture("idea")
        transport.captureHandler = { _, _ in throw ChangeFailure.rejected("Nada que capturar") }
        let report = await queue.flush()
        XCTAssertEqual(report.rejected, 1)
        var current = await queue.snapshot().changes[0]
        XCTAssertEqual(current.state, .failed)
        XCTAssertEqual(current.failure, "Nada que capturar")

        // Un fallo definitivo no se reintenta solo.
        _ = await queue.flush()
        XCTAssertEqual(transport.captures.count, 1)

        transport.captureHandler = { _, _ in }
        try await queue.retry(change.opId)
        let again = await queue.flush()
        XCTAssertEqual(again.applied, 1)
        XCTAssertEqual(transport.captures.count, 2)
        XCTAssertEqual(transport.captures[1].opId, change.opId)
        current = await queue.snapshot().changes[0]
        XCTAssertEqual(current.state, .applied)
    }

    func testDiscardIsBlockedWhileOtherChangesDependOnIt() async throws {
        let queue = makeQueue()
        let first = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        let second = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .todo, base: Fixture.baseA)
        transport.sendHandler = { _ in throw ChangeFailure.rejected("No es una tarea válida") }
        _ = await queue.flush()
        var states = await queue.snapshot().changes.map(\.state)
        XCTAssertEqual(states, [.failed, .pending])

        do { try await queue.discard(first.opId); XCTFail("tiene dependientes") } catch {
            XCTAssertEqual(error as? ChangeQueue.QueueError, .hasDependents)
        }
        try await queue.discard(second.opId)   // el que espera detrás sí se puede descartar
        try await queue.discard(first.opId)
        states = await queue.snapshot().changes.map(\.state)
        XCTAssertTrue(states.isEmpty)
        let onDisk = String(decoding: try XCTUnwrap(try files.read(ChangeQueue.fileName)), as: UTF8.self)
        XCTAssertFalse(onDisk.contains(first.opId))
    }

    func testPendingChangeCannotBeDiscardedWhileItIsJustWaitingForTheNetwork() async throws {
        let queue = makeQueue()
        let change = try await queue.enqueueCapture("idea")
        do { try await queue.discard(change.opId); XCTFail() } catch { XCTAssertEqual(error as? ChangeQueue.QueueError, .notDiscardable) }
    }

    func testDiscardChainRemovesTheConflictAndTheChangesBehindIt() async throws {
        let queue = makeQueue()
        let first = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .todo, base: Fixture.baseA)
        transport.sendHandler = { body in .conflict(ChangeReceipt(path: body.path, hash: Fixture.hashC, text: nil)) }
        _ = await queue.flush()
        let snapshot = await queue.snapshot().changes
        let blocking = try XCTUnwrap(snapshot.first).opId
        let removed = try await queue.discardBlockedChain(containing: blocking)
        XCTAssertEqual(removed, 2)
        let remaining = await queue.snapshot().changes
        XCTAssertTrue(remaining.isEmpty)
    }

    /// Punto 5: A → B → C con A rechazado. Cualquiera de los tres ofrece salir, y un cambio nuevo no se encadena detrás.
    func testBlockedChainCanBeDiscardedFromAnyItemAndNewChangesDoNotJoinIt() async throws {
        let queue = makeQueue()
        let a = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        let b = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .todo, base: Fixture.baseA)
        let c = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        XCTAssertEqual([b.predecessor, c.predecessor], [a.opId, b.opId])
        transport.sendHandler = { _ in throw ChangeFailure.rejected("Esa nota es privada") }
        _ = await queue.flush()
        var all = await queue.snapshot().changes
        XCTAssertEqual(all.map(\.state), [.failed, .pending, .pending])
        for item in [a, b, c] {
            XCTAssertEqual(ChangeChain.blocked(containing: item.opId, in: all)?.map(\.opId), [a.opId, b.opId, c.opId], "desde cualquier elemento se sale de la cadena")
        }

        let fresh = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        XCTAssertNil(fresh.predecessor, "detrás de una cadena parada no se encadena: esperaría para siempre")

        let removed = try await queue.discardBlockedChain(containing: c.opId)   // desde el último
        XCTAssertEqual(removed, 3)
        all = await queue.snapshot().changes
        XCTAssertEqual(all.map(\.opId), [fresh.opId], "solo queda el cambio nuevo")
        do { _ = try await queue.discardBlockedChain(containing: fresh.opId); XCTFail("no está parada") } catch {
            XCTAssertEqual(error as? ChangeQueue.QueueError, .notDiscardable)
        }
        let onDisk = String(decoding: try XCTUnwrap(try files.read(ChangeQueue.fileName)), as: UTF8.self)
        XCTAssertFalse(onDisk.contains(a.opId) || onDisk.contains(b.opId) || onDisk.contains(c.opId))
    }

    func testNoteThatIsNoLongerATaskCannotBeQueued() async throws {
        let queue = makeQueue()
        let note = NoteBase(text: "---\ntype: note\n---\nHola\n", hash: Fixture.hashA)
        do { _ = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: note); XCTFail("no es una tarea") } catch {
            XCTAssertEqual(error as? ChangeQueue.QueueError, .unsupported)
        }
        let changes = await queue.snapshot().changes
        XCTAssertTrue(changes.isEmpty)
        XCTAssertTrue(transport.operations.isEmpty)
    }

    // MARK: base del cambio (punto 6)

    func testTaskBodyIsRebasedOnTheFreshMacVersionBeforeSending() async throws {
        let queue = makeQueue()
        let local = NoteBase(text: "---\ntype: task\nstatus: todo\n---\nlo que veía el usuario\n", hash: Fixture.hashA)
        let queued = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: local)
        XCTAssertEqual(queued.text, "---\ntype: task\nstatus: done\n---\nlo que veía el usuario\n")
        XCTAssertEqual(queued.baseHash, Fixture.hashA)
        // El Mac cambió la nota mientras tanto: antes de enviar se relee y el cambio se aplica sobre la versión nueva (sin conflicto).
        let changed = "---\ntype: task\nstatus: todo\n---\ncambiada en el Mac\n"
        transport.fetchHandler = { _ in NoteSnapshot(text: changed, hash: Fixture.hashC) }
        transport.sendHandler = okTask()
        let report = await queue.flush()
        XCTAssertEqual(report.applied, 1)
        XCTAssertEqual(report.conflicts, 0)
        XCTAssertEqual(transport.fetches, [Fixture.path, Fixture.path])
        XCTAssertEqual(transport.operations.first?.baseHash, Fixture.hashC)
        XCTAssertEqual(transport.operations.first?.text, "---\ntype: task\nstatus: done\n---\ncambiada en el Mac\n")
    }

    func testWithoutALocalCopyTheNoteIsReadFromTheMacWhenOnline() async throws {
        let queue = makeQueue()
        transport.fetchHandler = { _ in NoteSnapshot(text: Fixture.todoNote, hash: Fixture.hashB) }
        let queued = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done)
        XCTAssertEqual(queued.baseHash, Fixture.hashB)
        XCTAssertEqual(transport.fetches, [Fixture.path])
    }

    func testWithoutALocalCopyAndOfflineTheChangeIsNotQueuedLikeTheWeb() async throws {
        let queue = makeQueue()
        transport.fetchHandler = { _ in throw ChangeFailure.retryLater }
        do { _ = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done); XCTFail("sin base no se puede") } catch {
            XCTAssertEqual(error as? ChangeQueue.QueueError, .noBase)
        }
        transport.fetchHandler = { _ in throw ChangeFailure.rejected("La nota ya no existe") }
        do { _ = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done); XCTFail() } catch {
            XCTAssertEqual(error as? ChangeQueue.QueueError, .refused("La nota ya no existe"))
        }
        let changes = await queue.snapshot().changes
        XCTAssertTrue(changes.isEmpty)
    }

    func testNextChangeStartsFromWhatTheMacLastReturnedForThatNoteWhenItIsNewerThanTheLocalCopy() async throws {
        let queue = makeQueue()
        let log = transport!
        transport.fetchHandler = { _ in
            log.operations.isEmpty
                ? NoteSnapshot(text: Fixture.todoNote, hash: Fixture.hashA)
                : NoteSnapshot(text: Fixture.doneNote, hash: Fixture.hashB)
        }
        try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        transport.sendHandler = okTask(hash: Fixture.hashB, text: Fixture.doneNote)
        _ = await queue.flush()
        // La réplica local sigue con la copia antigua (hash A): la base buena es la versión nueva del Mac.
        let again = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .todo, base: Fixture.baseA)
        XCTAssertNil(again.predecessor)
        XCTAssertEqual(again.baseHash, Fixture.hashB)
        XCTAssertTrue(again.text?.contains("status: todo") == true)
    }

    func testChainedChangeAdoptsTheDoneTimestampTheMacGenerated() async throws {
        let queue = makeQueue()
        try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        transport.sendHandler = okTask(hash: Fixture.hashB, text: Fixture.doneNote)
        _ = await queue.flush()
        XCTAssertEqual(transport.operations.count, 2)
        XCTAssertEqual(transport.operations[1].baseHash, Fixture.hashB)
        XCTAssertTrue(transport.operations[1].text.contains("done_at: 2026-11-20T10:00:00.000Z"))
        XCTAssertTrue(transport.operations[1].text.contains("Cuerpo de la nota"))
    }

    func testReceiptWithoutTextIsCheckedAgainstTheNoteBeforeContinuing() async throws {
        let queue = makeQueue()
        try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .todo, base: Fixture.baseA)
        // El recibo del primero no trae texto y, al pedir la nota, ya no tiene el hash que devolvió el Mac: alguien la cambió.
        nonisolated(unsafe) var firstSent = false
        transport.sendHandler = { body in
            firstSent = true
            return .applied(ChangeReceipt(path: body.path, hash: Fixture.hashB, text: nil))
        }
        transport.fetchHandler = { _ in
            firstSent ? NoteSnapshot(text: Fixture.doneNote, hash: Fixture.hashC) : NoteSnapshot(text: Fixture.todoNote, hash: Fixture.hashA)
        }
        let report = await queue.flush()
        XCTAssertEqual(report.applied, 1)
        XCTAssertEqual(report.stale, 1)
        XCTAssertEqual(report.conflicts, 0, "no es un conflicto: no existe ninguna copia en el Mac")
        XCTAssertEqual(transport.operations.count, 1, "el segundo no se envía con un hash leído después")
        let changes = await queue.snapshot().changes
        XCTAssertEqual(changes.map(\.state), [.applied, .stale])
        XCTAssertEqual(changes[1].failure, "No se envió: la nota cambió en el Mac. Vuelve a marcarla.")
        XCTAssertTrue(changes[1].isUnsent, "cuenta como «sin enviar»")
        XCTAssertEqual(ChangeChain.blocked(containing: changes[1].opId, in: changes)?.map(\.opId), [changes[1].opId], "bloquea la cadena como un error")
        // Un cambio nuevo ya no se encadena detrás y el parado se puede descartar.
        firstSent = false
        let fresh = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        XCTAssertNil(fresh.predecessor)
        try await queue.discard(changes[1].opId)
        let left = await queue.snapshot().changes.map(\.opId)
        XCTAssertEqual(left.count, 2)
        XCTAssertEqual(store.wipeAll().lostChanges, 1, "el no enviado se contó mientras existía; el nuevo pendiente cuenta ahora")
    }

    func testReceiptWithoutTextContinuesWhenTheNoteStillHasTheReturnedHash() async throws {
        let queue = makeQueue()
        try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .todo, base: Fixture.baseA)
        nonisolated(unsafe) var firstSent = false
        transport.sendHandler = { body in
            firstSent = true
            return .applied(ChangeReceipt(path: body.path, hash: Fixture.hashB, text: nil))
        }
        transport.fetchHandler = { _ in
            firstSent ? NoteSnapshot(text: Fixture.doneNote, hash: Fixture.hashB) : NoteSnapshot(text: Fixture.todoNote, hash: Fixture.hashA)
        }
        let report = await queue.flush()
        XCTAssertEqual(report.applied, 2)
        XCTAssertEqual(transport.operations.count, 2)
        XCTAssertEqual(transport.operations[1].baseHash, Fixture.hashB)
    }

    // MARK: 401

    func testUnauthorizedStopsAndIsReportedWithoutLosingTheChange() async throws {
        let queue = makeQueue()
        try await queue.enqueueCapture("idea")
        transport.captureHandler = { _, _ in throw ChangeFailure.unauthorized }
        let report = await queue.flush()
        XCTAssertTrue(report.unauthorized)
        let changes = await queue.snapshot().changes
        XCTAssertEqual(changes.map(\.state), [.pending])
    }

    // MARK: un único envío

    func testOnlyOneSendHappensAtATime() async throws {
        let queue = makeQueue()
        for n in 1...3 { try await queue.enqueueCapture("idea \(n)") }
        transport.captureHandler = { _, _ in try await Task.sleep(for: .milliseconds(40)) }
        async let a = queue.flush()
        async let b = queue.flush()
        async let c = queue.flush()
        let reports = await [a, b, c]
        XCTAssertEqual(transport.maxActive, 1)
        XCTAssertEqual(transport.captures.count, 3, "cada captura se envía una sola vez")
        XCTAssertEqual(reports.map(\.applied).reduce(0, +) / reports.count, 3, "las llamadas simultáneas comparten el mismo envío")
    }

    func testChangeQueuedWhileSendingIsPickedUpByTheSameRun() async throws {
        let queue = makeQueue()
        try await queue.enqueueCapture("uno")
        transport.captureHandler = { text, _ in if text == "uno" { try await Task.sleep(for: .milliseconds(60)) } }
        async let run = queue.flush()
        try await Task.sleep(for: .milliseconds(20))
        try await queue.enqueueCapture("dos")
        let report = await run
        XCTAssertEqual(report.applied, 2)
        XCTAssertEqual(transport.captures.map(\.text), ["uno", "dos"])
    }

    // MARK: almacenamiento

    func testEnqueueFailsCleanlyWhenTheStoreHasBeenWiped() async throws {
        let queue = makeQueue()
        _ = store.wipeAll()
        do { _ = try await queue.enqueueCapture("idea"); XCTFail("no debía guardarse") } catch {
            XCTAssertEqual(error as? ChangeQueue.QueueError, .storage)
        }
        let changes = await queue.snapshot().changes
        XCTAssertTrue(changes.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.root.path), "una sesión retirada no resucita el directorio")
    }

    func testCorruptQueueFileIsSetAsideAndNotOverwritten() async throws {
        try files.write(Data("{esto no es json".utf8), as: ChangeQueue.fileName)
        let queue = makeQueue()
        let snapshot = await queue.snapshot()
        XCTAssertTrue(snapshot.changes.isEmpty)
        XCTAssertEqual(snapshot.problem?.kind, .recovered)

        let names = try FileManager.default.contentsOfDirectory(atPath: files.directory.path)
        let aside = try XCTUnwrap(names.first { $0.hasPrefix("\(ChangeQueue.fileName).corrupto-") })
        XCTAssertEqual(try Data(contentsOf: files.directory.appendingPathComponent(aside)), Data("{esto no es json".utf8))

        try await queue.enqueueCapture("nueva")   // el servicio sigue funcionando con una cola nueva
        let afterNew = await queue.snapshot().changes
        XCTAssertEqual(afterNew.count, 1)
        XCTAssertEqual(try Data(contentsOf: files.directory.appendingPathComponent(aside)), Data("{esto no es json".utf8))
    }

    func testAppliedChangesAreCompactedAndTheirContentDropped() async throws {
        let queue = makeQueue()
        for n in 1...15 { try await queue.enqueueCapture("idea \(n)") }
        _ = await queue.flush()
        let changes = await queue.snapshot().changes
        XCTAssertEqual(changes.count, ChangeQueue.keptApplied)
        XCTAssertTrue(changes.allSatisfy { $0.state == .applied && $0.text == nil })
    }

    func testUnsentCountComesFromTheQueueOnDiskAndIgnoresConflicts() async throws {
        let queue = makeQueue()
        try await queue.enqueueCapture("uno")
        try await queue.enqueueCapture("dos")
        try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        transport.captureHandler = { text, _ in if text == "uno" { throw ChangeFailure.rejected("no") } }
        transport.sendHandler = { body in .conflict(ChangeReceipt(path: body.path, hash: Fixture.hashC, text: nil)) }
        _ = await queue.flush()
        try await queue.enqueueCapture("tres")
        // uno: rechazado (cuenta), dos: enviado, Pagar: conflicto (no cuenta), tres: pendiente (cuenta).
        // Lo cuenta el borrado leyendo el disco, sin pasar por el actor.
        XCTAssertEqual(store.wipeAll().lostChanges, 2)
    }

    // MARK: persistir antes de enviar (punto 1)

    private func decodeQueueFile() throws -> [PendingChange] {
        guard case .loaded(let file) = files.load(ChangeQueue.QueueFile.self, from: ChangeQueue.fileName) else { throw XCTSkip("sin cola") }
        return file.changes
    }

    func testFrozenBodyIsOnDiskBeforeTheTransportIsCalledAndAFailedWriteBlocksTheSend() async throws {
        let queue = makeQueue()
        let change = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        transport.sendHandler = okTask()

        // La escritura del cuerpo congelado falla: no se envía nada y el cambio sigue sin congelar.
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: files.directory.path)
        let blocked = await queue.flush()
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: files.directory.path)
        XCTAssertTrue(blocked.storageFailed)
        XCTAssertEqual(transport.operations.count, 0, "si el cuerpo no se pudo guardar, no se envía")
        var current = await queue.snapshot().changes[0]
        XCTAssertFalse(current.attempted, "la memoria no se adelanta al disco")

        // En el siguiente intento el cuerpo congelado ya está en disco cuando sale la petición.
        nonisolated(unsafe) var attemptedOnDiskWhileSending: Bool?
        let files = self.files!
        transport.sendHandler = { body in
            if case .loaded(let file) = files.load(ChangeQueue.QueueFile.self, from: ChangeQueue.fileName) {
                attemptedOnDiskWhileSending = file.changes.first { $0.opId == body.opId }?.attempted
            }
            return .applied(ChangeReceipt(path: body.path, hash: Fixture.hashB, text: Fixture.doneNote))
        }
        let report = await queue.flush()
        XCTAssertEqual(report.applied, 1)
        XCTAssertEqual(attemptedOnDiskWhileSending, true)
        current = await queue.snapshot().changes[0]
        XCTAssertEqual(current.opId, change.opId)
    }

    func testRestartAfterASendWithoutReceiptResendsExactlyTheSameBody() async throws {
        let queue = makeQueue()
        try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        try await queue.enqueueCapture("idea")
        transport.sendHandler = { _ in throw ChangeFailure.retryLater }   // la respuesta se perdió: no hay recibo
        transport.captureHandler = { _, _ in throw ChangeFailure.retryLater }
        _ = await queue.flush()
        let sent = transport.operations[0]
        let fetchesBeforeRestart = transport.fetches.count

        // Reinicio: la nota cambió en el Mac y la copia local también, pero el cuerpo congelado no se vuelve a calcular ni a leer.
        transport.fetchHandler = { _ in NoteSnapshot(text: "---\ntype: task\nstatus: todo\n---\notro cuerpo\n", hash: Fixture.hashC) }
        transport.sendHandler = okTask()
        transport.captureHandler = { _, _ in }
        let restarted = makeQueue()
        _ = await restarted.flush()
        XCTAssertEqual(transport.operations.count, 2)
        XCTAssertEqual(try KiokuClientEncoding.encode(transport.operations[1]), try KiokuClientEncoding.encode(sent))
        XCTAssertEqual(transport.fetches.count, fetchesBeforeRestart, "tras reiniciar no se relee la nota: el cuerpo congelado es el mismo")
    }

    // MARK: la época también detiene el transporte (punto 3)

    func testNothingIsSentAfterTheLocalDataIsWipedNotEvenFrozenChanges() async throws {
        let queue = makeQueue()
        try await queue.enqueueCapture("uno")
        try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        transport.captureHandler = { _, _ in throw ChangeFailure.retryLater }
        _ = await queue.flush()                       // «uno» queda congelado en disco y en memoria
        XCTAssertEqual(transport.captures.count, 1)

        _ = store.wipeAll()                           // 401 o desconexión; la cola aún vive en memoria
        transport.captureHandler = { _, _ in }
        let report = await queue.flush()
        XCTAssertEqual(transport.captures.count, 1, "tras el borrado no sale ninguna petición")
        XCTAssertTrue(transport.operations.isEmpty)
        XCTAssertTrue(report.retired)
    }

    func testRetiringTheQueueCancelsWhatIsInFlight() async throws {
        let queue = makeQueue()
        try await queue.enqueueCapture("uno")
        try await queue.enqueueCapture("dos")
        transport.captureHandler = { _, _ in try await Task.sleep(for: .seconds(10)) }
        let started = Date()
        async let run = queue.flush()
        try await Task.sleep(for: .milliseconds(60))
        await queue.retire()
        let report = await run
        XCTAssertLessThan(Date().timeIntervalSince(started), 3, "el envío en vuelo se cancela")
        XCTAssertEqual(transport.captures.count, 1)
        XCTAssertTrue(report.retired)
        await queue.retire()
        let after = await queue.flush()
        XCTAssertEqual(transport.captures.count, 1)
        XCTAssertTrue(after.retired)
    }

    func testFlushReportCountsRealSendAttemptsAndHasARunId() async throws {
        let queue = makeQueue()
        let idle = await queue.flush()
        XCTAssertEqual(idle.attempts, 0)
        try await queue.enqueueCapture("uno")
        try await queue.enqueueCapture("dos")
        let busy = await queue.flush()
        XCTAssertEqual(busy.attempts, 2)
        XCTAssertGreaterThan(busy.runId, idle.runId)
    }

    // MARK: token de sesión (ronda 2, punto 4)

    func testAnInvalidatedSessionStopsTheQueueSynchronouslyBeforeAnyAwait() async throws {
        let token = SessionToken()
        let queue = ChangeQueue(files: files, transport: transport, session: token)
        try await queue.enqueueCapture("uno")
        try await queue.enqueueCapture("dos")
        transport.captureHandler = { text, _ in
            if text == "uno" { try await Task.sleep(for: .milliseconds(80)) }
        }
        async let run = queue.flush()
        try await Task.sleep(for: .milliseconds(30))
        token.invalidate()                      // sin await: no hay que esperar a que el actor atienda nada
        let report = await run
        XCTAssertEqual(transport.captures.map(\.text), ["uno"], "después de invalidar no sale nada más")
        XCTAssertTrue(report.retired)
        let late = await queue.flush()
        XCTAssertEqual(transport.captures.count, 1)
        XCTAssertTrue(late.retired)
        // Tampoco se lee la base de una nota al encolar.
        do { _ = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done); XCTFail() } catch {
            XCTAssertEqual(error as? ChangeQueue.QueueError, .storage)
        }
        XCTAssertTrue(transport.fetches.isEmpty)
    }

    // MARK: casilla de tarea: la versión nueva del Mac manda (conflicto automático)

    /// Si la nota del Mac ya está en el estado pedido, no se encola nada ni se envía una operación.
    func testTaskChangeAlreadyInTheDesiredStateIsNotQueued() async {
        let queue = makeQueue()
        transport.fetchHandler = { _ in NoteSnapshot(text: Fixture.doneNote, hash: Fixture.hashB) }
        do {
            _ = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
            XCTFail("ya estaba hecha en el Mac")
        } catch {
            XCTAssertEqual(error as? ChangeQueue.QueueError, .alreadyInState)
        }
        let changes = await queue.snapshot().changes
        XCTAssertTrue(changes.isEmpty)
        XCTAssertTrue(transport.operations.isEmpty)
    }

    /// Sin red se encola sobre la copia local; al volver la red, si el Mac cambió la nota, el cambio se aplica sobre la versión nueva.
    func testOfflineTaskChangeIsRebasedOnTheFreshMacNoteBeforeSending() async throws {
        let queue = makeQueue()
        transport.fetchHandler = { _ in throw ChangeFailure.retryLater }
        let queued = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        XCTAssertEqual(queued.baseHash, Fixture.hashA)
        XCTAssertEqual(queued.verifiedBase, false)
        XCTAssertNil(queued.predecessor)

        let changed = "---\ntype: task\nstatus: todo\ntitle: Pagar\n---\nCuerpo nuevo en el Mac\n"
        transport.fetchHandler = { _ in NoteSnapshot(text: changed, hash: Fixture.hashC) }
        transport.sendHandler = { body in .applied(ChangeReceipt(path: body.path, hash: Fixture.hashB, text: Fixture.doneNote)) }
        let report = await queue.flush()

        XCTAssertEqual(report.applied, 1)
        XCTAssertEqual(report.conflicts, 0, "una casilla nunca crea una copia de conflicto")
        XCTAssertEqual(transport.operations.count, 1)
        let operation = transport.operations[0]
        XCTAssertEqual(operation.baseHash, Fixture.hashC, "parte de la versión nueva del Mac")
        XCTAssertTrue(operation.text.contains("Cuerpo nuevo en el Mac"))
        XCTAssertTrue(operation.text.contains("status: done"))
    }

    /// Si el Mac ya la marcó como hecha mientras el iPhone estaba sin red, al volver la red se resuelve sola y no se envía nada.
    func testOfflineTaskChangeAlreadyDoneOnTheMacIsResolvedWithoutSending() async throws {
        let queue = makeQueue()
        transport.fetchHandler = { _ in throw ChangeFailure.retryLater }
        _ = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        transport.fetchHandler = { _ in NoteSnapshot(text: Fixture.doneNote, hash: Fixture.hashC) }
        transport.sendHandler = { _ in .conflict(ChangeReceipt(path: "Tareas/Pagar (conflicto móvil x).md", hash: Fixture.hashC, text: nil)) }
        let report = await queue.flush()

        XCTAssertEqual(report.applied, 1)
        XCTAssertEqual(report.conflicts, 0)
        XCTAssertTrue(transport.operations.isEmpty, "no se manda una operación que el Mac ya tenía")
        let changes = await queue.snapshot().changes
        XCTAssertEqual(changes.map(\.state), [.applied])
        XCTAssertEqual(changes.first?.receipt?.hash, Fixture.hashC)
    }

    /// Un 409 inesperado de una casilla se resuelve releyendo la tarea: si ya está hecha, vale; si no, se aplica sobre la nota nueva.
    func testATaskConflictResponseIsResolvedByRereadingTheTask() async throws {
        nonisolated(unsafe) var fetches = 0
        transport.fetchHandler = { _ in
            fetches += 1
            return fetches <= 2
                ? NoteSnapshot(text: Fixture.todoNote, hash: Fixture.hashA)
                : NoteSnapshot(text: Fixture.doneNote, hash: Fixture.hashC)
        }
        let queue = makeQueue()
        _ = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        transport.sendHandler = { _ in .conflict(ChangeReceipt(path: "Tareas/Pagar (conflicto móvil x).md", hash: Fixture.hashC, text: nil)) }
        let report = await queue.flush()

        XCTAssertEqual(report.applied, 1)
        XCTAssertEqual(report.conflicts, 0)
        XCTAssertEqual(transport.operations.count, 1)
        let changes = await queue.snapshot().changes
        XCTAssertEqual(changes.map(\.state), [.applied], "no queda un conflicto por una casilla")
        XCTAssertEqual(changes.first?.receipt?.path, Fixture.path)
        XCTAssertEqual(changes.first?.receipt?.hash, Fixture.hashC)
    }

    func testATaskConflictOnAChangedTaskIsReappliedOnTheFreshVersion() async throws {
        nonisolated(unsafe) var sends = 0
        let changed = "---\ntype: task\nstatus: todo\ntitle: Pagar\n---\nOtra cosa en el Mac\n"
        nonisolated(unsafe) var conflictReturned = false
        transport.fetchHandler = { _ in
            conflictReturned ? NoteSnapshot(text: changed, hash: Fixture.hashC) : NoteSnapshot(text: Fixture.todoNote, hash: Fixture.hashA)
        }
        transport.sendHandler = { body in
            sends += 1
            if sends == 1 {
                conflictReturned = true
                return .conflict(ChangeReceipt(path: "Tareas/Pagar (conflicto móvil x).md", hash: Fixture.hashC, text: nil))
            }
            return .applied(ChangeReceipt(path: body.path, hash: Fixture.hashB, text: Fixture.doneNote))
        }
        let queue = makeQueue()
        _ = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        let report = await queue.flush()

        XCTAssertEqual(report.applied, 1)
        XCTAssertEqual(report.conflicts, 0)
        XCTAssertEqual(transport.operations.count, 2)
        XCTAssertEqual(transport.operations[1].baseHash, Fixture.hashC)
        XCTAssertTrue(transport.operations[1].text.contains("Otra cosa en el Mac"))
        XCTAssertTrue(transport.operations[1].text.contains("status: done"))
        let changes = await queue.snapshot().changes
        XCTAssertEqual(changes.map(\.state), [.applied])
    }

    // MARK: estados en curso y descartada

    func testTaskStatesDoingAndDroppedAreMaterializedInTheQueue() async throws {
        let queue = makeQueue()
        transport.fetchHandler = { _ in throw ChangeFailure.retryLater }
        let doing = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .doing,
                                                base: NoteBase(text: Fixture.doneNote, hash: Fixture.hashB))
        XCTAssertEqual(doing.status, .doing)
        XCTAssertEqual(doing.text, "---\ntype: task\nstatus: doing\ntitle: Pagar\n---\nCuerpo de la nota\n")
        XCTAssertFalse(doing.text?.contains("done_at") ?? true)

        let dropped = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .dropped, base: Fixture.baseA)
        XCTAssertEqual(dropped.status, .dropped)
        XCTAssertEqual(dropped.predecessor, doing.opId)
        XCTAssertTrue(dropped.text?.contains("status: dropped") == true)
        XCTAssertFalse(dropped.text?.contains("done_at") ?? true)

        transport.fetchHandler = { _ in NoteSnapshot(text: Fixture.todoNote, hash: Fixture.hashA) }
        transport.sendHandler = { body in .applied(ChangeReceipt(path: body.path, hash: Fixture.hashB, text: Fixture.todoNote)) }
        let report = await queue.flush()
        XCTAssertEqual(report.applied, 2)
        XCTAssertEqual(transport.operations.map(\.status), ["doing", "dropped"])
        XCTAssertEqual(transport.operations[0].status, "doing")
        XCTAssertTrue(transport.operations[1].text.contains("status: dropped"))
    }

    // MARK: borrado en la cola

    func testDeleteIsQueuedOfflineWithBaseHashAndCanBeRetried() async throws {
        let queue = makeQueue()
        let change = try await queue.enqueueDelete(path: Fixture.path, title: "Pagar", base: Fixture.baseA)
        XCTAssertEqual(change.kind, .delete)
        XCTAssertEqual(change.baseHash, Fixture.hashA)
        transport.sendHandler = { _ in throw ChangeFailure.retryLater }
        let first = await queue.flush()
        XCTAssertTrue(first.stopped)
        transport.sendHandler = { body in
            .applied(ChangeReceipt(path: body.path, hash: body.baseHash, text: nil))
        }
        let restarted = makeQueue()
        let second = await restarted.flush()
        XCTAssertEqual(second.applied, 1)
        XCTAssertEqual(transport.operations.count, 2)
        XCTAssertEqual(transport.operations[0], transport.operations[1])
        XCTAssertEqual(transport.operations[0].kind, "delete")
        XCTAssertEqual(transport.operations[0].baseHash, Fixture.hashA)
        XCTAssertTrue(transport.fetches.isEmpty)
        let stored = await restarted.snapshot().changes
        XCTAssertEqual(stored.first?.kind, .delete)
        XCTAssertEqual(stored.first?.state, .applied)
    }

    func testDeleteAfterPendingTaskUsesReceiptHash() async throws {
        let queue = makeQueue()
        let task = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        let del = try await queue.enqueueDelete(path: Fixture.path, title: "Pagar", base: Fixture.baseA)
        XCTAssertEqual(del.predecessor, task.opId)
        transport.sendHandler = { body in
            .applied(ChangeReceipt(path: body.path, hash: body.kind == "delete" ? body.baseHash : Fixture.hashB, text: body.kind == "delete" ? nil : Fixture.doneNote))
        }
        let report = await queue.flush()
        XCTAssertEqual(report.applied, 2)
        XCTAssertEqual(transport.operations.map(\.kind), ["task", "delete"])
        XCTAssertEqual(transport.operations[1].baseHash, Fixture.hashB)
    }
}
