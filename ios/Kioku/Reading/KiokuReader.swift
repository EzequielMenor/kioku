import Foundation

/// Quien sabe leer del Mac. En producción es `ConnectionModel` (que olvida la credencial ante un 401); en pruebas, un doble.
@MainActor
protocol KiokuReader: AnyObject {
    func read<T: Decodable>(_ endpoint: KiokuEndpoint, as type: T.Type) async throws -> T
    /// Como `read`, pero dice si el valor viene de la última copia guardada (sin conexión) y de cuándo es.
    func readSnapshot<T: Decodable>(_ endpoint: KiokuEndpoint, as type: T.Type) async throws -> ReadSnapshot<T>
}

/// Una lectura y su procedencia: `cachedAt == nil` es una respuesta en vivo del Mac.
struct ReadSnapshot<Value> {
    let value: Value
    let cachedAt: Date?
}

extension KiokuReader {
    func readSnapshot<T: Decodable>(_ endpoint: KiokuEndpoint, as type: T.Type) async throws -> ReadSnapshot<T> {
        ReadSnapshot(value: try await read(endpoint, as: type), cachedAt: nil)
    }
}

extension ConnectionModel: KiokuReader {}

extension KiokuError {
    /// Convierte cualquier fallo de lectura en un error mostrable; `nil` si fue una cancelación (no hay nada que enseñar).
    static func displayable(_ error: Error) -> KiokuError? {
        if error is CancellationError { return nil }
        if let error = error as? KiokuError { return error }
        if let error = error as? URLError, error.code == .cancelled { return nil }
        return .badResponse
    }
}

/// Un recurso que se carga del Mac: conserva lo último que llegó aunque falle una actualización, y descarta respuestas viejas.
@MainActor
class RemoteResource<Value: Decodable, Output>: ObservableObject {
    @Published private(set) var output: Output?
    @Published private(set) var isLoading = false
    @Published private(set) var error: KiokuError?
    /// Si lo que se ve es la última copia guardada (sin conexión), de cuándo es.
    @Published private(set) var cachedAt: Date?

    private let reader: any KiokuReader
    private let endpoint: KiokuEndpoint
    private let transform: (Value) async -> Output
    private var generation = 0

    init(reader: any KiokuReader, endpoint: KiokuEndpoint, transform: @escaping (Value) async -> Output) {
        self.reader = reader
        self.endpoint = endpoint
        self.transform = transform
    }

    func showLocal(_ snapshot: ReadSnapshot<Value>) async {
        guard output == nil, !isLoading else { return }
        let mine = generation
        let result = await transform(snapshot.value)
        guard mine == generation, output == nil else { return }
        output = result
    }

    func load() async {
        generation += 1
        let mine = generation
        isLoading = true
        error = nil
        do {
            let snapshot = try await reader.readSnapshot(endpoint, as: Value.self)
            let result = await transform(snapshot.value)
            guard mine == generation else { return }
            output = result
            cachedAt = snapshot.cachedAt
        } catch {
            guard mine == generation else { return }
            let shown = KiokuError.displayable(error)
            self.error = shown
            // 404: la nota ya no existe o pasó a ser privada para el iPhone; no se sigue enseñando lo que había.
            if shown == .notFound || shown == .tooLarge { output = nil; cachedAt = nil }
        }
        isLoading = false
    }
}
