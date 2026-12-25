import Foundation

// Formas de las respuestas de solo lectura del servidor (`src/server/server.ts`, `src/core/kioku.ts`).
// Todo salvo la ruta es opcional o tiene un valor por defecto: el Mac puede añadir campos y el filtro
// de privacidad del móvil puede vaciar otros (`focus: {active: false}`).

enum TaskStatus: String, Decodable, Equatable, CaseIterable {
    case todo, doing, done, dropped, unknown

    init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = TaskStatus(rawValue: raw) ?? .unknown
    }

    /// Los estados que se pueden pedir al servidor.
    static let requestable: [TaskStatus] = [.todo, .doing, .done, .dropped]
}

/// Fila de `GET /api/tasks`, y también la tarea de una ficha.
struct TaskItem: Decodable, Identifiable, Equatable, Hashable {
    let path: String
    let title: String
    let status: TaskStatus
    let projectPath: String?
    let projectTitle: String?
    let due: String?
    let priority: Int?
    let doneAt: String?

    var id: String { path }

    init(path: String, title: String? = nil, status: TaskStatus = .todo, projectPath: String? = nil, projectTitle: String? = nil,
         due: String? = nil, priority: Int? = nil, doneAt: String? = nil) {
        self.path = path
        self.title = title ?? NoteName.title(fromPath: path)
        self.status = status
        self.projectPath = projectPath
        self.projectTitle = projectTitle
        self.due = due
        self.priority = priority
        self.doneAt = doneAt
    }

    /// La misma tarea con otro estado (el que se ve mientras el cambio espera a enviarse).
    func with(status newStatus: TaskStatus, doneAt newDoneAt: String?) -> TaskItem {
        TaskItem(path: path, title: title, status: newStatus, projectPath: projectPath, projectTitle: projectTitle,
                 due: due, priority: priority, doneAt: newDoneAt)
    }

    private enum CodingKeys: String, CodingKey { case path, title, status, projectPath, projectTitle, due, priority, doneAt }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let path = try c.decode(String.self, forKey: .path)
        self.init(path: path,
                  title: c.lenient(.title),
                  status: c.lenient(.status) ?? .unknown,
                  projectPath: c.lenient(.projectPath),
                  projectTitle: c.lenient(.projectTitle),
                  due: c.lenient(.due),
                  priority: c.lenientInt(.priority),
                  doneAt: c.lenient(.doneAt))
    }
}

enum NoteName {
    /// «Proyectos/Casa/Comprar pintura.md» → «Comprar pintura».
    static func title(fromPath path: String) -> String {
        let last = path.split(separator: "/").last.map(String.init) ?? path
        return last.lowercased().hasSuffix(".md") ? String(last.dropLast(3)) : last
    }
}

// MARK: - Inicio (`GET /api/today?home=1`)

struct TodayData: Decodable, Equatable {
    var date: String?
    var focus: Focus?
    var inbox: Inbox
    var overdue: Int
    var proposals: Int
    /// `nil` con un Mac anterior a 0.15.0.
    var home: HomeSummary?

    struct Focus: Decodable, Equatable {
        var active: Bool
        var taskPath: String?
        var taskTitle: String?
        var projectTitle: String?

        private enum CodingKeys: String, CodingKey { case active, taskPath, taskTitle, projectTitle }
        init(active: Bool, taskPath: String? = nil, taskTitle: String? = nil, projectTitle: String? = nil) {
            self.active = active; self.taskPath = taskPath; self.taskTitle = taskTitle; self.projectTitle = projectTitle
        }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.init(active: c.lenient(.active) ?? false, taskPath: c.lenient(.taskPath), taskTitle: c.lenient(.taskTitle), projectTitle: c.lenient(.projectTitle))
        }
    }

    struct NoteRef: Decodable, Equatable, Identifiable {
        var path: String
        var title: String
        var id: String { path }

        private enum CodingKeys: String, CodingKey { case path, title }
        init(path: String, title: String? = nil) { self.path = path; self.title = title ?? NoteName.title(fromPath: path) }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.init(path: try c.decode(String.self, forKey: .path), title: c.lenient(.title))
        }
    }

    struct Inbox: Decodable, Equatable {
        var count: Int
        var items: [NoteRef]

        private enum CodingKeys: String, CodingKey { case count, items }
        init(count: Int = 0, items: [NoteRef] = []) { self.count = count; self.items = items }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            let items: [NoteRef] = c.lenientList(.items)
            self.init(count: max(c.lenientInt(.count) ?? items.count, items.count), items: items)
        }
    }

    init(date: String? = nil, focus: Focus? = nil, inbox: Inbox = Inbox(), overdue: Int = 0, proposals: Int = 0, home: HomeSummary? = nil) {
        self.date = date; self.focus = focus; self.inbox = inbox; self.overdue = overdue; self.proposals = proposals; self.home = home
    }

    private enum CodingKeys: String, CodingKey { case date, focus, inbox, overdue, proposals, home }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(date: c.lenient(.date), focus: c.lenient(.focus), inbox: c.lenient(.inbox) ?? Inbox(), overdue: c.lenientInt(.overdue) ?? 0,
                  proposals: c.lenientInt(.proposals) ?? 0, home: c.lenient(.home))
    }
}

// MARK: - Búsqueda (`GET /api/search`)

struct SearchHit: Decodable, Identifiable, Equatable {
    let path: String
    let title: String
    let type: String?
    let snippet: String?
    var id: String { path }

    private enum CodingKeys: String, CodingKey { case path, title, type, snippet }

    init(path: String, title: String? = nil, type: String? = nil, snippet: String? = nil) {
        self.path = path
        self.title = title ?? NoteName.title(fromPath: path)
        self.type = type
        self.snippet = snippet
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(path: try c.decode(String.self, forKey: .path), title: c.lenient(.title), type: c.lenient(.type), snippet: c.lenient(.snippet))
    }
}

// MARK: - Nota (`GET /api/note`) y resolución (`GET /api/resolve`)

struct NoteData: Decodable, Equatable {
    let path: String
    let text: String
    /// Hash del texto en el Mac (`hash` de `GET /api/note`): es el `baseHash` de un cambio sobre esta nota.
    let hash: String?
    let info: Info?
    let backlinks: [Link]
    let outgoing: [Outgoing]

    struct Info: Decodable, Equatable {
        var title: String?
        var type: String?
        var tags: [String]
        var fm: [String: JSONValue]

        private enum CodingKeys: String, CodingKey { case title, type, tags, fm }
        init(title: String? = nil, type: String? = nil, tags: [String] = [], fm: [String: JSONValue] = [:]) {
            self.title = title; self.type = type; self.tags = tags; self.fm = fm
        }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.init(title: c.lenient(.title), type: c.lenient(.type), tags: c.lenientList(.tags), fm: c.lenient(.fm) ?? [:])
        }
    }

    /// Nota que enlaza a esta.
    struct Link: Decodable, Equatable, Identifiable {
        var path: String
        var title: String
        var type: String?
        var id: String { path }

        private enum CodingKeys: String, CodingKey { case path, title, type }
        init(path: String, title: String? = nil, type: String? = nil) { self.path = path; self.title = title ?? NoteName.title(fromPath: path); self.type = type }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.init(path: try c.decode(String.self, forKey: .path), title: c.lenient(.title), type: c.lenient(.type))
        }
    }

    /// Enlace `[[…]]` de esta nota, con la nota a la que apunta si existe.
    struct Outgoing: Decodable, Equatable {
        var target: String
        var path: String?
        var title: String?
    }

    private enum CodingKeys: String, CodingKey { case path, text, hash, note, backlinks, outgoing }

    init(path: String, text: String, info: Info? = nil, backlinks: [Link] = [], outgoing: [Outgoing] = [], hash: String? = nil) {
        self.path = path; self.text = text; self.hash = hash; self.info = info; self.backlinks = backlinks; self.outgoing = outgoing
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(path: try c.decode(String.self, forKey: .path), text: c.lenient(.text) ?? "", info: c.lenient(.note),
                  backlinks: c.lenientList(.backlinks), outgoing: c.lenientList(.outgoing), hash: c.lenient(.hash))
    }
}

extension NoteData.Outgoing {
    private enum CodingKeys: String, CodingKey { case target, path, title }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(target: try c.decode(String.self, forKey: .target), path: c.lenient(.path), title: c.lenient(.title))
    }
}

struct ResolveData: Decodable, Equatable {
    let path: String?

    private enum CodingKeys: String, CodingKey { case path }
    init(path: String?) { self.path = path }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(path: c.lenient(.path))
    }
}
