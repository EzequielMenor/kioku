import XCTest
@testable import Kioku

/// Inicio: qué cuenta como «tu día» y qué dice cada sección. 2026-12-25 es viernes.
final class HomeSummaryTests: XCTestCase {
    private let day = "2026-12-25"
    private let next = "2026-12-26"

    private func entry(_ title: String, _ start: String, _ end: String, state: String? = nil) -> CalendarEntry {
        CalendarEntry(path: "Calendario/\(title).md", title: title, kind: "event", start: start, end: end, state: state)
    }

    private func tasks(_ dues: String?...) -> HomeSummary {
        HomeSummary(tasks: dues.enumerated().map { .init(path: "Tareas/\($0.offset).md", due: $0.element) })
    }

    func testDecodesTheMacContractInsideToday() throws {
        let json = #"""
        {"date":"2026-12-25","home":{
          "agenda":[{"path":"C/A.md","title":"Dentista","kind":"event","start":"2026-12-25T12:30","end":"2026-12-25T13:15","state":"pending","nuevo":1},{"title":"sin ruta"}],
          "pins":[{"path":"P/Web.md","title":"Web de Marta","type":"project"},{"path":"B/L.md","title":"Libros","type":"database","icon":"📚"}],
          "tasks":[{"path":"T/1.md","due":"2026-12-26"},{"path":"T/2.md","due":null}],
          "projects":{"total":2,"active":1,"title":"Web de Marta"},"lastNote":{"path":"N/I.md","title":"Ideas"},"bases":3,
          "habits":{"path":"B/H.md","done":1,"total":3}}}
        """#
        let home = try XCTUnwrap(JSONDecoder().decode(TodayData.self, from: Data(json.utf8)).home)
        XCTAssertEqual(home.agenda.map(\.title), ["Dentista"])
        XCTAssertEqual(home.pins.map(\.type), ["project", "database"])
        XCTAssertEqual(home.tasks.count, 2)
        XCTAssertEqual(home.projectsLine, "1 activo · Web de Marta")
        XCTAssertEqual(home.notesLine(), "Última: Ideas")
        XCTAssertEqual(home.basesLine(sameDay: true), "Hábitos de hoy: 1 de 3")
        XCTAssertEqual(home.basesLine(sameDay: false), "3 bases", "los hábitos de ayer no son los de hoy")
    }

    func testAnOlderMacHasNoHomeAndABrokenOneDoesNotBreakToday() throws {
        XCTAssertNil(try JSONDecoder().decode(TodayData.self, from: Data(#"{"date":"2026-12-25"}"#.utf8)).home)
        let odd = #"{"home":{"agenda":"x","pins":null,"projects":3,"bases":"y"}}"#
        XCTAssertEqual(try JSONDecoder().decode(TodayData.self, from: Data(odd.utf8)).home, HomeSummary())
    }

    func testYourDayPutsAllDayFirstAndIncludesWhatComesFromYesterday() {
        let home = HomeSummary(agenda: [
            entry("tarde", "\(day)T17:00", "\(day)T18:00"), entry("mañana", "\(next)T09:00", "\(next)T10:00"),
            entry("noche", "2026-12-24T23:00", "\(day)T01:00"), entry("ayer", "2026-12-24T22:00", "\(day)T00:00"),
            entry("fiesta", "\(day)T00:00", "\(next)T00:00"), entry("pronto", "\(day)T09:30", "\(day)T11:00"),
        ])
        let entries = home.entries(on: day)
        XCTAssertEqual(entries.map(\.title), ["fiesta", "noche", "pronto", "tarde"])
        XCTAssertEqual(entries.map { $0.homeTime(on: day) }, ["Todo el día", "Desde ayer", "09:30", "17:00"])
        XCTAssertEqual(entries.map { $0.homeNote(at: "\(day)T10:00") }, ["", "2 h", "ahora", "1 h"])
        XCTAssertEqual(entries.map { $0.moment(at: "\(day)T10:00") }, [.now, .past, .now, .later])
        XCTAssertEqual(entry("x", "\(day)T17:00", "\(day)T18:45", state: "done").homeNote(at: "\(day)T10:00"), "hecho")
        XCTAssertEqual(entry("x", "\(day)T17:00", "\(day)T18:45").homeNote(at: "\(day)T10:00"), "1 h 45 min")
    }

    func testTomorrow() {
        XCTAssertEqual(HomeSummary().tomorrow(after: day), "nada en el calendario")
        XCTAssertEqual(HomeSummary(agenda: [entry("a", "\(next)T12:00", "\(next)T13:00")]).tomorrow(after: day), "1 cosa, a las 12:00")
        XCTAssertEqual(HomeSummary(agenda: [entry("b", "\(next)T12:00", "\(next)T13:00"), entry("a", "\(next)T10:00", "\(next)T11:00")]).tomorrow(after: day),
                       "2 cosas, desde las 10:00")
        XCTAssertEqual(HomeSummary(agenda: [entry("f", "\(next)T00:00", "2026-12-27T00:00")]).tomorrow(after: day), "1 cosa, todo el día")
    }

    func testAnOldCopyOnlySpeaksOfTheDaysItKnows() {
        XCTAssertTrue(HomeSummary.covers(day, from: day))
        XCTAssertTrue(HomeSummary.covers("2027-01-01", from: day))
        XCTAssertFalse(HomeSummary.covers("2027-01-02", from: day))
        XCTAssertFalse(HomeSummary.covers("2026-12-24", from: day))
        XCTAssertFalse(HomeSummary.covers(day, from: nil))
    }

    func testTasksSayTheUrgentFirst() {
        XCTAssertEqual(tasks().tasksLine(today: day), .init(text: "Nada pendiente"))
        XCTAssertEqual(tasks(day, "\(day)T10:00", "2026-12-22", nil).tasksLine(today: day), .init(text: "2 para hoy · 1 vencida", urgent: true))
        XCTAssertEqual(tasks("2026-12-29", next).tasksLine(today: day).text, "2 abiertas · la próxima, mañana")
        XCTAssertEqual(tasks("2026-12-27").tasksLine(today: day).text, "1 abierta · la próxima, el domingo")
        XCTAssertEqual(tasks("2027-01-12").tasksLine(today: day).text, "1 abierta · la próxima, el 12 ene")
        XCTAssertEqual(tasks(nil).tasksLine(today: day).text, "1 abierta · sin fecha")
    }

    func testAttentionOnlyWhenSomethingIsDueAndForgetsWhatYouJustDid() {
        XCTAssertNil(tasks(next, nil).tasksAttention(today: day))
        XCTAssertEqual(tasks(day).tasksAttention(today: day), .init(text: "1 tarea para hoy"))
        XCTAssertEqual(tasks("2026-12-22").tasksAttention(today: day), .init(text: "1 tarea vencida", urgent: true))
        let home = tasks(day, day, "2026-12-22")
        XCTAssertEqual(home.tasksAttention(today: day)?.text, "2 tareas para hoy · 1 vencida")
        XCTAssertEqual(home.tasksAttention(today: day, closed: ["Tareas/2.md", "Tareas/0.md"]), .init(text: "1 tarea para hoy"))
        XCTAssertNil(home.tasksAttention(today: day, closed: ["Tareas/0.md", "Tareas/1.md", "Tareas/2.md"]))
    }

    func testEmptySections() {
        let home = HomeSummary()
        XCTAssertEqual([home.projectsLine, home.basesLine(sameDay: true), home.notesLine(), HomeSummary.agendaLine(0), HomeSummary.agendaLine(1)],
                       ["Ninguno todavía", "Ninguna todavía", "Todas tus notas", "Nada hoy", "1 cosa hoy"])
        XCTAssertEqual(HomeSummary(projects: .init(total: 2)).projectsLine, "Ninguno activo")
        XCTAssertEqual(HomeSummary(projects: .init(total: 4, active: 2)).projectsLine, "2 activos")
        XCTAssertEqual(HomeSummary(lastNote: .init(path: "N.md", title: "N")).notesLine(hidden: ["N.md"]), "Todas tus notas")
    }
}
