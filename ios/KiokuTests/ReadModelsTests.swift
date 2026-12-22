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
        XCTAssertEqual(reader.requests, [.search(query: "cas", limit: SearchModel.limit + 1)])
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
            guard case .search(let query, _, _) = endpoint else { return "[]" }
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

    func testChangingFiltersReusesTheQueryWithoutDisplayingOldResults() async {
        let reader = FakeReader()
        reader.handler = { endpoint in
            guard case .search(_, _, let filter) = endpoint else { return "[]" }
            return self.hit(filter.isEmpty ? "Global" : "Café de viaje")
        }
        let model = SearchModel(reader: reader, debounce: .milliseconds(5))
        model.query = "café"
        await settle(120)
        XCTAssertEqual(model.results.map(\.title), ["Global"])
        let filter = NoteLibraryFilter(folder: "Viajes", tag: "café")
        model.update(query: "café", filter: filter)
        XCTAssertTrue(model.results.isEmpty)
        await settle(120)
        XCTAssertEqual(reader.requests.last, .search(query: "café", limit: SearchModel.limit + 1, filter: filter))
        XCTAssertEqual(model.results.map(\.title), ["Café de viaje"])
        XCTAssertEqual(model.answeredQuery, "café")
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
        XCTAssertEqual(model.groups.map(\.kind), [.doing, .upcoming])
        model.showCompleted = true
        await settle(200)
        XCTAssertTrue(reader.requests.contains(.tasks(statuses: [.done, .dropped])))
        XCTAssertEqual(model.groups.map(\.kind), [.doing, .upcoming, .completed])
        model.filter = "pend"
        XCTAssertEqual(model.groups.flatMap(\.tasks).map(\.title), ["Pendiente"])
    }

    func testProjectTasksUseTheLinkedPathAndKeepTheExistingDateGroups() async {
        let reader = FakeReader()
        reader.handler = { _ in
            #"""
            [
              {"path":"A.md","status":"todo","projectPath":"Proyectos/Casa.md","projectTitle":"Casa"},
              {"path":"B.md","status":"todo","due":"2026-11-27","projectPath":"Proyectos/Casa.md"},
              {"path":"C.md","status":"todo","due":"2026-11-28","projectPath":"Proyectos/Casa.md"},
              {"path":"D.md","status":"todo","projectPath":"Proyectos/Otra/Casa.md","projectTitle":"Casa"},
              {"path":"E.md","status":"todo"}
            ]
            """#
        }
        let model = TasksModel(reader: reader, today: { "2026-11-20" })
        await model.load()
        model.filter = "no coincide"
        XCTAssertTrue(model.groups.isEmpty)

        let groups = model.groups(overrides: [:], projectPath: "Proyectos/Casa.md")
        XCTAssertEqual(groups.map(\.kind), [.upcoming, .undated, .later])
        XCTAssertEqual(groups.flatMap(\.tasks).map(\.path), ["B.md", "A.md", "C.md"])
        XCTAssertEqual(groups.last?.months.map(\.id), ["2026-11"])
        XCTAssertEqual(model.groups(overrides: ["A.md": .done], projectPath: "Proyectos/Casa.md").map(\.kind),
                       [.upcoming, .later])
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

    func testProjectObjectiveOnlyShowsTheSavedSection() async {
        let reader = FakeReader()
        reader.handler = { _ in
            ##"{"path":"Proyectos/Casa.md","text":"# Casa\n\n## Objetivo\n\nPreparar la **mudanza**.\n\n### Alcance\n\nSolo el salón.\n\n## Decisiones\n\nPedir presupuestos."}"##
        }
        let model = NoteModel(route: NoteRoute(path: "Proyectos/Casa.md"), reader: reader)
        await model.load()
        XCTAssertEqual(model.output?.projectObjective, Markdown.parse("Preparar la **mudanza**.\n\n### Alcance\n\nSolo el salón."))

        reader.handler = { _ in
            ##"{"path":"Proyectos/Casa.md","text":"# Casa\n\n## Objetivo\n\n## Decisiones\n\nPedir presupuestos."}"##
        }
        await model.load()
        XCTAssertEqual(model.output?.projectObjective, [])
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

    // MARK: búsqueda con más de 30 y fragmentos limpios

    func testSearchAsksForOneExtraAndWarnsWhenThereAreMoreThan30Results() async {
        let reader = FakeReader()
        let hits = (1...35).map { "{\"path\":\"Notas/Carga \($0).md\",\"title\":\"Carga \($0)\",\"type\":\"note\",\"snippet\":\"texto\"}" }
        reader.handler = { _ in "[" + hits.joined(separator: ",") + "]" }
        let model = SearchModel(reader: reader, debounce: .milliseconds(10))
        model.query = "carga"
        await settle(200)

        XCTAssertEqual(model.results.count, 30)
        XCTAssertTrue(model.hasMore)
        XCTAssertEqual(SearchModel.limitNotice, "Mostrando 30; afina la búsqueda")
        XCTAssertEqual(reader.requests, [.search(query: "carga", limit: SearchModel.limit + 1)])
    }

    func testSearchWithExactly30ResultsDoesNotWarn() async {
        let reader = FakeReader()
        let hits = (1...30).map { "{\"path\":\"Notas/Carga \($0).md\",\"title\":\"Carga \($0)\",\"type\":\"note\",\"snippet\":\"texto\"}" }
        reader.handler = { _ in "[" + hits.joined(separator: ",") + "]" }
        let model = SearchModel(reader: reader, debounce: .milliseconds(10))
        model.query = "carga"
        await settle(200)

        XCTAssertEqual(model.results.count, 30)
        XCTAssertFalse(model.hasMore)
    }

    func testSearchSnippetsLoseMarkdownSymbolsAndAreCleanedInResults() async {
        XCTAssertEqual(
            SearchModel.plainSnippet("# Pan Masa madre y horno. Relacionado: [[Receta de la abuela]] y [[No existe]]. Web: https://example.com"),
            "Pan Masa madre y horno. Relacionado: Receta de la abuela y No existe. Web: https://example.com"
        )
        XCTAssertEqual(SearchModel.plainSnippet("- **fuerte** y *suave* con `código` y [un enlace](https://example.com)"),
                       "fuerte y suave con código y un enlace")

        let reader = FakeReader()
        reader.handler = { _ in self.hit("Pan").replacingOccurrences(of: "…", with: "# Pan **Masa** [[Receta|de la abuela]]") }
        let model = SearchModel(reader: reader, debounce: .milliseconds(10))
        model.query = "pan"
        await settle(200)
        XCTAssertEqual(model.results.first?.snippet, "Pan Masa de la abuela")
    }

    // MARK: copias de las notas de tareas para marcar sin red

    func testTasksLoadCachesTheNotesOfTheTasksItShows() async {
        let reader = FakeReader()
        reader.handler = { _ in
            #"[{"path":"T/A.md","title":"A","status":"todo"},{"path":"T/B.md","title":"B","status":"doing"}]"#
        }
        var cached: [String] = []
        let model = TasksModel(reader: reader, today: { "2026-11-20" }, cacheTaskNotes: { paths in cached = paths })
        await model.load()

        XCTAssertEqual(Set(cached), ["T/A.md", "T/B.md"])
        XCTAssertEqual(reader.requests, [.tasks(statuses: [.todo, .doing])])
    }

    func testTodayLoadCachesTheNotesOfSuggestedAndAlternativeTasks() async {
        let reader = FakeReader()
        reader.handler = { _ in
            #"{"date":"2026-11-20","focus":{"active":true,"taskPath":"T/F.md","taskTitle":"Foco"},"suggestion":{"task":{"path":"T/S.md","title":"Sugerida","status":"todo"},"reasons":["vence hoy"]},"alternatives":[{"task":{"path":"T/A.md","title":"Alternativa","status":"todo"}}]}"#
        }
        var cached: [String] = []
        let model = TodayModel(reader: reader, cacheTaskNotes: { paths in cached = paths })
        await model.load()

        XCTAssertEqual(Set(cached), ["T/F.md", "T/S.md", "T/A.md"])
    }

    // MARK: abrir notas directamente y mantener la ficha donde aporta

    func testNotesOpenDirectlyWhileTasksEventsAndBasesKeepTheirSheet() {
        for kind in [ItemRef.Kind.note, .resource, .journal, .capture, .project] {
            XCTAssertTrue(kind.opensNoteDirectly, "\(kind.rawValue) debe abrirse con un toque")
        }
        for kind in [ItemRef.Kind.task, .event, .database, .block, .area, .unknown] {
            XCTAssertFalse(kind.opensNoteDirectly, "\(kind.rawValue) mantiene la ficha")
        }
    }

    func testNavigatorDoesNotStackTheSameNoteTwice() {
        let navigator = NoteNavigator()
        navigator.open("A.md")
        navigator.open("A.md")
        navigator.open("B.md")
        XCTAssertEqual(navigator.path, [.note(NoteRoute(path: "A.md")), .note(NoteRoute(path: "B.md"))])
    }

    func testOpeningANoteFromTheGraphKeepsTheGraphOnTheStack() {
        let navigator = NoteNavigator()
        navigator.path = [.graph]
        navigator.open("Notas/Idea.md")
        XCTAssertEqual(navigator.path, [.graph, .note(NoteRoute(path: "Notas/Idea.md"))])
    }

    func testCaptureAndDatabaseRowsHaveReadableLabels() {
        XCTAssertEqual(ItemRef.Kind.capture.label, "Idea sin organizar")
        XCTAssertEqual(ItemRef.Kind.unknown.label, "Entrada")
        let row = ItemRef(path: "Libros/1984.md", title: "1984", kind: .database, label: "Libros")
        XCTAssertEqual(row.displayLabel, "Libros")
        let task = ItemRef(path: "Tareas/A.md", title: "A", kind: .task)
        XCTAssertEqual(task.displayLabel, "Tarea")
    }

    func testNotePropertiesAreShownInPlainLanguage() {
        let rows = [
            NoteProperty(name: "type", value: "note"),
            NoteProperty(name: "created", value: "2026-12-17T17:27:18.896Z"),
            NoteProperty(name: "priority", value: "1"),
            NoteProperty(name: "id", value: "01HX"),
            NoteProperty(name: "parked", value: "2026-12-17T17:00:00.000Z"),
            NoteProperty(name: "etiquetas", value: "#casa #obra")
        ]
        let shown = NotePropertyPreview.rows(from: rows, timeZone: TimeZone(identifier: "UTC")!)
        XCTAssertEqual(shown.map(\.label), ["Tipo", "Creada", "Prioridad", "Etiquetas"])
        XCTAssertEqual(shown.map(\.value), ["Nota", "17 dic 2026, 17:27", "Alta", ""])
        XCTAssertEqual(shown.last?.tags, ["casa", "obra"])
    }
}
