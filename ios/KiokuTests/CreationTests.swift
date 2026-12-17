import XCTest
@testable import Kioku

final class CreationTests: XCTestCase {
    private let credential = String(repeating: "c0", count: 32)
    private var connection: StoredConnection {
        StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "device", deviceName: "iPhone", credential: credential)
    }

    override func setUp() { StubURLProtocol.reset() }
    override func tearDown() { StubURLProtocol.reset() }

    private func creator(onUnauthorized: @escaping @MainActor () -> Void = {}) -> CreationClient {
        CreationClient(client: KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self])),
                       connection: connection, token: SessionToken(), onUnauthorized: onUnauthorized)
    }

    func testCreateNoteUsesEndpointAndPayloadAndReturnsValidatedPath() async throws {
        StubURLProtocol.handler = { _ in
            .response(status: 200, headers: [:], body: Data(#"{"path":"Notas/Idea.md","title":"Idea"}"#.utf8))
        }
        let path = try await creator().createNote(title: " Idea ", body: "cuerpo")
        XCTAssertEqual(path, "Notas/Idea.md")
        let request = try XCTUnwrap(StubURLProtocol.requests.first)
        XCTAssertEqual(request.url?.path, "/api/note/create")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-kioku-key"), credential)
        XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: StubURLProtocol.bodies[0]) as? [String: String])
        XCTAssertEqual(body, ["title": "Idea", "type": "note", "body": "cuerpo"])
    }

    @MainActor
    func testUnauthorizedRevokesAndDoesNotRetry() async {
        var revoked = false
        StubURLProtocol.handler = { _ in .response(status: 401, headers: [:], body: Data(#"{"error":"sesión caducada"}"#.utf8)) }
        do {
            _ = try await creator { revoked = true }.createNote(title: "Nota", body: "")
            XCTFail("Debería rechazar el acceso")
        } catch { XCTAssertEqual(error as? CreationClient.Failure, .unauthorized) }
        XCTAssertTrue(revoked)
        XCTAssertEqual(StubURLProtocol.requests.count, 1)
    }

    func testInvalidReturnedPathIsNotAccepted() async {
        StubURLProtocol.handler = { _ in
            .response(status: 200, headers: [:], body: Data(#"{"path":"../privado.md"}"#.utf8))
        }
        do {
            _ = try await creator().createNote(title: "Nota", body: "")
            XCTFail("No debe aceptar rutas inválidas")
        } catch { XCTAssertEqual(error as? CreationClient.Failure, .outcomeUnknown) }
        XCTAssertEqual(StubURLProtocol.requests.count, 1)
    }

    func testValidationDoesNotSendRequest() async {
        do {
            _ = try await creator().createNote(title: " \n ", body: "")
            XCTFail("Debe validar el título")
        } catch { XCTAssertEqual(error as? CreationClient.Failure, .invalid) }
        XCTAssertTrue(StubURLProtocol.requests.isEmpty)
    }

    // MARK: captura natural

    private func ask(_ text: String = " Mueve la cita al viernes ") async throws -> KioReply {
        try await KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self]))
            .askCapture(message: text, conversation: "hilo", connection: connection, token: SessionToken())
    }

    func testCaptureSendsOneNaturalTurnAndKeepsTheThread() async throws {
        StubURLProtocol.handler = { _ in .response(status: 200, headers: [:], body: Data(#"{"answer":"¿Cuál de las dos?"}"#.utf8)) }
        let reply = try await ask()
        XCTAssertEqual(reply.answer, "¿Cuál de las dos?")
        XCTAssertEqual(StubURLProtocol.requests.map { $0.url?.path }, ["/api/assistant/ask"])
        XCTAssertEqual(try JSONSerialization.jsonObject(with: StubURLProtocol.bodies[0]) as? [String: String],
                       ["message": "Mueve la cita al viernes", "conversation": "hilo", "surface": "capture"])
    }

    func testCaptureOnlyFallsBackWhenKioNeverStarted() async {
        for (status, body, expected) in [
            (503, #"{"code":"capture_unavailable"}"#, CaptureAskFailure.captureUnavailable),
            (503, "{}", .unavailable), (502, #"{"error":"Se cortó"}"#, .uncertain), (200, "no es JSON", .uncertain),
        ] {
            StubURLProtocol.reset()
            StubURLProtocol.handler = { _ in .response(status: status, headers: [:], body: Data(body.utf8)) }
            do { _ = try await ask(); XCTFail("Debería fallar con \(status)") }
            catch { XCTAssertEqual(error as? CaptureAskFailure, expected) }
            XCTAssertEqual(StubURLProtocol.requests.count, 1)
        }
    }

    @MainActor
    func testCaptureQueuesLiteralTextOnlyWhenItIsSafe() async throws {
        let engine = try JSONDecoder().decode(KioEngine.self, from: Data(#"{"model":"local","local":true,"origin":null}"#.utf8))
        var queued: [String] = []
        func submit(_ failure: CaptureAskFailure) async -> CaptureModel.Outcome? {
            await CaptureModel(loadEngine: { engine }, ask: { _ in throw failure })
                .submit("Comprar leche", offline: false) { queued.append($0); return true }
        }
        let unavailable = await submit(.captureUnavailable)
        XCTAssertEqual(unavailable, .queued)
        let uncertain = await submit(.uncertain)
        XCTAssertNil(uncertain)
        XCTAssertEqual(queued, ["Comprar leche"])
    }
}
