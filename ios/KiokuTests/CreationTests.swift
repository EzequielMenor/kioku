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

    func testCreateTaskEncodesOptionalDueDate() async throws {
        StubURLProtocol.handler = { _ in
            .response(status: 200, headers: [:], body: Data(#"{"path":"Tareas/Hacer.md","title":"Hacer"}"#.utf8))
        }
        let calendar = Calendar.current
        let due = calendar.date(from: DateComponents(year: 2027, month: 4, day: 5))!
        let path = try await creator().createTask(title: "Hacer", due: due)
        XCTAssertEqual(path, "Tareas/Hacer.md")
        XCTAssertEqual(StubURLProtocol.requests.first?.url?.path, "/api/task/create")
        XCTAssertEqual(try JSONSerialization.jsonObject(with: StubURLProtocol.bodies[0]) as? [String: String],
                       ["title": "Hacer", "due": "2027-04-05"])
    }

    func testTaskWithoutDueOmitsField() async throws {
        StubURLProtocol.handler = { _ in
            .response(status: 200, headers: [:], body: Data(#"{"path":"Tareas/H.md"}"#.utf8))
        }
        _ = try await creator().createTask(title: "H", due: nil)
        XCTAssertEqual(try JSONSerialization.jsonObject(with: StubURLProtocol.bodies[0]) as? [String: String], ["title": "H"])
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
            _ = try await creator().createTask(title: "Tarea", due: nil)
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
}
