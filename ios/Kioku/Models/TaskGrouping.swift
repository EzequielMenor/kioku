import Foundation

struct TaskGroup: Identifiable, Equatable {
    enum Kind: String { case doing, overdue, today, upcoming, undated, later, completed }

    struct Month: Identifiable {
        let id: String
        let tasks: [TaskItem]
        var title: String { ISODay.monthTitle(id) }
    }

    let kind: Kind
    let tasks: [TaskItem]
    var id: String { kind.rawValue }

    var title: String {
        switch kind {
        case .doing: return "En curso"
        case .overdue: return "Vencidas"
        case .today: return "Hoy"
        case .upcoming: return "Próximos 7 días"
        case .undated: return "Sin fecha"
        case .later: return "Más adelante"
        case .completed: return "Completadas"
        }
    }

    var months: [Month] {
        let grouped = Dictionary(grouping: tasks) { task in task.due.map { String($0.prefix(7)) } }
        return grouped.keys.compactMap { $0 }.sorted().map { month in
            Month(id: month, tasks: grouped[month] ?? [])
        }
    }
}

/// Mantiene las tareas cercanas a mano y separa las de más de una semana.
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
        let upcoming = open.filter { task in
            guard let due = dueNumber(task) else { return false }
            guard let todayNumber else { return true }
            return (1...7).contains(due - todayNumber)
        }
        let later = open.filter { task in
            guard let due = dueNumber(task), let todayNumber else { return false }
            return due - todayNumber > 7
        }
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
            TaskGroup(kind: .later, tasks: later),
        ]
        if includeCompleted { groups.append(TaskGroup(kind: .completed, tasks: completed)) }
        return groups.filter { !$0.tasks.isEmpty }
    }

    /// Siguiente paso de un proyecto: primero la tarea en curso, después una vencida y después una de hoy.
    /// Una tarea futura o sin fecha no se propone como inmediata.
    static func nextStep(in groups: [TaskGroup]) -> TaskItem? {
        for kind in [TaskGroup.Kind.doing, .overdue, .today] {
            if let task = groups.first(where: { $0.kind == kind })?.tasks.first { return task }
        }
        return nil
    }

    /// Reparte los grupos de un proyecto en siguiente paso, pendientes cercanos y «Más adelante», sin duplicar el siguiente paso.
    static func projectLayout(_ groups: [TaskGroup]) -> (next: TaskItem?, pending: [TaskItem], later: TaskGroup?) {
        let next = nextStep(in: groups)
        let pending = groups.filter { $0.kind != .later }.flatMap(\.tasks).filter { $0.path != next?.path }
        return (next, pending, groups.first { $0.kind == .later })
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
