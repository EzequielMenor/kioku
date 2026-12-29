import Foundation

/// Servicios de datos de una vinculación: los comparten todas las ventanas de Kioku, porque escriben en el mismo directorio.
/// Cada ventana guarda solo su navegación y lo que está mirando.
@MainActor
final class SessionServices {
    let connection: StoredConnection
    let drafts: DraftStore
    let synced: SyncedReader
    let outbox: OutboxModel
    let kio: KioModel
    let kioLook: KioLookModel

    init(model: ConnectionModel, connection: StoredConnection, localData: LocalDataStore,
         monitor: any NetworkMonitoring, defaults: UserDefaults) {
        self.connection = connection
        // Réplica de lectura y cola de cambios comparten el almacén seguro de esta vinculación (su propio directorio).
        let files = localData.makeFiles(storageID: connection.storageID)
        drafts = DraftStore(files: files)
        let replica = ReplicaStore(files: files)
        synced = SyncedReader(connection: model, replica: replica)
        kio = KioModel(connection: model, defaults: defaults)
        kioLook = KioLookModel(connection: model, origin: connection.origin)
        let session = model.sessionToken
        let queue = ChangeQueue(files: files, transport: model.makeChangeTransport(for: connection), session: session,
                                noteStore: { path, snapshot in await replica.storeBase(path: path, text: snapshot.text, hash: snapshot.hash) },
                                createdNoteStore: { receipt, title, date in
                                    await replica.storeCreatedNote(receipt, title: title, at: date)
                                })
        outbox = OutboxModel(queue: queue, replica: replica, drafts: drafts, monitor: monitor,
                             session: session,
                             noteBase: { path in await replica.noteBase(path: path) },
                             onUnauthorized: { [weak model] in model?.accessRevoked(for: connection) })
    }

    /// Para los envíos y a Kio, y cancela lo que esté en vuelo. Es idempotente.
    func stop() {
        outbox.stop()
        kio.stop()
    }
}

/// Entrega a cada ventana los mismos servicios de la vinculación actual y los suelta al retirar el acceso.
@MainActor
final class SessionRegistry {
    private let localData: LocalDataStore
    private let monitor: () -> any NetworkMonitoring
    private let defaults: UserDefaults
    private(set) var current: SessionServices?

    init(localData: LocalDataStore, monitor: @escaping () -> any NetworkMonitoring = { PathNetworkMonitor() },
         defaults: UserDefaults = .standard) {
        self.localData = localData
        self.monitor = monitor
        self.defaults = defaults
    }

    func services(for connection: StoredConnection, model: ConnectionModel) -> SessionServices {
        if let current, current.connection == connection { return current }
        current?.stop()
        let services = SessionServices(model: model, connection: connection, localData: localData,
                                       monitor: monitor(), defaults: defaults)
        current = services
        // Al retirar el acceso (desconexión o 401) lo primero es parar los envíos, haya o no ventanas abiertas.
        model.setSessionStop { [weak self] in self?.end() }
        return services
    }

    private func end() {
        current?.stop()
        current = nil
    }
}
