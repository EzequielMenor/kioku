import Foundation

public struct SearchHit: Equatable {
    public let title, url, snippet: String
    public init(title: String, url: String, snippet: String) { self.title = title; self.url = url; self.snippet = snippet }
}

public struct SearchResult: Equatable {
    public let engine: String
    public let hits: [SearchHit]
    public init(engine: String, hits: [SearchHit]) { self.engine = engine; self.hits = hits }
}

/// Pide búsquedas al daemon, las hace con `search` y devuelve lo encontrado en la petición siguiente.
@MainActor
public final class SearchWorker {
    private let api: KiokuAPI
    private let search: (String, @escaping (SearchResult?) -> Void) -> Void
    /// Espera antes de volver a preguntar tras un fallo (inyectable en las pruebas).
    private let later: (TimeInterval, @escaping @MainActor () -> Void) -> Void
    private var running = false
    private var generation = 0

    public init(api: KiokuAPI, search: @escaping (String, @escaping (SearchResult?) -> Void) -> Void,
                later: @escaping (TimeInterval, @escaping @MainActor () -> Void) -> Void = { wait, work in
                    DispatchQueue.main.asyncAfter(deadline: .now() + wait) { Task { @MainActor in work() } }
                }) {
        self.api = api
        self.search = search
        self.later = later
    }

    public func start() {
        guard !running else { return }
        running = true
        generation += 1
        ask(done: nil, wait: 1, generation)
    }

    public func stop() { running = false }

    private func ask(done: [String: Any]?, wait: TimeInterval, _ gen: Int) {
        guard running, gen == generation else { return }
        api.post("/api/desktop/search", done.map { ["done": $0] } ?? [:], timeout: 40) { [weak self] r in
            guard let self, self.running, gen == self.generation else { return }
            switch r {
            case .failure(let e):
                // Un daemon anterior no conoce la ruta: se pregunta de tarde en tarde por si se actualiza.
                let pause = e.status == 404 ? 60 : wait
                self.later(pause) { [weak self] in self?.ask(done: nil, wait: min(wait * 2, 15), gen) }
            case .success(let j):
                guard let id = j["job"]["id"].string, let query = j["job"]["query"].string else {
                    // Un cuerpo inesperado no debe convertir esto en un bucle sin pausa.
                    self.later(0.1) { [weak self] in self?.ask(done: nil, wait: 1, gen) }
                    return
                }
                self.search(query) { [weak self] found in
                    var done: [String: Any] = ["id": id]
                    if let found {
                        done["engine"] = found.engine
                        done["hits"] = found.hits.map { ["title": $0.title, "url": $0.url, "snippet": $0.snippet] }
                    }
                    self?.ask(done: done, wait: 1, gen)
                }
            }
        }
    }
}
