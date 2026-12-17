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

    // MARK: - Respuestas que siguen en el Mac al salir de la app

    /// Mac simulado: la consulta se corta a medias y la conversación responde lo que diga `stored`.
    @MainActor
    private func interruptedKio(defaults: UserDefaults, stored: @escaping (_ turn: String, _ read: Int) -> StubURLProtocol.Reply) -> KioModel {
        let connection = StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "device",
                                          deviceName: "iPhone", credential: String(repeating: "e", count: 64))
        let session = ConnectionModel(store: InMemoryCredentialStore(connection),
                                      client: KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self])))
        session.start()
        var turn = "t-guardado"
        var reads = 0
        StubURLProtocol.handler = { request in
            func json(_ body: String) -> StubURLProtocol.Reply { .response(status: 200, headers: [:], body: Data(body.utf8)) }
            switch request.url?.path {
            case "/api/assistant/status": return json(#"{"ok":true}"#)
            case "/api/assistant/engine": return json(#"{"model":"local","local":true}"#)
            case "/api/assistant/ask":
                let body = try? JSONSerialization.jsonObject(with: StubURLProtocol.bodies.last ?? Data()) as? [String: String]
                turn = body?["turn"] ?? ""
                return .chunks(headers: ["Content-Type": "application/x-ndjson"], [Data((#"{"type":"delta","text":"A medi"}"# + "\n").utf8)])
            case "/api/assistant/conversation":
                reads += 1
                return stored(turn, reads)
            default: return json("[]")
            }
        }
        return KioModel(connection: session, defaults: defaults, recoveryPause: .milliseconds(5))
    }

    private static func conversation(_ turn: String, pending: Bool, reply: String? = nil) -> StubURLProtocol.Reply {
        let user = #"{"id":"m1","role":"user","text":"crea tarea","turn":"\#(turn)"}"#
        let messages = ([user] + (reply.map { [$0] } ?? [])).joined(separator: ",")
        return .response(status: 200, headers: [:], body: Data(#"{"id":"mobile:abc:c1","pending":\#(pending),"messages":[\#(messages)]}"#.utf8))
    }

    private static func reply(_ turn: String, failed: Bool = false) -> String {
        #"{"id":"m2","role":"assistant","text":"Tarea creada","turn":"\#(turn)","error":\#(failed),"reads":[],"actions":[{"id":"A1","ts":"2026-12-17T10:00:00Z","summary":"Creó una tarea","tool":"create_task"}]}"#
    }

    private func emptyDefaults(_ name: String = #function) -> UserDefaults {
        let defaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        return defaults
    }

    @MainActor
    func testReplyInterruptedByLeavingTheAppIsCollectedWithoutResending() async {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        let defaults = emptyDefaults()
        let kio = interruptedKio(defaults: defaults) { turn, read in
            switch read {
            case 1: return .failure(URLError(.notConnectedToInternet)) // la red tarda en volver
            case 2: return Self.conversation(turn, pending: true)
            default: return Self.conversation(turn, pending: false, reply: Self.reply(turn))
            }
        }
        await kio.refresh()
        kio.draft = "crea tarea"
        await kio.send()
        XCTAssertEqual(kio.messages.map(\.text), ["crea tarea", "Tarea creada"])
        XCTAssertNil(kio.messages.last?.recoverableDraft)
        XCTAssertEqual(kio.actions.map(\.id), ["A1"])
        XCTAssertEqual(kio.available, true)
        XCTAssertFalse(kio.busy)
        XCTAssertEqual(StubURLProtocol.requests.filter { $0.httpMethod == "POST" }.count, 1)
        XCTAssertNil(defaults.data(forKey: "kioPendingTurn"))
    }

    @MainActor
    func testMacRestartedOrFailedTurnOffersTheTextBack() async {
        for failed in [false, true] {
            StubURLProtocol.reset()
            defer { StubURLProtocol.reset() }
            let kio = interruptedKio(defaults: emptyDefaults()) { turn, _ in
                Self.conversation(turn, pending: false, reply: failed ? Self.reply(turn, failed: true) : nil)
            }
            await kio.refresh()
            kio.draft = "crea tarea"
            await kio.send()
            XCTAssertEqual(kio.messages.count, 2)
            XCTAssertEqual(kio.messages.last?.recoverableDraft?.text, "crea tarea")
            XCTAssertTrue(kio.messages.last?.text.contains(failed ? "Antes de fallar" : "se cerró en el Mac") == true)
            XCTAssertEqual(kio.actions.count, failed ? 1 : 0)
            XCTAssertFalse(kio.busy)
        }
    }

    @MainActor
    func testReopeningTheClosedAppReturnsToThePendingConversation() async throws {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        let defaults = emptyDefaults()
        let pending = KioPendingTurn(conversation: "c1", turn: "t-guardado", sentAt: Date())
        defaults.set(try JSONEncoder().encode(pending), forKey: "kioPendingTurn")
        let kio = interruptedKio(defaults: defaults) { turn, read in
            Self.conversation(turn, pending: read < 3, reply: read < 3 ? nil : Self.reply(turn))
        }
        await kio.refresh()
        XCTAssertEqual(kio.messages.map(\.text), ["crea tarea", "Tarea creada"])
        XCTAssertEqual(kio.conversationID, "mobile:abc:c1")
        XCTAssertFalse(kio.busy)
        XCTAssertNil(defaults.data(forKey: "kioPendingTurn"))
        XCTAssertTrue(StubURLProtocol.requests.allSatisfy { $0.httpMethod == "GET" })
    }
}
