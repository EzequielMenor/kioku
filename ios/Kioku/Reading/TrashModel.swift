import Foundation

/// La papelera, solo en línea: no se guarda copia en el dispositivo, así que lo que pasa a ser privado deja de verse al recargar.
@MainActor
final class TrashModel: ObservableObject {
    enum Phase: Equatable {
        case loading, ready
        /// El Mac es anterior y no deja ver la papelera desde el móvil.
        case outdated
        case failed(KiokuError)
    }

    @Published private(set) var items: [TrashItem] = []
    @Published private(set) var phase: Phase = .loading
    @Published private(set) var busyID: String?
    /// Por qué no se restauró la última copia pedida.
    @Published var problem: String?

    private let connection: ConnectionModel
    /// Se llama cuando el Mac confirma una restauración, para recargar las listas.
    private let restored: () -> Void
    private var generation = 0

    init(connection: ConnectionModel, restored: @escaping () -> Void = {}) {
        self.connection = connection
        self.restored = restored
    }

    func load() async {
        generation += 1
        let mine = generation
        do {
            let list = try await connection.read(.trash, as: TrashList.self)
            guard mine == generation else { return }
            items = list.items
            phase = .ready
        } catch is CancellationError {
        } catch {
            guard mine == generation, let shown = KiokuError.displayable(error) else { return }
            items = []
            phase = shown == .macOnly || shown == .notFound ? .outdated : .failed(shown)
        }
    }

    func restore(_ item: TrashItem) async {
        guard busyID == nil else { return }
        busyID = item.id
        problem = nil
        defer { busyID = nil }
        do {
            try await connection.perform { client, stored, token in
                try await client.restoreNote(item, connection: stored, token: token)
            }
            items.removeAll { $0.id == item.id }
            restored()
        } catch is CancellationError {
            return
        } catch let failure as RecoveryFailure {
            problem = failure.message
        } catch {
            problem = KiokuError.displayable(error)?.message
        }
        await load()
    }
}
