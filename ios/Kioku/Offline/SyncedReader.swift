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

    func read<T: Decodable>(_ endpoint: KiokuEndpoint, as type: T.Type) async throws -> T {
        try await readSnapshot(endpoint, as: type).value
    }

    func readSnapshot<T: Decodable>(_ endpoint: KiokuEndpoint, as type: T.Type) async throws -> ReadSnapshot<T> {
        let key = endpoint.replicaKey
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
