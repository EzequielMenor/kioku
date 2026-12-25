import Foundation

@MainActor
final class TodayModel: RemoteResource<TodayData, TodayData> {
    /// Guarda en la réplica la nota de la tarea en foco para marcarla sin red.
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
        if let path = output?.focus?.taskPath { await cacheTaskNotes?([path]) }
    }
}
