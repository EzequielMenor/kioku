import Foundation

@MainActor
final class TodayModel: RemoteResource<TodayData, TodayData> {
    /// Guarda en la réplica la nota de las tareas de Hoy (sugerencia, alternativas y foco) para marcarlas sin red.
    private let cacheTaskNotes: (@MainActor ([String]) async -> Void)?

    init(reader: any KiokuReader, cacheTaskNotes: (@MainActor ([String]) async -> Void)? = nil) {
        if let cacheTaskNotes {
            self.cacheTaskNotes = cacheTaskNotes
        } else if let synced = reader as? SyncedReader {
            self.cacheTaskNotes = { paths in await synced.cacheTaskNotes(paths: paths) }
        } else {
            self.cacheTaskNotes = nil
        }
        super.init(reader: reader, endpoint: .today, transform: { $0 })
    }

    override func load() async {
        await super.load()
        guard let today = output, let cacheTaskNotes else { return }
        var paths = Set<String>()
        if let path = today.suggestion?.task.path { paths.insert(path) }
        for alternative in today.alternatives { paths.insert(alternative.task.path) }
        if let path = today.focus?.taskPath { paths.insert(path) }
        if !paths.isEmpty { await cacheTaskNotes(Array(paths)) }
    }
}
