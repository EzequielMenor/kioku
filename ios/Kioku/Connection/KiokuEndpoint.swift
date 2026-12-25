import Foundation

/// Las únicas lecturas que hace la app. Cada una valida sus parámetros y construye su URL con `URLComponents`:
/// ninguna ruta ni texto del usuario se concatena a mano, y la credencial nunca forma parte de la URL.
enum KiokuEndpoint: Equatable {
    case today
    case notes, projects, inbox, databases
    case noteFilters
    case filteredNotes(NoteLibraryFilter)
    case graph(includeIsolated: Bool, includeBaseRows: Bool)
    case calendar(from: String, to: String)
    case database(path: String, view: String?)
    case assistantStatus, assistantEngine, assistantActions, assistantConversations
    /// Cómo dibuja el Mac a Kio (diseño, forma y color elegidos en el escritorio). Solo lectura.
    case kioLook
    /// Lo borrado que este dispositivo puede restaurar. No se guarda en la réplica.
    case trash
    case assistantConversation(id: String)
    /// Propuestas que el móvil puede revisar (solo las suyas y visibles con la privacidad actual).
    case proposals(status: String)
    case tasks(statuses: [TaskStatus])
    case search(query: String, limit: Int, filter: NoteLibraryFilter = .init())
    case note(path: String)
    case resolve(name: String)

    static let maxQueryLength = 200
    static let maxPathLength = 1024

    /// Respuesta máxima que se acepta (una nota enorme no debe agotar la memoria del iPhone).
    static let maxResponseBytes = 8_000_000

    /// URL absoluta de la petición o `KiokuError.invalidRequest` si algún parámetro no es válido.
    func url(origin: ServerOrigin) throws -> URL {
        var components = URLComponents()
        components.scheme = "https"
        components.host = origin.host
        var items: [(String, String)] = []
        switch self {
        case .today:
            components.path = "/api/today"
            items = [("home", "1")]
        case .notes:
            components.path = "/api/notes"
            items = [("collection", "notes"), ("limit", String(LibraryModel.noteLimit))]
        case .noteFilters:
            components.path = "/api/notes/filters"
            items = [("collection", "notes")]
        case .filteredNotes(let filter):
            components.path = "/api/notes/filtered"
            items = [("collection", "notes"), ("limit", String(LibraryModel.noteLimit + 1))]
            items += try Self.filterItems(filter)
        case .projects:
            components.path = "/api/notes"
            items = [("type", "project")]
        case .inbox: components.path = "/api/inbox"
        case .databases: components.path = "/api/databases"
        case .graph(let includeIsolated, let includeBaseRows):
            components.path = "/api/graph"
            items = [("max", String(NoteGraph.limit)), ("isolated", includeIsolated ? "1" : "0")]
            if includeBaseRows { items.append(("baseRows", "1")) }
        case .calendar(let from, let to):
            guard let start = ISODay.number(from), let end = ISODay.number(to), (0...366).contains(end - start) else {
                throw KiokuError.invalidRequest
            }
            components.path = "/api/calendar"
            items = [("from", from), ("to", to)]
        case .database(let path, let view):
            guard Self.isValidNotePath(path) else { throw KiokuError.invalidRequest }
            components.path = "/api/database"
            items = [("path", path)]
            if let view {
                guard !view.isEmpty, view.count <= Self.maxQueryLength, !Self.hasControlCharacters(view) else {
                    throw KiokuError.invalidRequest
                }
                items.append(("view", view))
            }
        case .kioLook: components.path = "/api/kio-look"
        case .trash: components.path = "/api/trash"
        case .proposals(let status):
            guard ["pending", "applied", "rejected", "failed"].contains(status) else { throw KiokuError.invalidRequest }
            components.path = "/api/proposals"
            items = [("status", status)]
        case .assistantStatus: components.path = "/api/assistant/status"
        case .assistantEngine: components.path = "/api/assistant/engine"
        case .assistantActions: components.path = "/api/assistant/actions"
        case .assistantConversations: components.path = "/api/assistant/conversations"
        case .assistantConversation(let id):
            components.path = "/api/assistant/conversation"
            guard !id.isEmpty, id.count <= 120, !Self.hasControlCharacters(id) else { throw KiokuError.invalidRequest }
            items.append(("id", id))
        case .tasks(let statuses):
            components.path = "/api/tasks"
            guard !statuses.contains(.unknown) else { throw KiokuError.invalidRequest }
            if !statuses.isEmpty { items.append(("status", statuses.map(\.rawValue).joined(separator: ","))) }
        case .search(let query, let limit, let filter):
            components.path = filter.isEmpty ? "/api/search" : "/api/search/filtered"
            let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty, text.count <= Self.maxQueryLength, !Self.hasControlCharacters(text), (1...100).contains(limit) else { throw KiokuError.invalidRequest }
            items.append(("q", text))
            items.append(("limit", String(limit)))
            items.append(("collection", "notes"))
            items += try Self.filterItems(filter)
        case .note(let path):
            components.path = "/api/note"
            guard Self.isValidNotePath(path) else { throw KiokuError.invalidRequest }
            guard !Self.isLegacyMemory(path) else { throw KiokuError.notFound }
            items.append(("path", path))
        case .resolve(let name):
            components.path = "/api/resolve"
            let text = name.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty, text.count <= 300, !Self.hasControlCharacters(text) else { throw KiokuError.invalidRequest }
            items.append(("q", text))
        }
        // `URLComponents.queryItems` deja pasar `+` y `&` sin codificar y el servidor los leería como espacio o separador:
        // se codifican a mano los valores con el conjunto estricto de caracteres no reservados.
        if !items.isEmpty {
            components.percentEncodedQuery = items.map { "\($0.0)=\(Self.encode($0.1))" }.joined(separator: "&")
        }
        guard let url = components.url else { throw KiokuError.invalidRequest }
        return url
    }

    // MARK: validación

    private static func filterItems(_ filter: NoteLibraryFilter) throws -> [(String, String)] {
        var items: [(String, String)] = []
        if let folder = filter.folder {
            guard folder.isEmpty || isValidRelativePath(folder) else {
                throw KiokuError.invalidRequest
            }
            items.append(("folder", folder))
        }
        if let tag = filter.tag {
            guard !tag.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  tag.utf8.count <= maxPathLength, !hasControlCharacters(tag) else { throw KiokuError.invalidRequest }
            items.append(("tag", tag))
        }
        return items
    }

    static func isLegacyMemory(_ path: String) -> Bool {
        path.lowercased() == "kio/memoria.md"
    }

    /// Ruta relativa de una nota: termina en `.md`, sin segmentos `..` ni ocultos, sin barra inicial ni caracteres de control.
    static func isValidNotePath(_ path: String) -> Bool {
        path.lowercased().hasSuffix(".md") && isValidRelativePath(path)
    }

    private static func isValidRelativePath(_ path: String) -> Bool {
        guard !path.isEmpty, path.utf8.count <= maxPathLength,
               !path.hasPrefix("/"), !path.contains("\\"), !hasControlCharacters(path) else { return false }
        return !path.split(separator: "/", omittingEmptySubsequences: false).contains { $0.isEmpty || $0.hasPrefix(".") }
    }

    static func hasControlCharacters(_ text: String) -> Bool {
        text.unicodeScalars.contains {
            switch $0.properties.generalCategory {
            case .control, .lineSeparator, .paragraphSeparator: return true
            default: return false
            }
        }
    }

    private static let unreserved = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")

    static func encode(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: unreserved) ?? ""
    }
}
