import Foundation

@MainActor
final class SearchModel: ObservableObject {
    @Published var query = "" {
        didSet { if query != oldValue { queryChanged() } }
    }
    @Published private(set) var results: [SearchHit] = []
    @Published private(set) var isSearching = false
    @Published private(set) var error: KiokuError?
    /// Consulta de la que vienen `results` (para decir «sin resultados para…» solo cuando es cierto).
    @Published private(set) var answeredQuery: String?

    static let limit = 30

    private let reader: any KiokuReader
    private let debounce: Duration
    private var task: Task<Void, Never>?
    private var generation = 0

    init(reader: any KiokuReader, debounce: Duration = .milliseconds(300)) {
        self.reader = reader
        self.debounce = debounce
    }

    var trimmedQuery: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func queryChanged() {
        task?.cancel()
        generation += 1
        let text = trimmedQuery
        guard !text.isEmpty else {
            results = []; answeredQuery = nil; error = nil; isSearching = false
            return
        }
        isSearching = true
        error = nil
        let mine = generation
        task = Task { [debounce] in
            do { try await Task.sleep(for: debounce) } catch { return }
            await self.run(text, generation: mine)
        }
    }

    /// Buscar ya, sin esperar (al pulsar «Buscar» en el teclado o «Reintentar»).
    func searchNow() {
        task?.cancel()
        generation += 1
        let text = trimmedQuery
        guard !text.isEmpty else { return }
        isSearching = true
        error = nil
        let mine = generation
        task = Task { await self.run(text, generation: mine) }
    }

    private func run(_ text: String, generation mine: Int) async {
        guard mine == generation, !Task.isCancelled else { return }
        do {
            let hits = try await reader.read(.search(query: text, limit: Self.limit), as: LossyList<SearchHit>.self).items
            guard mine == generation else { return }
            results = hits.filter { LibraryModel.isLibraryNote(path: $0.path, type: $0.type) }
            answeredQuery = text
        } catch {
            guard mine == generation else { return }
            self.error = KiokuError.displayable(error)
        }
        if mine == generation { isSearching = false }
    }
}
