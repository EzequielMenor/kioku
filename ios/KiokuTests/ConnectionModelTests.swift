import Combine
import XCTest
@testable import Kioku

private final class FakeTransport: HTTPTransport {
    var handler: (URLRequest) throws -> (Int, [String: String], Data) = { _ in (500, [:], Data()) }
    private(set) var requests: [URLRequest] = []

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        requests.append(request)
        let (status, headers, body) = try handler(request)
        return (body, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!)
    }
}

private final class FailingDeleteStore: CredentialStore {
    private let inner: InMemoryCredentialStore
    var failDelete = true
    init(_ connection: StoredConnection) { inner = InMemoryCredentialStore(connection) }
    func load() throws -> StoredConnection? { try inner.load() }
    func save(_ connection: StoredConnection) throws { try inner.save(connection) }
    func delete() throws {
        if failDelete { throw KiokuError.storage }
        try inner.delete()
    }
}

/// Transporte que no responde hasta que lo cancelan o pasa mucho tiempo: simula un Mac colgado.
private final class HangingTransport: HTTPTransport {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        try await Task.sleep(for: .seconds(60))
        return (Data(), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
}

/// Ejecuta código en el actor principal mientras la petición está en vuelo.
private final class MidRequestTransport: HTTPTransport, @unchecked Sendable {
    var duringRequest: (@MainActor () -> Void)?
    var reply: (URLRequest) -> (Int, [String: String], Data) = { _ in (500, [:], Data()) }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        if let duringRequest { await MainActor.run { duringRequest() } }
        let (status, headers, body) = reply(request)
        return (body, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!)
    }
}

@MainActor
final class ConnectionModelTests: XCTestCase {
    private let token = String(repeating: "ab", count: 32)
    private let credential = String(repeating: "c0", count: 32)
    private var linkText: String { "https://mac.tail1234.ts.net/#/vincular/\(token)" }

    private func makeModel(store: CredentialStore = InMemoryCredentialStore()) -> (ConnectionModel, FakeTransport) {
        let transport = FakeTransport()
        return (ConnectionModel(store: store, client: KiokuClient(transport: transport)), transport)
    }

    private func stubRedeemSuccess(_ transport: FakeTransport) {
        transport.handler = { [credential] _ in
            (201, ["Set-Cookie": "kioku_key=\(credential); HttpOnly"], Data(#"{"id":"0123456789abcdef0123456789abcdef","name":"Mi iPhone"}"#.utf8))
        }
    }

    private func waitUntil(timeout: Double = 2, _ condition: @MainActor () -> Bool) async {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition(), Date() < deadline { try? await Task.sleep(for: .milliseconds(10)) }
    }

    func testEnrollmentSavesConnectionAndShowsConnected() async {
        let store = InMemoryCredentialStore()
        let (model, transport) = makeModel(store: store)
        stubRedeemSuccess(transport)
        XCTAssertTrue(model.accept(linkText: linkText))
        model.deviceName = "Mi iPhone"
        await model.connect()
        guard case .connected(let connection) = model.phase else { return XCTFail("Debería estar conectado") }
        XCTAssertEqual(connection.credential, credential)
        XCTAssertEqual(try store.load(), connection)
    }

    func testExpiredLinkKeepsNothingAndReportsError() async {
        let store = InMemoryCredentialStore()
        let (model, transport) = makeModel(store: store)
        transport.handler = { _ in (401, [:], Data(#"{"error":"x"}"#.utf8)) }
        model.accept(linkText: linkText)
        await model.connect()
        XCTAssertEqual(model.enrollmentError, .linkExpired)
        XCTAssertNil(try store.load())
        model.cancelEnrollment()
        XCTAssertEqual(model.phase, .welcome)
    }

    func testInvalidLinkStaysOnWelcome() {
        let (model, _) = makeModel()
        XCTAssertFalse(model.accept(linkText: "http://mac.tail1234.ts.net/#/vincular/\(token)"))
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertEqual(model.linkProblem, .notSecure)
    }

    func testRevokedSessionClearsCredentialAndReturnsToWelcome() async throws {
        let connection = StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "x", deviceName: "Mi iPhone", credential: credential)
        let store = InMemoryCredentialStore(connection)
        let (model, transport) = makeModel(store: store)
        transport.handler = { _ in (401, [:], Data()) }
        model.start()
        XCTAssertEqual(model.phase, .connected(connection))
        await model.checkConnection()
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertEqual(model.notice, .accessRevoked)
        XCTAssertNil(try store.load())
        XCTAssertEqual(transport.requests.first?.value(forHTTPHeaderField: "x-kioku-key"), credential)
    }

    func testUnreachableKeepsCredential() async throws {
        let connection = StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "x", deviceName: "Mi iPhone", credential: credential)
        let store = InMemoryCredentialStore(connection)
        let (model, transport) = makeModel(store: store)
        transport.handler = { _ in throw URLError(.timedOut) }
        model.start()
        await model.checkConnection()
        XCTAssertEqual(model.health, .unreachable(.unreachable))
        XCTAssertEqual(try store.load(), connection)
    }

    func testHealthyConnection() async {
        let connection = StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "x", deviceName: "Mi iPhone", credential: credential)
        let (model, transport) = makeModel(store: InMemoryCredentialStore(connection))
        transport.handler = { _ in (200, [:], Data(#"{"role":"mobile"}"#.utf8)) }
        model.start()
        await model.checkConnection()
        XCTAssertEqual(model.health, .connected)
    }

    func testDesktopRoleIsNeverSaved() async {
        let store = InMemoryCredentialStore()
        let (model, transport) = makeModel(store: store)
        transport.handler = { [credential] request in
            request.url?.path == "/api/session"
                ? (200, [:], Data(#"{"role":"full"}"#.utf8))
                : (201, ["Set-Cookie": "kioku_key=\(credential); HttpOnly"], Data(#"{"id":"0123456789abcdef0123456789abcdef","name":"Mi iPhone"}"#.utf8))
        }
        model.accept(linkText: linkText)
        await model.connect()
        XCTAssertEqual(model.enrollmentError, .wrongRole)
        XCTAssertNil(try store.load())
        guard case .naming = model.phase else { return XCTFail("No debería conectar") }
    }

    func testWrongRoleLaterForgetsCredential() async {
        let connection = StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "x", deviceName: "Mi iPhone", credential: credential)
        let store = InMemoryCredentialStore(connection)
        let (model, transport) = makeModel(store: store)
        transport.handler = { _ in (200, [:], Data(#"{"role":"full"}"#.utf8)) }
        model.start()
        await model.checkConnection()
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertNil(try store.load())
    }

    func testRevokedButKeychainFailsStaysAndAsksToRetry() async {
        let connection = StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "x", deviceName: "Mi iPhone", credential: credential)
        let store = FailingDeleteStore(connection)
        let (model, transport) = makeModel(store: store)
        transport.handler = { _ in (401, [:], Data()) }
        model.start()
        await model.checkConnection()
        XCTAssertEqual(model.phase, .retiring, "no debe aparentar que se borró ni seguir mostrando contenido")
        XCTAssertTrue(model.disconnectFailed)
        XCTAssertEqual(model.health, .unreachable(.storage))
        store.failDelete = false
        model.retryDisconnect()
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertNil(try store.load())
    }

    func testLinkCannotChangeWhileConnecting() async {
        let transport = MidRequestTransport()
        let model = ConnectionModel(store: InMemoryCredentialStore(), client: KiokuClient(transport: transport))
        let other = "https://otro.tail1234.ts.net/#/vincular/\(token)"
        var acceptedDuringRedeem: Bool?
        transport.duringRequest = { @MainActor in
            if acceptedDuringRedeem == nil { acceptedDuringRedeem = model.accept(linkText: other) }
        }
        transport.reply = { [credential] _ in
            (201, ["Set-Cookie": "kioku_key=\(credential); HttpOnly"], Data(#"{"id":"0123456789abcdef0123456789abcdef","name":"Mi iPhone"}"#.utf8))
        }
        model.accept(linkText: linkText)
        await model.connect()
        XCTAssertEqual(acceptedDuringRedeem, false)
        guard case .connected(let connection) = model.phase else { return XCTFail("Debería estar conectado") }
        XCTAssertEqual(connection.origin.host, "mac.tail1234.ts.net")
    }

    func testDisconnectDeletesCredential() throws {
        let connection = StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "x", deviceName: "Mi iPhone", credential: credential)
        let store = InMemoryCredentialStore(connection)
        let (model, _) = makeModel(store: store)
        model.start()
        model.disconnect()
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertEqual(model.notice, .disconnected)
        XCTAssertNil(try store.load())
    }

    func testCancelDuringEnrollmentStopsWaitingAndReturnsToWelcome() async throws {
        let store = InMemoryCredentialStore()
        let model = ConnectionModel(store: store, client: KiokuClient(transport: HangingTransport()))
        XCTAssertTrue(model.accept(linkText: linkText))
        let connecting = Task { await model.connect() }
        await waitUntil { model.isConnecting }
        XCTAssertTrue(model.isConnecting)
        model.cancelEnrollment()
        await connecting.value
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertFalse(model.isConnecting)
        XCTAssertNil(model.enrollmentError)
        XCTAssertFalse(model.enrollmentTimedOut)
        XCTAssertNil(try store.load())
    }

    func testEnrollmentTimeoutShowsClearWarningAndAllowsRetry() async throws {
        let store = InMemoryCredentialStore()
        let model = ConnectionModel(store: store, client: KiokuClient(transport: HangingTransport()),
                                    enrollmentTimeout: .milliseconds(80))
        model.accept(linkText: linkText)
        let started = Date()
        await model.connect()
        XCTAssertLessThan(Date().timeIntervalSince(started), 2, "no debe esperar los 15 s si el plazo ya venció")
        XCTAssertEqual(model.enrollmentError, .unreachable)
        XCTAssertTrue(model.enrollmentTimedOut)
        XCTAssertFalse(model.isConnecting)
        if case .naming = model.phase {} else { XCTFail("Debe poder reintentar o cancelar sin perder el código") }
        XCTAssertNil(try store.load())
    }

    /// Cada publicación repinta la ventana entera: la comprobación periódica no puede publicar si nada ha cambiado.
    func testAPeriodicCheckThatChangesNothingDoesNotPublish() async {
        let connection = StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "x", deviceName: "Mi iPhone", credential: credential)
        let transport = FakeTransport()
        transport.handler = { _ in (200, [:], Data(#"{"role":"mobile"}"#.utf8)) }
        let model = ConnectionModel(store: InMemoryCredentialStore(connection), client: KiokuClient(transport: transport))
        model.start()
        await model.checkConnection()
        XCTAssertEqual(model.health, .connected)

        var publications = 0
        let watching = model.objectWillChange.sink { publications += 1 }
        await model.checkConnection(showChecking: false)
        await model.checkConnection(showChecking: false)
        watching.cancel()

        XCTAssertEqual(transport.requests.count, 3)
        XCTAssertEqual(publications, 0)
    }

    func testSessionWatchDetectsRevocationWithoutAnotherAction() async throws {
        let connection = StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "x", deviceName: "Mi iPhone", credential: credential)
        let store = InMemoryCredentialStore(connection)
        let transport = FakeTransport()
        transport.handler = { _ in (401, [:], Data()) }
        let model = ConnectionModel(store: store, client: KiokuClient(transport: transport),
                                    sessionCheckInterval: .milliseconds(20))
        model.start()
        XCTAssertEqual(model.phase, .connected(connection))
        let watching = Task { await model.watchSession() }
        await waitUntil { model.phase == .welcome }
        watching.cancel()
        await watching.value
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertEqual(model.notice, .accessRevoked)
        XCTAssertNil(try store.load())
        XCTAssertFalse(transport.requests.isEmpty)
    }

    func testWelcomeCopyAgreesInSingularAndPlural() {
        XCTAssertEqual(WelcomeCopy.discardedChanges(1), "Se borró 1 cambio que no se había enviado al Mac.")
        XCTAssertEqual(WelcomeCopy.discardedChanges(3), "Se borraron 3 cambios que no se habían enviado al Mac.")
        XCTAssertTrue(WelcomeCopy.discardedAdvice(1).hasPrefix("Estaba solo en este dispositivo."))
        XCTAssertTrue(WelcomeCopy.discardedAdvice(2).hasPrefix("Estaban solo en este dispositivo."))
    }

    func testPendingChangesListOmitsAlreadySentAndKeepsConflicts() {
        func change(_ state: PendingChange.State, _ id: String) -> PendingChange {
            PendingChange(opId: id, kind: .delete, createdAt: Date(), path: "A.md", title: "A", status: nil, text: nil,
                          baseHash: nil, predecessor: nil, attempted: false, state: state, receipt: nil, failure: nil, updatedAt: Date())
        }
        let listed = PendingChangesCopy.listed([change(.applied, "enviado"), change(.pending, "pendiente"),
                                                change(.conflict, "conflicto"), change(.failed, "rechazado")])
        XCTAssertEqual(listed.map(\.opId), ["rechazado", "conflicto", "pendiente"])
        XCTAssertTrue(PendingChangesCopy.listed([change(.applied, "enviado")]).isEmpty)
        XCTAssertFalse(PendingChangesCopy.empty.contains("Enviado"))
        XCTAssertFalse(PendingChangesCopy.footer.contains("Pendiente es"))
    }

    func testConflictChangeOffersOnlyAValidCopyPathFromTheMac() {
        let receipt = ChangeReceipt(path: "Notas/Ideas (conflicto móvil abc).md", hash: String(repeating: "c", count: 40), text: nil)
        let conflict = PendingChange(opId: "conflicto", kind: .edit, createdAt: Date(), path: "Notas/Ideas.md", title: "Ideas",
                                     status: nil, text: nil, baseHash: nil, predecessor: nil, attempted: true, state: .conflict,
                                     receipt: receipt, failure: nil, updatedAt: Date())
        XCTAssertEqual(conflict.conflictCopyPath, "Notas/Ideas (conflicto móvil abc).md")
        XCTAssertEqual(conflict.stateText, "La nota cambió en el Mac; se guardó tu versión como copia de conflicto.")

        let invalid = PendingChange(opId: "malo", kind: .edit, createdAt: Date(), path: "Notas/Ideas.md", title: "Ideas",
                                    status: nil, text: nil, baseHash: nil, predecessor: nil, attempted: true, state: .conflict,
                                    receipt: ChangeReceipt(path: "../fuera.md", hash: String(repeating: "c", count: 40), text: nil),
                                    failure: nil, updatedAt: Date())
        XCTAssertNil(invalid.conflictCopyPath)
        let pending = PendingChange(opId: "pendiente", kind: .edit, createdAt: Date(), path: "Notas/Ideas.md", title: "Ideas",
                                    status: nil, text: nil, baseHash: nil, predecessor: nil, attempted: false, state: .pending,
                                    receipt: receipt, failure: nil, updatedAt: Date())
        XCTAssertNil(pending.conflictCopyPath, "solo un conflicto tiene copia aparte")
    }
}
