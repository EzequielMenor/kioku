import Foundation

/// Lo que Inicio enseña además de los avisos (`home` en `GET /api/today?home=1`, desde Kioku 0.15.0). Viaja con Hoy para
/// que la copia sin conexión sea una sola. Los textos se calculan aquí, y no en el Mac, porque una copia de ayer debe
/// hablar de hoy.
struct HomeSummary: Decodable, Equatable {
    /// La agenda desde el día de la respuesta hasta una semana después.
    var agenda: [CalendarEntry] = []
    var pins: [Pin] = []
    var tasks: [OpenTask] = []
    var projects = Projects()
    var lastNote: TodayData.NoteRef?
    var bases = 0
    var habits: Habits?

    struct Pin: Decodable, Equatable, Identifiable {
        var path: String
        var title: String
        var type: String?
        var icon: String?
        var id: String { path }
    }

    struct OpenTask: Decodable, Equatable {
        var path: String
        var due: String?
    }

    struct Projects: Decodable, Equatable {
        var total = 0
        var active = 0
        /// Solo si hay exactamente uno activo.
        var title: String?
    }

    struct Habits: Decodable, Equatable {
        var path: String
        var done: Int
        var total: Int
    }

    /// Días que cubre la agenda después del de la respuesta.
    static let agendaDays = 7

    private enum CodingKeys: String, CodingKey { case agenda, pins, tasks, projects, lastNote, bases, habits }
}

extension HomeSummary {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(agenda: c.lenientList(.agenda), pins: c.lenientList(.pins), tasks: c.lenientList(.tasks),
                  projects: c.lenient(.projects) ?? Projects(), lastNote: c.lenient(.lastNote),
                  bases: c.lenientInt(.bases) ?? 0, habits: c.lenient(.habits))
    }

    // MARK: agenda

    /// Si la copia todavía sabe qué hay ese día. Una de hace dos semanas no puede decir «nada en el calendario».
    static func covers(_ day: String, from date: String?) -> Bool {
        guard let date, let start = ISODay.number(date), let wanted = ISODay.number(day) else { return false }
        return (0...agendaDays).contains(wanted - start)
    }

    /// Lo que ocupa ese día: primero lo de todo el día y luego por hora. Entra lo que viene del anterior, salvo que terminara a medianoche.
    func entries(on day: String) -> [CalendarEntry] {
        agenda.filter { entry in
            entry.isAllDay ? entry.start.prefix(10) <= day && entry.end.prefix(10) > day
                : entry.start.prefix(10) == day || (entry.start.prefix(10) < day && entry.end > "\(day)T00:00")
        }
        .sorted { ($0.isAllDay ? 0 : 1, $0.start, $0.title) < ($1.isAllDay ? 0 : 1, $1.start, $1.title) }
    }

    func tomorrow(after day: String) -> String {
        guard let next = ISODay.shift(day, by: 1) else { return "nada en el calendario" }
        let list = entries(on: next)
        guard !list.isEmpty else { return "nada en el calendario" }
        let count = plural(list.count, "cosa", "cosas")
        guard let first = list.first(where: { !$0.isAllDay && $0.start.prefix(10) == next }) else { return "\(count), todo el día" }
        return "\(count), \(list.count == 1 ? "a" : "desde") las \(first.start.dropFirst(11).prefix(5))"
    }

    // MARK: estado de cada sección

    struct Line: Equatable {
        var text: String
        var urgent = false
    }

    /// `closed`: lo que ya se marcó o borró en este dispositivo, aunque el Mac aún no lo sepa.
    private func due(_ today: String, closed: Set<String>) -> (open: Int, now: Int, late: Int, next: String?) {
        let open = tasks.filter { !closed.contains($0.path) }
        let days = open.compactMap { $0.due.map { String($0.prefix(10)) } }.filter { ISODay.number($0) != nil }.sorted()
        return (open.count, days.filter { $0 == today }.count, days.filter { $0 < today }.count, days.first)
    }

    /// Lo urgente manda: si algo vence hoy o ya venció, no se habla de la próxima.
    func tasksLine(today: String, closed: Set<String> = []) -> Line {
        let due = due(today, closed: closed)
        guard due.open > 0 else { return Line(text: "Nada pendiente") }
        if due.now + due.late > 0 {
            let parts = [due.now > 0 ? "\(due.now) para hoy" : nil, due.late > 0 ? plural(due.late, "vencida", "vencidas") : nil]
            return Line(text: parts.compactMap { $0 }.joined(separator: " · "), urgent: due.late > 0)
        }
        return Line(text: "\(plural(due.open, "abierta", "abiertas")) · \(due.next.map { "la próxima, \(Self.when($0, today: today))" } ?? "sin fecha")")
    }

    /// Solo si hay algo para hoy o vencido: lo demás ya está en Tareas.
    func tasksAttention(today: String, closed: Set<String> = []) -> Line? {
        let due = due(today, closed: closed)
        if due.now > 0 {
            let late = due.late > 0 ? " · \(plural(due.late, "vencida", "vencidas"))" : ""
            return Line(text: "\(plural(due.now, "tarea", "tareas")) para hoy\(late)", urgent: due.late > 0)
        }
        return due.late > 0 ? Line(text: plural(due.late, "tarea vencida", "tareas vencidas"), urgent: true) : nil
    }

    private static func when(_ due: String, today: String) -> String {
        guard let day = ISODay.number(due), let now = ISODay.number(today) else { return due }
        if day - now == 1 { return "mañana" }
        return "el \(day - now < 7 ? ISODay.weekday(due) : ISODay.relative(due, today: today))"
    }

    var projectsLine: String {
        if projects.total == 0 { return "Ninguno todavía" }
        if projects.active == 0 { return "Ninguno activo" }
        guard projects.active == 1 else { return "\(projects.active) activos" }
        return "1 activo" + (projects.title.map { " · \($0)" } ?? "")
    }

    /// Los hábitos son del día de la respuesta: con una copia de otro día no se dice cuántos llevas.
    func basesLine(sameDay: Bool) -> String {
        if sameDay, let habits, habits.total > 0 { return "Hábitos de hoy: \(habits.done) de \(habits.total)" }
        return bases > 0 ? plural(bases, "base", "bases") : "Ninguna todavía"
    }

    func notesLine(hidden: Set<String> = []) -> String {
        guard let lastNote, !hidden.contains(lastNote.path) else { return "Todas tus notas" }
        return "Última: \(lastNote.title)"
    }

    static func agendaLine(_ count: Int) -> String { count == 0 ? "Nada hoy" : "\(plural(count, "cosa", "cosas")) hoy" }
}

extension CalendarEntry {
    /// De medianoche a medianoche, tal como lo manda el Mac.
    var isAllDay: Bool { start.hasSuffix("T00:00") && end.hasSuffix("T00:00") && start < end }

    enum Moment { case past, now, later }

    /// `minute`: la hora del dispositivo como `AAAA-MM-DDTHH:mm`, igual que las del Mac.
    func moment(at minute: String) -> Moment {
        if state == "done" || end <= minute { return .past }
        return start <= minute ? .now : .later
    }

    func homeTime(on day: String) -> String {
        if isAllDay { return "Todo el día" }
        return start.prefix(10) < day ? "Desde ayer" : String(start.dropFirst(11).prefix(5))
    }

    func homeNote(at minute: String) -> String {
        if state == "done" { return "hecho" }
        if isAllDay { return "" }
        return moment(at: minute) == .now ? "ahora" : (Self.duration(from: start, to: end) ?? "")
    }

    private static func duration(from start: String, to end: String) -> String? {
        func minutes(_ value: String) -> Int? {
            let clock = value.dropFirst(11).prefix(5).split(separator: ":").compactMap { Int($0) }
            guard let day = ISODay.number(String(value.prefix(10))), clock.count == 2 else { return nil }
            return day * 1440 + clock[0] * 60 + clock[1]
        }
        guard let from = minutes(start), let to = minutes(end), to > from else { return nil }
        let (hours, rest) = ((to - from) / 60, (to - from) % 60)
        return [hours > 0 ? "\(hours) h" : nil, rest > 0 ? "\(rest) min" : nil].compactMap { $0 }.joined(separator: " ")
    }
}

extension ISODay {
    /// La hora local como `AAAA-MM-DDTHH:mm`.
    static func minute(now: Date = Date(), calendar: Calendar = .current) -> String {
        let c = calendar.dateComponents([.hour, .minute], from: now)
        return today(now: now, calendar: calendar) + String(format: "T%02d:%02d", c.hour ?? 0, c.minute ?? 0)
    }
}
