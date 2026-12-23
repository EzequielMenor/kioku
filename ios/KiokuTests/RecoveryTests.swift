import XCTest
@testable import Kioku

/// JARV-78: papelera, restaurar y «Deshacer todo». Los permisos los decide el Mac; aquí, qué se pide y qué se enseña.
@MainActor
final class RecoveryTests: XCTestCase {
    private let credential = String(repeating: "c0", count: 32)
    private var connection: StoredConnection {
        StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "0123456789abcdef0123456789abcdef",
                         deviceName: "Mi iPhone", credential: credential)
    }
    private let item = #"{"id":"2026-12-23T10-00-00-000Z__Notas__A.md","path":"Notas/A.md","title":"A","type":"note","trashedAt":"2026-12-23T10:00:00.000Z","hash":"0123456789012345678901234567890123456789"}"#
    private let job = "mobile-0123456789abcdef"

    override func setUp() { StubURLProtocol.reset() }
    override func tearDown() { StubURLProtocol.reset() }

    private func connected() -> ConnectionModel {
        let model = ConnectionModel(store: InMemoryCredentialStore(connection),
                                    client: KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self])))
        model.start()
        return model
    }

    private func respond(_ handler: @escaping (URLRequest) -> (Int, String)) {
        StubURLProtocol.handler = { request in
            let (status, body) = handler(request)
            return .response(status: status, headers: [:], body: Data(body.utf8))
        }
    }

    private func posts(_ path: String) -> [[String: String]] {
        zip(StubURLProtocol.requests, StubURLProtocol.bodies).filter { $0.0.url?.path == path }
            .compactMap { try? JSONSerialization.jsonObject(with: $0.1) as? [String: String] }
    }

    // MARK: papelera

    func testTrashIsReadOnlineOnlyAndAnOlderMacIsExplained() async {
        XCTAssertNil(ReplicaStore.replicaKey(for: .trash))
        respond { _ in (200, #"{"items":[\#(self.item)]}"#) }
        let model = TrashModel(connection: connected())
        await model.load()
        XCTAssertEqual(model.items.map(\.path), ["Notas/A.md"])
        XCTAssertEqual(model.phase, .ready)
        XCTAssertFalse(model.items[0].deletedTime.contains("T10:00"), "la fecha se enseña formateada, no en bruto")
        XCTAssertEqual(StubURLProtocol.requests.last?.url?.absoluteString, "https://mac.tail1234.ts.net/api/trash")

        for status in [403, 404] {
            respond { _ in (status, #"{"error":"x"}"#) }
            await model.load()
            XCTAssertEqual(model.phase, .outdated, "\(status)")
            XCTAssertTrue(model.items.isEmpty, "lo que ya no se puede ver no se sigue enseñando")
        }
    }

    func testRestoreSendsTheChosenCopyAndReloadsTheScreens() async {
        var restored = false
        var reloads = 0
        respond { request in
            if request.url?.path == "/api/note/restore" { restored = true; return (200, #"{"ok":true}"#) }
            return (200, restored ? #"{"items":[]}"# : #"{"items":[\#(self.item)]}"#)
        }
        let model = TrashModel(connection: connected(), restored: { reloads += 1 })
        await model.load()
        await model.restore(model.items[0])
        XCTAssertTrue(model.items.isEmpty)
        XCTAssertNil(model.problem)
        XCTAssertEqual(reloads, 1)
        XCTAssertEqual(posts("/api/note/restore"), [["path": "Notas/A.md", "id": "2026-12-23T10-00-00-000Z__Notas__A.md",
                                                     "hash": "0123456789012345678901234567890123456789"]])
        let post = StubURLProtocol.requests.first { $0.httpMethod == "POST" }
        XCTAssertEqual(post?.value(forHTTPHeaderField: "x-kioku-key"), credential)
    }

    func testOccupiedDestinationAndLostResponseKeepTheCopyAndRetryRepeatsTheSameRequest() async {
        var reply: URLError? = nil
        var status = 409
        StubURLProtocol.handler = { request in
            guard request.httpMethod == "POST" else {
                return .response(status: 200, headers: [:], body: Data(#"{"items":[\#(self.item)]}"#.utf8))
            }
            if let reply { return .failure(reply) }
            return .response(status: status, headers: [:], body: Data(#"{"error":"Ya hay una nota en esa ruta."}"#.utf8))
        }
        var reloads = 0
        let model = TrashModel(connection: connected(), restored: { reloads += 1 })
        await model.load()
        await model.restore(model.items[0])
        XCTAssertEqual(model.problem, "Ya hay una nota en esa ruta.")
        XCTAssertEqual(model.items.count, 1)

        reply = URLError(.networkConnectionLost)
        await model.restore(model.items[0])
        XCTAssertEqual(model.problem, RecoveryFailure.unconfirmed.message)

        reply = nil; status = 200
        await model.restore(model.items[0])
        XCTAssertNil(model.problem)
        XCTAssertEqual(reloads, 1)
        let sent = posts("/api/note/restore")
        XCTAssertEqual(sent.count, 3)
        XCTAssertEqual(sent[1], sent[2])
    }

    func testRevokedAccessWhileRestoringForgetsTheConnection() async {
        respond { request in request.httpMethod == "POST" ? (401, "{}") : (200, #"{"items":[\#(self.item)]}"#) }
        let session = connected()
        let model = TrashModel(connection: session)
        await model.load()
        await model.restore(model.items[0])
        XCTAssertEqual(session.phase, .welcome)
        XCTAssertEqual(session.notice, .accessRevoked)
    }

    // MARK: Deshacer todo

    private func action(_ id: String, job: String?, allowed: Bool, undone: Bool = false) -> String {
        let session = job.map { #","sessionId":"\#($0)""# } ?? ""
        let flag = allowed ? #","jobUndo":true"# : ""
        let done = undone ? #","undone":"2026-12-23T10:05:00.000Z""# : ""
        return #"{"id":"\#(id)","ts":"2026-12-23T10:00:00.000Z","summary":"Cambio \#(id)","tool":"append_to_note"\#(session)\#(flag)\#(done)}"#
    }

    private func kio(actions: String, undo: @escaping () -> (Int, String)) async -> KioModel {
        respond { request in
            switch request.url?.path {
            case "/api/assistant/status": return (200, #"{"ok":true}"#)
            case "/api/assistant/engine": return (200, #"{"model":"local","local":true}"#)
            case "/api/assistant/actions": return (200, actions)
            default: return undo()
            }
        }
        let defaults = UserDefaults(suiteName: "recovery-\(UUID().uuidString)")!
        let model = KioModel(connection: connected(), defaults: defaults)
        await model.refresh()
        return model
    }

    func testUndoJobIsOnlyOfferedWhenTheMacAllowsTwoOrMoreChangesOfTheSameTurn() async {
        let cases: [(String, Int)] = [
            ("[\(action("a", job: job, allowed: true)),\(action("b", job: job, allowed: true))]", 2),
            ("[\(action("a", job: job, allowed: true))]", 0),
            ("[\(action("a", job: job, allowed: false)),\(action("b", job: job, allowed: false))]", 0),
            ("[\(action("a", job: nil, allowed: false)),\(action("b", job: nil, allowed: false))]", 0), // Mac anterior
            ("[\(action("a", job: job, allowed: true)),\(action("b", job: "mobile-fedcba9876543210", allowed: true))]", 0),
            ("[\(action("a", job: job, allowed: true)),\(action("b", job: job, allowed: true, undone: true))]", 0),
        ]
        for (list, expected) in cases {
            let model = await kio(actions: list) { (500, "{}") }
            XCTAssertEqual(model.undoableJob(in: model.actions).count, expected, list)
        }
    }

    /// Como lo manda el Mac al móvil: rutas sin contenido.
    private func batch(_ id: String, _ paths: [String], allowed: Bool = true, undone: Bool = false) -> String {
        let files = paths.map { #"{"path":"\#($0)","beforeText":null,"afterHash":null}"# }.joined(separator: ",")
        return String(action(id, job: job, allowed: allowed, undone: undone).dropLast()) + #","files":[\#(files)]}"#
    }

    func testASingleChangeOfSeveralNotesOffersUndoAllInsteadOfItsOwnButton() async {
        let cases: [(name: String, list: [String], all: Int, single: [String])] = [
            ("lote confirmado de dos notas", [batch("a", ["Notas/A.md", "Notas/B.md"])], 1, []),
            ("una sola nota", [batch("a", ["Notas/A.md"])], 0, ["a"]),
            ("mover una nota de carpeta", [batch("a", ["Inbox/A.md", "Notas/A.md"])], 0, ["a"]),
            ("el Mac no deja", [batch("a", ["Notas/A.md", "Notas/B.md"], allowed: false)], 0, ["a"]),
            ("dos cambios", [batch("a", ["Notas/A.md"]), batch("b", ["Notas/B.md"])], 2, ["a", "b"]),
            ("lo otro ya está deshecho", [batch("a", ["Notas/A.md", "Notas/B.md"]), batch("b", ["Notas/C.md"], undone: true)], 1, []),
        ]
        for item in cases {
            let model = await kio(actions: "[\(item.list.joined(separator: ","))]") { (500, "{}") }
            XCTAssertEqual(model.undoableJob(in: model.actions).count, item.all, item.name)
            XCTAssertEqual(model.singleUndos(in: model.actions), Set(item.single), item.name)
        }

        let undone = batch("a", ["Notas/A.md", "Notas/B.md"], allowed: false, undone: true)
        let model = await kio(actions: "[\(batch("a", ["Notas/A.md", "Notas/B.md"]))]") { (200, "{\"undone\":[\(undone)]}") }
        await model.undoJob(model.undoableJob(in: model.actions))
        XCTAssertNil(model.error)
        XCTAssertTrue(model.actions.allSatisfy { $0.undone != nil })
        XCTAssertEqual(posts("/api/assistant/undo-job").last, ["sessionId": job])
    }

    func testActivityAndConversationDatesAreNotShownRaw() {
        for stamp in ["2026-12-23T10:00:00.000Z", "2026-12-23T10:00:00Z"] {
            let change = KioAction(id: "a", ts: stamp, summary: "s", tool: "t", undone: nil)
            XCTAssertFalse(change.displayTime.contains("T10:00"), change.displayTime)
            let talk = KioConversationSummary(id: "c", updatedAt: stamp, count: 2)
            XCTAssertFalse(talk.displayLine.contains("T10:00"), talk.displayLine)
        }
    }

    func testUndoJobUndoesTheWholeTurnAndARefusalOrLostResponseChangesNothing() async {
        let list = "[\(action("a", job: job, allowed: true)),\(action("b", job: job, allowed: true))]"
        var response = (403, #"{"error":"Eso no se puede hacer desde el móvil"}"#)
        let model = await kio(actions: list) { response }
        let revision = model.revision

        for (status, body, expected) in [
            (403, "{}", "Actualiza Kioku"), (404, #"{"error":"No existe"}"#, "Actualiza Kioku"),
            (409, #"{"error":"«Notas/A.md» cambió después del trabajo"}"#, "cambió después"),
            (502, "{}", "repetirlo no duplica"), (200, #"{"undone":[]}"#, "repetirlo no duplica"),
        ] {
            response = (status, body)
            let undone = await model.undoJob(model.undoableJob(in: model.actions))
            XCTAssertFalse(undone, "\(status): no se anunció «Deshecho»")
            XCTAssertTrue(model.error?.contains(expected) == true, "\(status): \(model.error ?? "")")
            XCTAssertTrue(model.actions.allSatisfy { $0.undone == nil })
        }
        XCTAssertEqual(model.revision, revision)

        response = (200, "{\"undone\":[\(action("a", job: job, allowed: false, undone: true)),\(action("b", job: job, allowed: false, undone: true))]}")
        let shown = model.actions // el mensaje del chat guarda esta copia
        XCTAssertEqual(model.undone(in: shown), [])
        let succeeded = await model.undoJob(model.undoableJob(in: model.actions))
        XCTAssertTrue(succeeded)
        XCTAssertEqual(model.undone(in: shown), ["a", "b"], "el chat dice «Deshecho» aunque su copia sea la de antes")
        XCTAssertNil(model.error)
        XCTAssertTrue(model.actions.allSatisfy { $0.undone != nil })
        XCTAssertEqual(model.revision, revision + 1)
        XCTAssertEqual(posts("/api/assistant/undo-job").last, ["sessionId": job])
    }

    func testSingleUndoReportsSuccessOnlyWhenTheMacConfirmsIt() async {
        let list = "[\(action("a", job: nil, allowed: false))]"
        var response = (500, "{}")
        let model = await kio(actions: list) { response }
        let first = await model.undo(model.actions[0])
        XCTAssertFalse(first)
        XCTAssertNil(model.actions.first?.undone)

        response = (200, action("a", job: nil, allowed: false, undone: true))
        let second = await model.undo(model.actions[0])
        XCTAssertTrue(second)
        XCTAssertNotNil(model.actions.first?.undone)
    }
}
