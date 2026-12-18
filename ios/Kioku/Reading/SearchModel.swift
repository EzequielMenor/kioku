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
    /// El Mac tiene más resultados de los que se enseñan (se pide uno de más para saberlo).
    @Published private(set) var hasMore = false

    static let limit = 30
    /// Aviso cuando la lista se corta en «limit» resultados.
    static var limitNotice: String { "Mostrando \(limit); afina la búsqueda" }

    private let reader: any KiokuReader
    private let debounce: Duration
    private var task: Task<Void, Never>?
    private var generation = 0
    private var filter = NoteLibraryFilter()

    init(reader: any KiokuReader, debounce: Duration = .milliseconds(300)) {
        self.reader = reader
        self.debounce = debounce
    }

    var trimmedQuery: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    func update(query: String, filter: NoteLibraryFilter) {
        let changedScope = self.filter != filter
        if changedScope {
            self.filter = filter
            results = []
            answeredQuery = nil
            hasMore = false
        }
        if self.query != query {
            self.query = query
        } else if changedScope {
            queryChanged()
        }
    }

    private func queryChanged() {
        task?.cancel()
        generation += 1
        let text = trimmedQuery
        guard !text.isEmpty else {
            results = []; answeredQuery = nil; error = nil; isSearching = false; hasMore = false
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
            let hits = try await reader.read(.search(query: text, limit: Self.limit + 1, filter: filter),
                                             as: LossyList<SearchHit>.self).items
            guard mine == generation else { return }
            let cleaned = hits.filter { LibraryModel.isLibraryNote(path: $0.path, type: $0.type) }.map { hit in
                SearchHit(path: hit.path, title: hit.title, type: hit.type, snippet: hit.snippet.map(Self.plainSnippet))
            }
            results = Array(cleaned.prefix(Self.limit))
            hasMore = cleaned.count > Self.limit
            answeredQuery = text
        } catch {
            guard mine == generation else { return }
            self.error = KiokuError.displayable(error)
            hasMore = false
        }
        if mine == generation { isSearching = false }
    }

    /// Quita los símbolos de Markdown de un fragmento de búsqueda (encabezados, listas, negritas, wikienlaces…),
    /// conservando las «» que marcan lo encontrado.
    static func plainSnippet(_ text: String) -> String {
        var result = text
        let rules: [(String, String)] = [
            (#"!\[([^\]]*)\]\([^)]*\)"#, "$1"),
            (#"\[\[([^\]|]+)\|([^\]]+)\]\]"#, "$2"),
            (#"\[\[([^\]]+)\]\]"#, "$1"),
            (#"\[([^\]]+)\]\([^)]*\)"#, "$1"),
        ]
        for (pattern, replacement) in rules {
            result = result.replacingOccurrences(of: pattern, with: replacement, options: .regularExpression)
        }
        result = result.replacingOccurrences(of: "`", with: "")
        for marker in ["**", "__", "~~", "*", "_"] {
            result = result.replacingOccurrences(of: marker, with: "")
        }
        result = result.replacingOccurrences(of: #"(?m)^\s{0,3}(?:#{1,6}\s+|>\s?|[-+]\s+|\d+[.)]\s+)"#, with: "", options: .regularExpression)
        result = result.replacingOccurrences(of: "\n", with: " ")
        result = result.replacingOccurrences(of: #"\s{2,}"#, with: " ", options: .regularExpression)
        return result.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
