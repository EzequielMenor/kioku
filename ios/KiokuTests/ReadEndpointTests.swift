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

    func testLegacyMemoryCannotBeOpenedWithAnOlderMac() throws {
        XCTAssertThrowsError(try KiokuEndpoint.note(path: "Kio/MEMORIA.md").url(origin: origin)) {
            XCTAssertEqual($0 as? KiokuError, .notFound)
        }
        XCTAssertNoThrow(try KiokuEndpoint.note(path: "Notas/Memoria.md").url(origin: origin))
    }

    func testSearchEncodesQueryAndLimit() throws {
        let url = try KiokuEndpoint.search(query: "  café + té & más  ", limit: 30).url(origin: origin)
        XCTAssertEqual(url.absoluteString, "https://mac.tail1234.ts.net/api/search?q=caf%C3%A9%20%2B%20t%C3%A9%20%26%20m%C3%A1s&limit=30&collection=notes")
    }

    func testNotesFiltersKeepTheRootDistinctAndEncodeTheSelectedFolderAndTag() throws {
        let root = try KiokuEndpoint.filteredNotes(.init(folder: "")).url(origin: origin)
        XCTAssertEqual(root.absoluteString, "https://mac.tail1234.ts.net/api/notes/filtered?collection=notes&limit=501&folder=")
        let selection = NoteLibraryFilter(folder: "Viajes/Portugal + café", tag: "tema/qué & cómo")
        let scoped = try KiokuEndpoint.search(query: "mapa", limit: 31, filter: selection).url(origin: origin)
        XCTAssertEqual(scoped.absoluteString,
                       "https://mac.tail1234.ts.net/api/search/filtered?q=mapa&limit=31&collection=notes&folder=Viajes%2FPortugal%20%2B%20caf%C3%A9&tag=tema%2Fqu%C3%A9%20%26%20c%C3%B3mo")
        XCTAssertEqual(try KiokuEndpoint.noteFilters.url(origin: origin).path, "/api/notes/filters")
        XCTAssertNil(KiokuEndpoint.noteFilters.replicaKey)
        XCTAssertThrowsError(try KiokuEndpoint.filteredNotes(.init(folder: "../Privado")).url(origin: origin))
    }

    func testGraphStaysOnThePairedMacAndIsNotCached() async throws {
        reply(200, #"{"nodes":[],"edges":[],"total":3,"isolated":3}"#)
        let endpoint = KiokuEndpoint.graph(includeIsolated: true, includeBaseRows: false)
        let graph = try await makeClient().get(endpoint, as: NoteGraph.self, connection: connection)
        XCTAssertEqual(graph.isolated, 3)
        let request = try XCTUnwrap(StubURLProtocol.requests.first)
        XCTAssertEqual(request.url?.absoluteString, "https://mac.tail1234.ts.net/api/graph?max=120&isolated=1")
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-kioku-key"), credential)
        XCTAssertNil(endpoint.replicaKey)
        let includingRows = try KiokuEndpoint.graph(includeIsolated: false, includeBaseRows: true).url(origin: origin)
        XCTAssertEqual(includingRows.absoluteString, "https://mac.tail1234.ts.net/api/graph?max=120&isolated=0&baseRows=1")
    }

    func testTaskStatusQuery() throws {
        XCTAssertEqual(try KiokuEndpoint.tasks(statuses: [.todo, .doing]).url(origin: origin).absoluteString,
                       "https://mac.tail1234.ts.net/api/tasks?status=todo%2Cdoing")
        XCTAssertEqual(try KiokuEndpoint.tasks(statuses: []).url(origin: origin).absoluteString, "https://mac.tail1234.ts.net/api/tasks")
        XCTAssertEqual(try KiokuEndpoint.today.url(origin: origin).absoluteString, "https://mac.tail1234.ts.net/api/today?home=1")
    }

    func testCollectionQueriesAndAssistantStayOnThePairedMac() throws {
        XCTAssertEqual(try KiokuEndpoint.notes.url(origin: origin).query, "collection=notes&limit=500")
        XCTAssertEqual(try KiokuEndpoint.projects.url(origin: origin).query, "type=project")
        let database = try KiokuEndpoint.database(path: "Bases/A+B.md", view: "Hoy & mañana").url(origin: origin)
        XCTAssertEqual(database.absoluteString, "https://mac.tail1234.ts.net/api/database?path=Bases%2FA%2BB.md&view=Hoy%20%26%20ma%C3%B1ana")
        let live: [KiokuEndpoint] = [.notes, .projects, .inbox, .databases, .calendar(from: "2026-02-28", to: "2026-03-01"),
                                     .assistantEngine, .assistantStatus, .assistantActions, .kioLook]
        for endpoint in live {
            XCTAssertEqual(try endpoint.url(origin: origin).host, origin.host)
            XCTAssertNil(endpoint.replicaKey)
        }
    }

    func testKioLookIsAPlainReadOfTheDesktopChoice() throws {
        XCTAssertEqual(try KiokuEndpoint.kioLook.url(origin: origin).absoluteString, "https://mac.tail1234.ts.net/api/kio-look")
        let json = Data(##"{"appearance":"classic","animation":true,"size":"medium","furShape":"clover","furColor":"#a9aeb6"}"##.utf8)
        let look = try JSONDecoder().decode(KioLook.self, from: json)
        XCTAssertEqual(look, KioLook(appearance: "classic", animation: true, furShape: "clover", furColor: "#A9AEB6"))
        // Un Mac antiguo o un cuerpo raro no rompe nada: valores por defecto.
        XCTAssertEqual(try JSONDecoder().decode(KioLook.self, from: Data("{}".utf8)), .fallback)
    }

    func testKioLookNeverPassesStrangeTextToThePage() {
        let odd = KioLook(appearance: "classic');alert(1);('", animation: false, furShape: "../../x", furColor: "red; background:url(x)")
        XCTAssertEqual([odd.appearance, odd.furShape, odd.furColor], ["classic", "sphere", "#1183FF"])
        XCTAssertFalse(odd.animation)
        XCTAssertEqual(KioLook(appearance: "robot", animation: true, furShape: "pill", furColor: "#04ca73").furColor, "#04CA73")
    }

    @MainActor
    func testLibraryLoadsOnlyTheChosenSectionAndKeepsKioArchivesOutOfCopies() async {
        let session = ConnectionModel(store: InMemoryCredentialStore(connection), client: makeClient())
        session.start()
        let local = Fixture.tempStore()
        defer { try? FileManager.default.removeItem(at: local.root) }
        let replica = ReplicaStore(files: local.makeFiles())
        for path in ["Ideas/Mapa.md", "Kio/Memoria.md"] {
            await replica.store(key: "note:" + path, body: Data(#"{"path":"\#(path)","text":"Una idea"}"#.utf8))
        }
        let library = LibraryModel(reader: SyncedReader(connection: session, replica: replica))
        reply(200, """
        [
          {"path":"Ideas/Mapa.md","type":"note"},
          {"path":"Bases/Libros.md","type":"database"},
          {"path":"Kio/Memoria.md","type":"note"},
          {"path":"Kio/Diario/Hoy.md","type":"note"}
        ]
        """)

        await library.refresh(.recent)
        XCTAssertEqual(library.notes(in: .recent).map(\.path), ["Ideas/Mapa.md"])
        await library.refresh(.onIPhone)
        XCTAssertEqual(library.deviceNotes.map(\.path), ["Ideas/Mapa.md"])
        XCTAssertEqual(StubURLProtocol.requests.compactMap { $0.url?.path }, ["/api/notes"])

        reply(200, #"[{"path":"Bandeja/Idea.md"}]"#)
        await library.refresh(.inbox)
        XCTAssertEqual(library.notes(in: .inbox).map(\.path), ["Bandeja/Idea.md"])
        XCTAssertEqual(StubURLProtocol.requests.last?.url?.path, "/api/inbox")
    }

    @MainActor
    func testSwitchToExternalProviderWhileComposingRequiresConsentBeforePosting() async {
        let session = ConnectionModel(store: InMemoryCredentialStore(connection), client: makeClient())
        session.start()
        let kio = KioModel(connection: session)
        StubURLProtocol.handler = { request in
            let body: String
            switch request.url?.path {
            case "/api/assistant/status": body = #"{"ok":true}"#
            case "/api/assistant/engine": body = #"{"model":"local","local":true}"#
            default: body = "[]"
            }
            return .response(status: 200, headers: [:], body: Data(body.utf8))
        }
        await kio.refresh()
        kio.draft = "Pregunta en preparación"
        reply(200, #"{"model":"externo","local":false}"#)
        await kio.send()
        XCTAssertTrue(kio.requiresExternalConsent)
        XCTAssertTrue(kio.messages.isEmpty)
        XCTAssertEqual(kio.draft, "Pregunta en preparación")
        XCTAssertTrue(StubURLProtocol.requests.allSatisfy { $0.httpMethod == "GET" })
    }

    @MainActor
    func testOpeningKioFromANoteKeepsDraftAndWaitsForExternalConsent() async throws {
        let session = ConnectionModel(store: InMemoryCredentialStore(connection), client: makeClient())
        session.start()
        let kio = KioModel(connection: session)
        let router = WorkspaceRouter(kio: kio)
        kio.draft = "Resume esta nota"
        router.ask(about: "Mapa.md")
        XCTAssertEqual(router.selection, .kio)
        XCTAssertEqual(kio.attachedPath, "Mapa.md")
        XCTAssertTrue(StubURLProtocol.requests.isEmpty)
        StubURLProtocol.handler = { request in
            let body: String
            switch request.url?.path {
            case "/api/assistant/status": body = #"{"ok":true}"#
            case "/api/assistant/engine": body = #"{"model":"externo","local":false,"origin":"https://provider.example"}"#
            case "/api/assistant/actions": body = "[]"
            case "/api/assistant/ask": body = #"{"answer":"Dos parques","reads":["Mapa.md","../Privada.md"],"actions":[{"id":"0123456789ABCDEFGHJKLMNPQR","ts":"2026-12-16T10:00:00Z","summary":"Anotado","tool":"edit_note"}]}"#
            case "/api/assistant/undo": body = #"{"id":"0123456789ABCDEFGHJKLMNPQR","ts":"2026-12-16T10:00:00Z","summary":"Anotado","tool":"edit_note","undone":"2026-12-16T10:01:00Z"}"#
            default: return .failure(URLError(.unsupportedURL))
            }
            return .response(status: 200, headers: [:], body: Data(body.utf8))
        }
        await kio.refresh()
        await kio.send()
        XCTAssertTrue(kio.requiresExternalConsent)
        XCTAssertTrue(StubURLProtocol.requests.allSatisfy { $0.httpMethod == "GET" })
        await kio.send(consent: .session)
        XCTAssertEqual(StubURLProtocol.requests.filter { $0.httpMethod == "POST" }.count, 1)
        let data = try XCTUnwrap(StubURLProtocol.bodies.last)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: String])
        XCTAssertEqual(body["message"], "Resume esta nota\n\nNota de referencia: Mapa.md")
        XCTAssertEqual(kio.messages.last?.sources, ["Mapa.md"])
        XCTAssertNil(kio.attachedPath)
        XCTAssertTrue(kio.draft.isEmpty)
        XCTAssertEqual(kio.revision, 1)
        let action = try XCTUnwrap(kio.actions.first)
        await kio.undo(action)
        await kio.undo(action)
        XCTAssertNotNil(kio.actions.first?.undone)
        XCTAssertEqual(kio.revision, 2)
        XCTAssertEqual(StubURLProtocol.requests.filter { $0.url?.path == "/api/assistant/undo" }.count, 1)

        kio.draft = "Una segunda pregunta"
        await kio.send()
        XCTAssertTrue(kio.hasRememberedConsent)
        XCTAssertFalse(kio.requiresExternalConsent)
        XCTAssertEqual(StubURLProtocol.requests.filter { $0.url?.path == "/api/assistant/ask" }.count, 2)

        reply(200, #"{"model":"externo","local":false,"origin":"https://other.example"}"#)
        kio.draft = "Este texto no se ha enviado"
        await kio.send()
        XCTAssertFalse(kio.hasRememberedConsent)
        XCTAssertTrue(kio.requiresExternalConsent)
        XCTAssertEqual(kio.draft, "Este texto no se ha enviado")
        XCTAssertEqual(StubURLProtocol.requests.filter { $0.url?.path == "/api/assistant/ask" }.count, 2)
    }

    @MainActor
    func testSendClearsComposerBeforeAnswerAndDoesNotEraseNextDraft() async {
        let transport = InFlightTransport()
        transport.reply = { request in
            let body: String
            switch request.url?.path {
            case "/api/assistant/status": body = #"{"ok":true}"#
            case "/api/assistant/engine": body = #"{"model":"local","local":true}"#
            case "/api/assistant/ask": body = #"{"answer":"Listo"}"#
            default: body = "[]"
            }
            return (200, Data(body.utf8))
        }
        let session = ConnectionModel(store: InMemoryCredentialStore(connection), client: KiokuClient(transport: transport))
        session.start()
        let kio = KioModel(connection: session)
        await kio.refresh()
        kio.draft = String(repeating: "Una memoria, sin datos reales.\n", count: 300)
        kio.attach(path: "Mapa.md")
        transport.duringRequest = { [weak transport] in
            guard transport?.requests.last?.url?.path == "/api/assistant/ask" else { return }
            XCTAssertTrue(kio.draft.isEmpty)
            XCTAssertNil(kio.attachedPath)
            kio.draft = "La siguiente pregunta"
            kio.attach(path: "Otra.md")
        }
        await kio.send()
        XCTAssertEqual(kio.messages.last?.text, "Listo")
        XCTAssertEqual(kio.draft, "La siguiente pregunta")
        XCTAssertEqual(kio.attachedPath, "Otra.md")
    }

    @MainActor
    func testTimedOutTurnIsRecoverableAndDoesNotClaimMacIsOffline() async throws {
        let session = ConnectionModel(store: InMemoryCredentialStore(connection), client: makeClient())
        session.start()
        let kio = KioModel(connection: session)
        StubURLProtocol.handler = { request in
            let body: String
            switch request.url?.path {
            case "/api/assistant/status": body = #"{"ok":true}"#
            case "/api/assistant/engine": body = #"{"model":"local","local":true}"#
            case "/api/assistant/ask": return .failure(URLError(.timedOut))
            default: body = "[]"
            }
            return .response(status: 200, headers: [:], body: Data(body.utf8))
        }
        await kio.refresh()
        kio.draft = "Mi pregunta larga"
        kio.attach(path: "Mapa.md")
        await kio.send()
        XCTAssertTrue(kio.draft.isEmpty)
        XCTAssertEqual(kio.available, true)
        XCTAssertTrue(kio.messages.last?.text.contains("Se agotó la espera") == true)
        XCTAssertEqual(StubURLProtocol.requests.filter { $0.httpMethod == "POST" }.count, 1)
        let previous = try XCTUnwrap(kio.messages.last?.recoverableDraft)
        kio.draft = "Otro texto"
        kio.restore(previous)
        XCTAssertEqual(kio.draft, "Otro texto")
        kio.draft = ""
        kio.restore(previous)
        XCTAssertEqual(kio.draft, "Mi pregunta larga")
        XCTAssertEqual(kio.attachedPath, "Mapa.md")
        XCTAssertEqual(StubURLProtocol.requests.filter { $0.httpMethod == "POST" }.count, 1)
    }

    @MainActor
    func testMacOfflineBeforeSendKeepsDraftAndCheckingConnectionDoesNotSendIt() async {
        let session = ConnectionModel(store: InMemoryCredentialStore(connection), client: makeClient())
        session.start()
        let kio = KioModel(connection: session)
        let reachable: (URLRequest) -> StubURLProtocol.Reply = { request in
            let body: String
            switch request.url?.path {
            case "/api/assistant/status": body = #"{"ok":true}"#
            case "/api/assistant/engine": body = #"{"model":"local","local":true}"#
            default: body = "[]"
            }
            return .response(status: 200, headers: [:], body: Data(body.utf8))
        }
        StubURLProtocol.handler = reachable
        await kio.refresh()
        kio.draft = "Mensaje sin enviar"
        StubURLProtocol.handler = { _ in .failure(URLError(.cannotConnectToHost)) }
        await kio.send()
        XCTAssertEqual(kio.available, false)
        XCTAssertTrue(kio.availabilityReason?.contains("Tailscale") == true)
        XCTAssertEqual(kio.draft, "Mensaje sin enviar")
        XCTAssertTrue(kio.messages.isEmpty)

        StubURLProtocol.handler = reachable
        await kio.refresh()
        XCTAssertEqual(kio.available, true)
        XCTAssertEqual(kio.draft, "Mensaje sin enviar")
        XCTAssertTrue(StubURLProtocol.requests.allSatisfy { $0.httpMethod == "GET" })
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
            .database(path: "../Base.md", view: nil), .database(path: "Base.md", view: "a\nb"),
            .calendar(from: "2026-02-29", to: "2026-03-01"), .calendar(from: "2026-03-02", to: "2026-03-01"),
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
        catch { XCTAssertEqual(error as? KiokuError, .tooLarge) }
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
