import Foundation

struct TaskGroup: Identifiable, Equatable {
    enum Kind: String { case doing, overdue, today, upcoming, undated, completed }
    let kind: Kind
    let tasks: [TaskItem]
    var id: String { kind.rawValue }

    var title: String {
        switch kind {
        case .doing: return "En curso"
        case .overdue: return "Vencidas"
        case .today: return "Hoy"
        case .upcoming: return "Próximas"
        case .undated: return "Sin fecha"
        case .completed: return "Completadas"
        }
    }
}

/// Agrupa las tareas como la web móvil: En curso, Vencidas, Hoy, Próximas, Sin fecha y (si se piden) Completadas.
enum TaskGrouping {
    static let completedLimit = 50

    static func groups(_ tasks: [TaskItem], today: String, includeCompleted: Bool = false, filter: String = "") -> [TaskGroup] {
        let text = filter.trimmingCharacters(in: .whitespacesAndNewlines)
        let visible = text.isEmpty ? tasks : tasks.filter {
            $0.title.localizedStandardContains(text) || ($0.projectTitle ?? "").localizedStandardContains(text)
        }
        let doing = visible.filter { $0.status == .doing }.sorted(by: dueThenPriority)
        let open = visible.filter { $0.status == .todo || $0.status == .unknown }.sorted(by: dueThenPriority)
        let todayNumber = ISODay.number(today)
        func dueNumber(_ task: TaskItem) -> Int? { task.due.flatMap(ISODay.number) }
        let overdue = open.filter { t in dueNumber(t).map { d in todayNumber.map { d < $0 } ?? false } ?? false }
        let dueToday = open.filter { t in dueNumber(t).map { d in todayNumber.map { d == $0 } ?? false } ?? false }
        let upcoming = open.filter { t in dueNumber(t).map { d in todayNumber.map { d > $0 } ?? true } ?? false }
        let undated = open.filter { dueNumber($0) == nil }
        let closed = visible.filter { $0.status == .done || $0.status == .dropped }
            .sorted { ($0.doneAt ?? "") > ($1.doneAt ?? "") }
        let completed = Array(closed.prefix(completedLimit))

        var groups: [TaskGroup] = [
            TaskGroup(kind: .doing, tasks: doing),
            TaskGroup(kind: .overdue, tasks: overdue),
            TaskGroup(kind: .today, tasks: dueToday),
            TaskGroup(kind: .upcoming, tasks: upcoming),
            TaskGroup(kind: .undated, tasks: undated),
        ]
        if includeCompleted { groups.append(TaskGroup(kind: .completed, tasks: completed)) }
        return groups.filter { !$0.tasks.isEmpty }
    }

    private static func dueThenPriority(_ a: TaskItem, _ b: TaskItem) -> Bool {
        // Una fecha que no es AAAA-MM-DD cuenta como «sin fecha» para ordenar.
        func key(_ task: TaskItem) -> String { task.due.flatMap { ISODay.number($0) != nil ? $0 : nil } ?? "9999" }
        let (da, db) = (key(a), key(b))
        if da != db { return da < db }
        let (pa, pb) = (a.priority ?? 9, b.priority ?? 9)
        if pa != pb { return pa < pb }
        return a.title.localizedStandardCompare(b.title) == .orderedAscending
    }
}
