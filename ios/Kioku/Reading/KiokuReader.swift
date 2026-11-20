import Foundation

/// Quien sabe leer del Mac. En producción es `ConnectionModel` (que olvida la credencial ante un 401); en pruebas, un doble.
@MainActor
protocol KiokuReader: AnyObject {
    func read<T: Decodable>(_ endpoint: KiokuEndpoint, as type: T.Type) async throws -> T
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

    private let reader: any KiokuReader
    private let endpoint: KiokuEndpoint
    private let transform: (Value) async -> Output
    private var generation = 0

    init(reader: any KiokuReader, endpoint: KiokuEndpoint, transform: @escaping (Value) async -> Output) {
        self.reader = reader
        self.endpoint = endpoint
        self.transform = transform
    }

    func load() async {
        generation += 1
        let mine = generation
        isLoading = true
        error = nil
        do {
            let value = try await reader.read(endpoint, as: Value.self)
            let result = await transform(value)
            guard mine == generation else { return }
            output = result
        } catch {
            guard mine == generation else { return }
            self.error = KiokuError.displayable(error)
        }
        isLoading = false
    }
}
