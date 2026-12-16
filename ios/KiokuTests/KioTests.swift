import XCTest
@testable import Kioku

final class KioTests: XCTestCase {
    @MainActor
    func testStreamingAskDeliversProgressThenFinalReplyAcrossUTF8Chunks() async throws {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        let connection = StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "device",
                                          deviceName: "iPhone", credential: String(repeating: "e", count: 64))
        let fixture = """
        {"type":"status","label":"Buscando en tus notas…"}

        {"type":"delta","text":"Una brújula"}
        {"type":"done","answer":"Una brújula y un mapa","reads":["Mapa.md"],"actions":[]}

        """
        let bytes = Data(fixture.utf8)
        let split = try XCTUnwrap(bytes.firstIndex(of: 0xc3)) + 1
        let headers = ["Content-Type": "application/x-ndjson; charset=utf-8"]
        StubURLProtocol.handler = { _ in .chunks(headers: headers, [bytes.prefix(split), bytes.dropFirst(split)]) }
        let client = KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self]))
        var updates: [String] = []
        let reply = try await client.askAssistant(body: Data("{}".utf8), connection: connection, token: SessionToken()) {
            switch $0 {
            case .status(let label): updates.append(label)
            case .delta(let text): updates.append(text)
            }
        }
        XCTAssertEqual(updates, ["Buscando en tus notas…", "Una brújula"])
        XCTAssertEqual(reply.answer, "Una brújula y un mapa")
        XCTAssertEqual(reply.reads, ["Mapa.md"])
        XCTAssertEqual(StubURLProtocol.requests.count, 1)
        XCTAssertEqual(StubURLProtocol.requests.first?.value(forHTTPHeaderField: "Accept"), "application/x-ndjson")
    }

    @MainActor
    func testStreamingAskRequiresFinalConfirmationAndDoesNotRetry() async throws {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        let connection = StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "device",
                                          deviceName: "iPhone", credential: String(repeating: "e", count: 64))
        let headers = ["Content-Type": "application/x-ndjson"]
        let partial = Data((#"{"type":"delta","text":"Respuesta provisional"}"# + "\n").utf8)
        let scopeChanged = Data((#"{"type":"error","status":409}"# + "\n").utf8)
        let client = KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self]))
        for (chunks, expectation) in [([partial], KiokuError.badResponse as Error), ([partial, scopeChanged], KioClientError.privacyChanged as Error)] {
            StubURLProtocol.handler = { _ in .chunks(headers: headers, chunks) }
            do {
                _ = try await client.askAssistant(body: Data("{}".utf8), connection: connection, token: SessionToken()) { _ in }
                XCTFail("Una respuesta provisional nunca vale como final")
            } catch {
                XCTAssertEqual(error as? KiokuError, expectation as? KiokuError)
                XCTAssertEqual(error as? KioClientError, expectation as? KioClientError)
            }
        }
        XCTAssertEqual(StubURLProtocol.requests.count, 2)
    }

    func testAskUsesAuthenticatedNoRetryRequestWithLongTimeout() async throws {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        let credential = String(repeating: "c", count: 64)
        let origin = try XCTUnwrap(ServerOrigin(host: "mac.tail1234.ts.net"))
        let connection = StoredConnection(origin: origin, deviceID: "device", deviceName: "iPhone", credential: credential)
        let token = SessionToken()
        StubURLProtocol.handler = { request in
            .response(status: 200, headers: [:], body: Data(#"{"answer":"Hola","reads":[],"actions":[]}"#.utf8))
        }
        let body = Data(#"{"message":"¿Qué hago?","conversation":"id"}"#.utf8)
        let data = try await KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self]))
            .assistantRequest(path: "/api/assistant/ask", body: body,
                              connection: connection, token: token, timeout: KiokuClient.assistantResponseTimeout)
        XCTAssertFalse(data.isEmpty)
        let request = try XCTUnwrap(StubURLProtocol.requests.first)
        XCTAssertEqual(request.url?.path, "/api/assistant/ask")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.timeoutInterval, 22 * 60)
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-kioku-key"), credential)
        XCTAssertEqual(StubURLProtocol.bodies.first, body)
    }

    func testAsk409ReportsPrivacyScopeChange() async {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        let connection = StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "device",
                                          deviceName: "iPhone", credential: String(repeating: "d", count: 64))
        StubURLProtocol.handler = { _ in .response(status: 409, headers: [:], body: Data()) }
        do {
            _ = try await KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self]))
                .assistantRequest(path: "/api/assistant/ask", body: Data("{}".utf8),
                                  connection: connection, token: SessionToken(), timeout: 150)
            XCTFail("Un 409 debe exigir volver a preguntar")
        } catch {
            XCTAssertTrue(error is KioClientError)
        }
    }

    func testAssistantPostRejectsReadRoutesAndOversizedResponse() async throws {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        let connection = StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "device",
                                          deviceName: "iPhone", credential: String(repeating: "f", count: 64))
        let client = KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self]))
        do {
            _ = try await client.assistantRequest(path: "/api/assistant/actions", body: Data("{}".utf8),
                                                  connection: connection, token: SessionToken())
            XCTFail("Las lecturas solo deben usar KiokuEndpoint")
        } catch { XCTAssertEqual(error as? KiokuError, .invalidRequest) }
        XCTAssertTrue(StubURLProtocol.requests.isEmpty)

        StubURLProtocol.handler = { _ in
            .response(status: 200, headers: [:], body: Data(repeating: 0, count: KiokuEndpoint.maxResponseBytes + 1))
        }
        do {
            _ = try await client.assistantRequest(path: "/api/assistant/undo", body: Data("{}".utf8),
                                                  connection: connection, token: SessionToken())
            XCTFail("La respuesta excesiva debe rechazarse")
        } catch { XCTAssertEqual(error as? KiokuError, .tooLarge) }
    }

    func testAssistantSourcesMustBeValidNotePaths() throws {
        let data = Data(#"{"answer":"Listo","reads":["Diario/Hoy.md","../Privado.md","/absoluta.md"],"actions":[]}"#.utf8)
        let reply = try JSONDecoder().decode(KioReply.self, from: data)
        XCTAssertEqual(reply.reads?.filter(KiokuEndpoint.isValidNotePath), ["Diario/Hoy.md"])
    }

    func testActionsDecodeMobileUndoContract() throws {
        let data = Data(#"[{"id":"0123456789ABCDEFGHJKLMNPQR","ts":"2026-12-16T10:00:00.000Z","summary":"Actualizó una nota","tool":"edit_note","files":[{"path":"Notas/A.md","beforeText":null,"afterHash":null}]}]"#.utf8)
        let actions = try JSONDecoder().decode([KioAction].self, from: data)
        XCTAssertEqual(actions.first?.summary, "Actualizó una nota")
        XCTAssertNil(actions.first?.undone)
    }

    @MainActor
    func testCannotSendBeforeAvailabilityAndProviderAreKnown() async {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        let connection = StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "device",
                                          deviceName: "iPhone", credential: String(repeating: "e", count: 64))
        let session = ConnectionModel(store: InMemoryCredentialStore(connection),
                                      client: KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self])))
        session.start()
        let kio = KioModel(connection: session)
        kio.draft = "Pregunta pendiente"
        kio.attach(path: "Notas/Referencia.md")
        await kio.send(consent: .once)
        XCTAssertFalse(kio.metadataLoaded)
        XCTAssertEqual(kio.draft, "Pregunta pendiente")
        XCTAssertEqual(kio.attachedPath, "Notas/Referencia.md")
        XCTAssertEqual(kio.revision, 0)
        XCTAssertTrue(StubURLProtocol.requests.isEmpty)
    }

    @MainActor
    func testAssistantErrorResponseNeverContainsRequestData() {
        let message = KioModel.errorMessage(KiokuError.unreachable)
        XCTAssertTrue(message.contains("No sabemos si Kio recibió el mensaje"))
        XCTAssertFalse(message.contains("token"))
    }

    @MainActor
    func testPastConversationsAreListedAndReopened() async {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        let connection = StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "device",
                                          deviceName: "iPhone", credential: String(repeating: "e", count: 64))
        let session = ConnectionModel(store: InMemoryCredentialStore(connection),
                                      client: KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self])))
        session.start()
        let kio = KioModel(connection: session)
        StubURLProtocol.handler = { request in
            let body: String
            switch request.url?.path {
            case "/api/assistant/conversations":
                body = #"[{"id":"mobile:abc:c1","title":"Hola","updatedAt":"2026-12-16T10:00:00.000Z","count":2}]"#
            case "/api/assistant/conversation":
                body = #"{"id":"mobile:abc:c1","title":"Hola","messages":[{"id":"m1","role":"user","text":"Hola","ts":"2026-12-16T10:00:00.000Z"},{"id":"m2","role":"assistant","text":"Buenas","ts":"2026-12-16T10:00:01.000Z","reads":["Notas/A.md","../fuera.md"]}]}"#
            default: body = "[]"
            }
            return .response(status: 200, headers: [:], body: Data(body.utf8))
        }

        await kio.loadConversations()
        XCTAssertEqual(kio.conversations.map(\.id), ["mobile:abc:c1"])
        XCTAssertEqual(kio.conversations.first?.title, "Hola")

        await kio.open("mobile:abc:c1")
        XCTAssertEqual(kio.messages.map(\.text), ["Hola", "Buenas"])
        XCTAssertEqual(kio.messages.map(\.fromAssistant), [false, true])
        XCTAssertEqual(kio.messages.last?.sources, ["Notas/A.md"], "solo rutas de nota válidas")
        XCTAssertEqual(kio.conversationID, "mobile:abc:c1")
        let opened = StubURLProtocol.requests.last { $0.url?.path == "/api/assistant/conversation" }
        XCTAssertEqual(opened?.url?.query, "id=mobile%3Aabc%3Ac1")
    }
}
