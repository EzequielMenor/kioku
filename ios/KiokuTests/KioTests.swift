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
        {"type":"status","label":"Esperando al modelo…","activity":"Buscando en tus notas…"}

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
            case .status(let label, let activity): updates.append(activity.map { "\(label) · \($0)" } ?? label)
            case .delta(let text): updates.append(text)
            }
        }
        XCTAssertEqual(updates, ["Buscando en tus notas…", "Esperando al modelo… · Buscando en tus notas…", "Una brújula"])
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

    // MARK: - Cierre de la app, borrador, nota, Detener y mensajes largos

    @MainActor
    private func testSession(_ handler: @escaping (URLRequest) -> StubURLProtocol.Reply) -> ConnectionModel {
        StubURLProtocol.handler = handler
        let connection = StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "device",
                                          deviceName: "iPhone", credential: String(repeating: "e", count: 64))
        let session = ConnectionModel(store: InMemoryCredentialStore(connection),
                                      client: KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self])))
        session.start()
        return session
    }

    @MainActor
    func testDraftAndAttachedNoteSurviveClosingTheApp() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("kio-draft-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }
        let files = LocalDataStore(root: directory).makeFiles()
        let store = DraftStore(files: files)
        let session = testSession { _ in .response(status: 200, headers: [:], body: Data("[]".utf8)) }
        let kio = KioModel(connection: session, defaults: emptyDefaults("draft-first"))
        kio.useDraftStore(store)
        kio.draft = "Borrador para después"
        kio.attach(path: "Notas/Referencia.md")
        // Al reabrir la app se crean de nuevo el almacén y el modelo, y se vuelven a cargar del disco.
        let reopened = KioModel(connection: session, defaults: emptyDefaults("draft-second"))
        reopened.useDraftStore(DraftStore(files: files))
        XCTAssertEqual(reopened.draft, "Borrador para después")
        XCTAssertEqual(reopened.attachedPath, "Notas/Referencia.md")
    }

    @MainActor
    func testOpeningSavedConversationKeepsTheDraft() async {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        let session = testSession { request in
            let body = request.url?.path == "/api/assistant/conversation"
                ? #"{"id":"mobile:abc:c1","messages":[{"id":"m1","role":"user","text":"Hola"}]}"#
                : "[]"
            return .response(status: 200, headers: [:], body: Data(body.utf8))
        }
        let kio = KioModel(connection: session, defaults: emptyDefaults())
        kio.draft = "borrador importante"
        kio.attach(path: "Notas/Referencia.md")
        await kio.open("mobile:abc:c1")
        XCTAssertEqual(kio.messages.map(\.text), ["Hola"])
        XCTAssertEqual(kio.draft, "borrador importante", "abrir otra conversación no borra lo escrito")
        XCTAssertEqual(kio.attachedPath, "Notas/Referencia.md")
    }

    @MainActor
    func testClosingTheAppReturnsToTheConversationYouWereIn() async {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        let defaults = emptyDefaults()
        let session = testSession { request in
            let body: String
            switch request.url?.path {
            case "/api/assistant/status": body = #"{"ok":true}"#
            case "/api/assistant/engine": body = #"{"model":"local","local":true}"#
            case "/api/assistant/conversation":
                body = #"{"id":"mobile:abc:c1","messages":[{"id":"m1","role":"user","text":"Hola"},{"id":"m2","role":"assistant","text":"Buenas"}]}"#
            default: body = "[]"
            }
            return .response(status: 200, headers: [:], body: Data(body.utf8))
        }
        let first = KioModel(connection: session, defaults: defaults)
        await first.open("mobile:abc:c1")
        XCTAssertEqual(first.messages.map(\.text), ["Hola", "Buenas"])
        // Otra instancia, como al cerrar y abrir la app: vuelve a la conversación guardada sin tocar el borrador.
        let reopened = KioModel(connection: session, defaults: defaults)
        await reopened.refresh()
        XCTAssertEqual(reopened.conversationID, "mobile:abc:c1")
        XCTAssertEqual(reopened.messages.map(\.text), ["Hola", "Buenas"])
        XCTAssertTrue(StubURLProtocol.requests.contains { $0.url?.path == "/api/assistant/conversation" })
    }

    @MainActor
    func testNoteReferenceIsShownAsLabelButStillSentToTheMac() async throws {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        var storedReply = false
        let session = testSession { request in
            func json(_ body: String) -> StubURLProtocol.Reply { .response(status: 200, headers: [:], body: Data(body.utf8)) }
            switch request.url?.path {
            case "/api/assistant/status": return json(#"{"ok":true}"#)
            case "/api/assistant/engine": return json(#"{"model":"local","local":true}"#)
            case "/api/assistant/ask": return json(#"{"answer":"Listo","reads":[],"actions":[]}"#)
            case "/api/assistant/conversation":
                storedReply = true
                return json(#"{"id":"mobile:abc:c2","messages":[{"id":"m1","role":"user","text":"Resume lo esencial\n\nNota de referencia: Notas/Receta de la abuela.md"},{"id":"m2","role":"assistant","text":"Listo"}]}"#)
            default: return json("[]")
            }
        }
        let kio = KioModel(connection: session, defaults: emptyDefaults())
        await kio.refresh()
        kio.draft = "Resume lo esencial"
        kio.attach(path: "Notas/Receta de la abuela.md")
        await kio.send()
        let user = try XCTUnwrap(kio.messages.first)
        XCTAssertEqual(user.text, "Resume lo esencial", "la burbuja no enseña la ruta interna")
        XCTAssertEqual(user.notePath, "Notas/Receta de la abuela.md")
        let index = try XCTUnwrap(StubURLProtocol.requests.firstIndex { $0.url?.path == "/api/assistant/ask" })
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: StubURLProtocol.bodies[index]) as? [String: String])
        XCTAssertTrue(body["message"]?.contains("Nota de referencia: Notas/Receta de la abuela.md") == true, "al Mac le sigue llegando la ruta")
        // al reabrir una conversación guardada, la etiqueta también sustituye a la ruta
        await kio.open("mobile:abc:c2")
        XCTAssertTrue(storedReply)
        XCTAssertEqual(kio.messages.first?.text, "Resume lo esencial")
        XCTAssertEqual(kio.messages.first?.notePath, "Notas/Receta de la abuela.md")
    }

    @MainActor
    func testFinishedTurnWithoutActionsAdvancesRevisionOnceToRefreshToday() async {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        let session = testSession { request in
            let body: String
            switch request.url?.path {
            case "/api/assistant/status": body = #"{"ok":true}"#
            case "/api/assistant/engine": body = #"{"model":"local","local":true}"#
            case "/api/assistant/ask": body = #"{"answer":"Te propongo un cambio","reads":[],"actions":[]}"#
            default: body = "[]"
            }
            return .response(status: 200, headers: [:], body: Data(body.utf8))
        }
        let kio = KioModel(connection: session, defaults: emptyDefaults())
        await kio.refresh()
        let before = kio.revision
        kio.draft = "Pregunta"
        await kio.send()
        XCTAssertEqual(kio.revision, before + 1, "termina el turno aunque no haya acciones: Hoy debe recargar")
        kio.draft = "Otra pregunta"
        await kio.send()
        XCTAssertEqual(kio.revision, before + 2)
        XCTAssertEqual(StubURLProtocol.requests.filter { $0.url?.path == "/api/assistant/ask" }.count, 2)
    }

    @MainActor
    func testDetenerCancelsThisTurnAndShowsStoppedReplyWithUndo() async throws {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        var turn = ""
        var cancelled = false
        var cancelBody: [String: String]?
        let defaults = emptyDefaults()
        let session = testSession { request in
            func json(_ body: String) -> StubURLProtocol.Reply { .response(status: 200, headers: [:], body: Data(body.utf8)) }
            switch request.url?.path {
            case "/api/assistant/status": return json(#"{"ok":true}"#)
            case "/api/assistant/engine": return json(#"{"model":"local","local":true}"#)
            case "/api/assistant/actions": return json("[]")
            case "/api/assistant/ask":
                let body = try? JSONSerialization.jsonObject(with: StubURLProtocol.bodies.last ?? Data()) as? [String: String]
                turn = body?["turn"] ?? ""
                return .chunks(headers: ["Content-Type": "application/x-ndjson"], [Data((#"{"type":"delta","text":"A medi"}"# + "\n").utf8)])
            case "/api/assistant/cancel-mobile":
                cancelBody = try? JSONSerialization.jsonObject(with: StubURLProtocol.bodies.last ?? Data()) as? [String: String]
                cancelled = true
                return json(#"{"cancelled":1}"#)
            case "/api/assistant/conversation":
                if !cancelled {
                    return json(#"{"id":"mobile:abc:c1","pending":true,"messages":[{"id":"m1","role":"user","text":"crea tarea","turn":"\#(turn)"}]}"#)
                }
                return json(#"{"id":"mobile:abc:c1","pending":false,"messages":[{"id":"m1","role":"user","text":"crea tarea","turn":"\#(turn)"},{"id":"m2","role":"assistant","text":"A medi\n\n(Consulta detenida.)","turn":"\#(turn)","error":true,"stopped":true,"reads":[],"actions":[{"id":"A1","ts":"2026-12-17T10:00:00Z","summary":"Creó una tarea","tool":"create_task"}]}]}"#)
            default: return json("[]")
            }
        }
        let kio = KioModel(connection: session, defaults: defaults, recoveryPause: .milliseconds(5))
        await kio.refresh()
        kio.draft = "crea tarea"
        let sending = Task { await kio.send() }
        for _ in 0..<200 where !(kio.busy && kio.awaitingReply) { try? await Task.sleep(for: .milliseconds(2)) }
        XCTAssertTrue(kio.awaitingReply)
        await kio.stopReply()
        await sending.value
        XCTAssertFalse(kio.busy)
        XCTAssertEqual(cancelBody?["conversation"], kio.conversationID)
        XCTAssertEqual(cancelBody?["turn"], turn)
        let stopped = try XCTUnwrap(kio.messages.last)
        XCTAssertTrue(stopped.fromAssistant)
        XCTAssertTrue(stopped.stopped)
        XCTAssertNil(stopped.recoverableDraft, "detenida a propósito: no se ofrece recuperar el texto")
        XCTAssertTrue(stopped.text.contains("detenida"))
        XCTAssertEqual(stopped.actions.map(\.id), ["A1"])
        XCTAssertEqual(kio.actions.map(\.id), ["A1"], "lo que hizo queda disponible para deshacer")
        XCTAssertNil(defaults.data(forKey: "kioPendingTurn"))
    }

    @MainActor
    func testDetenerWithoutReachingTheMacDoesNotPretendItStopped() async throws {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        var turn = ""
        var reads = 0
        let session = testSession { request in
            func json(_ body: String) -> StubURLProtocol.Reply { .response(status: 200, headers: [:], body: Data(body.utf8)) }
            switch request.url?.path {
            case "/api/assistant/status": return json(#"{"ok":true}"#)
            case "/api/assistant/engine": return json(#"{"model":"local","local":true}"#)
            case "/api/assistant/ask":
                let body = try? JSONSerialization.jsonObject(with: StubURLProtocol.bodies.last ?? Data()) as? [String: String]
                turn = body?["turn"] ?? ""
                return .failure(URLError(.networkConnectionLost)) // se corta la conexión
            case "/api/assistant/cancel-mobile": return .failure(URLError(.notConnectedToInternet))
            case "/api/assistant/conversation":
                reads += 1
                let reply = reads < 4 ? "" : #",{"id":"m2","role":"assistant","text":"Respuesta completa","turn":"\#(turn)","reads":[],"actions":[]}"#
                return json(#"{"id":"mobile:abc:c1","pending":\#(reads < 4),"messages":[{"id":"m1","role":"user","text":"hola","turn":"\#(turn)"}\#(reply)]}"#)
            default: return json("[]")
            }
        }
        let kio = KioModel(connection: session, defaults: emptyDefaults(), recoveryPause: .milliseconds(30))
        await kio.refresh()
        kio.draft = "hola"
        let sending = Task { await kio.send() }
        for _ in 0..<300 where reads == 0 { try? await Task.sleep(for: .milliseconds(2)) }
        await kio.stopReply()
        XCTAssertTrue(kio.busy, "el Mac no se ha enterado: sigue trabajando y se sigue esperando")
        XCTAssertNotNil(kio.error)
        XCTAssertFalse(kio.messages.contains { $0.stopped })
        await sending.value
        XCTAssertEqual(kio.messages.last?.text, "Respuesta completa")
    }

    // MARK: - Permisos de Kio

    @MainActor
    private func permissionsKio(status: String,
                                save: @escaping () -> StubURLProtocol.Reply = { .response(status: 500, headers: [:], body: Data()) }) -> KioModel {
        let session = testSession { request in
            func json(_ body: String) -> StubURLProtocol.Reply {
                .response(status: 200, headers: [:], body: Data(body.utf8))
            }
            switch request.url?.path {
            case "/api/assistant/status": return json(status)
            case "/api/assistant/engine": return json(#"{"model":"local","local":true}"#)
            case "/api/assistant/permissions": return save()
            default: return json("[]")
            }
        }
        return KioModel(connection: session, defaults: emptyDefaults("permissions-\(UUID().uuidString)"))
    }

    @MainActor
    func testPermissionsAreReadFromStatus() async {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        let kio = permissionsKio(status: #"{"ok":true,"permissions":"auto"}"#)
        await kio.refresh()
        XCTAssertEqual(kio.permissions, .auto)
    }

    @MainActor
    func testOldMacWithoutPermissionsLeavesItUnset() async {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        let kio = permissionsKio(status: #"{"ok":true}"#)
        await kio.refresh()
        XCTAssertNil(kio.permissions)
    }

    @MainActor
    func testUnknownPermissionsValueIsIgnored() async {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        let kio = permissionsKio(status: #"{"ok":true,"permissions":"manual"}"#)
        await kio.refresh()
        XCTAssertNil(kio.permissions)
    }

    @MainActor
    func testSavingPermissionsPostsModeAndUsesConfirmedValue() async throws {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        let kio = permissionsKio(status: #"{"ok":true,"permissions":"auto"}"#) {
            .response(status: 200, headers: [:], body: Data(#"{"permissions":"full"}"#.utf8))
        }
        await kio.refresh()
        XCTAssertEqual(kio.permissions, .auto)
        await kio.setPermissions(.full)
        XCTAssertEqual(kio.permissions, .full)
        XCTAssertNil(kio.error)
        let index = try XCTUnwrap(StubURLProtocol.requests.firstIndex { $0.url?.path == "/api/assistant/permissions" })
        let request = StubURLProtocol.requests[index]
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: StubURLProtocol.bodies[index]) as? [String: String])
        XCTAssertEqual(body["mode"], "full")
    }

    @MainActor
    func testSavingPermissionsUsesTheReturnedValue() async {
        StubURLProtocol.reset()
        defer { StubURLProtocol.reset() }
        let kio = permissionsKio(status: #"{"ok":true,"permissions":"ask"}"#) {
            .response(status: 200, headers: [:], body: Data(#"{"permissions":"auto"}"#.utf8))
        }
        await kio.refresh()
        await kio.setPermissions(.full)
        XCTAssertEqual(kio.permissions, .auto)
    }

    @MainActor
    func testFailedPermissionsSaveKeepsPreviousModeAndShowsError() async {
        let failures: [StubURLProtocol.Reply] = [
            .response(status: 500, headers: [:], body: Data()),
            .response(status: 200, headers: [:], body: Data(#"{"permissions":"manual"}"#.utf8))
        ]
        for failure in failures {
            StubURLProtocol.reset()
            defer { StubURLProtocol.reset() }
            let kio = permissionsKio(status: #"{"ok":true,"permissions":"auto"}"#) { failure }
            await kio.refresh()
            XCTAssertEqual(kio.permissions, .auto)
            await kio.setPermissions(.full)
            XCTAssertEqual(kio.permissions, .auto, "sin confirmación del Mac se conserva el modo anterior")
            XCTAssertNotNil(kio.error)
            XCTAssertFalse(kio.savingPermissions)
        }
    }

    func testLongMessagesAreCollapsedAndAvoidHeavySelection() {
        let huge = "Kioku " + String(repeating: "a", count: 10_000)
        let normal = String(repeating: "Una respuesta con detalle. ", count: 100)
        XCTAssertEqual(KioText.preview(normal), normal, "una respuesta larga normal se ve entera")
        let preview = KioText.preview(huge)
        XCTAssertLessThanOrEqual(preview.count, KioText.collapseLimit + 1)
        XCTAssertTrue(preview.hasSuffix("…"))
        XCTAssertEqual(KioText.preview("Hola"), "Hola")
        let wrapped = KioText.wrapped(huge)
        XCTAssertTrue(wrapped.contains("\u{200B}"), "parte las palabras enormes para que se puedan maquetar")
        XCTAssertEqual(wrapped.replacingOccurrences(of: "\u{200B}", with: ""), huge)
        XCTAssertFalse(KioText.allowsSelection(huge), "sin selección de texto en burbujas enormes")
        XCTAssertTrue(KioText.allowsSelection("Hola"))
    }

    func testSourceTitleHidesEventIdentifiers() {
        XCTAssertEqual(KioText.sourceTitle("Calendario/beb1fca7-a11e-41dc-aadd-d0702f5e0bcb.md"), "Evento del calendario")
        XCTAssertEqual(KioText.sourceTitle("Notas/Horario.md"), "Horario")
    }
}
