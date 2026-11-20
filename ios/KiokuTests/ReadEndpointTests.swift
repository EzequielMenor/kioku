import XCTest
@testable import Kioku

/// Transporte con un hook para ejecutar código mientras la petición está en vuelo.
private final class InFlightTransport: HTTPTransport, @unchecked Sendable {
    var duringRequest: (@MainActor () -> Void)?
    var reply: (URLRequest) -> (Int, Data) = { _ in (200, Data("{}".utf8)) }
    private(set) var requests: [URLRequest] = []

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        requests.append(request)
        if let duringRequest { await MainActor.run { duringRequest() } }
        let (status, body) = reply(request)
        return (body, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: [:])!)
    }
}

final class ReadEndpointTests: XCTestCase {
    private let credential = String(repeating: "c0", count: 32)
    private var origin: ServerOrigin { ServerOrigin(host: "mac.tail1234.ts.net")! }
    private var connection: StoredConnection {
        StoredConnection(origin: origin, deviceID: "0123456789abcdef0123456789abcdef", deviceName: "Mi iPhone", credential: credential)
    }

    private func makeClient() -> KiokuClient {
        KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self]))
    }

    override func setUp() { StubURLProtocol.reset() }
    override func tearDown() { StubURLProtocol.reset() }

    private func reply(_ status: Int, _ body: String = "{}") {
        StubURLProtocol.handler = { _ in .response(status: status, headers: [:], body: Data(body.utf8)) }
    }

    // MARK: cabecera y URL

    func testGetSendsCredentialOnlyInHeader() async throws {
        reply(200, #"{"path":"Notas/Pintura.md"}"#)
        let value = try await makeClient().get(.resolve(name: "Pintura"), as: ResolveData.self, connection: connection)
        XCTAssertEqual(value.path, "Notas/Pintura.md")
        let request = try XCTUnwrap(StubURLProtocol.requests.first)
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-kioku-key"), credential)
        XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
        XCTAssertEqual(request.value(forHTTPHeaderField: "Accept"), "application/json")
        let url = request.url!.absoluteString
        XCTAssertEqual(url, "https://mac.tail1234.ts.net/api/resolve?q=Pintura")
        XCTAssertFalse(url.contains(credential))
        XCTAssertNil(request.url?.fragment)
    }

    func testNotePathTravelsEncodedInQuery() async throws {
        reply(200, #"{"path":"x.md","text":"hola"}"#)
        let path = "Notas/C++ & más #1?.md"
        _ = try await makeClient().get(.note(path: path), as: NoteData.self, connection: connection)
        let url = try XCTUnwrap(StubURLProtocol.requests.first?.url)
        XCTAssertEqual(url.absoluteString, "https://mac.tail1234.ts.net/api/note?path=Notas%2FC%2B%2B%20%26%20m%C3%A1s%20%231%3F.md")
        XCTAssertEqual(url.path, "/api/note")
        XCTAssertNil(url.fragment, "la # de la ruta no puede convertirse en fragmento")
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
        XCTAssertEqual(items?.count, 1)
        XCTAssertEqual(items?.first?.name, "path")
        XCTAssertEqual(items?.first?.value, path)
    }

    func testSearchEncodesQueryAndLimit() throws {
        let url = try KiokuEndpoint.search(query: "  café + té & más  ", limit: 30).url(origin: origin)
        XCTAssertEqual(url.absoluteString, "https://mac.tail1234.ts.net/api/search?q=caf%C3%A9%20%2B%20t%C3%A9%20%26%20m%C3%A1s&limit=30")
    }

    func testTaskStatusQuery() throws {
        XCTAssertEqual(try KiokuEndpoint.tasks(statuses: [.todo, .doing]).url(origin: origin).absoluteString,
                       "https://mac.tail1234.ts.net/api/tasks?status=todo%2Cdoing")
        XCTAssertEqual(try KiokuEndpoint.tasks(statuses: []).url(origin: origin).absoluteString, "https://mac.tail1234.ts.net/api/tasks")
        XCTAssertEqual(try KiokuEndpoint.today.url(origin: origin).absoluteString, "https://mac.tail1234.ts.net/api/today")
    }

    func testInvalidParametersNeverLeaveTheDevice() async {
        let endpoints: [KiokuEndpoint] = [
            .note(path: ""), .note(path: "../secreto.md"), .note(path: "a/../b.md"), .note(path: ".kioku/index.md"), .note(path: "a/.oculta/b.md"),
            .note(path: "/abs.md"), .note(path: "sin-extension"), .note(path: "a//b.md"), .note(path: "a\nb.md"), .note(path: "a\\b.md"),
            .note(path: String(repeating: "a", count: 1100) + ".md"),
            .search(query: "", limit: 30), .search(query: "   ", limit: 30), .search(query: String(repeating: "x", count: 201), limit: 30),
            .search(query: "a\u{0}b", limit: 30), .search(query: "ok", limit: 0), .search(query: "ok", limit: 101),
            .resolve(name: ""), .resolve(name: "a\nb"),
            .tasks(statuses: [.unknown]),
        ]
        for endpoint in endpoints {
            do {
                _ = try await makeClient().get(endpoint, as: ResolveData.self, connection: connection)
                XCTFail("Debería rechazar \(endpoint)")
            } catch { XCTAssertEqual(error as? KiokuError, .invalidRequest, "\(endpoint)") }
        }
        XCTAssertTrue(StubURLProtocol.requests.isEmpty, "ninguna petición no válida debe salir del iPhone")
    }

    func testValidNotePaths() {
        for path in ["Notas/Pintura.md", "Diario/2026-11-20.MD", "Ñandú/Más café.md", "a.md"] {
            XCTAssertTrue(KiokuEndpoint.isValidNotePath(path), path)
        }
    }

    // MARK: estados

    func testStatusMapping() async {
        let cases: [(Int, KiokuError)] = [(401, .revoked), (403, .macOnly), (404, .notFound), (500, .serverError), (503, .serverError), (400, .badResponse), (418, .badResponse), (204, .badResponse)]
        for (status, expected) in cases {
            reply(status, #"{"error":"x"}"#)
            do {
                _ = try await makeClient().get(.today, as: TodayData.self, connection: connection)
                XCTFail("Debería fallar con \(status)")
            } catch { XCTAssertEqual(error as? KiokuError, expected, "estado \(status)") }
        }
    }

    func testMacOnlyMessageIsTheAgreedOne() {
        XCTAssertEqual(KiokuError.macOnly.message, "Eso se hace desde el Mac.")
    }

    func testGarbageAndOversizedBodiesAreBadResponse() async {
        reply(200, "no es json")
        do { _ = try await makeClient().get(.today, as: TodayData.self, connection: connection); XCTFail() }
        catch { XCTAssertEqual(error as? KiokuError, .badResponse) }

        StubURLProtocol.handler = { _ in .response(status: 200, headers: [:], body: Data(repeating: 0x20, count: KiokuEndpoint.maxResponseBytes + 1)) }
        do { _ = try await makeClient().get(.today, as: TodayData.self, connection: connection); XCTFail() }
        catch { XCTAssertEqual(error as? KiokuError, .badResponse) }
    }

    func testNetworkAndTLSFailures() async {
        StubURLProtocol.handler = { _ in .failure(URLError(.cannotConnectToHost)) }
        do { _ = try await makeClient().get(.today, as: TodayData.self, connection: connection); XCTFail() }
        catch { XCTAssertEqual(error as? KiokuError, .unreachable) }
        StubURLProtocol.handler = { _ in .failure(URLError(.serverCertificateUntrusted)) }
        do { _ = try await makeClient().get(.today, as: TodayData.self, connection: connection); XCTFail() }
        catch { XCTAssertEqual(error as? KiokuError, .secureConnection) }
    }

    func testRedirectOnGetIsBlockedAndCredentialNeverFollows() async {
        let other = URL(string: "https://otro.tail1234.ts.net/api/today")!
        StubURLProtocol.handler = { request in
            request.url?.host == "otro.tail1234.ts.net" ? .response(status: 200, headers: [:], body: Data("{}".utf8)) : .redirect(to: other)
        }
        do { _ = try await makeClient().get(.today, as: TodayData.self, connection: connection); XCTFail() }
        catch { XCTAssertEqual(error as? KiokuError, .redirected) }
        XCTAssertFalse(StubURLProtocol.requests.contains { $0.url?.host == "otro.tail1234.ts.net" })
    }

    // MARK: ConnectionModel.read

    @MainActor
    private func connectedModel(_ transport: HTTPTransport, store: InMemoryCredentialStore) -> ConnectionModel {
        let model = ConnectionModel(store: store, client: KiokuClient(transport: transport))
        model.start()
        return model
    }

    @MainActor
    func testUnauthorizedForgetsCredentialAndReturnsToWelcome() async throws {
        let store = InMemoryCredentialStore(connection)
        let transport = InFlightTransport()
        transport.reply = { _ in (401, Data(#"{"error":"x"}"#.utf8)) }
        let model = connectedModel(transport, store: store)
        guard case .connected = model.phase else { return XCTFail("Debería arrancar conectado") }
        do { _ = try await model.read(.today, as: TodayData.self); XCTFail() }
        catch { XCTAssertEqual(error as? KiokuError, .revoked) }
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertEqual(model.notice, .accessRevoked)
        XCTAssertNil(try store.load(), "la credencial debe borrarse")
    }

    @MainActor
    func testMacOnlyKeepsTheConnection() async throws {
        let store = InMemoryCredentialStore(connection)
        let transport = InFlightTransport()
        transport.reply = { _ in (403, Data(#"{"error":"Eso no se puede hacer desde el móvil"}"#.utf8)) }
        let model = connectedModel(transport, store: store)
        do { _ = try await model.read(.today, as: TodayData.self); XCTFail() }
        catch { XCTAssertEqual(error as? KiokuError, .macOnly) }
        XCTAssertEqual(model.phase, .connected(connection))
        XCTAssertEqual(try store.load(), connection)
    }

    @MainActor
    func testReadReturnsDecodedValueWithCredential() async throws {
        let transport = InFlightTransport()
        transport.reply = { _ in (200, Data(#"{"date":"2026-11-20","overdue":2}"#.utf8)) }
        let model = connectedModel(transport, store: InMemoryCredentialStore(connection))
        let today = try await model.read(.today, as: TodayData.self)
        XCTAssertEqual(today.overdue, 2)
        XCTAssertEqual(transport.requests.first?.value(forHTTPHeaderField: "x-kioku-key"), credential)
    }

    @MainActor
    func testResponseArrivingAfterDisconnectIsDiscarded() async {
        let transport = InFlightTransport()
        let model = connectedModel(transport, store: InMemoryCredentialStore(connection))
        transport.duringRequest = { model.disconnect() }
        do { _ = try await model.read(.today, as: TodayData.self); XCTFail("No debería devolver datos de una conexión cerrada") }
        catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertEqual(model.phase, .welcome)
    }

    @MainActor
    func testReadWithoutConnectionDoesNothing() async {
        let transport = InFlightTransport()
        let model = ConnectionModel(store: InMemoryCredentialStore(), client: KiokuClient(transport: transport))
        model.start()
        do { _ = try await model.read(.today, as: TodayData.self); XCTFail() }
        catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertTrue(transport.requests.isEmpty)
    }
}
