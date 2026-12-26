import Foundation

/// Ruta de navegación a una nota.
struct NoteRoute: Hashable {
    let path: String
}

/// Pila de navegación de una pestaña: los wikilinks de una nota apilan la nota enlazada.
@MainActor
final class NoteNavigator: ObservableObject {
    enum Destination: Hashable {
        case note(NoteRoute)
        case graph
        case projects
        case project(path: String, title: String)
    }

    @Published var path: [Destination] = []

    /// La nota que está a la vista, si lo último abierto es una nota.
    var visibleNotePath: String? {
        if case .note(let route) = path.last { route.path } else { nil }
    }

    /// `replacing`: elegir una fila de la lista que está al lado sustituye lo abierto en vez de apilarlo.
    func open(_ notePath: String, replacing: Bool) {
        guard replacing else { return open(notePath) }
        guard KiokuEndpoint.isValidNotePath(notePath) else { return }
        path = [.note(NoteRoute(path: notePath))]
    }

    func open(_ notePath: String) {
        let destination = Destination.note(NoteRoute(path: notePath))
        guard path.last != destination else { return }
        path.append(destination)
    }

    /// Sustituye la nota abierta por otra (p. ej. al convertir una captura, que cambia de ruta).
    func replaceTop(with notePath: String) {
        guard KiokuEndpoint.isValidNotePath(notePath) else { return }
        let destination = Destination.note(NoteRoute(path: notePath))
        if path.isEmpty { path = [destination] }
        else { path[path.count - 1] = destination }
    }
}

struct NoteProperty: Equatable {
    let name: String
    let value: String
}

/// Una nota lista para pintar.
struct NoteContent: Equatable {
    let path: String
    let text: String
    let hash: String?
    let title: String
    let blocks: [MarkdownBlock]
    let properties: [NoteProperty]
    let backlinks: [NoteData.Link]
    let outgoing: [NoteData.Outgoing]
    /// Notas, recursos y diario se escriben a mano; tareas, proyectos y lo demás se consulta y lo cambia Kio.
    let writable: Bool
    /// Captura de Bandeja: se puede convertir en tarea o nota desde su ficha.
    let isCapture: Bool

    init(_ data: NoteData) {
        path = data.path
        text = data.text
        hash = data.hash
        blocks = Markdown.parse(data.text)
        let heading = blocks.compactMap { block -> String? in
            if case .heading(1, let text) = block { return InlineParser.plain(text) }
            return nil
        }.first
        let named = data.info?.title?.trimmingCharacters(in: .whitespacesAndNewlines)
        title = (named?.isEmpty == false ? named : nil) ?? heading ?? NoteName.title(fromPath: data.path)
        properties = Self.properties(from: data.info)
        backlinks = data.backlinks
        outgoing = data.outgoing
        writable = data.info?.type.map { ["note", "resource", "journal"].contains($0) } ?? true
        isCapture = data.info?.type == "capture"
    }

    var projectObjective: [MarkdownBlock] {
        guard let start = blocks.firstIndex(where: { block in
            guard case .heading(2, let text) = block else { return false }
            return InlineParser.plain(text).trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "objetivo"
        }) else { return [] }
        return Array(blocks.dropFirst(start + 1).prefix { block in
            if case .heading(let level, _) = block { return level > 2 }
            return true
        })
    }

    private static let preferred = ["status", "due", "priority", "project", "area", "type"]
    private static let hidden: Set<String> = ["id", "tags"]

    /// Resumen de las propiedades del frontmatter (que no se pinta como texto).
    static func properties(from info: NoteData.Info?) -> [NoteProperty] {
        guard let info else { return [] }
        let keys = info.fm.keys.filter { !hidden.contains($0.lowercased()) }.sorted { a, b in
            let (ia, ib) = (preferred.firstIndex(of: a.lowercased()) ?? Int.max, preferred.firstIndex(of: b.lowercased()) ?? Int.max)
            return ia != ib ? ia < ib : a.localizedStandardCompare(b) == .orderedAscending
        }
        var rows = keys.compactMap { key -> NoteProperty? in
            guard let value = info.fm[key].flatMap(display), !value.isEmpty else { return nil }
            return NoteProperty(name: key, value: value)
        }
        if !info.tags.isEmpty { rows.append(NoteProperty(name: "etiquetas", value: info.tags.map { "#\($0)" }.joined(separator: " "))) }
        return rows
    }

    private static func display(_ value: JSONValue) -> String? {
        switch value {
        case .string(let text): return stripWikiBrackets(text).trimmingCharacters(in: .whitespacesAndNewlines)
        case .number(let number): return number == number.rounded() && abs(number) < 1e12 ? String(Int(number)) : String(number)
        case .bool(let flag): return flag ? "Sí" : "No"
        case .array(let items): return items.compactMap(display).filter { !$0.isEmpty }.joined(separator: ", ")
        case .object, .null: return nil
        }
    }

    private static func stripWikiBrackets(_ text: String) -> String {
        guard text.contains("[[") else { return text }
        let aliased = text.replacingOccurrences(of: #"\[\[[^\]|]*\|([^\]]*)\]\]"#, with: "$1", options: .regularExpression)
        return aliased.replacingOccurrences(of: #"\[\[([^\]|#]*)[^\]]*\]\]"#, with: "$1", options: .regularExpression)
    }
}

@MainActor
final class NoteModel: RemoteResource<NoteData, NoteContent> {
    enum Resolution: Equatable {
        case found(String)
        case missing
        case failed(KiokuError)
    }

    let route: NoteRoute
    private let noteReader: any KiokuReader

    init(route: NoteRoute, reader: any KiokuReader) {
        self.route = route
        self.noteReader = reader
        super.init(reader: reader, endpoint: .note(path: route.path)) { data in
            await Task.detached(priority: .userInitiated) { NoteContent(data) }.value
        }
    }

    func loadLocal() async {
        guard output == nil, let reader = noteReader as? SyncedReader,
              let snapshot = await reader.cachedNote(path: route.path) else { return }
        await showLocal(snapshot)
    }

    /// Resuelve el destino de un `[[wikilink]]`: primero con los enlaces que ya trajo la nota, y si no, preguntando al Mac.
    func resolve(target: String) async -> Resolution {
        let key = Self.fold(target)
        guard !key.isEmpty else { return .missing }
        if let hit = output?.outgoing.first(where: { Self.fold($0.target) == key && $0.path != nil }), let path = hit.path {
            return .found(path)
        }
        do {
            let resolved = try await noteReader.read(.resolve(name: target), as: ResolveData.self)
            if let path = resolved.path, KiokuEndpoint.isValidNotePath(path) { return .found(path) }
            return .missing
        } catch {
            if let shown = KiokuError.displayable(error) { return .failed(shown) }
            return .missing
        }
    }

    static func fold(_ text: String) -> String {
        var key = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if key.lowercased().hasSuffix(".md") { key = String(key.dropLast(3)) }
        return key.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
    }
}
