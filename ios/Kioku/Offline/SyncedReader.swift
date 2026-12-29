import Foundation

/// Lector que guarda la última respuesta de Hoy, Tareas y las notas, y la devuelve si el Mac no responde.
/// Con red, cada lectura en vivo actualiza la réplica; sin red, se enseña la copia con su hora.
@MainActor
final class SyncedReader: ObservableObject, KiokuReader {
    private let connection: ConnectionModel
    private let replica: ReplicaStore
    private let now: () -> Date

    init(connection: ConnectionModel, replica: ReplicaStore, now: @escaping () -> Date = { Date() }) {
        self.connection = connection
        self.replica = replica
        self.now = now
    }

    func recentNotes() async -> [NoteData] { await replica.recentNotes() }

    func cachedNote(path: String) async -> ReadSnapshot<NoteData>? {
        guard !connection.isRetiring, let entry = await replica.entry(for: ReplicaStore.notePrefix + path),
              !connection.isRetiring, let note = try? JSONDecoder().decode(NoteData.self, from: entry.body) else { return nil }
        return ReadSnapshot(value: note, cachedAt: entry.fetchedAt)
    }

    /// Guarda en la réplica el texto y el hash de las notas de las tareas visibles (Tareas y Hoy) para poder marcarlas sin red
    /// aunque nunca se hayan abierto. `/api/tasks` no trae el cuerpo ni el hash: se piden una vez con `GET /api/note`.
    func cacheTaskNotes(paths: [String]) async {
        guard !connection.isRetiring else { return }
        var seen: Set<String> = []
        let valid = paths.filter { path in
            guard !seen.contains(path) else { return false }
            seen.insert(path)
            return KiokuEndpoint.isValidNotePath(path) && !KiokuEndpoint.isLegacyMemory(path)
        }
        let date = now()
        // En tandas de 6: en local es casi instantáneo y con una red lenta no se queda minutos cargando la lista.
        for start in stride(from: 0, to: valid.count, by: 6) {
            if connection.isRetiring { return }
            let chunk = valid[start..<min(start + 6, valid.count)]
            let tasks = chunk.map { path in
                Task { @MainActor in
                    guard let data = try? await connection.readData(.note(path: path)) else { return }
                    if connection.isRetiring { return }
                    await replica.storeTaskNote(path: path, body: data, at: date)
                }
            }
            for task in tasks { await task.value }
        }
    }

    func read<T: Decodable>(_ endpoint: KiokuEndpoint, as type: T.Type) async throws -> T {
        try await readSnapshot(endpoint, as: type).value
    }

    func readSnapshot<T: Decodable>(_ endpoint: KiokuEndpoint, as type: T.Type) async throws -> ReadSnapshot<T> {
        let key = ReplicaStore.replicaKey(for: endpoint)
        do {
            let data = try await connection.readData(endpoint)
            guard let value = try? JSONDecoder().decode(T.self, from: data) else { throw KiokuError.badResponse }
            if let key { await replica.store(key: key, body: data, at: now()) }
            return ReadSnapshot(value: value, cachedAt: nil)
        } catch let error as KiokuError {
            guard let key else { throw error }
            switch error {
            case .unreachable, .secureConnection, .serverError:
                // Mientras se retira el acceso no se sirve nada guardado.
                if !connection.isRetiring, let entry = await replica.entry(for: key), !connection.isRetiring,
                   let value = try? JSONDecoder().decode(T.self, from: entry.body) {
                    return ReadSnapshot(value: value, cachedAt: entry.fetchedAt)
                }
            case .notFound, .tooLarge:
                // La nota ya no existe, pasó a ser privada o ahora no cabe en el iPhone: la versión antigua ya no es cierta y no se conserva.
                await replica.remove(key)
            default:
                break
            }
            throw error
        }
    }
}

/// La hora de la última copia, dicha como la diría una persona.
enum ReplicaTime {
    /// «Sin conexión · copia de las 21:30». Si la copia no es de hoy: «copia del 18 nov, 21:30».
    static func banner(for date: Date, now: Date = Date(), calendar: Calendar = .current) -> String {
        let clock = format("HH:mm", date, calendar)
        if calendar.isDate(date, inSameDayAs: now) {
            let article = calendar.component(.hour, from: date) == 1 ? "de la" : "de las"
            return "Sin conexión · copia \(article) \(clock)"
        }
        return "Sin conexión · copia del \(format("d MMM", date, calendar)), \(clock)"
    }

    private static func format(_ pattern: String, _ date: Date, _ calendar: Calendar) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "es_ES")
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.dateFormat = pattern
        return formatter.string(from: date)
    }
}
