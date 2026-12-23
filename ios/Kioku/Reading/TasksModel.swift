import Foundation

@MainActor
final class TasksModel: ObservableObject {
    @Published private(set) var open: [TaskItem]?
    @Published private(set) var completed: [TaskItem]?
    @Published private(set) var isLoading = false
    @Published private(set) var error: KiokuError?
    /// Si lo que se ve es la última copia guardada (sin conexión), de cuándo es.
    @Published private(set) var cachedAt: Date?
    @Published var filter = ""
    /// Si «Más adelante» está desplegado; vive aquí para que sobreviva a un cambio de ancho.
    @Published var laterExpanded = false
    @Published var showCompleted = false {
        didSet { if showCompleted, completed == nil { Task { await load() } } }
    }

    private let reader: any KiokuReader
    private let todayProvider: () -> String
    /// Guarda en la réplica la nota de cada tarea visible para poder marcarla sin red aunque nunca se haya abierto.
    private let cacheTaskNotes: (@MainActor ([String]) async -> Void)?
    private var generation = 0

    init(reader: any KiokuReader, today: @escaping () -> String = { ISODay.today() },
         cacheTaskNotes: (@MainActor ([String]) async -> Void)? = nil) {
        self.reader = reader
        self.todayProvider = today
        if let cacheTaskNotes {
            self.cacheTaskNotes = cacheTaskNotes
        } else if let synced = reader as? SyncedReader {
            self.cacheTaskNotes = { paths in await synced.cacheTaskNotes(paths: paths) }
        } else {
            self.cacheTaskNotes = nil
        }
    }

    var today: String { todayProvider() }

    var groups: [TaskGroup] {
        groups(overrides: [:])
    }

    /// Los grupos con el estado que ya pidió el usuario aunque el cambio aún no haya llegado al Mac.
    func groups(overrides: [String: TaskStatus], projectPath: String? = nil) -> [TaskGroup] {
        let includeCompleted = projectPath == nil && showCompleted
        let loaded = (open ?? []) + (includeCompleted ? (completed ?? []) : [])
        let scoped = projectPath.map { path in loaded.filter { $0.projectPath == path } } ?? loaded
        let shown = scoped.map { task in
            guard let status = overrides[task.path], status != task.status else { return task }
            return task.with(status: status, doneAt: status == .done || status == .dropped ? (task.doneAt ?? Self.stamp()) : nil)
        }
        return TaskGrouping.groups(shown, today: today, includeCompleted: includeCompleted,
                                   filter: projectPath == nil ? filter : "")
    }

    private static func stamp() -> String { ISO8601DateFormatter().string(from: Date()) }

    var hasAnyTask: Bool { !(open ?? []).isEmpty || !((showCompleted ? completed : nil) ?? []).isEmpty }

    /// Pendientes y en curso siempre; las completadas solo si se han pedido.
    func load() async {
        generation += 1
        let mine = generation
        isLoading = true
        error = nil
        do {
            let pending = try await reader.readSnapshot(.tasks(statuses: [.todo, .doing]), as: LossyList<TaskItem>.self)
            var finished: ReadSnapshot<LossyList<TaskItem>>?
            if showCompleted {
                do {
                    finished = try await reader.readSnapshot(.tasks(statuses: [.done, .dropped]), as: LossyList<TaskItem>.self)
                } catch {
                    // Sin conexión y sin copia de las completadas: se siguen viendo las pendientes que sí hay.
                    if pending.cachedAt == nil { throw error }
                }
            }
            guard mine == generation else { return }
            open = pending.value.items
            if let finished { completed = finished.value.items }
            cachedAt = pending.cachedAt ?? finished?.cachedAt
            isLoading = false
            if let cacheTaskNotes {
                let paths = (open ?? []).map(\.path) + (showCompleted ? (completed ?? []).map(\.path) : [])
                await cacheTaskNotes(paths)
            }
            return
        } catch {
            guard mine == generation else { return }
            self.error = KiokuError.displayable(error)
        }
        isLoading = false
    }
}
