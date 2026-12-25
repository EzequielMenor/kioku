import XCTest
@testable import Kioku

@MainActor
private final class CollectionsReader: KiokuReader {
    var requests: [KiokuEndpoint] = []
    var response = "[]"
    var responses: [(KiokuEndpoint, String)] = []
    var failure: KiokuEndpoint?
    var failureError: KiokuError = .notFound
    var cachedAt: Date?

    func readSnapshot<T: Decodable>(_ endpoint: KiokuEndpoint, as type: T.Type) async throws -> ReadSnapshot<T> {
        let value: T = try await read(endpoint, as: type)
        return ReadSnapshot(value: value, cachedAt: cachedAt)
    }

    func read<T: Decodable>(_ endpoint: KiokuEndpoint, as type: T.Type) async throws -> T {
        requests.append(endpoint)
        if failure == endpoint { throw failureError }
        let json = responses.first { $0.0 == endpoint }?.1 ?? response
        guard let value = try? JSONDecoder().decode(T.self, from: Data(json.utf8)) else { throw KiokuError.badResponse }
        return value
    }
}

@MainActor
final class CollectionsTests: XCTestCase {
    func testAgendaRequestsSelectedLocalDayAndDecodesEntries() async {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Pacific/Auckland")!
        let date = calendar.date(from: DateComponents(year: 2026, month: 3, day: 8))!
        let reader = CollectionsReader()
        reader.response = #"{"items":[{"path":"Agenda/Reunión.md","title":"Reunión","kind":"event","start":"2026-03-08T09:00","end":"2026-03-08T10:00","taskPath":null}],"tasks":[{"path":"Tareas/Hoy.md","title":"Hoy","status":"todo","due":"2026-03-08"},{"path":"Tareas/Otra.md","title":"Otra","status":"todo","due":"2026-03-09"}]}"#
        let model = AgendaModel(reader: reader, date: date, calendar: calendar)

        await model.load()

        XCTAssertEqual(reader.requests, [.calendar(from: "2026-03-08", to: "2026-03-08")])
        XCTAssertEqual(model.entries.first?.title, "Reunión")
        XCTAssertEqual(model.tasks.map(\.title), ["Hoy"])
        await model.load()
        XCTAssertEqual(model.dayKey, "2026-03-08")
    }

    func testAgendaMovesAcrossLocalDayAndKeepsLocalDateKeyAcrossDST() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "America/Los_Angeles")!
        let beforeDST = calendar.date(from: DateComponents(year: 2026, month: 3, day: 8, hour: 12))!
        let model = AgendaModel(reader: CollectionsReader(), date: beforeDST, calendar: calendar)

        model.moveDay(by: 1)

        XCTAssertEqual(model.dayKey, "2026-03-09")
        XCTAssertEqual(AgendaModel.key(model.selectedDate, calendar: calendar), model.dayKey)
    }

    func testInvalidEntryDoesNotHideRestOfDay() throws {
        let json = #"{"items":[null,{"path":"Agenda/A.md","title":"Cita","kind":"event","start":"2026-03-08T09:00","end":"2026-03-08T10:00"}]}"#
        let day = try JSONDecoder().decode(CalendarDayData.self, from: Data(json.utf8))
        XCTAssertEqual(day.items.map(\.title), ["Cita"])
    }

    /// Punto 5: la agenda usa la copia del día sin conexión y conserva el día visible si falla una recarga.
    func testAgendaKeepsItsDayAndUsesTheCachedCopyWhenARefreshFails() async {
        let reader = CollectionsReader()
        reader.response = #"{"items":[{"path":"Agenda/Reunión.md","title":"Reunión","kind":"event","start":"2026-03-08T09:00","end":"2026-03-08T10:00"}],"tasks":[{"path":"Tareas/Hoy.md","title":"Hoy","status":"todo","due":"2026-03-08"}]}"#
        reader.cachedAt = Date(timeIntervalSince1970: 1_000)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let date = calendar.date(from: DateComponents(year: 2026, month: 3, day: 8))!
        let model = AgendaModel(reader: reader, date: date, calendar: calendar)

        await model.load()
        XCTAssertEqual(model.entries.map(\.title), ["Reunión"])
        XCTAssertEqual(model.cachedAt, Date(timeIntervalSince1970: 1_000))

        reader.failure = .calendar(from: "2026-03-08", to: "2026-03-08")
        reader.failureError = .unreachable
        await model.load()
        XCTAssertEqual(model.entries.map(\.title), ["Reunión"], "un fallo al refrescar no borra el día que ya se veía")
        XCTAssertEqual(model.cachedAt, Date(timeIntervalSince1970: 1_000), "sigue marcado como copia sin conexión")
        XCTAssertEqual(model.error, .unreachable)
        XCTAssertEqual(model.dayKey, "2026-03-08")
    }

    func testAgendaKeepsSelectedDayWhenANewDayFailsToLoad() async {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let date = calendar.date(from: DateComponents(year: 2026, month: 3, day: 8))!
        let reader = CollectionsReader()
        reader.failure = .calendar(from: "2026-03-09", to: "2026-03-09")
        reader.failureError = .unreachable
        let model = AgendaModel(reader: reader, date: date, calendar: calendar)

        model.moveDay(by: 1)
        await model.load()

        XCTAssertEqual(model.dayKey, "2026-03-09")
        XCTAssertNil(model.data)
        XCTAssertEqual(model.error, .unreachable)
        model.moveDay(by: -1)
        XCTAssertEqual(model.dayKey, "2026-03-08")
        XCTAssertNil(model.error)
    }

    /// Punto 5: etiquetas por día para eventos de varios días, de 24 h y que cruzan medianoche.
    func testAgendaLabelsMultiDayAndMidnightEventsDayByDay() {
        let fiesta = CalendarEntry(path: "Calendario/fiesta.md", title: "Fiesta que cruza medianoche", kind: "event",
                                   start: "2026-12-18T23:00", end: "2026-12-19T01:00")
        XCTAssertEqual(AgendaModel.detail(for: fiesta, on: "2026-12-18"),
                       "23:00–hasta el sábado 01:00 · día 1 de 2 · Evento")
        XCTAssertEqual(AgendaModel.detail(for: fiesta, on: "2026-12-19"),
                       "Hasta las 01:00 (desde el viernes a las 23:00) · día 2 de 2 · Evento")

        let viaje = CalendarEntry(path: "Calendario/viaje.md", title: "Viaje de varios días", kind: "event",
                                  start: "2026-12-20T09:00", end: "2026-12-23T10:00")
        XCTAssertEqual(AgendaModel.detail(for: viaje, on: "2026-12-20"),
                       "09:00–hasta el miércoles 10:00 · día 1 de 4 · Evento")
        XCTAssertEqual(AgendaModel.detail(for: viaje, on: "2026-12-21"), "Todo el día · día 2 de 4 · Evento")
        XCTAssertEqual(AgendaModel.detail(for: viaje, on: "2026-12-22"), "Todo el día · día 3 de 4 · Evento")
        XCTAssertEqual(AgendaModel.detail(for: viaje, on: "2026-12-23"),
                       "Hasta las 10:00 (desde el domingo a las 09:00) · día 4 de 4 · Evento")

        let todoElDia = CalendarEntry(path: "Calendario/dia.md", title: "Todo el día", kind: "event",
                                      start: "2026-12-17T00:00", end: "2026-12-18T00:00")
        XCTAssertEqual(AgendaModel.detail(for: todoElDia, on: "2026-12-17"), "Todo el día · Evento")

        let cita = CalendarEntry(path: "Calendario/cita.md", title: "Cita", kind: "event",
                                 start: "2026-12-17T09:00", end: "2026-12-17T10:00")
        XCTAssertEqual(AgendaModel.detail(for: cita, on: "2026-12-17"), "09:00–10:00 · Evento")
    }

    func testDatabasesLoadListAndSelectedViewRows() async {
        let reader = CollectionsReader()
        reader.responses = [
            (.databases, #"[{"path":"Bases/Libros.md","title":"Libros","rows":2,"views":[{"name":"Lectura","kind":"list"}]},"malformed"]"#),
            (.database(path: "Bases/Libros.md", view: nil), #"{"database":{"path":"Bases/Libros.md","title":"Libros","views":[{"name":"Lectura","kind":"list"}]},"columns":[{"key":"author","type":"text"},{"key":"year","type":"number"}],"rows":[{"path":"Libros/Uno.md","title":"Uno","cells":{"author":"Ada","year":1843}},"malformed"],"total":1}"#)
        ]
        let model = DatabasesModel(reader: reader)

        await model.load()
        XCTAssertEqual(reader.requests, [.databases])
        XCTAssertNil(model.selectedDatabase)
        XCTAssertTrue(model.rows.isEmpty)

        await model.selectDatabase("Bases/Libros.md")
        XCTAssertEqual(model.selectedDatabase?.title, "Libros")
        XCTAssertEqual(reader.requests.last, .database(path: "Bases/Libros.md", view: nil))
        XCTAssertEqual(model.rows.map(\.title), ["Uno"])
        XCTAssertEqual(model.rows[0].displayValue(for: "author"), "Ada")
    }

    func testDatabasesOpenOnTheOneAskedForAndForgetItIfItIsGone() async {
        let reader = CollectionsReader()
        reader.responses = [
            (.databases, #"[{"path":"Bases/A.md","title":"A","views":[]}]"#),
            (.database(path: "Bases/A.md", view: nil), #"{"database":{"path":"Bases/A.md","title":"A","views":[]},"rows":[{"path":"A/Uno.md","title":"Uno","cells":{}}]}"#)
        ]
        let model = DatabasesModel(reader: reader, selecting: "Bases/A.md")
        await model.load()
        XCTAssertEqual(model.selectedDatabase?.title, "A")
        XCTAssertEqual(model.rows.map(\.title), ["Uno"])

        let gone = DatabasesModel(reader: reader, selecting: "Bases/Borrada.md")
        await gone.load()
        XCTAssertNil(gone.selectedPath)
        XCTAssertNil(gone.error)
    }

    func testChangingDatabaseClearsOldRowsAndFailedSelectionShowsError() async {
        let reader = CollectionsReader()
        reader.responses = [
            (.databases, #"[{"path":"Bases/A.md","title":"A","views":[]},{"path":"Bases/B.md","title":"B","views":[]}]"#),
            (.database(path: "Bases/A.md", view: nil), #"{"database":{"path":"Bases/A.md","title":"A","views":[]},"rows":[{"path":"A/Entrada.md","title":"Antigua","cells":{}}]}"#)
        ]
        reader.failure = .database(path: "Bases/B.md", view: nil)
        let model = DatabasesModel(reader: reader)
        await model.load()
        await model.selectDatabase("Bases/A.md")
        XCTAssertEqual(model.rows.map(\.title), ["Antigua"])

        await model.selectDatabase("Bases/B.md")

        XCTAssertTrue(model.rows.isEmpty)
        XCTAssertNil(model.result)
        XCTAssertEqual(model.error, .notFound)

        reader.failure = nil
        await model.selectDatabase("Bases/A.md")
        XCTAssertNil(model.error)
        XCTAssertEqual(model.rows.map(\.title), ["Antigua"])
    }

    func testBoardDatabaseDecodesGroupsAndKeepsRowsPerGroup() async {
        let reader = CollectionsReader()
        let board = #"{"database":{"path":"Bases/Libros.md","title":"Libros","views":[{"name":"Por estado","kind":"board"}]},"columns":[{"key":"title","type":"text"},{"key":"Autor","type":"text"}],"rows":[{"path":"Libros/1984.md","title":"1984","cells":{"Autor":"George Orwell"}},{"path":"Libros/Marta.md","title":"Marta","cells":{"Autor":"Marta Sanz"}}],"groups":[{"key":"Leyendo","rows":[{"path":"Libros/Marta.md","title":"Marta","cells":{"Autor":"Marta Sanz"}}]},{"key":"Leído","rows":[{"path":"Libros/1984.md","title":"1984","cells":{"Autor":"George Orwell"}}]}],"total":2}"#
        reader.responses = [
            (.databases, #"[{"path":"Bases/Libros.md","title":"Libros","rows":2,"views":[{"name":"Por estado","kind":"board"}]}]"#),
            (.database(path: "Bases/Libros.md", view: nil), board)
        ]
        let model = DatabasesModel(reader: reader)
        await model.load()
        await model.selectDatabase("Bases/Libros.md")

        XCTAssertEqual(model.result?.groups.map(\.key), ["Leyendo", "Leído"])
        XCTAssertEqual(model.result?.groups.map { $0.rows.map(\.title) }, [["Marta"], ["1984"]])
        XCTAssertEqual(model.result?.groups.first?.title, "Leyendo")
        XCTAssertEqual(DatabaseGroup(key: "", rows: []).title, "Sin valor")
    }

    func testDatabaseWithoutGroupsDecodesWithEmptyGroups() async throws {
        let json = #"{"database":{"path":"Bases/A.md","title":"A","views":[]},"rows":[{"path":"A/Uno.md","title":"Uno","cells":{}}],"groups":null,"total":1}"#
        let result = try JSONDecoder().decode(DatabaseResult.self, from: Data(json.utf8))
        XCTAssertTrue(result.groups.isEmpty)
        XCTAssertEqual(result.rows.map(\.title), ["Uno"])
    }
}
