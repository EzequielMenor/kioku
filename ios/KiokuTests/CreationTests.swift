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

    func testInvalidReturnedPathIsNotAccepted() async throws {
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

    func testQuickCaptureSendsLiteralTextWithOperationID() async throws {
        StubURLProtocol.handler = { _ in .response(status: 200, headers: [:], body: Data(#"{"ok":true}"#.utf8)) }
        let client = KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self]))
        let id = UUID().uuidString.lowercased()
        try await client.postQuickCapture(text: "t Llamar a Marta", opId: id, connection: connection, token: SessionToken())
        let request = try XCTUnwrap(StubURLProtocol.requests.first)
        XCTAssertEqual(request.url?.path, "/api/mobile/quick-capture")
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-kioku-op"), id)
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-kioku-key"), credential)
        XCTAssertEqual(try JSONSerialization.jsonObject(with: StubURLProtocol.bodies[0]) as? [String: String],
                       ["text": "t Llamar a Marta"])
    }

    func testOlderMacDoesNotReceiveCaptureOnAnotherEndpoint() async {
        StubURLProtocol.handler = { _ in .response(status: 404, headers: [:], body: Data()) }
        let client = KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self]))
        do {
            try await client.postQuickCapture(text: "Idea", opId: UUID().uuidString, connection: connection, token: SessionToken())
            XCTFail("El Mac anterior no confirmó la captura")
        } catch ChangeFailure.rejected(let message) {
            XCTAssertTrue(message.contains("Actualiza Kioku en el Mac"))
        } catch { XCTFail("Error inesperado: \(error)") }
        XCTAssertEqual(StubURLProtocol.requests.map { $0.url?.path }, ["/api/mobile/quick-capture"])
    }
}

@MainActor
final class CaptureModelTests: XCTestCase {
    func testClosesAfterLocalSaveAndKeepsDraftAndIDIfSaveFails() async {
        let store = DraftStore(files: nil)
        let first = CaptureModel()
        first.restore(from: store)
        first.update("  Comprar leche\n ")
        var operation: String?
        let failed = await first.save(confirmed: false) { _, id in operation = id; return false }
        XCTAssertFalse(failed)
        XCTAssertTrue(first.saveFailed)
        XCTAssertEqual(store.text(DraftStore.Key.capture), "  Comprar leche\n ")

        let reopened = CaptureModel()
        reopened.restore(from: store)
        let saved = await reopened.save(confirmed: false) { text, id in
            XCTAssertEqual(text, "Comprar leche")
            XCTAssertEqual(id, operation)
            return true
        }
        XCTAssertTrue(saved)
        XCTAssertNil(store.draft(DraftStore.Key.capture))
    }

    func testLegacyUncertainDraftRequiresConfirmation() async {
        let store = DraftStore(files: nil)
        store.save("Esta cita", for: DraftStore.Key.capture, context: ["state": "sending"])
        let model = CaptureModel()
        model.restore(from: store)
        XCTAssertTrue(model.needsReview)
        let unconfirmed = await model.save(confirmed: false) { _, _ in
            XCTFail("Podría duplicar una captura de la versión anterior")
            return true
        }
        XCTAssertFalse(unconfirmed)
        let confirmed = await model.save(confirmed: true) { _, _ in true }
        XCTAssertTrue(confirmed)
    }
}
