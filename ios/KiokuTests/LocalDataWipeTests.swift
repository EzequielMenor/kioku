import XCTest
@testable import Kioku

private final class RecordingWiper: LocalDataWiping, @unchecked Sendable {
    var wipes = 0
    /// Cambios sin enviar que encuentra cada borrado, por `opId`.
    var unsentIDs: Set<String> = []
    var unsent: Int {
        get { unsentIDs.count }
        set { unsentIDs = Set((0..<newValue).map { "op-\($0)" }) }
    }
    var failing = false
    var pruned: [String?] = []
    var log: [String] = []
    func wipeAll() -> LocalWipe { wipes += 1; log.append("wipe"); return LocalWipe(lostChanges: unsentIDs.count, lostIDs: unsentIDs, failed: failing) }
    func prune(keeping storageID: String?) { pruned.append(storageID); log.append("prune") }
}

private final class FlakyStore: CredentialStore {
    let inner = InMemoryCredentialStore(ConnectionFixture.connection)
    var failDelete = true
    var failSave = false
    var log: [String] = []
    func load() throws -> StoredConnection? { try inner.load() }
    func save(_ c: StoredConnection) throws {
        if failSave { throw KiokuError.storage }
        try inner.save(c)
    }
    func delete() throws {
        log.append("delete")
        if failDelete { throw KiokuError.storage }
        try inner.delete()
    }
}

@MainActor
final class LocalDataWipeTests: XCTestCase {
    private var connection: StoredConnection { ConnectionFixture.connection }

    private func makeModel(wiper: LocalDataWiping?, http: ScriptedHTTPTransport = ScriptedHTTPTransport(),
                           store: CredentialStore? = nil) -> ConnectionModel {
        ConnectionModel(store: store ?? InMemoryCredentialStore(connection), client: KiokuClient(transport: http), localData: wiper)
    }

    func testDisconnectStopsTheQueueThenWipesLocalDataAndCountsLostChanges() {
        let wiper = RecordingWiper(); wiper.unsent = 3
        let model = makeModel(wiper: wiper)
        model.start()
        model.setSessionStop { wiper.log.append("stop") }
        model.disconnect()
        XCTAssertEqual(wiper.log, ["prune", "stop", "wipe"], "primero se paran los envíos, después se borra")
        XCTAssertEqual(model.discardedChanges, 3)
        XCTAssertEqual(model.notice, .disconnected)
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertFalse(model.isRetiring)
    }

    func testRevokedAccessWipesLocalData() async {
        let wiper = RecordingWiper()
        let http = ScriptedHTTPTransport()
        http.handler = { _ in (401, [:], Data()) }
        let model = makeModel(wiper: wiper, http: http)
        model.start()
        _ = try? await model.read(.today, as: TodayData.self)
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertEqual(model.notice, .accessRevoked)
        XCTAssertEqual(wiper.wipes, 1)
    }

    /// Punto 2: con el llavero fallando, los datos locales se borran igualmente y la desconexión no se da por hecha.
    func testFailedCredentialDeletionStillWipesLocalDataAndOnlyCompletesOnRetry() {
        let wiper = RecordingWiper(); wiper.unsent = 3
        let store = FlakyStore()
        let model = makeModel(wiper: wiper, store: store)
        model.start()
        model.disconnect()
        XCTAssertEqual(wiper.wipes, 1, "el borrado local no depende del llavero")
        XCTAssertTrue(model.disconnectFailed)
        XCTAssertTrue(model.isRetiring)
        XCTAssertEqual(model.phase, .retiring, "la vista conectada se desmonta: solo queda «Reintentar»")
        XCTAssertNil(model.notice, "no se anuncia la desconexión")

        store.failDelete = false
        wiper.unsent = 0   // al reintentar ya no queda nada en disco
        model.retryDisconnect()
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertEqual(model.notice, .disconnected)
        XCTAssertFalse(model.disconnectFailed)
        XCTAssertFalse(model.isRetiring)
        XCTAssertEqual(model.discardedChanges, 3, "lo perdido en el primer intento no se olvida")
    }

    // MARK: ronda 3

    /// Si el borrado local falla, la credencial (y con ella la marca de retirada) no se borra aunque el llavero lo permita:
    /// al reiniciar, la retirada se retoma en lugar de abrir la bienvenida con datos en disco.
    func testAFailedLocalWipeKeepsTheRetirementMarkEvenIfTheKeychainCouldDeleteIt() throws {
        let wiper = RecordingWiper(); wiper.failing = true
        let store = InMemoryCredentialStore(connection)
        let model = makeModel(wiper: wiper, store: store)
        model.start()
        model.disconnect()
        XCTAssertEqual(model.phase, .retiring)
        XCTAssertEqual(try store.load()?.retiring, true, "la marca sigue en el llavero mientras no se confirme el borrado")

        let restarted = makeModel(wiper: wiper, store: store)
        restarted.start()
        XCTAssertEqual(restarted.phase, .retiring, "tras reiniciar no se ve la bienvenida: se retoma la retirada")
        XCTAssertNotNil(try store.load())

        wiper.failing = false
        restarted.retryDisconnect()
        XCTAssertEqual(restarted.phase, .welcome)
        XCTAssertNil(try store.load())
    }

    /// Arranque sin conexión guardada y con datos que no se pueden borrar: no se muestra la bienvenida como si no quedara nada.
    func testStartWithoutConnectionAndAFailedWipeAsksToRetry() {
        let wiper = RecordingWiper(); wiper.failing = true
        let model = makeModel(wiper: wiper, store: InMemoryCredentialStore())
        model.start()
        XCTAssertEqual(model.phase, .retiring)
        XCTAssertTrue(model.disconnectFailed)
        wiper.failing = false
        model.retryDisconnect()
        XCTAssertEqual(model.phase, .welcome)
    }

    /// El borrado del arranque también entra en el recuento: lo que desaparece en ese primer intento no se olvida.
    func testTheStartupWipeCountsTowardsTheLostChanges() {
        let wiper = RecordingWiper(); wiper.unsentIDs = ["a"]; wiper.failing = true
        let model = makeModel(wiper: wiper, store: InMemoryCredentialStore())
        model.start()
        wiper.unsentIDs = ["b"]; wiper.failing = false
        model.retryDisconnect()
        XCTAssertEqual(model.discardedChanges, 2)
    }

    /// Un borrado parcial: el primer intento cuenta A y B y no puede con C; el segundo solo encuentra C. Se anuncian los tres.
    func testPartialWipesCountEachUnsentChangeOnce() {
        let wiper = RecordingWiper(); wiper.unsentIDs = ["a", "b"]; wiper.failing = true
        let model = makeModel(wiper: wiper)
        model.start()
        model.disconnect()
        wiper.unsentIDs = ["c"]
        model.retryDisconnect()      // sigue fallando
        wiper.unsentIDs = ["c"]; wiper.failing = false
        model.retryDisconnect()
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertEqual(model.discardedChanges, 3)
    }

    /// Las lecturas y la comprobación de sesión pasan por el mismo corte: tras invalidarlo no se crea ninguna petición.
    func testReadsAndSessionChecksUseTheSessionToken() async {
        let http = ScriptedHTTPTransport()
        http.handler = { _ in (200, [:], Data(#"{"role":"mobile"}"#.utf8)) }
        let model = makeModel(wiper: RecordingWiper(), http: http)
        model.start()
        model.sessionToken.invalidate()
        do {
            _ = try await model.readData(.today)
            XCTFail("No debería leer con la sesión cortada")
        } catch {
            XCTAssertTrue(error is CancellationError)
        }
        await model.checkConnection()
        XCTAssertEqual(http.requests.count, 0, "ninguna petición llega a crearse")
    }

    func testRevokedAccessWithAFailingKeychainStillWipesAndAsksToRetry() async {
        let wiper = RecordingWiper()
        let http = ScriptedHTTPTransport()
        http.handler = { _ in (401, [:], Data()) }
        let model = makeModel(wiper: wiper, http: http, store: FlakyStore())
        model.start()
        _ = try? await model.read(.today, as: TodayData.self)
        XCTAssertEqual(wiper.wipes, 1)
        XCTAssertTrue(model.disconnectFailed)
        XCTAssertEqual(model.phase, .retiring)
        XCTAssertNil(model.notice)
    }

    func testIncompleteWipeIsNotAnnouncedAsDone() {
        let wiper = RecordingWiper(); wiper.failing = true
        let store = FlakyStore(); store.failDelete = false
        let model = makeModel(wiper: wiper, store: store)
        model.start()
        model.disconnect()
        XCTAssertTrue(model.disconnectFailed, "algo no se pudo borrar: se pide reintentar")
        XCTAssertEqual(model.phase, .retiring)
        XCTAssertNil(model.notice)
        wiper.failing = false
        model.retryDisconnect()
        XCTAssertEqual(wiper.wipes, 2)
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertEqual(model.notice, .disconnected)
    }

    func testNothingIsReadOrServedWhileTheAccessIsBeingRetired() async throws {
        let http = ScriptedHTTPTransport()
        let local = Fixture.tempStore()
        defer { try? FileManager.default.removeItem(at: local.root) }
        let model = makeModel(wiper: local, http: http, store: FlakyStore())
        model.start()
        let replica = ReplicaStore(files: local.makeFiles())
        let reader = SyncedReader(connection: model, replica: replica)
        http.handler = { _ in (200, [:], Data(#"{"date":"2026-11-20","overdue":4}"#.utf8)) }
        _ = try await reader.readSnapshot(.today, as: TodayData.self)

        model.disconnect()           // el llavero falla: el acceso queda retirándose
        XCTAssertTrue(model.isRetiring)
        http.handler = { _ in throw URLError(.notConnectedToInternet) }
        do { _ = try await reader.readSnapshot(.today, as: TodayData.self); XCTFail("no debe servir la copia") } catch {
            XCTAssertTrue(error is CancellationError)
        }
        let leftover = await replica.entry(for: "today")
        XCTAssertNil(leftover, "la réplica ya está borrada")
    }

    // MARK: la retirada sobrevive al reinicio (punto 1 de la ronda 2)

    private func tempMarker() -> FileRetirementMarker {
        FileRetirementMarker(url: FileManager.default.temporaryDirectory.appendingPathComponent("kioku-marker-\(UUID().uuidString)"))
    }

    /// La app se cierra a mitad de una retirada que falló: al arrancar se termina antes de mostrar nada y sin usar la credencial.
    func testRestartInTheMiddleOfAFailedRetirementFinishesItBeforeShowingAnything() {
        let http = ScriptedHTTPTransport()
        let wiper = RecordingWiper()
        let store = FlakyStore()
        let first = makeModel(wiper: wiper, http: http, store: store)
        first.start()
        first.disconnect()                                  // el llavero falla: queda a medias
        XCTAssertEqual(first.phase, .retiring)
        XCTAssertEqual(try store.load()?.retiring, true, "la intención se guardó ANTES de borrar nada")

        // Reinicio con el llavero todavía fallando: solo la pantalla de reintento; ni réplica ni credencial.
        let wiper2 = RecordingWiper()
        let second = makeModel(wiper: wiper2, http: http, store: store)
        second.start()
        XCTAssertEqual(second.phase, .retiring)
        XCTAssertTrue(second.disconnectFailed)
        XCTAssertTrue(wiper2.pruned.isEmpty, "no se prepara ninguna réplica de la vinculación")
        XCTAssertEqual(wiper2.wipes, 1, "se intenta terminar el borrado")
        XCTAssertTrue(http.requests.isEmpty, "la credencial no se usa para nada")
        XCTAssertEqual(RootScreen(second.phase), .retiring)

        // Reinicio con el llavero ya sano: la retirada termina sola al arrancar.
        store.failDelete = false
        let wiper3 = RecordingWiper()
        let third = makeModel(wiper: wiper3, http: http, store: store)
        third.start()
        XCTAssertEqual(third.phase, .welcome)
        XCTAssertNil(try store.load())
        XCTAssertTrue(wiper3.pruned.isEmpty)
        XCTAssertTrue(http.requests.isEmpty)
    }

    /// Si ni siquiera se puede guardar la marca en el llavero, queda en un archivo fuera de las vinculaciones.
    func testWhenTheKeychainCannotHoldTheMarkAFileOutsideTheBindingDoes() {
        let marker = tempMarker()
        defer { try? FileManager.default.removeItem(at: marker.url) }
        let store = FlakyStore(); store.failSave = true
        let first = ConnectionModel(store: store, client: KiokuClient(transport: ScriptedHTTPTransport()), localData: RecordingWiper(), retirementMarker: marker)
        first.start()
        first.disconnect()
        XCTAssertEqual(first.phase, .retiring)
        XCTAssertTrue(marker.isMarked())
        XCTAssertEqual(try store.load()?.retiring, false, "el llavero no pudo guardarla")

        store.failDelete = false; store.failSave = false
        let wiper = RecordingWiper()
        let http = ScriptedHTTPTransport()
        let second = ConnectionModel(store: store, client: KiokuClient(transport: http), localData: wiper, retirementMarker: marker)
        second.start()
        XCTAssertEqual(second.phase, .welcome, "con la marca presente, aunque el llavero conserve la credencial, se termina la retirada")
        XCTAssertNil(try store.load())
        XCTAssertFalse(marker.isMarked(), "y la marca se limpia al terminar")
        XCTAssertTrue(wiper.pruned.isEmpty)
        XCTAssertTrue(http.requests.isEmpty)
    }

    func testNothingIsShownWhileTheAccessIsBeingRetired() async {
        let http = ScriptedHTTPTransport()
        let model = makeModel(wiper: RecordingWiper(), http: http, store: FlakyStore())
        model.start()
        XCTAssertEqual(RootScreen(model.phase), .connected)
        model.disconnect()
        XCTAssertEqual(RootScreen(model.phase), .retiring, "la vista conectada (y todo lo cargado) se desmonta")
        do { _ = try await model.read(.today, as: TodayData.self); XCTFail("no se lee con la credencial") } catch {
            XCTAssertTrue(error is CancellationError)
        }
        await model.checkConnection()
        XCTAssertTrue(http.requests.isEmpty)
        XCTAssertFalse(model.sessionToken.isValid)
    }

    /// Punto 4: el token de sesión se invalida de forma síncrona, antes de borrar nada.
    func testForgetInvalidatesTheSessionBeforeWipingAnything() {
        final class Probe: LocalDataWiping, @unchecked Sendable {
            var tokenWasValidAtWipe: Bool?
            var token: SessionToken?
            func wipeAll() -> LocalWipe { tokenWasValidAtWipe = token?.isValid; return LocalWipe(lostChanges: 0, failed: false) }
            func prune(keeping storageID: String?) {}
        }
        let probe = Probe()
        let model = makeModel(wiper: probe)
        probe.token = model.sessionToken
        model.start()
        model.disconnect()
        XCTAssertEqual(probe.tokenWasValidAtWipe, false)
    }

    /// Punto 5: si el borrado falla y la cola sobrevive, el reintento cuenta lo mismo una vez, no dos.
    func testRetryDoesNotCountTheSameUnsentChangesTwice() {
        let wiper = RecordingWiper(); wiper.unsent = 2; wiper.failing = true
        let model = makeModel(wiper: wiper)
        model.start()
        model.disconnect()
        wiper.failing = false      // la cola sobrevivió al primer intento: el segundo vuelve a contar los mismos 2
        model.retryDisconnect()
        XCTAssertEqual(wiper.wipes, 2)
        XCTAssertEqual(model.discardedChanges, 2)
    }

    func testStartPrunesEverythingThatIsNotTheCurrentBinding() {
        let wiper = RecordingWiper()
        makeModel(wiper: wiper).start()
        XCTAssertEqual(wiper.pruned, [LocalDataStore.legacyID], "una conexión antigua sin identificador usa «legacy»")
        let id = LocalDataStore.newStorageID()
        let current = StoredConnection(origin: connection.origin, deviceID: connection.deviceID, deviceName: connection.deviceName,
                                       credential: connection.credential, storageID: id)
        let other = RecordingWiper()
        makeModel(wiper: other, store: InMemoryCredentialStore(current)).start()
        XCTAssertEqual(other.pruned, [id])
        XCTAssertEqual(other.wipes, 0)
    }

    func testPruneAtStartDeletesOtherBindingsFilesOnDisk() throws {
        let local = Fixture.tempStore()
        defer { try? FileManager.default.removeItem(at: local.root) }
        let id = LocalDataStore.newStorageID()
        let current = local.makeFiles(storageID: id)
        let stale = local.makeFiles(storageID: LocalDataStore.newStorageID())
        try current.write(Data("mio".utf8), as: "queue.json")
        try stale.write(Data("de otra vinculación".utf8), as: "queue.json")
        let stored = StoredConnection(origin: connection.origin, deviceID: connection.deviceID, deviceName: connection.deviceName,
                                      credential: connection.credential, storageID: id)
        makeModel(wiper: local, store: InMemoryCredentialStore(stored)).start()
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: local.root.path), [id])
        XCTAssertEqual(try current.read("queue.json"), Data("mio".utf8))
    }

    func testANewEnrollmentGetsItsOwnStorageIDAndNeverSeesOldFiles() async throws {
        let http = ScriptedHTTPTransport()
        let credential = ConnectionFixture.credential
        http.handler = { _ in (201, ["Set-Cookie": "kioku_key=\(credential); HttpOnly"], Data(#"{"id":"0123456789abcdef0123456789abcdef","name":"Mi iPhone"}"#.utf8)) }
        let local = Fixture.tempStore()
        defer { try? FileManager.default.removeItem(at: local.root) }
        let old = local.makeFiles(storageID: LocalDataStore.newStorageID())
        try old.write(Data("de la vinculación anterior".utf8), as: "queue.json")

        let store = InMemoryCredentialStore()
        let model = makeModel(wiper: local, http: http, store: store)
        model.start()
        model.accept(linkText: "https://mac.tail1234.ts.net/#/vincular/" + String(repeating: "ab", count: 32))
        await model.connect()
        let saved = try XCTUnwrap(try store.load())
        XCTAssertTrue(LocalDataStore.isValidStorageID(saved.storageID))
        let fresh = local.makeFiles(storageID: saved.storageID)
        XCTAssertNil(try fresh.read("queue.json"))
        XCTAssertNotEqual(fresh.directory, old.directory)
    }

    func testStoredConnectionWithAnInvalidStorageIDIsCorrupt() throws {
        let valid = try JSONEncoder().encode(connection)
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: valid) as? [String: Any])
        XCTAssertNoThrow(try JSONDecoder().decode(StoredConnection.self, from: valid))
        object["storageID"] = "../../etc"
        XCTAssertThrowsError(try JSONDecoder().decode(StoredConnection.self, from: try JSONSerialization.data(withJSONObject: object)))
        object.removeValue(forKey: "storageID")
        XCTAssertEqual(try JSONDecoder().decode(StoredConnection.self, from: try JSONSerialization.data(withJSONObject: object)).storageID, "")
    }

    func testStartWithoutConnectionClearsLeftovers() {
        let wiper = RecordingWiper()
        let model = makeModel(wiper: wiper, store: InMemoryCredentialStore(nil))
        model.start()
        XCTAssertEqual(wiper.wipes, 1)
    }

    func testAccessRevokedForAnotherConnectionIsIgnored() {
        let wiper = RecordingWiper()
        let model = makeModel(wiper: wiper)
        model.start()
        let other = StoredConnection(origin: ServerOrigin(host: "otro.tail1234.ts.net")!, deviceID: "abc", deviceName: "Mi iPhone", credential: ConnectionFixture.credential)
        model.accessRevoked(for: other)
        XCTAssertEqual(wiper.wipes, 0)
        model.accessRevoked(for: connection)
        XCTAssertEqual(wiper.wipes, 1)
    }

    /// Un 401 al enviar un cambio borra de verdad la réplica y la cola del disco y avisa en la bienvenida.
    func testUnauthorizedWhileSendingErasesReplicaAndQueueOnDisk() async throws {
        let local = Fixture.tempStore()
        defer { try? FileManager.default.removeItem(at: local.root) }
        let model = makeModel(wiper: local)
        model.start()

        let files = local.makeFiles()
        let replica = ReplicaStore(files: files)
        await replica.store(key: "today", body: Data("{}".utf8))
        let transport = FakeChangeTransport()
        transport.captureHandler = { _, _ in throw ChangeFailure.unauthorized }
        let queue = ChangeQueue(files: files, transport: transport)
        let outbox = OutboxModel(queue: queue, replica: replica, monitor: FakeNetworkMonitor(),
                                 onUnauthorized: { [connection] in model.accessRevoked(for: connection) })
        model.setSessionStop { outbox.stop() }
        await outbox.start()
        await outbox.capture("idea sin enviar")
        XCTAssertTrue(FileManager.default.fileExists(atPath: files.directory.appendingPathComponent(ChangeQueue.fileName).path))

        let deadline = Date().addingTimeInterval(3)
        while model.phase != .welcome, Date() < deadline { try await Task.sleep(for: .milliseconds(15)) }
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertEqual(model.notice, .accessRevoked)
        XCTAssertEqual(model.discardedChanges, 1)
        XCTAssertFalse(FileManager.default.fileExists(atPath: local.root.path), "ni réplica ni cola quedan en el iPhone")

        // Y nada vuelve a escribirse aunque la sesión antigua siga viva.
        await replica.store(key: "tasks:todo", body: Data("{}".utf8))
        XCTAssertFalse(FileManager.default.fileExists(atPath: local.root.path))
    }

    // MARK: lector con copia

    func testReaderServesTheLastCopyWhenTheMacIsUnreachable() async throws {
        let local = Fixture.tempStore()
        defer { try? FileManager.default.removeItem(at: local.root) }
        let http = ScriptedHTTPTransport()
        let model = makeModel(wiper: local, http: http)
        model.start()
        let replica = ReplicaStore(files: local.makeFiles())
        let moment = Date(timeIntervalSince1970: 1_800_000_000)
        let reader = SyncedReader(connection: model, replica: replica, now: { moment })

        http.handler = { _ in (200, [:], Data(#"{"date":"2026-11-20","suggestion":null,"alternatives":[],"resume":[],"inbox":{"count":0,"items":[]},"overdue":2,"proposals":0}"#.utf8)) }
        let live = try await reader.readSnapshot(.today, as: TodayData.self)
        XCTAssertNil(live.cachedAt)
        XCTAssertEqual(live.value.overdue, 2)

        http.handler = { _ in throw URLError(.notConnectedToInternet) }
        let offline = try await reader.readSnapshot(.today, as: TodayData.self)
        XCTAssertEqual(offline.cachedAt, moment)
        XCTAssertEqual(offline.value.overdue, 2)

        // Sin copia de lo pedido, el error sigue siendo el de siempre.
        do { _ = try await reader.readSnapshot(.note(path: "A/B.md"), as: NoteData.self); XCTFail() } catch {
            XCTAssertEqual(error as? KiokuError, .unreachable)
        }
        // Una búsqueda nunca se sirve de la copia.
        do { _ = try await reader.readSnapshot(.search(query: "x", limit: 5), as: LossyList<SearchHit>.self); XCTFail() } catch {
            XCTAssertEqual(error as? KiokuError, .unreachable)
        }
    }

    func testReaderDropsTheCopyOfANoteThatNoLongerExists() async throws {
        let local = Fixture.tempStore()
        defer { try? FileManager.default.removeItem(at: local.root) }
        let http = ScriptedHTTPTransport()
        let model = makeModel(wiper: local, http: http)
        model.start()
        let replica = ReplicaStore(files: local.makeFiles())
        let reader = SyncedReader(connection: model, replica: replica)
        http.handler = { _ in (200, [:], Data(#"{"path":"A/B.md","text":"hola"}"#.utf8)) }
        _ = try await reader.readSnapshot(.note(path: "A/B.md"), as: NoteData.self)
        let stored = await replica.entry(for: "note:A/B.md")
        XCTAssertNotNil(stored)
        http.handler = { _ in (404, [:], Data()) }
        do { _ = try await reader.readSnapshot(.note(path: "A/B.md"), as: NoteData.self); XCTFail() } catch { XCTAssertEqual(error as? KiokuError, .notFound) }
        let gone = await replica.entry(for: "note:A/B.md")
        XCTAssertNil(gone)
        let restarted = ReplicaStore(files: local.makeFiles())
        let afterRestart = await restarted.entry(for: "note:A/B.md")
        XCTAssertNil(afterRestart, "tampoco reaparece al reiniciar")
    }

    /// Punto 7: una nota que ahora supera los 8 MB no sigue sirviéndose en su versión antigua.
    func testANoteThatBecomesTooLargeIsRemovedFromTheReplica() async throws {
        let local = Fixture.tempStore()
        defer { try? FileManager.default.removeItem(at: local.root) }
        let http = ScriptedHTTPTransport()
        let model = makeModel(wiper: local, http: http)
        model.start()
        let replica = ReplicaStore(files: local.makeFiles())
        let reader = SyncedReader(connection: model, replica: replica)
        http.handler = { _ in (200, [:], Data(#"{"path":"A/B.md","text":"hola"}"#.utf8)) }
        _ = try await reader.readSnapshot(.note(path: "A/B.md"), as: NoteData.self)
        let before = await replica.entry(for: "note:A/B.md")
        XCTAssertNotNil(before)

        http.handler = { _ in (200, [:], Data(repeating: 0x20, count: KiokuEndpoint.maxResponseBytes + 1)) }
        do { _ = try await reader.readSnapshot(.note(path: "A/B.md"), as: NoteData.self); XCTFail() } catch {
            XCTAssertEqual(error as? KiokuError, .tooLarge)
        }
        let after = await replica.entry(for: "note:A/B.md")
        XCTAssertNil(after)
        let restarted = await ReplicaStore(files: local.makeFiles()).entry(for: "note:A/B.md")
        XCTAssertNil(restarted)
    }

    /// Punto 8: una nota que pasa a privada deja de verse en pantalla, no solo en la réplica.
    func testANoteThatBecomesPrivateIsNoLongerShownOrKept() async throws {
        let local = Fixture.tempStore()
        defer { try? FileManager.default.removeItem(at: local.root) }
        let http = ScriptedHTTPTransport()
        let model = makeModel(wiper: local, http: http)
        model.start()
        let replica = ReplicaStore(files: local.makeFiles())
        let reader = SyncedReader(connection: model, replica: replica)
        let note = NoteModel(route: NoteRoute(path: "A/B.md"), reader: reader)
        http.handler = { _ in (200, [:], Data(##"{"path":"A/B.md","text":"# Secreto\n\ncontenido"}"##.utf8)) }
        await note.load()
        XCTAssertNotNil(note.output)

        http.handler = { _ in (404, [:], Data()) }
        await note.load()
        XCTAssertNil(note.output, "ya no se enseña el contenido que había")
        XCTAssertEqual(note.error, .notFound)
        XCTAssertNil(note.cachedAt)
        let kept = await ReplicaStore(files: local.makeFiles()).entry(for: "note:A/B.md")
        XCTAssertNil(kept)
    }

    /// Punto 4: un 401 en la comprobación inicial, antes de que el actor cargue la cola, cuenta lo que hay de verdad en disco.
    func testRevocationBeforeTheQueueIsLoadedStillCountsTheUnsentChangesOnDisk() async throws {
        let local = Fixture.tempStore()
        defer { try? FileManager.default.removeItem(at: local.root) }
        let stored = StoredConnection(origin: connection.origin, deviceID: connection.deviceID, deviceName: connection.deviceName,
                                      credential: connection.credential, storageID: LocalDataStore.newStorageID())
        let files = local.makeFiles(storageID: stored.storageID)
        let writer = ChangeQueue(files: files, transport: FakeChangeTransport())
        try await writer.enqueueCapture("uno")
        try await writer.enqueueCapture("dos")
        try await writer.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)

        let http = ScriptedHTTPTransport()
        http.handler = { _ in (401, [:], Data()) }
        let model = makeModel(wiper: local, http: http, store: InMemoryCredentialStore(stored))
        model.start()
        await model.checkConnection()    // ningún ChangeQueue de esta sesión ha leído el archivo todavía
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertEqual(model.discardedChanges, 3)
        XCTAssertFalse(FileManager.default.fileExists(atPath: local.root.path))
    }

    func testRevokedReadThroughTheReaderWipesAndDoesNotServeTheCopy() async throws {
        let local = Fixture.tempStore()
        defer { try? FileManager.default.removeItem(at: local.root) }
        let http = ScriptedHTTPTransport()
        let model = makeModel(wiper: local, http: http)
        model.start()
        let replica = ReplicaStore(files: local.makeFiles())
        let reader = SyncedReader(connection: model, replica: replica)
        http.handler = { _ in (200, [:], Data(#"{"date":"2026-11-20"}"#.utf8)) }
        _ = try await reader.readSnapshot(.today, as: TodayData.self)
        http.handler = { _ in (401, [:], Data()) }
        do { _ = try await reader.readSnapshot(.today, as: TodayData.self); XCTFail() } catch { XCTAssertEqual(error as? KiokuError, .revoked) }
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertFalse(FileManager.default.fileExists(atPath: local.root.path))
    }
}
