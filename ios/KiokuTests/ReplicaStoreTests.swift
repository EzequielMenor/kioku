import XCTest
@testable import Kioku

final class ReplicaStoreTests: XCTestCase {
    private var store: LocalDataStore!
    private var files: SecureFiles!

    override func setUp() {
        store = Fixture.tempStore()
        files = store.makeFiles()
    }

    override func tearDown() { try? FileManager.default.removeItem(at: store.root) }

    func testEntriesPersistAcrossInstances() async {
        let first = ReplicaStore(files: files)
        await first.store(key: "today", body: Data("{}".utf8), at: Date(timeIntervalSince1970: 1_000))
        let second = ReplicaStore(files: files)
        let entry = await second.entry(for: "today")
        XCTAssertEqual(entry?.body, Data("{}".utf8))
        XCTAssertEqual(entry?.fetchedAt, Date(timeIntervalSince1970: 1_000))
    }

    func testOnlyTheMostRecentNotesAreKept() async {
        let replica = ReplicaStore(files: files, maxNotes: 2)
        await replica.store(key: "today", body: Data("{}".utf8), at: Date(timeIntervalSince1970: 1))
        for n in 1...3 { await replica.store(key: "note:N\(n).md", body: Data("{}".utf8), at: Date(timeIntervalSince1970: Double(n * 10))) }
        let keys = await replica.keys
        XCTAssertEqual(keys, ["note:N2.md", "note:N3.md", "today"])
    }

    func testLibraryUsesOnlyMatchingNotesInOrderAndStopsAtRevocation() async {
        let replica = ReplicaStore(files: files)
        for (index, path) in ["A.md", "B.md", "C.md"].enumerated() {
            let body = Data(#"{"path":"\#(path)","text":"Una idea"}"#.utf8)
            await replica.store(key: "note:" + (index == 2 ? "D.md" : path), body: body,
                                at: Date(timeIntervalSince1970: Double(index)))
        }
        let recent = await replica.recentNotes()
        XCTAssertEqual(recent.map(\.path), ["B.md", "A.md"])
        store.wipeAll()
        let retired = await replica.recentNotes()
        XCTAssertTrue(retired.isEmpty)
    }

    func testOversizedEntriesAreNotStored() async {
        let replica = ReplicaStore(files: files, maxEntryBytes: 10)
        await replica.store(key: "note:Grande.md", body: Data(repeating: 65, count: 11))
        let keys = await replica.keys
        XCTAssertTrue(keys.isEmpty)
    }

    /// Punto 9: si la versión nueva ya no cabe, la antigua tampoco se conserva (ya no es cierta).
    func testANewVersionThatIsTooBigRemovesTheOldOneFromMemoryAndDisk() async {
        let replica = ReplicaStore(files: files, maxEntryBytes: 10)
        await replica.store(key: "note:Grande.md", body: Data(repeating: 65, count: 5))
        await replica.store(key: "today", body: Data("{}".utf8))
        await replica.store(key: "note:Grande.md", body: Data(repeating: 66, count: 11))
        let keys = await replica.keys
        XCTAssertEqual(keys, ["today"])
        let restarted = ReplicaStore(files: files, maxEntryBytes: 10)
        let old = await restarted.entry(for: "note:Grande.md")
        XCTAssertNil(old, "tampoco reaparece tras reiniciar")
    }

    /// Punto 8: si no se puede reescribir `replica.json`, una nota que dejó de estar disponible no reaparece: se borra la réplica entera.
    func testRemovingANoteThatCannotBePersistedPurgesTheWholeReplica() async throws {
        let replica = ReplicaStore(files: files)
        await replica.store(key: "note:Privada.md", body: Data("{}".utf8))
        await replica.store(key: "today", body: Data("{}".utf8))
        // Se rompe la escritura: en lugar del archivo hay una carpeta que no está vacía (renombrar encima falla; borrarla, no).
        let url = files.directory.appendingPathComponent(ReplicaStore.fileName)
        try FileManager.default.removeItem(at: url)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        try Data("x".utf8).write(to: url.appendingPathComponent("dentro"))

        await replica.remove("note:Privada.md")
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path), "la réplica entera se borra del disco")
        let kept = await replica.entry(for: "today")
        XCTAssertNil(kept, "y de la memoria: no se sirve nada de una copia que no se pudo ordenar")
        let restarted = ReplicaStore(files: files)
        let keys = await restarted.keys
        XCTAssertTrue(keys.isEmpty)
    }

    /// Punto 2 (ronda 2): si fallan la reescritura Y el borrado, la réplica queda marcada como no fiable y la nota no reaparece ni tras reiniciar.
    func testAfterADoubleFailureTheInvalidatedNoteIsNeverServedAgain() async throws {
        let replica = ReplicaStore(files: files)
        await replica.store(key: "note:Privada.md", body: Data("{}".utf8))
        await replica.store(key: "today", body: Data("{}".utf8))
        // Ni se puede reescribir ni borrar: la carpeta de esta vinculación es de solo lectura.
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: files.directory.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: files.directory.path) }

        await replica.remove("note:Privada.md")
        XCTAssertTrue(files.isUntrusted, "la marca persiste fuera de la carpeta de la vinculación")
        let served = await replica.entry(for: "note:Privada.md")
        XCTAssertNil(served)

        // «Reinicio»: replica.json sigue en disco con la nota, pero no se sirve nada mientras no se pueda borrar.
        let restarted = ReplicaStore(files: files)
        let stillThere = await restarted.entry(for: "note:Privada.md")
        let today = await restarted.entry(for: "today")
        XCTAssertNil(stillThere)
        XCTAssertNil(today, "toda la réplica es no fiable hasta borrarla del todo")
        await restarted.store(key: "tasks:todo", body: Data("{}".utf8))
        let written = await restarted.entry(for: "tasks:todo")
        XCTAssertNil(written, "tampoco se escribe encima")

        // Cuando el disco vuelve a dejar borrar, al arrancar se borra del todo y la marca desaparece.
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: files.directory.path)
        let healthy = ReplicaStore(files: files)
        let gone = await healthy.entry(for: "note:Privada.md")
        XCTAssertNil(gone)
        XCTAssertFalse(FileManager.default.fileExists(atPath: files.directory.appendingPathComponent(ReplicaStore.fileName).path))
        XCTAssertFalse(files.isUntrusted)
        await healthy.store(key: "today", body: Data("{}".utf8))
        let fresh = await healthy.entry(for: "today")
        XCTAssertNotNil(fresh, "ya vuelve a ser fiable")
    }

    /// Ronda 3: si ni siquiera se puede escribir la marca en disco, va al llavero y la nota tampoco reaparece tras reiniciar.
    func testWhenTheDiskRefusesEvenTheMarkTheKeychainFallbackKeepsTheNoteHidden() async throws {
        let flags = MemoryUntrustedFlags()
        let guarded = LocalDataStore(root: store.root, untrustedFallback: flags)
        let files = guarded.makeFiles()
        let replica = ReplicaStore(files: files)
        await replica.store(key: "note:Privada.md", body: Data("{}".utf8))
        let fm = FileManager.default
        try fm.setAttributes([.posixPermissions: 0o500], ofItemAtPath: files.directory.path)
        try fm.setAttributes([.posixPermissions: 0o500], ofItemAtPath: guarded.root.path)
        defer {
            try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: guarded.root.path)
            try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: files.directory.path)
        }

        await replica.remove("note:Privada.md")
        XCTAssertFalse(fm.fileExists(atPath: guarded.root.appendingPathComponent(LocalDataStore.untrustedMarkerName(for: files.directory.lastPathComponent)).path))
        XCTAssertTrue(flags.isFlagged(files.directory.lastPathComponent), "la marca quedó en el respaldo")

        try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: guarded.root.path)   // el disco deja escribir, pero no borrar la réplica
        let restarted = ReplicaStore(files: guarded.makeFiles())
        let served = await restarted.entry(for: "note:Privada.md")
        XCTAssertNil(served, "tras reiniciar sigue sin servirse")

        try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: files.directory.path)
        let healthy = ReplicaStore(files: guarded.makeFiles())
        let gone = await healthy.entry(for: "note:Privada.md")
        XCTAssertNil(gone)
        XCTAssertFalse(flags.isFlagged(files.directory.lastPathComponent), "al borrar del todo se limpia también el respaldo")
    }

    /// Si la carga inicial falla, `remove` no puede salir sin hacer nada: la entrada seguiría en disco.
    func testRemovingAfterAFailedLoadDoesNotLeaveTheNoteBehind() async throws {
        let replica = ReplicaStore(files: files)
        await replica.store(key: "note:Privada.md", body: Data("{}".utf8))
        let url = files.directory.appendingPathComponent(ReplicaStore.fileName)
        try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: url.path)   // ilegible ahora
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path) }

        let cold = ReplicaStore(files: files)
        await cold.remove("note:Privada.md")                // la carga falla: el diccionario está vacío
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path), "se borró la réplica: la nota no puede reaparecer")
        let after = await ReplicaStore(files: files).entry(for: "note:Privada.md")
        XCTAssertNil(after)
        XCTAssertFalse(files.isUntrusted)
    }

    func testNoteBaseComesFromTheStoredCopyOnlyWhenItHasAValidHash() async {
        let replica = ReplicaStore(files: files)
        let hash = String(repeating: "d", count: 40)
        await replica.store(key: "note:A.md", body: Data(#"{"path":"A.md","text":"---\ntype: task\n---\nx","hash":"\#(hash)"}"#.utf8), at: Date(timeIntervalSince1970: 7))
        await replica.store(key: "note:B.md", body: Data(#"{"path":"B.md","text":"x"}"#.utf8))
        let a = await replica.noteBase(path: "A.md")
        let b = await replica.noteBase(path: "B.md")
        XCTAssertEqual(a?.hash, hash)
        XCTAssertEqual(a?.asOf, Date(timeIntervalSince1970: 7))
        XCTAssertNil(b, "sin hash no sirve de base")
    }

    func testCorruptReplicaIsSetAsideAndReported() async throws {
        try files.write(Data("¡roto!".utf8), as: ReplicaStore.fileName)
        let replica = ReplicaStore(files: files)
        let entry = await replica.entry(for: "today")
        XCTAssertNil(entry)
        let flagged = await replica.takeRecoveredFlag()
        let again = await replica.takeRecoveredFlag()
        XCTAssertTrue(flagged)
        XCTAssertFalse(again)
        let aside = try FileManager.default.contentsOfDirectory(atPath: files.directory.path).filter { $0.hasPrefix("\(ReplicaStore.fileName).corrupto-") }
        XCTAssertEqual(aside.count, 1)
        await replica.store(key: "today", body: Data("{}".utf8))
        let stored = await replica.entry(for: "today")
        XCTAssertNotNil(stored)
    }

    func testRetiredReplicaWritesNothing() async {
        let replica = ReplicaStore(files: files)
        await replica.store(key: "today", body: Data("{}".utf8))
        _ = store.wipeAll()
        await replica.store(key: "tasks:todo", body: Data("{}".utf8))
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.root.path))
        let served = await replica.entry(for: "today")
        XCTAssertNil(served, "tras el borrado no se sirve lo que aún estaba en memoria")
    }

    func testReplicaKeys() {
        XCTAssertEqual(KiokuEndpoint.today.replicaKey, "today")
        XCTAssertEqual(KiokuEndpoint.tasks(statuses: [.doing, .todo]).replicaKey, "tasks:doing,todo")
        XCTAssertEqual(KiokuEndpoint.note(path: "A/B.md").replicaKey, "note:A/B.md")
        XCTAssertNil(KiokuEndpoint.search(query: "x", limit: 5).replicaKey)
        XCTAssertNil(KiokuEndpoint.resolve(name: "x").replicaKey)
    }

    func testCalendarReplicaKeys() {
        XCTAssertNil(KiokuEndpoint.calendar(from: "2026-12-17", to: "2026-12-17").replicaKey, "las demás lecturas conservan sus claves")
        XCTAssertEqual(ReplicaStore.replicaKey(for: .calendar(from: "2026-12-17", to: "2026-12-17")), "calendar:2026-12-17")
        XCTAssertEqual(ReplicaStore.replicaKey(for: .calendar(from: "2026-12-17", to: "2026-12-19")), "calendar:2026-12-17:2026-12-19")
    }

    /// Punto 2: la copia de las notas de tareas se guarda aparte y sirve de base sin llenar «En este iPhone».
    func testTaskBaseCacheServesAsNoteBaseWithoutShowingAsARecentNote() async {
        let replica = ReplicaStore(files: files)
        let hash = String(repeating: "e", count: 40)
        await replica.storeBase(path: "Tareas/Pagar.md", text: "---\ntype: task\nstatus: todo\n---\n", hash: hash, at: Date(timeIntervalSince1970: 10))
        let base = await replica.noteBase(path: "Tareas/Pagar.md")
        XCTAssertEqual(base?.hash, hash)
        XCTAssertEqual(base?.text, "---\ntype: task\nstatus: todo\n---\n")
        let recent = await replica.recentNotes()
        XCTAssertTrue(recent.isEmpty, "no aparece como nota abierta en «En este iPhone»")
        let keys = await replica.keys
        XCTAssertEqual(keys, ["base:Tareas/Pagar.md"])
    }

    @MainActor
    func testSyncedReaderCachesTaskNotesForOfflineUse() async throws {
        let connectionInfo = StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "x", deviceName: "Mi iPhone", credential: String(repeating: "c0", count: 32))
        let http = ReplicaHTTPTransport()
        let model = ConnectionModel(store: InMemoryCredentialStore(connectionInfo), client: KiokuClient(transport: http))
        model.start()
        let replica = ReplicaStore(files: files)
        let reader = SyncedReader(connection: model, replica: replica)
        let hash = String(repeating: "f", count: 40)
        http.handler = { request in
            let path = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "path" }?.value ?? ""
            return (200, [:], Data(#"{"path":"\#(path)","text":"---\ntype: task\nstatus: todo\n---\n","hash":"\#(hash)"}"#.utf8))
        }

        await reader.cacheTaskNotes(paths: ["Tareas/Pagar.md", "Tareas/Otra.md", "../mala.md"])

        let first = await replica.noteBase(path: "Tareas/Pagar.md")
        XCTAssertEqual(first?.hash, hash)
        let second = await replica.noteBase(path: "Tareas/Otra.md")
        XCTAssertEqual(second?.hash, hash)
        XCTAssertEqual(Set(http.requestedPaths), ["Tareas/Pagar.md", "Tareas/Otra.md"], "solo pide notas con rutas válidas")
        let recent = await replica.recentNotes()
        XCTAssertTrue(recent.isEmpty)
    }

    // MARK: banner

    func testBannerSaysTheTimeOfTheCopy() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/Madrid")!
        func date(_ d: Int, _ h: Int, _ m: Int) -> Date { calendar.date(from: DateComponents(year: 2026, month: 11, day: d, hour: h, minute: m))! }
        let now = date(20, 22, 0)
        XCTAssertEqual(ReplicaTime.banner(for: date(20, 21, 30), now: now, calendar: calendar), "Sin conexión · copia de las 21:30")
        XCTAssertEqual(ReplicaTime.banner(for: date(20, 1, 5), now: now, calendar: calendar), "Sin conexión · copia de la 01:05")
        XCTAssertEqual(ReplicaTime.banner(for: date(18, 21, 30), now: now, calendar: calendar), "Sin conexión · copia del 18 nov, 21:30")
    }
}

final class MemoryUntrustedFlags: UntrustedFlagging, @unchecked Sendable {
    private let lock = NSLock()
    private var flags: Set<String> = []
    func isFlagged(_ id: String) -> Bool { lock.withLock { flags.contains(id) } }
    func flag(_ id: String) -> Bool { lock.withLock { _ = flags.insert(id) }; return true }
    func unflag(_ id: String) -> Bool { lock.withLock { _ = flags.remove(id) }; return true }
    func clearAll() { lock.withLock { flags.removeAll() } }
}

private final class ReplicaHTTPTransport: HTTPTransport, @unchecked Sendable {
    var handler: (URLRequest) throws -> (Int, [String: String], Data) = { _ in (500, [:], Data()) }
    private let lock = NSLock()
    private var paths: [String] = []
    var requestedPaths: [String] { lock.withLock { paths } }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "path" }?.value ?? ""
        if request.url?.path == "/api/note" { lock.withLock { paths.append(path) } }
        let (status, headers, body) = try handler(request)
        return (body, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!)
    }
}
