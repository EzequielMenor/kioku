import Foundation

@MainActor
final class TasksModel: ObservableObject {
    @Published private(set) var open: [TaskItem]?
    @Published private(set) var completed: [TaskItem]?
    @Published private(set) var isLoading = false
    @Published private(set) var error: KiokuError?
    @Published var filter = ""
    @Published var showCompleted = false {
        didSet { if showCompleted, completed == nil { Task { await load() } } }
    }

    private let reader: any KiokuReader
    private let todayProvider: () -> String
    private var generation = 0

    init(reader: any KiokuReader, today: @escaping () -> String = { ISODay.today() }) {
        self.reader = reader
        self.todayProvider = today
    }

    var today: String { todayProvider() }

    var groups: [TaskGroup] {
        TaskGrouping.groups((open ?? []) + (showCompleted ? (completed ?? []) : []), today: today, includeCompleted: showCompleted, filter: filter)
    }

    var hasAnyTask: Bool { !(open ?? []).isEmpty || !((showCompleted ? completed : nil) ?? []).isEmpty }

    /// Pendientes y en curso siempre; las completadas solo si se han pedido.
    func load() async {
        generation += 1
        let mine = generation
        isLoading = true
        error = nil
        do {
            let pending = try await reader.read(.tasks(statuses: [.todo, .doing]), as: LossyList<TaskItem>.self).items
            var finished: [TaskItem]?
            if showCompleted {
                finished = try await reader.read(.tasks(statuses: [.done, .dropped]), as: LossyList<TaskItem>.self).items
            }
            guard mine == generation else { return }
            open = pending
            if let finished { completed = finished }
        } catch {
            guard mine == generation else { return }
            self.error = KiokuError.displayable(error)
        }
        isLoading = false
    }
}
