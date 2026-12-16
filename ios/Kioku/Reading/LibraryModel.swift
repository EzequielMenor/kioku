import Foundation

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
}

@MainActor
final class LibraryModel: ObservableObject {
    enum Section: String, CaseIterable, Identifiable {
        case recent = "Tus notas", inbox = "Bandeja", projects = "Proyectos", onIPhone = "En este iPhone"
        var id: String { rawValue }

        var symbol: String {
            switch self {
            case .recent: "note.text"
            case .inbox: "tray"
            case .projects: "folder"
            case .onIPhone: "iphone"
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

    private let reader: SyncedReader
    private var generation = 0

    init(reader: SyncedReader) { self.reader = reader }

    func notes(in section: Section) -> [LibraryNote] { remoteNotes[section] ?? [] }

    var filteredDeviceNotes: [NoteData] { Self.filtered(deviceNotes, query: filter) }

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
        guard let endpoint = section.endpoint else { return }

        do {
            let notes = try await reader.read(endpoint, as: LossyList<LibraryNote>.self).items
            guard mine == generation else { return }
            remoteNotes[section] = section == .recent ? notes.filter { Self.isLibraryNote(path: $0.path, type: $0.type) } : notes
            isOffline = false
        } catch is CancellationError {
        } catch {
            guard mine == generation, !Task.isCancelled else { return }
            self.error = KiokuError.displayable(error)
            remoteNotes[section] = nil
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
}
