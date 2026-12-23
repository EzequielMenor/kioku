import XCTest
@testable import Kioku

/// Cuenta los borrados sin dejar de borrar de verdad.
private final class CountingWiper: LocalDataWiping, @unchecked Sendable {
    let store: LocalDataStore
    private(set) var wipes = 0
    init(_ store: LocalDataStore) { self.store = store }
    func wipeAll() -> LocalWipe { wipes += 1; return store.wipeAll() }
    func prune(keeping storageID: String?) { store.prune(keeping: storageID) }
}

/// Dos ventanas de Kioku en el iPad: una sola cola, una sola réplica y un solo Kio por vinculación.
@MainActor
final class SessionRegistryTests: XCTestCase {
    private var local: LocalDataStore!
    private var wiper: CountingWiper!
    private var http: ScriptedHTTPTransport!
    private var defaults: UserDefaults!
    private var suite: String!

    override func setUp() {
        local = Fixture.tempStore()
        wiper = CountingWiper(local)
        http = ScriptedHTTPTransport()
        suite = "kioku-tests-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suite)
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suite)
        try? FileManager.default.removeItem(at: local.root)
    }

    private func connectedModel(transport: (any HTTPTransport)? = nil) -> ConnectionModel {
        let model = ConnectionModel(store: InMemoryCredentialStore(ConnectionFixture.connection),
                                    client: KiokuClient(transport: transport ?? http), localData: wiper)
        model.start()
        return model
    }

    private func makeRegistry() -> SessionRegistry {
        SessionRegistry(localData: local, monitor: { FakeNetworkMonitor() }, defaults: defaults)
    }

    /// Lo que hace cada ventana al pintarse: pedir los servicios de la vinculación.
    private func window(_ registry: SessionRegistry, _ model: ConnectionModel) -> SessionServices {
        registry.services(for: ConnectionFixture.connection, model: model)
    }

    private var sent: [URLRequest] { http.requests.filter { $0.httpMethod == "POST" } }

    private func eventually(_ message: String = "", timeout: Double = 3, _ condition: () -> Bool) async {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition(), Date() < deadline { try? await Task.sleep(for: .milliseconds(15)) }
        XCTAssertTrue(condition(), message)
    }

    private func queueCapture(_ text: String) async throws {
        let queue = ChangeQueue(files: local.makeFiles(), transport: FakeChangeTransport())
        try await queue.enqueueCapture(text)
    }

    func testTwoWindowsShareTheSameServices() {
        let model = connectedModel()
        let registry = makeRegistry()
        let first = window(registry, model)
        let second = window(registry, model)
        XCTAssertTrue(first === second)
        XCTAssertTrue(first.outbox === second.outbox)
        XCTAssertTrue(first.kio === second.kio)
        XCTAssertTrue(first.drafts === second.drafts)
        XCTAssertTrue(first.synced === second.synced)
    }

    func testTwoWindowsNeverSendTheSameOperationTwice() async throws {
        try await queueCapture("idea pendiente")
        http.handler = { _ in
            Thread.sleep(forTimeInterval: 0.1) // los dos disparadores coinciden con el envío en marcha
            return (200, [:], Data(#"{"ok":true}"#.utf8))
        }
        let model = connectedModel()
        let registry = makeRegistry()
        let first = window(registry, model), second = window(registry, model)

        async let a: Void = first.outbox.start()
        async let b: Void = second.outbox.start()
        _ = await (a, b)
        first.outbox.appBecameActive()
        second.outbox.appBecameActive()
        await eventually { first.outbox.changes.first?.state == .applied && !first.outbox.isSending }
        await second.outbox.flush()

        XCTAssertEqual(sent.count, 1)
    }

    func testACaptureMadeInOneWindowIsSentOnceAndSeenByTheOther() async {
        http.handler = { _ in (200, [:], Data(#"{"ok":true}"#.utf8)) }
        let model = connectedModel()
        let registry = makeRegistry()
        let first = window(registry, model), second = window(registry, model)
        await first.outbox.start()
        await second.outbox.start()

        await first.outbox.capture("desde la primera ventana", quickID: UUID().uuidString.lowercased())
        second.outbox.appBecameActive()
        await eventually { second.outbox.changes.first?.state == .applied }

        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(second.outbox.changes.count, 1)
    }

    /// Cerradas todas las ventanas, la siguiente reutiliza la cola ya arrancada y reintenta lo pendiente.
    func testAWindowOpenedLaterRetriesWhatTheSharedQueueStillHolds() async throws {
        try await queueCapture("idea sin enviar")
        http.handler = { _ in (500, [:], Data()) }
        let model = connectedModel()
        let registry = makeRegistry()
        await window(registry, model).outbox.start()
        XCTAssertEqual(sent.count, 1)

        http.handler = { _ in (200, [:], Data(#"{"ok":true}"#.utf8)) }
        let later = window(registry, model)
        await later.outbox.start()

        XCTAssertEqual(sent.count, 2)
        XCTAssertEqual(later.outbox.changes.first?.state, .applied)
    }

    func testARevokedAccessSeenByBothWindowsWipesOnceAndEndsTheSharedSession() async {
        http.handler = { _ in (401, [:], Data()) }
        let model = connectedModel()
        let registry = makeRegistry()
        let first = window(registry, model)
        _ = window(registry, model)
        first.drafts.save("a medias", for: DraftStore.Key.capture)

        async let a: Void = model.checkConnection()
        async let b: Void = model.checkConnection()
        _ = await (a, b)

        XCTAssertEqual(model.phase, .welcome)
        XCTAssertEqual(wiper.wipes, 1)
        XCTAssertNil(registry.current)
        XCTAssertFalse(FileManager.default.fileExists(atPath: local.root.path), "nada queda en el dispositivo")
        let saved = await first.outbox.capture("ya no se guarda")
        XCTAssertFalse(saved)
        first.drafts.save("tampoco", for: DraftStore.Key.capture)
        XCTAssertFalse(FileManager.default.fileExists(atPath: local.root.path))
    }

    func testDisconnectingFromOneWindowStopsTheSharedQueue() async throws {
        try await queueCapture("idea sin enviar")
        http.handler = { _ in (500, [:], Data()) }
        let model = connectedModel()
        let registry = makeRegistry()
        let services = window(registry, model)
        await services.outbox.start()

        model.disconnect()

        XCTAssertNil(registry.current)
        XCTAssertEqual(wiper.wipes, 1)
        XCTAssertEqual(model.discardedChanges, 1)
        let before = sent.count
        await services.outbox.flush()
        services.outbox.appBecameActive()
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(sent.count, before)
    }

    /// Cerrar una ventana cancela sus tareas: ni el envío en marcha ni el estado de Kio, que son de todas, pueden quedarse a medias.
    func testClosingTheWindowThatAskedDoesNotLeaveKioHalfChecked() async {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        StubURLProtocol.handler = { request in
            let body: String
            switch request.url?.path {
            case "/api/assistant/status": body = #"{"ok":true}"#
            case "/api/assistant/engine": body = #"{"model":"local","local":true}"#
            default: body = "[]"
            }
            return .response(status: 200, headers: [:], body: Data(body.utf8))
        }
        let model = connectedModel(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self]))
        let registry = makeRegistry()
        let services = window(registry, model)

        let closing = Task { await services.kio.refresh() }
        closing.cancel()
        await closing.value

        XCTAssertEqual(services.kio.available, true)
        XCTAssertTrue(services.kio.metadataLoaded)
    }

    func testTheNoticeOfferingTheInboxDoesNotBelongToAnyWindow() async {
        http.handler = { _ in (200, [:], Data(#"{"ok":true}"#.utf8)) }
        let model = connectedModel()
        let services = window(makeRegistry(), model)
        await services.outbox.start()

        await services.outbox.capture("idea", offerInbox: true)

        XCTAssertEqual(services.outbox.toast?.opensInbox, true)
        XCTAssertEqual(services.outbox.toast?.actionTitle, "Bandeja")
        XCTAssertNil(services.outbox.toast?.action, "cada ventana abre su propia Bandeja")
    }
}
