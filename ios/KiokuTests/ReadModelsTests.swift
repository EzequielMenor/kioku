import XCTest
@testable import Kioku

@MainActor
private final class FakeReader: KiokuReader {
    private(set) var requests: [KiokuEndpoint] = []
    var handler: (KiokuEndpoint) async throws -> String = { _ in "[]" }

    func read<T: Decodable>(_ endpoint: KiokuEndpoint, as type: T.Type) async throws -> T {
        requests.append(endpoint)
        let json = try await handler(endpoint)
        guard let value = try? JSONDecoder().decode(T.self, from: Data(json.utf8)) else { throw KiokuError.badResponse }
        return value
    }
}

@MainActor
final class ReadModelsTests: XCTestCase {
    private func settle(_ milliseconds: Int = 400) async {
        try? await Task.sleep(for: .milliseconds(milliseconds))
    }

    private func hit(_ title: String) -> String {
        #"[{"path":"Notas/\#(title).md","title":"\#(title)","type":"note","snippet":"…","kind":"title","score":1}]"#
    }

    // MARK: búsqueda

    func testSearchDebounceCollapsesTypingIntoOneRequest() async {
        let reader = FakeReader()
        reader.handler = { _ in self.hit("Casa") }
        let model = SearchModel(reader: reader, debounce: .milliseconds(80))
        model.query = "c"
        model.query = "ca"
        model.query = "cas"
        await settle()
        XCTAssertEqual(reader.requests, [.search(query: "cas", limit: SearchModel.limit)])
        XCTAssertEqual(model.results.map(\.title), ["Casa"])
        XCTAssertEqual(model.answeredQuery, "cas")
        XCTAssertFalse(model.isSearching)
    }

    func testClearingTheQueryCancelsThePendingSearch() async {
        let reader = FakeReader()
        let model = SearchModel(reader: reader, debounce: .milliseconds(80))
        model.query = "casa"
        model.query = "   "
        await settle(250)
        XCTAssertTrue(reader.requests.isEmpty)
        XCTAssertTrue(model.results.isEmpty)
        XCTAssertFalse(model.isSearching)
    }

    func testNewQueryCancelsTheSearchInFlightAndIgnoresItsAnswer() async {
        let reader = FakeReader()
        var cancelled: [String] = []
        reader.handler = { endpoint in
            guard case .search(let query, _) = endpoint else { return "[]" }
            if query == "lenta" {
                do { try await Task.sleep(for: .milliseconds(500)) } catch { await MainActor.run { cancelled.append(query) }; throw error }
                return self.hit("Vieja")
            }
            return self.hit("Nueva")
        }
        let model = SearchModel(reader: reader, debounce: .milliseconds(10))
        model.query = "lenta"
        await settle(120) // la petición lenta ya está en vuelo
        model.query = "rapida"
        await settle(700)
        XCTAssertEqual(model.results.map(\.title), ["Nueva"], "la respuesta de la búsqueda anterior no debe pisar la nueva")
        XCTAssertEqual(cancelled, ["lenta"], "la petición anterior se cancela")
        XCTAssertEqual(model.answeredQuery, "rapida")
        XCTAssertNil(model.error)
    }

    func testSearchNowSkipsTheDebounce() async {
        let reader = FakeReader()
        reader.handler = { _ in self.hit("Casa") }
        let model = SearchModel(reader: reader, debounce: .seconds(5))
        model.query = "casa"
        model.searchNow()
        await settle(150)
        XCTAssertEqual(model.results.count, 1)
    }

    func testSearchErrorIsShownWithItsNextStep() async {
        let reader = FakeReader()
        reader.handler = { _ in throw KiokuError.unreachable }
        let model = SearchModel(reader: reader, debounce: .milliseconds(10))
        model.query = "casa"
        await settle(200)
        XCTAssertEqual(model.error, .unreachable)
        XCTAssertFalse(model.isSearching)
        XCTAssertFalse(model.error!.advice.isEmpty)
    }

    // MARK: Hoy y tareas

    func testTodayLoadsAndKeepsLastValueWhenARefreshFails() async {
        let reader = FakeReader()
        reader.handler = { _ in #"{"date":"2026-11-20","overdue":2}"# }
        let model = TodayModel(reader: reader)
        await model.load()
        XCTAssertEqual(model.output?.overdue, 2)
        XCTAssertNil(model.error)
        reader.handler = { _ in throw KiokuError.macOnly }
        await model.load()
        XCTAssertEqual(model.output?.overdue, 2, "un fallo al refrescar no borra lo que ya se veía")
        XCTAssertEqual(model.error, .macOnly)
        XCTAssertFalse(model.isLoading)
    }

    func testTodayFirstLoadFailureHasNoOutput() async {
        let reader = FakeReader()
        reader.handler = { _ in throw KiokuError.serverError }
        let model = TodayModel(reader: reader)
        await model.load()
        XCTAssertNil(model.output)
        XCTAssertEqual(model.error, .serverError)
    }

    func testTasksLoadOpenFirstAndCompletedOnDemand() async {
        let reader = FakeReader()
        reader.handler = { endpoint in
            if case .tasks(let statuses) = endpoint, statuses.contains(.done) {
                return #"[{"path":"H.md","title":"Hecha","status":"done","doneAt":"2026-11-19T10:00:00.000Z"}]"#
            }
            return #"[{"path":"A.md","title":"Pendiente","status":"todo","due":"2026-11-21","priority":1},{"path":"B.md","title":"En curso","status":"doing"}]"#
        }
        let model = TasksModel(reader: reader, today: { "2026-11-20" })
        await model.load()
        XCTAssertEqual(reader.requests, [.tasks(statuses: [.todo, .doing])])
        XCTAssertEqual(model.groups.map(\.title), ["En curso", "Próximas"])
        model.showCompleted = true
        await settle(200)
        XCTAssertTrue(reader.requests.contains(.tasks(statuses: [.done, .dropped])))
        XCTAssertEqual(model.groups.map(\.title), ["En curso", "Próximas", "Completadas"])
        model.filter = "pend"
        XCTAssertEqual(model.groups.flatMap(\.tasks).map(\.title), ["Pendiente"])
    }

    // MARK: nota y wikilinks

    private let noteJSON = #"""
    {"path":"Notas/Pintura.md","text":"# Pintura\n\nVer [[Casa]] y [[Otra]].","note":{"title":"Pintura","type":"note","tags":[],"fm":{}},
     "backlinks":[],"outgoing":[{"target":"Casa","path":"Proyectos/Casa.md","title":"Casa"},{"target":"Otra","path":null,"title":null}]}
    """#

    func testNoteLoadsAndParsesMarkdown() async {
        let reader = FakeReader()
        reader.handler = { _ in self.noteJSON }
        let model = NoteModel(route: NoteRoute(path: "Notas/Pintura.md"), reader: reader)
        await model.load()
        XCTAssertEqual(reader.requests, [.note(path: "Notas/Pintura.md")])
        XCTAssertEqual(model.output?.title, "Pintura")
        XCTAssertEqual(model.output?.blocks.count, 2)
    }

    func testWikilinkResolvesFromOutgoingWithoutAskingTheServer() async {
        let reader = FakeReader()
        reader.handler = { _ in self.noteJSON }
        let model = NoteModel(route: NoteRoute(path: "Notas/Pintura.md"), reader: reader)
        await model.load()
        let result = await model.resolve(target: "casa")
        XCTAssertEqual(result, .found("Proyectos/Casa.md"))
        XCTAssertEqual(reader.requests.count, 1, "no hace falta preguntar al Mac")
    }

    func testWikilinkFallsBackToResolveEndpoint() async {
        let reader = FakeReader()
        reader.handler = { endpoint in
            if case .resolve(let name) = endpoint { return name == "Otra" ? #"{"path":"Notas/Otra.md"}"# : #"{"path":null}"# }
            return self.noteJSON
        }
        let model = NoteModel(route: NoteRoute(path: "Notas/Pintura.md"), reader: reader)
        await model.load()
        let found = await model.resolve(target: "Otra")
        XCTAssertEqual(found, .found("Notas/Otra.md"))
        let missing = await model.resolve(target: "No existe")
        XCTAssertEqual(missing, .missing)
        XCTAssertEqual(reader.requests.last, .resolve(name: "No existe"))
    }

    func testWikilinkIgnoresUnsafeResolvedPathsAndReportsErrors() async {
        let reader = FakeReader()
        reader.handler = { _ in #"{"path":"../../etc/passwd"}"# }
        let model = NoteModel(route: NoteRoute(path: "Notas/Pintura.md"), reader: reader)
        let unsafe = await model.resolve(target: "x")
        XCTAssertEqual(unsafe, .missing)
        reader.handler = { _ in throw KiokuError.unreachable }
        let failed = await model.resolve(target: "x")
        XCTAssertEqual(failed, .failed(.unreachable))
        let empty = await model.resolve(target: "  ")
        XCTAssertEqual(empty, .missing)
    }

    func testNavigatorDoesNotStackTheSameNoteTwice() {
        let navigator = NoteNavigator()
        navigator.open("A.md")
        navigator.open("A.md")
        navigator.open("B.md")
        XCTAssertEqual(navigator.path.map(\.path), ["A.md", "B.md"])
    }
}
