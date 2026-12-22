import XCTest
@testable import Kioku

/// JSON con la forma real de `src/server/server.ts` / `src/core/kioku.ts` (campos extra incluidos).
final class APIModelsTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    private let taskJSON = #"""
    {"path":"Tareas/Pagar IVA.md","title":"Pagar IVA","status":"todo","projectPath":"Proyectos/Gestoría.md","projectTitle":"Gestoría","due":"2026-11-19","priority":1,"doneAt":null,"mtime":1763630000000.5,"focus":null}
    """#

    func testGraphKeepsVisibleConnectionsWhenItFiltersNodesOrReceivesInvalidEdges() throws {
        let graph = try decode(NoteGraph.self, #"""
        {"nodes":[{"path":"Notas/A.md","title":"A","type":"note","degree":2},
                  {"path":"../Fuera.md","title":"Oculta","type":"note","degree":1},
                  {"path":"Recursos/Café.md","title":"","type":"resource","degree":1},
                  {"path":"Kio/Memoria.md","title":"Memoria","type":"note","degree":2}],
         "edges":[[0,2],[2,0],[0,1],[0,3],[2,42],[2,2],[1,2,3]],"total":7,"isolated":3}
        """#)
        XCTAssertEqual(graph.nodes.map(\.displayTitle), ["A", "Café"])
        XCTAssertEqual(graph.edges, [.init(first: 0, second: 1)])
        XCTAssertEqual(graph.neighbors(of: 1), [0])
        XCTAssertEqual(graph.total, 7)
        let positions = NoteGraphLayout.positions(for: graph)
        XCTAssertEqual(NoteGraphLayout.positions(for: graph), positions)
        XCTAssertNotEqual(positions[0], positions[1])
        XCTAssertTrue(positions.allSatisfy { abs($0.x) <= 0.5 && abs($0.y) <= 0.5 })
    }

    // MARK: Hoy

    func testTodayDecodesRealShape() throws {
        let json = #"""
        {"date":"2026-11-20","focus":{"active":false},
         "suggestion":{"task":\#(taskJSON),"score":160,"reasons":["venció ayer","prioridad alta"]},
         "alternatives":[{"task":{"path":"Tareas/Llamar.md","title":"Llamar al fontanero","status":"doing","projectPath":null,"projectTitle":null,"due":"2026-11-20","priority":2,"doneAt":null,"mtime":1,"focus":null},"score":140,"reasons":["vence hoy","ya la empezaste"]}],
         "resume":[{"project":{"path":"Proyectos/Casa.md","title":"Casa","status":"active"},"idleDays":3,"lastActivity":"2026-11-17T09:00:00.000Z",
                    "lastCheckpoint":{"ts":"2026-11-17T09:00:00.000Z","text":"Falta elegir la pintura"},"decisions":["Pintar en blanco roto"],
                    "open":[\#(taskJSON),\#(taskJSON)],"touched":[{"path":"Notas/Pintura.md","title":"Pintura"}]}],
         "inbox":{"count":5,"items":[{"path":"Bandeja/idea.md","title":"idea"},{"path":"Bandeja/llamar.md","title":"llamar"}]},
         "overdue":1,"proposals":2,"campoNuevo":{"x":1}}
        """#
        let today = try decode(TodayData.self, json)
        XCTAssertEqual(today.date, "2026-11-20")
        XCTAssertEqual(today.focus, .init(active: false))
        XCTAssertEqual(today.suggestion?.task.title, "Pagar IVA")
        XCTAssertEqual(today.suggestion?.task.priority, 1)
        XCTAssertEqual(today.suggestion?.task.due, "2026-11-19")
        XCTAssertEqual(today.suggestion?.task.projectTitle, "Gestoría")
        XCTAssertEqual(today.suggestion?.reasons, ["venció ayer", "prioridad alta"])
        XCTAssertEqual(today.alternatives.count, 1)
        XCTAssertEqual(today.alternatives.first?.task.status, .doing)
        XCTAssertEqual(today.resume.count, 1)
        XCTAssertEqual(today.resume.first?.project.title, "Casa")
        XCTAssertEqual(today.resume.first?.idleDays, 3)
        XCTAssertEqual(today.resume.first?.lastCheckpoint, "Falta elegir la pintura")
        XCTAssertEqual(today.resume.first?.openTasks, 2)
        XCTAssertEqual(today.inbox.count, 5)
        XCTAssertEqual(today.inbox.items.map(\.title), ["idea", "llamar"])
        XCTAssertEqual(today.overdue, 1)
        XCTAssertEqual(today.proposals, 2)
    }

    func testTodayAsFilteredForMobilePrivacy() throws {
        // `mobileView`: lo privado desaparece y el foco queda `{active:false}`.
        let json = #"{"date":"2026-11-20","focus":{"active":false},"suggestion":null,"alternatives":[],"resume":[],"inbox":{"count":0,"items":[]},"overdue":0,"proposals":0}"#
        let today = try decode(TodayData.self, json)
        XCTAssertNil(today.suggestion)
        XCTAssertTrue(today.resume.isEmpty)
        XCTAssertEqual(today.inbox, .init())
    }

    func testTodayToleratesMissingNullAndMalformedFields() throws {
        XCTAssertEqual(try decode(TodayData.self, "{}"), TodayData())
        let json = #"""
        {"date":null,"focus":null,"suggestion":{"reasons":["x"]},"alternatives":[{"nope":1},{"task":{"path":"A.md"},"reasons":["ok"]}],
         "resume":[{"idleDays":2},{"project":{"path":"P.md","title":"P"},"idleDays":2.0,"lastCheckpoint":null,"open":"mal"}],
         "inbox":{"items":[{"path":"B.md"},{"title":"sin ruta"}]},"overdue":"3","proposals":null}
        """#
        let today = try decode(TodayData.self, json)
        XCTAssertNil(today.suggestion, "una sugerencia sin tarea se descarta, no rompe «Hoy»")
        XCTAssertEqual(today.alternatives.map(\.task.path), ["A.md"])
        XCTAssertEqual(today.alternatives.first?.task.title, "A", "sin título se usa el nombre de la nota")
        XCTAssertEqual(today.resume.map(\.project.path), ["P.md"])
        XCTAssertEqual(today.resume.first?.idleDays, 2)
        XCTAssertEqual(today.resume.first?.openTasks, 0)
        XCTAssertEqual(today.inbox.items.map(\.path), ["B.md"])
        XCTAssertEqual(today.overdue, 0)
        XCTAssertEqual(today.proposals, 0)
    }

    // MARK: Tareas

    func testTasksDecodeAndDropMalformedRows() throws {
        let json = #"""
        [\#(taskJSON),
         {"path":"Tareas/Sin fecha.md","title":"Sin fecha","status":"doing","projectPath":null,"projectTitle":null,"due":null,"priority":null,"doneAt":null,"mtime":2,"focus":"2026-11-20"},
         {"path":"Tareas/Hecha.md","title":"Hecha","status":"done","due":"2026-11-01","priority":2.0,"doneAt":"2026-11-02T10:00:00.000Z","mtime":3},
         {"title":"sin ruta"}, 7, null,
         {"path":"Tareas/Rara.md","title":"Rara","status":"archivada"}]
        """#
        let tasks = try decode(LossyList<TaskItem>.self, json).items
        XCTAssertEqual(tasks.map(\.title), ["Pagar IVA", "Sin fecha", "Hecha", "Rara"])
        XCTAssertEqual(tasks.map(\.status), [.todo, .doing, .done, .unknown])
        XCTAssertEqual(tasks[2].priority, 2)
        XCTAssertEqual(tasks[2].doneAt, "2026-11-02T10:00:00.000Z")
        XCTAssertNil(tasks[1].due)
    }

    // MARK: Búsqueda

    func testSearchHitsDecode() throws {
        let json = #"""
        [{"path":"Notas/Pintura.md","title":"Pintura","type":"note","snippet":"elegir «pintura» blanca…","kind":"content","score":3.2},
         {"path":"Proyectos/Casa.md","title":"Casa","type":"project","snippet":"Reforma","kind":"title","score":1090},
         {"path":"Raras/X.md","type":null}]
        """#
        let hits = try decode(LossyList<SearchHit>.self, json).items
        XCTAssertEqual(hits.map(\.path), ["Notas/Pintura.md", "Proyectos/Casa.md", "Raras/X.md"])
        XCTAssertEqual(hits[0].snippet, "elegir «pintura» blanca…")
        XCTAssertEqual(hits[2].title, "X")
        XCTAssertNil(hits[2].type)
        XCTAssertEqual(try decode(LossyList<SearchHit>.self, "[]").items, [])
    }

    func testSearchSnippetBoldsMarkedText() {
        let text = InlineText.searchSnippet("elegir «pintura» blanca")
        XCTAssertEqual(String(text.characters), "elegir pintura blanca")
        let bold = text.runs.filter { $0.inlinePresentationIntent == .stronglyEmphasized }.map { String(text[$0.range].characters) }
        XCTAssertEqual(bold, ["pintura"])
    }

    // MARK: Nota

    private let noteJSON = #"""
    {"path":"Notas/Pintura.md","text":"---\nid: 01HX\n---\n# Pintura\n\nElegir [[Casa]].\n","hash":"abc",
     "note":{"title":"Pintura","type":"note","tags":["casa","obra"],
             "fm":{"id":"01HX","type":"note","tags":["casa","obra"],"project":"[[Casa]]","priority":2,"hecho":false,"anidado":{"a":1},"fechas":["2026-11-01","2026-11-02"],"alias":"[[Casa|la casa]]"},
             "fmError":false},
     "backlinks":[{"path":"Proyectos/Casa.md","title":"Casa","type":"project","context":"… [[Pintura]] …"}],
     "outgoing":[{"target":"Casa","path":"Proyectos/Casa.md","title":"Casa"},{"target":"No existe","path":null,"title":null}],
     "unlinked":[{"path":"X.md","title":"X","type":"note","context":""}]}
    """#

    func testNoteDecodesAndBuildsContent() throws {
        let data = try decode(NoteData.self, noteJSON)
        XCTAssertEqual(data.path, "Notas/Pintura.md")
        XCTAssertEqual(data.info?.tags, ["casa", "obra"])
        XCTAssertEqual(data.backlinks.map(\.title), ["Casa"])
        XCTAssertEqual(data.outgoing.count, 2)
        XCTAssertNil(data.outgoing[1].path)

        let content = NoteContent(data)
        XCTAssertEqual(content.title, "Pintura")
        // Frontmatter oculto: el primer bloque es el encabezado, no `id: 01HX`.
        guard case .heading(1, _)? = content.blocks.first else { return XCTFail("\(content.blocks)") }
        XCTAssertFalse("\(content.blocks)".contains("01HX"))
        XCTAssertEqual(content.properties.map(\.name), ["priority", "project", "type", "alias", "fechas", "hecho", "etiquetas"])
        let values = Dictionary(uniqueKeysWithValues: content.properties.map { ($0.name, $0.value) })
        XCTAssertEqual(values["priority"], "2")
        XCTAssertEqual(values["project"], "Casa")
        XCTAssertEqual(values["alias"], "la casa")
        XCTAssertEqual(values["hecho"], "No")
        XCTAssertEqual(values["fechas"], "2026-11-01, 2026-11-02")
        XCTAssertEqual(values["etiquetas"], "#casa #obra")
        XCTAssertNil(values["id"])
        XCTAssertNil(values["anidado"])
    }

    func testNoteToleratesNullNoteAndMissingLists() throws {
        let data = try decode(NoteData.self, #"{"path":"Suelta.md","text":"Hola","note":null}"#)
        XCTAssertNil(data.info)
        XCTAssertTrue(data.backlinks.isEmpty)
        let content = NoteContent(data)
        XCTAssertEqual(content.title, "Suelta")
        XCTAssertTrue(content.properties.isEmpty)
        XCTAssertThrowsError(try decode(NoteData.self, #"{"text":"sin ruta"}"#))
    }

    func testResolveDecodes() throws {
        XCTAssertEqual(try decode(ResolveData.self, #"{"path":"Notas/Pintura.md"}"#).path, "Notas/Pintura.md")
        XCTAssertNil(try decode(ResolveData.self, #"{"path":null}"#).path)
    }

    // MARK: Fechas y agrupación

    func testRelativeDays() {
        let today = "2026-11-20"
        XCTAssertEqual(ISODay.relative("2026-11-20", today: today), "hoy")
        XCTAssertEqual(ISODay.relative("2026-11-21", today: today), "mañana")
        XCTAssertEqual(ISODay.relative("2026-11-19", today: today), "ayer")
        XCTAssertEqual(ISODay.relative("2026-11-17", today: today), "hace 3 d")
        XCTAssertEqual(ISODay.relative("2026-11-23", today: today), "en 3 d")
        XCTAssertEqual(ISODay.relative("2026-12-05", today: today), "5 dic")
        XCTAssertEqual(ISODay.relative("pronto", today: today), "pronto")
        XCTAssertNil(ISODay.number("2026-02-31"))
        XCTAssertNil(ISODay.number("2026-2-3"))
        XCTAssertTrue(ISODay.isOverdue("2026-11-19", today: today))
        XCTAssertFalse(ISODay.isOverdue("2026-11-20", today: today))
        XCTAssertFalse(ISODay.isOverdue(nil, today: today))
        XCTAssertEqual(ISODay.human("2026-11-18"), "miércoles, 18 de noviembre")
        XCTAssertEqual(ISODay.today(now: Date(timeIntervalSince1970: 0), calendar: { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }()), "1970-01-01")
    }

    func testTaskGroupingPreservesStatusOrderAndSearch() {
        let today = "2026-11-20"
        let tasks = [
            TaskItem(path: "a.md", title: "En curso", status: .doing, due: "2026-11-30"),
            TaskItem(path: "b.md", title: "Vencida", status: .todo, due: "2026-11-10", priority: 2),
            TaskItem(path: "c.md", title: "Vencida alta", status: .todo, due: "2026-11-10", priority: 1),
            TaskItem(path: "d.md", title: "Hoy", status: .todo, due: "2026-11-20"),
            TaskItem(path: "e.md", title: "Próxima", status: .todo, due: "2026-11-25"),
            TaskItem(path: "f.md", title: "Sin fecha", status: .todo),
            TaskItem(path: "g.md", title: "Fecha rara", status: .todo, due: "algún día"),
            TaskItem(path: "h.md", title: "Hecha ayer", status: .done, doneAt: "2026-11-19T10:00:00.000Z"),
            TaskItem(path: "i.md", title: "Hecha antes", status: .done, doneAt: "2026-11-01T10:00:00.000Z"),
        ]
        let open = TaskGrouping.groups(tasks, today: today)
        XCTAssertEqual(open.map(\.title), ["En curso", "Vencidas", "Hoy", "Próximos 7 días", "Sin fecha"])
        XCTAssertEqual(open[1].tasks.map(\.title), ["Vencida alta", "Vencida"], "a igual fecha, primero la de mayor prioridad")
        XCTAssertEqual(open[4].tasks.map(\.title), ["Fecha rara", "Sin fecha"])
        let all = TaskGrouping.groups(tasks, today: today, includeCompleted: true)
        XCTAssertEqual(all.last?.title, "Completadas")
        XCTAssertEqual(all.last?.tasks.map(\.title), ["Hecha ayer", "Hecha antes"])
        XCTAssertEqual(TaskGrouping.groups(tasks, today: today, filter: "próx").flatMap(\.tasks).map(\.title), ["Próxima"])
        XCTAssertTrue(TaskGrouping.groups(tasks, today: today, filter: "zzz").isEmpty)
        XCTAssertTrue(TaskGrouping.groups([], today: today).isEmpty)
    }

    func testTaskGroupingSplitsFutureTasksByWeekAndMonthAcrossYears() {
        let today = "2026-12-20"
        let tasks = [
            TaskItem(path: "jan.md", title: "Revisar el plan", status: .todo, projectTitle: "Trabajo", due: "2027-01-03"),
            TaskItem(path: "dec.md", title: "Preparar enero", status: .todo, due: "2026-12-28"),
            TaskItem(path: "week.md", title: "Enviar informe", status: .todo, due: "2026-12-27"),
            TaskItem(path: "doing.md", title: "En curso", status: .doing, due: "2027-01-04"),
        ]
        let groups = TaskGrouping.groups(tasks, today: today)
        XCTAssertEqual(groups.map(\.kind), [.doing, .upcoming, .later])
        XCTAssertEqual(groups.first { $0.kind == .upcoming }?.tasks.map(\.path), ["week.md"])
        let months = groups.first { $0.kind == .later }?.months
        XCTAssertEqual(months?.map(\.title), ["diciembre de 2026", "enero de 2027"])
        XCTAssertEqual(months?.map { $0.tasks.map(\.path) }, [["dec.md"], ["jan.md"]])

        let search = TaskGrouping.groups(tasks, today: today, filter: "trabajo")
        XCTAssertEqual(search.map(\.kind), [.later])
        XCTAssertEqual(search.first?.months.map(\.id), ["2027-01"])
        XCTAssertEqual(search.first?.tasks.map(\.path), ["jan.md"])
    }

    func testProjectLayoutHighlightsCurrentOrDueSoonWithoutDuplicatingTheRow() {
        let today = "2026-12-20"
        let tasks = [
            TaskItem(path: "later.md", title: "Lejana", status: .todo, due: "2027-01-10"),
            TaskItem(path: "upcoming.md", title: "Semana", status: .todo, due: "2026-12-25"),
            TaskItem(path: "today.md", title: "Hoy", status: .todo, due: "2026-12-20"),
            TaskItem(path: "overdue.md", title: "Vencida", status: .todo, due: "2026-12-18"),
            TaskItem(path: "undated.md", title: "Sin fecha", status: .todo),
        ]

        let layout = TaskGrouping.projectLayout(TaskGrouping.groups(tasks, today: today))
        XCTAssertEqual(layout.next?.path, "overdue.md")
        XCTAssertEqual(layout.pending.map(\.path), ["today.md", "upcoming.md", "undated.md"])
        XCTAssertEqual(layout.later?.tasks.map(\.path), ["later.md"])
        XCTAssertFalse(layout.pending.contains { $0.path == layout.next?.path }, "no duplica la fila")

        let withDoing = TaskGrouping.groups(
            tasks + [TaskItem(path: "doing.md", title: "En curso", status: .doing, due: "2027-02-01")],
            today: today
        )
        let doingLayout = TaskGrouping.projectLayout(withDoing)
        XCTAssertEqual(doingLayout.next?.path, "doing.md", "una tarea ya elegida destaca aunque venza más adelante")
        XCTAssertEqual(doingLayout.pending.map(\.path), ["overdue.md", "today.md", "upcoming.md", "undated.md"])
        XCTAssertFalse(doingLayout.pending.contains { $0.path == doingLayout.next?.path })
        XCTAssertEqual(doingLayout.later?.tasks.map(\.path), ["later.md"])

        let todayOnly = TaskGrouping.projectLayout(TaskGrouping.groups(
            [TaskItem(path: "today.md", status: .todo, due: today)], today: today
        ))
        XCTAssertEqual(todayOnly.next?.path, "today.md")
        XCTAssertTrue(todayOnly.pending.isEmpty)

        let futureOnly = TaskGrouping.projectLayout(TaskGrouping.groups([
            TaskItem(path: "later.md", status: .todo, due: "2027-01-10"),
            TaskItem(path: "upcoming.md", status: .todo, due: "2026-12-25"),
            TaskItem(path: "undated.md", status: .todo),
        ], today: today))
        XCTAssertNil(futureOnly.next, "una fecha lejana o sin fecha no se recomienda como inmediata")
        XCTAssertEqual(futureOnly.pending.map(\.path), ["upcoming.md", "undated.md"])
        XCTAssertEqual(futureOnly.later?.tasks.map(\.path), ["later.md"])
    }
}
