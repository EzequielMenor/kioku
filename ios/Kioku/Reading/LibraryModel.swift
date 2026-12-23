import Foundation

struct NoteLibraryFilter: Hashable {
    /// `nil`: todas las carpetas; `""`: notas directamente en la raíz.
    var folder: String? = nil
    var tag: String? = nil

    var isEmpty: Bool { folder == nil && tag == nil }
}

struct NoteLibraryOptions: Decodable {
    struct Option: Decodable, Identifiable {
        let value: String
        let count: Int
        var id: String { value }
    }

    let folders: [Option]
    let tags: [Option]
}

/// Fila ligera de la respuesta remota de `/api/notes`; no contiene ni presupone el cuerpo de una nota.
struct LibraryNote: Decodable, Identifiable, Equatable {
    let path: String
    let title: String
    let type: String?
    let excerpt: String?
    var id: String { path }

    private enum CodingKeys: String, CodingKey { case path, title, type, excerpt }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        path = try c.decode(String.self, forKey: .path)
        guard KiokuEndpoint.isValidNotePath(path) else { throw KiokuError.badResponse }
        title = c.lenient(.title) ?? NoteName.title(fromPath: path)
        type = c.lenient(.type)
        excerpt = c.lenient(.excerpt)
    }

    init(path: String, title: String, type: String? = nil, excerpt: String? = nil) {
        self.path = path
        self.title = title
        self.type = type
        self.excerpt = excerpt
    }
}

@MainActor
final class LibraryModel: ObservableObject {
    nonisolated static let noteLimit = 500

    enum Section: String, CaseIterable, Identifiable {
        case recent = "Tus notas", inbox = "Bandeja", projects = "Proyectos", onIPhone = "En este dispositivo"
        var id: String { rawValue }

        var symbol: String {
            switch self {
            case .recent: "note.text"
            case .inbox: "tray"
            case .projects: "folder"
            case .onIPhone: "ipad.and.iphone"
            }
        }

        var endpoint: KiokuEndpoint? {
            switch self {
            case .recent: .notes
            case .inbox: .inbox
            case .projects: .projects
            case .onIPhone: nil
            }
        }
    }

    @Published private var remoteNotes: [Section: [LibraryNote]] = [:]
    @Published private(set) var deviceNotes: [NoteData] = []
    @Published private(set) var isLoading = false
    @Published private(set) var isOffline = false
    @Published private(set) var error: KiokuError?
    @Published var filter = ""
    @Published private(set) var noteFilter = NoteLibraryFilter()
    @Published private(set) var hasMoreFilteredNotes = false

    private let reader: SyncedReader
    private var generation = 0

    init(reader: SyncedReader) { self.reader = reader }

    func notes(in section: Section) -> [LibraryNote] { remoteNotes[section] ?? [] }

    var filteredDeviceNotes: [NoteData] { Self.filtered(deviceNotes, query: filter) }

    func setNoteFilter(_ selection: NoteLibraryFilter) {
        guard selection != noteFilter else { return }
        generation += 1
        remoteNotes[.recent] = nil
        hasMoreFilteredNotes = false
        isLoading = true
        error = nil
        noteFilter = selection
    }

    func loadNoteOptions() async throws -> NoteLibraryOptions {
        try await reader.read(.noteFilters, as: NoteLibraryOptions.self)
    }

    private nonisolated static func isKioArchive(_ path: String) -> Bool {
        KiokuEndpoint.isLegacyMemory(path) || path.lowercased().hasPrefix("kio/diario/")
    }

    /// También reconoce respuestas de un Mac que todavía no aplica el filtro de la biblioteca.
    nonisolated static func isLibraryNote(path: String, type: String?) -> Bool {
        KiokuEndpoint.isValidNotePath(path) && !isKioArchive(path) && (type == nil || type == "note" || type == "resource")
    }

    static func filtered(_ notes: [NoteData], query: String) -> [NoteData] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return notes }
        return notes.filter {
            $0.path.localizedCaseInsensitiveContains(q)
                || $0.info?.title?.localizedCaseInsensitiveContains(q) == true
                || $0.text.localizedCaseInsensitiveContains(q)
        }
    }

    /// La réplica se muestra primero; Bandeja y Proyectos se consultan solo al visitarlos.
    func refresh(_ section: Section) async {
        generation += 1
        let mine = generation
        isLoading = true
        error = nil
        let cached = await reader.recentNotes()
        guard mine == generation else { return }
        deviceNotes = cached.filter { !Self.isKioArchive($0.path) }
        defer { if mine == generation { isLoading = false } }
        guard let defaultEndpoint = section.endpoint else { return }
        let filtered = section == .recent && !noteFilter.isEmpty
        let endpoint = filtered ? .filteredNotes(noteFilter) : defaultEndpoint

        do {
            let notes = try await reader.read(endpoint, as: LossyList<LibraryNote>.self).items
            guard mine == generation, !Task.isCancelled else { return }
            let prepared = Self.prepared(notes, for: section, today: ISODay.today())
            if section == .recent {
                let knowledge = prepared.filter { Self.isLibraryNote(path: $0.path, type: $0.type) }
                hasMoreFilteredNotes = filtered && knowledge.count > Self.noteLimit
                remoteNotes[section] = Array(knowledge.prefix(Self.noteLimit))
            } else {
                remoteNotes[section] = prepared
            }
            isOffline = false
        } catch is CancellationError {
        } catch {
            guard mine == generation, !Task.isCancelled else { return }
            self.error = KiokuError.displayable(error)
            remoteNotes[section] = nil
            if section == .recent { hasMoreFilteredNotes = false }
            switch self.error {
            case .notAllowed, .macOnly, .revoked, .wrongRole:
                deviceNotes = []
                remoteNotes = [:]
                isOffline = false
            case .unreachable, .secureConnection, .serverError: isOffline = true
            default: break
            }
        }
    }

    /// Las capturas de la Bandeja llegan sin tipo desde el Mac: aquí se reconocen como capturas.
    /// De los proyectos se queda solo con lo último de la bitácora, en vez de los encabezados de la plantilla.
    static func prepared(_ notes: [LibraryNote], for section: Section, today: String) -> [LibraryNote] {
        notes.map { note in
            switch section {
            case .inbox:
                guard note.type?.isEmpty ?? true else { return note }
                return LibraryNote(path: note.path, title: note.title, type: "capture", excerpt: note.excerpt)
            case .projects:
                return LibraryNote(path: note.path, title: note.title, type: note.type,
                                   excerpt: projectSummary(from: note.excerpt, today: today) ?? note.excerpt)
            case .recent, .onIPhone:
                return note
            }
        }
    }

    /// Texto de la tarjeta de un proyecto: «Cajas del salón empaquetadas · ayer, 17:34».
    static func projectSummary(from excerpt: String?, today: String) -> String? {
        guard let excerpt else { return nil }
        let clean = excerpt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return nil }
        if let marker = clean.range(of: "Bitácora", options: [.caseInsensitive, .diacriticInsensitive]) {
            let rest = String(clean[marker.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
            if let summary = checkpointSummary(in: rest, today: today) { return summary }
            return rest.isEmpty ? "Sin entradas en la bitácora" : rest
        }
        if let summary = checkpointSummary(in: clean, today: today) { return summary }
        let withoutHeadings = strippingEmptyHeadings(clean)
        return withoutHeadings.isEmpty ? "Sin entradas en la bitácora" : withoutHeadings
    }

    /// Última entrada «AAAA-MM-DD HH:MM — texto» de la bitácora, con la fecha como la diría una persona.
    private static func checkpointSummary(in text: String, today: String) -> String? {
        guard let pattern = try? NSRegularExpression(pattern: #"(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}:\d{2}))?\s+[—–-]\s+"#),
              let last = pattern.matches(in: text, range: NSRange(text.startIndex..., in: text)).last,
              let full = Range(last.range, in: text),
              let dayRange = Range(last.range(at: 1), in: text)
        else { return nil }
        let body = String(text[full.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !body.isEmpty else { return nil }
        let day = readableDay(String(text[dayRange]), today: today)
        var time = ""
        if last.range(at: 2).location != NSNotFound, let range = Range(last.range(at: 2), in: text) {
            time = ", \(String(text[range]))"
        }
        return "\(body) · \(day)\(time)"
    }

    /// «hoy», «ayer» o la fecha corta («5 dic»), que es como lo diría una persona.
    private static func readableDay(_ iso: String, today: String) -> String {
        guard let day = ISODay.number(iso), let now = ISODay.number(today) else { return ISODay.relative(iso, today: today) }
        switch day - now {
        case 0: return "hoy"
        case -1: return "ayer"
        case 1: return "mañana"
        default:
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "es_ES")
            formatter.timeZone = TimeZone(identifier: "UTC")
            formatter.dateFormat = "d MMM"
            let date = Date(timeIntervalSince1970: TimeInterval(day) * 86_400)
            return formatter.string(from: date).replacingOccurrences(of: ".", with: "")
        }
    }

    /// Quita los encabezados vacíos de la plantilla al principio («Objetivo Decisiones Bitácora»).
    private static func strippingEmptyHeadings(_ text: String) -> String {
        var rest = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let headings = ["Objetivo", "Decisiones", "Bitácora"]
        while true {
            var removed = false
            for heading in headings where rest.hasPrefix(heading) {
                let after = rest.dropFirst(heading.count)
                if after.isEmpty || after.first?.isWhitespace == true {
                    rest = after.trimmingCharacters(in: .whitespacesAndNewlines)
                    removed = true
                    break
                }
            }
            if !removed { return rest }
        }
    }
}
