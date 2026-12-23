import XCTest
@testable import Kioku

final class CaptureConvertTests: XCTestCase {
    private let credential = ConnectionFixture.credential
    private var connection: StoredConnection { ConnectionFixture.connection }

    override func setUp() { StubURLProtocol.reset() }
    override func tearDown() { StubURLProtocol.reset() }

    private func converter(token: SessionToken = SessionToken(),
                           onUnauthorized: @escaping @MainActor () -> Void = {}) -> CreationClient {
        CreationClient(client: KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self])),
                       connection: connection, token: token, onUnauthorized: onUnauthorized)
    }

    private func reply(_ status: Int, _ body: String = "{}") {
        StubURLProtocol.handler = { _ in .response(status: status, headers: [:], body: Data(body.utf8)) }
    }

    // MARK: contrato POST /api/capture/convert

    func testConvertCaptureSendsPathKindAndTitleAndReturnsValidatedPath() async throws {
        reply(200, #"{"path":"Tareas/Llamar a Marta.md"}"#)
        let path = try await converter().convertCapture(path: "Bandeja/Llamar a Marta.md", kind: .task, title: "  Llamar a Marta  ")
        XCTAssertEqual(path, "Tareas/Llamar a Marta.md")
        let request = try XCTUnwrap(StubURLProtocol.requests.first)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.absoluteString, "https://mac.tail1234.ts.net/api/capture/convert")
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-kioku-key"), credential)
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
        XCTAssertNil(request.value(forHTTPHeaderField: "x-kioku-op"), "la conversión directa no es una operación de la cola")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: StubURLProtocol.bodies[0]) as? [String: String])
        XCTAssertEqual(body, ["path": "Bandeja/Llamar a Marta.md", "kind": "task", "title": "Llamar a Marta"])
    }

    func testConvertCaptureValidatesWithoutSending() async {
        let cases: [(String, String)] = [
            ("Bandeja/Captura.md", "   "),
            ("Bandeja/Captura.md", String(repeating: "a", count: 121)),
            ("Bandeja/Captura.md", "mal\ntítulo"),
            ("Bandeja/Captura.md", "mal\ttitulo"),
            ("../Privado/Captura.md", "Válido"),
            ("Bandeja/Captura.txt", "Válido"),
        ]
        for (path, title) in cases {
            do {
                _ = try await converter().convertCapture(path: path, kind: .note, title: title)
                XCTFail("Debe rechazar \(path) / \(title)")
            } catch { XCTAssertEqual(error as? CreationClient.Failure, .invalid) }
        }
        XCTAssertTrue(StubURLProtocol.requests.isEmpty)
    }

    func testConvertCaptureShowsPrivacyMessageAndKeepsCaptureWhenRejected() async {
        reply(403, #"{"error":"Esa carpeta es privada y no se toca desde el móvil"}"#)
        do {
            _ = try await converter().convertCapture(path: "Bandeja/Captura.md", kind: .task, title: "Tarea")
            XCTFail("Debe rechazar una carpeta privada")
        } catch let failure as CreationClient.Failure {
            guard case .rejected(let message) = failure else { return XCTFail("Fallo inesperado: \(failure)") }
            XCTAssertEqual(message, "Esa carpeta es privada y no se toca desde el móvil")
            XCTAssertFalse(message.contains("Tareas/"))
        } catch { XCTFail("Fallo inesperado: \(error)") }
    }

    func testConvertCaptureMapsMissingMacOfolderRouteAndServerErrors() async {
        reply(404, #"{"error":"No existe"}"#)
        do {
            _ = try await converter().convertCapture(path: "Bandeja/Captura.md", kind: .note, title: "Nota")
            XCTFail("Debe explicar el 404")
        } catch let failure as CreationClient.Failure {
            XCTAssertEqual(failure, .rejected("No se pudo convertir: la captura ya no está disponible o Kioku necesita actualizarse en el Mac."))
        } catch { XCTFail("Fallo inesperado: \(error)") }

        reply(400, #"{"error":"Solo se pueden convertir capturas de la Bandeja"}"#)
        do {
            _ = try await converter().convertCapture(path: "Bandeja/Captura.md", kind: .note, title: "Nota")
            XCTFail("Debe mostrar el error del Mac")
        } catch { XCTAssertEqual(error as? CreationClient.Failure, .rejected("Solo se pueden convertir capturas de la Bandeja")) }

        StubURLProtocol.handler = { _ in .failure(URLError(.cannotConnectToHost)) }
        do {
            _ = try await converter().convertCapture(path: "Bandeja/Captura.md", kind: .task, title: "Tarea")
            XCTFail("Sin red no se pudo confirmar")
        } catch { XCTAssertEqual(error as? CreationClient.Failure, .outcomeUnknown) }
    }

    @MainActor
    func testConvertCaptureUnauthorizedRevokesAndDoesNotRetry() async {
        var revoked = false
        reply(401, #"{"error":"No existe"}"#)
        do {
            _ = try await converter { revoked = true }.convertCapture(path: "Bandeja/Captura.md", kind: .task, title: "Tarea")
            XCTFail("Debe retirar el acceso")
        } catch { XCTAssertEqual(error as? CreationClient.Failure, .unauthorized) }
        XCTAssertTrue(revoked)
        XCTAssertEqual(StubURLProtocol.requests.count, 1)
    }

    // MARK: modelo de la ficha

    @MainActor
    func testModelValidatesTitleAndOnlyConvertsAfterConfirmation() async {
        let model = CaptureConvertModel(initialTitle: "  Llamar a Marta  ")
        XCTAssertEqual(model.trimmedTitle, "Llamar a Marta")
        XCTAssertTrue(model.canConfirm)

        model.title = "   "
        XCTAssertFalse(model.canConfirm)
        XCTAssertEqual(model.lengthProblem, "Escribe un título para la conversión.")
        let notConfirmed = await model.confirm { XCTFail("No debe convertir sin título"); return "x" }
        XCTAssertNil(notConfirmed)
        XCTAssertTrue(StubURLProtocol.requests.isEmpty)

        model.title = String(repeating: "a", count: 121)
        XCTAssertFalse(model.canConfirm)
        XCTAssertEqual(model.lengthProblem, "El título admite hasta 120 caracteres.")

        model.title = "mal\nnombre"
        XCTAssertFalse(model.canConfirm)
        XCTAssertEqual(model.lengthProblem, "El título no puede llevar caracteres de control.")
    }

    @MainActor
    func testModelConvertsAndKeepsErrorOnFailure() async {
        StubURLProtocol.handler = { _ in
            .response(status: 403, headers: [:], body: Data(#"{"error":"Esa carpeta es privada y no se toca desde el móvil"}"#.utf8))
        }
        let model = CaptureConvertModel(initialTitle: "Llamar a Marta", kind: .task)
        let failed = await model.confirm { try await converter().convertCapture(path: "Bandeja/Captura.md", kind: model.kind, title: model.trimmedTitle) }
        XCTAssertNil(failed)
        XCTAssertEqual(model.error, "Esa carpeta es privada y no se toca desde el móvil")
        XCTAssertFalse(model.sending)

        StubURLProtocol.handler = { _ in
            .response(status: 200, headers: [:], body: Data(#"{"path":"Notas/Llamar a Marta.md"}"#.utf8))
        }
        model.kind = .note
        let converted = await model.confirm { try await converter().convertCapture(path: "Bandeja/Captura.md", kind: model.kind, title: model.trimmedTitle) }
        XCTAssertEqual(converted, "Notas/Llamar a Marta.md")
        XCTAssertNil(model.error)
        XCTAssertFalse(model.sending)
        let last = try! XCTUnwrap(JSONSerialization.jsonObject(with: StubURLProtocol.bodies.last!) as? [String: String])
        XCTAssertEqual(last["kind"], "note")
        XCTAssertEqual(last["title"], "Llamar a Marta")
    }
}
