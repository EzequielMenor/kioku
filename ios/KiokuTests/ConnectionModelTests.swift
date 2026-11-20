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
}
