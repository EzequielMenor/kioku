import XCTest
@testable import Kioku

@MainActor
private final class CollectionsReader: KiokuReader {
    var requests: [KiokuEndpoint] = []
    var response = "[]"
    var responses: [(KiokuEndpoint, String)] = []
    var failure: KiokuEndpoint?

    func read<T: Decodable>(_ endpoint: KiokuEndpoint, as type: T.Type) async throws -> T {
        requests.append(endpoint)
        if failure == endpoint { throw KiokuError.notFound }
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
}
