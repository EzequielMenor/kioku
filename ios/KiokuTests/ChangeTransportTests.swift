import XCTest
@testable import Kioku

/// Transporte HTTP falso para los clientes de escritura y el lector con copia.
final class ScriptedHTTPTransport: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var _requests: [URLRequest] = []
    var handler: @Sendable (URLRequest) throws -> (Int, [String: String], Data) = { _ in (500, [:], Data()) }

    var requests: [URLRequest] { lock.withLock { _requests } }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        lock.withLock { _requests.append(request) }
        let (status, headers, body) = try handler(request)
        return (body, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!)
    }

    static func body(_ text: String) -> Data { Data(text.utf8) }
}

enum ConnectionFixture {
    static let credential = String(repeating: "c0", count: 32)
    static var connection: StoredConnection {
        StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "0123456789abcdef0123456789abcdef",
                         deviceName: "Mi iPhone", credential: credential)
    }
}

final class ChangeTransportTests: XCTestCase {
    private var http: ScriptedHTTPTransport!
    private var transport: KiokuChangeTransport!
    private let credential = ConnectionFixture.credential

    override func setUp() {
        http = ScriptedHTTPTransport()
        transport = KiokuChangeTransport(client: KiokuClient(transport: http), connection: ConnectionFixture.connection)
    }

    private func reply(_ status: Int, _ body: String = "{}") {
        http.handler = { _ in (status, [:], Data(body.utf8)) }
    }

    private func bodyJSON(_ request: URLRequest) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(request.httpBody)) as? [String: Any])
    }

    // MARK: captura idempotente

    func testCaptureSendsOpIdHeaderAndKeyOnlyInHeaders() async throws {
        reply(200, #"{"kind":"note","path":"Bandeja/x.md","message":"ok","parked":false,"warnings":[]}"#)
        let opId = "00000000-0000-0000-0000-000000000001"
        try await transport.capture(text: "Comprar pan / leche", opId: opId)

        let request = try XCTUnwrap(http.requests.first)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.absoluteString, "https://mac.tail1234.ts.net/api/capture")
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-kioku-op"), opId)
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-kioku-key"), credential)
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
        XCTAssertFalse(request.httpShouldHandleCookies)
        XCTAssertNil(request.url?.query)
        XCTAssertFalse(request.url!.absoluteString.contains(credential))
        let json = try bodyJSON(request)
        XCTAssertEqual(Set(json.keys), ["text", "natural"])
        XCTAssertEqual(json["text"] as? String, "Comprar pan / leche")
        XCTAssertEqual(json["natural"] as? Bool, true)
        XCTAssertFalse(String(decoding: request.httpBody!, as: UTF8.self).contains(credential))
    }

    func testResendingACaptureSendsTheSameIdAndTheSameBytes() async throws {
        reply(200)
        let opId = "00000000-0000-0000-0000-000000000002"
        try await transport.capture(text: "idea", opId: opId)
        try await transport.capture(text: "idea", opId: opId)
        XCTAssertEqual(http.requests.count, 2)
        XCTAssertEqual(http.requests[0].value(forHTTPHeaderField: "x-kioku-op"), http.requests[1].value(forHTTPHeaderField: "x-kioku-op"))
        XCTAssertEqual(http.requests[0].httpBody, http.requests[1].httpBody)
    }

    func testFailureMapping() async {
        let cases: [(Int, ChangeFailure)] = [
            (401, .unauthorized), (408, .retryLater), (429, .retryLater), (500, .retryLater), (503, .retryLater),
            (400, .rejected("Nada que capturar")), (403, .rejected("Nada que capturar")), (404, .rejected("Nada que capturar")),
        ]
        for (status, expected) in cases {
            reply(status, #"{"error":"Nada que capturar"}"#)
            do { try await transport.capture(text: "x", opId: "00000000-0000-0000-0000-000000000003"); XCTFail("\(status)") } catch {
                XCTAssertEqual(error as? ChangeFailure, expected, "estado \(status)")
            }
        }
    }

    func testRejectionWithoutServerMessageUsesAPlainOne() async {
        reply(413, "no es json")
        do { try await transport.capture(text: "x", opId: "00000000-0000-0000-0000-000000000003"); XCTFail() } catch {
            XCTAssertEqual(error as? ChangeFailure, .rejected("El cambio es demasiado grande."))
        }
    }

    func testServerMessageIsTrimmedAndStrippedOfControlCharacters() {
        let long = String(repeating: "a", count: 500)
        let data = Data(#"{"error":"  hola\u0007 mundo\n\#(long)"}"#.utf8)
        let message = KiokuClient.serverMessage(in: data)
        XCTAssertEqual(message?.count, KiokuClient.maxErrorMessage)
        XCTAssertTrue(message?.hasPrefix("hola mundo") == true)
    }

    func testNetworkAndTLSFailuresAreRetryable() async {
        for error in [URLError(.notConnectedToInternet), URLError(.timedOut), URLError(.secureConnectionFailed), URLError(.cancelled)] {
            http.handler = { _ in throw error }
            do { try await transport.capture(text: "x", opId: "00000000-0000-0000-0000-000000000004"); XCTFail() } catch {
                XCTAssertEqual(error as? ChangeFailure, .retryLater)
            }
        }
    }

    func testRedirectIsRejectedNotFollowed() async {
        http.handler = { _ in (302, ["Location": "https://otro.example/"], Data()) }
        do { try await transport.capture(text: "x", opId: "00000000-0000-0000-0000-000000000005"); XCTFail() } catch {
            XCTAssertEqual(error as? ChangeFailure, .rejected(KiokuError.redirected.message))
        }
    }

    // MARK: operación móvil

    private let applied = #"{"outcome":"applied","path":"Tareas/Pagar.md","hash":"\#(String(repeating: "b", count: 40))","text":"---\ntype: task\n---\n"}"#

    func testTaskOperationBodyAndAppliedReceipt() async throws {
        reply(200, applied)
        let body = MobileOperationBody(opId: "00000000-0000-0000-0000-000000000006", kind: "task", path: "Tareas/Pagar.md",
                                       baseHash: Fixture.hashA, text: "---\ntype: task\nstatus: done\n---\n", status: "done")
        let outcome = try await transport.send(body)
        XCTAssertEqual(outcome, .applied(ChangeReceipt(path: "Tareas/Pagar.md", hash: Fixture.hashB, text: "---\ntype: task\n---\n")))

        let request = try XCTUnwrap(http.requests.first)
        XCTAssertEqual(request.url?.path, "/api/mobile/operation")
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-kioku-key"), credential)
        XCTAssertNil(request.value(forHTTPHeaderField: "x-kioku-op"))
        let json = try bodyJSON(request)
        XCTAssertEqual(Set(json.keys), ["opId", "kind", "path", "baseHash", "text", "status"])
        XCTAssertEqual(json["kind"] as? String, "task")
        XCTAssertEqual(json["status"] as? String, "done")
        XCTAssertEqual(json["baseHash"] as? String, Fixture.hashA)
        XCTAssertFalse(String(decoding: request.httpBody!, as: UTF8.self).contains(credential))
    }

    func testEditOperationHasNoStatusAndIsDeterministic() async throws {
        reply(200, applied)
        let body = MobileOperationBody(opId: "00000000-0000-0000-0000-000000000007", kind: "edit", path: "Tareas/Pagar.md",
                                       baseHash: Fixture.hashA, text: "Texto", status: nil)
        _ = try await transport.send(body)
        _ = try await transport.send(body)
        XCTAssertNil(try bodyJSON(http.requests[0])["status"])
        XCTAssertEqual(http.requests[0].httpBody, http.requests[1].httpBody)
    }

    func testConflictResponseBecomesAConflictOutcome() async throws {
        reply(409, #"{"code":"mobile-conflict","error":"La nota cambió","result":{"outcome":"conflict","path":"Tareas/Pagar (conflicto móvil x).md","hash":"\#(Fixture.hashC)"}}"#)
        let body = MobileOperationBody(opId: "00000000-0000-0000-0000-000000000008", kind: "task", path: "Tareas/Pagar.md", baseHash: Fixture.hashA, text: "x", status: "done")
        let outcome = try await transport.send(body)
        XCTAssertEqual(outcome, .conflict(ChangeReceipt(path: "Tareas/Pagar (conflicto móvil x).md", hash: Fixture.hashC, text: nil)))
    }

    func testOther409AndMalformedResponses() async {
        let body = MobileOperationBody(opId: "00000000-0000-0000-0000-000000000009", kind: "task", path: "Tareas/Pagar.md", baseHash: Fixture.hashA, text: "x", status: "done")
        reply(409, #"{"error":"otra cosa"}"#)
        do { _ = try await transport.send(body); XCTFail() } catch { XCTAssertEqual(error as? ChangeFailure, .rejected("El Mac no ha aceptado este cambio (código 409).")) }
        reply(200, #"{"outcome":"applied","path":"Tareas/Pagar.md","hash":"corto"}"#)
        do { _ = try await transport.send(body); XCTFail() } catch { XCTAssertEqual(error as? ChangeFailure, .retryLater) }
        reply(200, "<html>")
        do { _ = try await transport.send(body); XCTFail() } catch { XCTAssertEqual(error as? ChangeFailure, .retryLater) }
    }

    // MARK: lectura de la nota base

    func testFetchNoteUsesTheHashFromTheNoteEndpoint() async throws {
        reply(200, #"{"path":"Tareas/Pagar.md","text":"---\ntype: task\n---\nHola","hash":"\#(Fixture.hashA)","note":{"title":"Pagar"},"backlinks":[],"outgoing":[]}"#)
        let snapshot = try await transport.fetchNote(path: "Tareas/Pagar.md")
        XCTAssertEqual(snapshot, NoteSnapshot(text: "---\ntype: task\n---\nHola", hash: Fixture.hashA))
        let request = try XCTUnwrap(http.requests.first)
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.url?.path, "/api/note")
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-kioku-key"), credential)
    }

    func testFetchNoteFailureMapping() async {
        reply(404)
        do { _ = try await transport.fetchNote(path: "Tareas/Pagar.md"); XCTFail() } catch {
            guard case .rejected = error as? ChangeFailure else { return XCTFail("\(error)") }
        }
        reply(401)
        do { _ = try await transport.fetchNote(path: "Tareas/Pagar.md"); XCTFail() } catch { XCTAssertEqual(error as? ChangeFailure, .unauthorized) }
        reply(503)
        do { _ = try await transport.fetchNote(path: "Tareas/Pagar.md"); XCTFail() } catch { XCTAssertEqual(error as? ChangeFailure, .retryLater) }
        reply(200, #"{"path":"Tareas/Pagar.md","text":"x"}"#) // sin hash no hay base fiable
        do { _ = try await transport.fetchNote(path: "Tareas/Pagar.md"); XCTFail() } catch { XCTAssertEqual(error as? ChangeFailure, .retryLater) }
    }

    func testNoteDataDecodesTheHash() throws {
        let with = try JSONDecoder().decode(NoteData.self, from: Data(#"{"path":"A.md","text":"x","hash":"\#(Fixture.hashA)"}"#.utf8))
        XCTAssertEqual(with.hash, Fixture.hashA)
        let without = try JSONDecoder().decode(NoteData.self, from: Data(#"{"path":"A.md","text":"x"}"#.utf8))
        XCTAssertNil(without.hash)
    }

    // MARK: sesión real (sin red)

    func testRealSessionKeepsCookiesOffAndSendsTheBodyOnce() async throws {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        StubURLProtocol.handler = { _ in .response(status: 200, headers: [:], body: Data("{}".utf8)) }
        let client = KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self]))
        try await client.postCapture(text: "idea", opId: "00000000-0000-0000-0000-00000000000a", connection: ConnectionFixture.connection)
        let request = try XCTUnwrap(StubURLProtocol.requests.first)
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-kioku-op"), "00000000-0000-0000-0000-00000000000a")
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-kioku-key"), credential)
        XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
        XCTAssertEqual(StubURLProtocol.bodies.first, Data(#"{"natural":true,"text":"idea"}"#.utf8))
    }

    func testRealSessionBlocksRedirectsOnWrites() async {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        StubURLProtocol.handler = { _ in .redirect(to: URL(string: "https://otro.example/api/capture")!) }
        let client = KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self]))
        do {
            try await client.postCapture(text: "idea", opId: "00000000-0000-0000-0000-00000000000b", connection: ConnectionFixture.connection)
            XCTFail("la redirección debía bloquearse")
        } catch {
            XCTAssertEqual(error as? ChangeFailure, .rejected(KiokuError.redirected.message))
        }
        XCTAssertEqual(StubURLProtocol.requests.count, 1, "no se siguió la redirección")
    }

    func testDeleteOperationSendsEmptyTextWithoutStatusAndAcceptsReceipt() async throws {
        reply(200, #"{"outcome":"applied","path":"Tareas/Pagar.md","hash":"\#(Fixture.hashA)"}"#)
        let body = MobileOperationBody(opId: "00000000-0000-0000-0000-00000000000d", kind: "delete",
                                       path: "Tareas/Pagar.md", baseHash: Fixture.hashA, text: "", status: nil)
        let outcome = try await transport.send(body)
        XCTAssertEqual(outcome, .applied(ChangeReceipt(path: "Tareas/Pagar.md", hash: Fixture.hashA, text: nil)))
        let request = try XCTUnwrap(http.requests.first)
        let json = try bodyJSON(request)
        XCTAssertEqual(json["kind"] as? String, "delete")
        XCTAssertEqual(json["text"] as? String, "")
        XCTAssertNil(json["status"])
        XCTAssertEqual(json["baseHash"] as? String, Fixture.hashA)
    }
}

/// Punto 4 (ronda 2): corte de sesión síncrono.
final class SessionTokenTests: XCTestCase {
    override func setUp() { StubURLProtocol.reset() }
    override func tearDown() { StubURLProtocol.reset() }

    func testInvalidateWaitsForAnInProgressStartAndThenNothingStarts() throws {
        let token = SessionToken()
        nonisolated(unsafe) var started = false
        nonisolated(unsafe) var invalidatedWhileStarting = false
        let entered = DispatchSemaphore(value: 0)
        let queue = DispatchQueue(label: "test", attributes: .concurrent)
        let group = DispatchGroup()
        queue.async(group: group) {
            try? token.perform {
                entered.signal()
                Thread.sleep(forTimeInterval: 0.15)    // «creando la tarea de red»
                started = true
            }
        }
        entered.wait()
        token.invalidate()                              // llega justo mientras se crea: espera a que termine
        invalidatedWhileStarting = started
        group.wait()
        XCTAssertTrue(invalidatedWhileStarting, "invalidar espera al bloqueo: o la petición se crea entera antes, o no se crea")
        XCTAssertThrowsError(try token.perform { XCTFail("no debe ejecutarse") })
        XCTAssertFalse(token.isValid)
    }

    func testAnInvalidatedSessionNeverCreatesTheNetworkTask() async {
        let transport = URLSessionTransport(protocolClasses: [StubURLProtocol.self])
        StubURLProtocol.handler = { _ in .response(status: 200, headers: [:], body: Data("{}".utf8)) }
        let request = URLRequest(url: URL(string: "https://mac.tail1234.ts.net/api/today")!)
        let live = SessionToken()
        let ok = try? await transport.send(request, token: live)
        XCTAssertEqual(ok?.1.statusCode, 200)
        XCTAssertEqual(StubURLProtocol.requests.count, 1)

        live.invalidate()
        do { _ = try await transport.send(request, token: live); XCTFail("la sesión terminó") } catch {
            XCTAssertTrue(error is SessionToken.Ended)
        }
        XCTAssertEqual(StubURLProtocol.requests.count, 1, "no salió ninguna petición más")
    }

    func testTheChangeTransportRefusesToSendOnceTheSessionIsInvalidated() async {
        let http = ScriptedHTTPTransport()
        http.handler = { _ in (200, [:], Data("{}".utf8)) }
        let token = SessionToken()
        var transport = KiokuChangeTransport(client: KiokuClient(transport: http), connection: ConnectionFixture.connection)
        transport.session = token
        try? await transport.capture(text: "a", opId: "00000000-0000-0000-0000-000000000001")
        XCTAssertEqual(http.requests.count, 1)
        token.invalidate()
        do { try await transport.capture(text: "b", opId: "00000000-0000-0000-0000-000000000002"); XCTFail() } catch {
            XCTAssertTrue(error is SessionToken.Ended)
        }
        do { _ = try await transport.fetchNote(path: "A.md"); XCTFail() } catch { XCTAssertTrue(error is SessionToken.Ended) }
        XCTAssertEqual(http.requests.count, 1)
    }
}

