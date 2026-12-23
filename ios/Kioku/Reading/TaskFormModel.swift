import Foundation

/// Formulario de alta y edición de tareas: solo con conexión y sin cola.
/// Separa la validación y la construcción del parche para poder probarlas sin SwiftUI ni red.
@MainActor
final class TaskFormModel: ObservableObject {
    enum Mode: Equatable {
        case create
        case edit(TaskItem)
    }

    struct Actions {
        var loadProjects: () async throws -> [LibraryNote]
        var loadTask: (String) async throws -> TaskNoteSnapshot
        var create: (TaskCreateFields) async throws -> TaskSaved
        var update: (String, String, TaskUpdateFields) async throws -> TaskSaved
    }

    private struct Original: Equatable {
        let title: String
        let due: String?
        let priority: Int?
        let projectPath: String?
        let hash: String
    }

    static let offlineMessage = "No se pudo conectar con el Mac. Crear o editar una tarea necesita conexión; inténtalo de nuevo."
    static let connectionHint = "Se guarda en el Mac. Crear o editar una tarea necesita conexión."

    let mode: Mode
    private let actions: Actions

    @Published var title: String
    @Published var due: String?
    @Published var priority: Int?
    @Published var projectPath: String?
    @Published private(set) var projects: [LibraryNote] = []
    @Published private(set) var isLoading = false
    @Published private(set) var loaded = false
    @Published private(set) var loadError: String?
    @Published private(set) var saveError: String?
    @Published private(set) var saving = false
    @Published private(set) var needsRetryConfirmation = false
    @Published private(set) var needsReload = false
    private var original: Original?

    init(mode: Mode, actions: Actions) {
        self.mode = mode
        self.actions = actions
        switch mode {
        case .create:
            title = ""
            due = nil
            priority = nil
            projectPath = nil
        case .edit(let task):
            title = task.title
            due = task.due
            priority = task.priority
            projectPath = task.projectPath
        }
    }

    convenience init(mode: Mode, client: CreationClient) {
        self.init(mode: mode, actions: Actions(
            loadProjects: { try await client.loadTaskProjects() },
            loadTask: { try await client.loadTask(path: $0) },
            create: { try await client.createTask($0) },
            update: { path, hash, fields in try await client.updateTask(path: path, hash: hash, fields: fields) }
        ))
    }

    var isEditing: Bool {
        if case .edit = mode { return true }
        return false
    }

    var navigationTitle: String { isEditing ? "Editar tarea" : "Nueva tarea" }

    var retryConfirmationTitle: String {
        isEditing ? "He comprobado cómo está la tarea. Permitir otro intento" : "He comprobado que no se creó. Permitir otro intento"
    }

    var trimmedTitle: String { title.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// Campos que se perderían si se recarga o se cierra ahora: los que se apartan de lo cargado desde el Mac o,
    /// antes de tenerlo, de lo que el formulario enseñó al abrirse.
    var unsavedFields: [String] {
        let start: (title: String, due: String?, priority: Int?, projectPath: String?)
        if let original {
            start = (original.title, original.due, original.priority, original.projectPath)
        } else if case .edit(let task) = mode {
            start = (task.title, task.due, task.priority, task.projectPath)
        } else {
            start = ("", nil, nil, nil)
        }
        var fields: [String] = []
        // En un alta, unos espacios no son nada que perder.
        if isEditing ? title != start.title : !trimmedTitle.isEmpty { fields.append("el título") }
        if due != start.due { fields.append("la fecha de vencimiento") }
        if priority != start.priority { fields.append("la prioridad") }
        if projectPath != start.projectPath { fields.append("el proyecto") }
        return fields
    }

    var hasUnsavedChanges: Bool { !unsavedFields.isEmpty }

    var reloadWarning: String? {
        guard hasUnsavedChanges else { return nil }
        return "Se perderán los cambios sin guardar (\(unsavedFields.joined(separator: ", "))) y se verá la versión del Mac."
    }

    var validationMessage: String? {
        let clean = trimmedTitle
        if clean.isEmpty { return "Escribe un título para la tarea." }
        if clean.contains("\r") || clean.contains("\n") { return "El título debe ir en una sola línea." }
        if clean.utf16.count > TaskEditRules.maxTitleLength {
            return "El título admite hasta \(TaskEditRules.maxTitleLength) caracteres."
        }
        if let original {
            // Al editar solo se valida lo que la persona cambió: un valor anterior que el formulario no entiende
            // (por ejemplo, una fecha con hora o una prioridad 4) no impide guardar otros campos ni se borra.
            if due != original.due, let due, !TaskEditRules.validDue(due) { return "La fecha de vencimiento no es válida." }
            if priority != original.priority, let priority, !TaskEditRules.validPriority(priority) {
                return "La prioridad debe ser alta, media o baja."
            }
            if projectPath != original.projectPath, let projectPath, !TaskEditRules.validProjectPath(projectPath) {
                return "El proyecto no es válido."
            }
        } else if !isEditing {
            if let due, !TaskEditRules.validDue(due) { return "La fecha de vencimiento no es válida." }
            if let priority, !TaskEditRules.validPriority(priority) { return "La prioridad debe ser alta, media o baja." }
            if let projectPath, !TaskEditRules.validProjectPath(projectPath) { return "El proyecto no es válido." }
        }
        return nil
    }

    var canSave: Bool {
        loaded && !isLoading && !saving && validationMessage == nil && !needsRetryConfirmation && !needsReload
    }

    /// Carga los proyectos y, al editar, la versión actual de la tarea con su hash.
    func load() async {
        guard !isLoading else { return }
        isLoading = true
        loadError = nil
        saveError = nil
        needsReload = false
        defer { isLoading = false }
        do {
            let projects = try await actions.loadProjects()
            let snapshot: TaskNoteSnapshot?
            switch mode {
            case .create:
                snapshot = nil
            case .edit(let task):
                snapshot = try await actions.loadTask(task.path)
            }
            self.projects = projects
            if let snapshot {
                let fallback: String?
                if case .edit(let task) = mode, snapshot.projectRef != nil { fallback = task.projectPath } else { fallback = nil }
                let resolved = Self.resolveProject(ref: snapshot.projectRef, projects: projects, fallback: fallback)
                title = snapshot.title
                due = snapshot.due
                priority = snapshot.priority
                projectPath = resolved
                original = Original(title: snapshot.title, due: snapshot.due, priority: snapshot.priority,
                                    projectPath: resolved, hash: snapshot.hash)
            } else {
                original = nil
            }
            loaded = true
            needsRetryConfirmation = false
        } catch is CancellationError {
        } catch let failure as TaskEditFailure {
            loaded = false
            loadError = Self.loadMessage(failure)
        } catch {
            loaded = false
            loadError = Self.offlineMessage
        }
    }

    /// Guarda en el Mac. Devuelve el recibo o `nil` si no se pudo; nunca reintenta solo.
    func save() async -> TaskSaved? {
        guard canSave else { return nil }
        saving = true
        saveError = nil
        defer { saving = false }
        do {
            let saved: TaskSaved
            switch mode {
            case .create:
                saved = try await actions.create(TaskCreateFields(title: trimmedTitle, due: due, priority: priority,
                                                                  projectPath: projectPath))
            case .edit(let task):
                guard let original else {
                    saveError = "La tarea no está cargada. Recárgala antes de guardar."
                    return nil
                }
                var fields = TaskUpdateFields(title: trimmedTitle)
                if due != original.due { fields.due = .set(due) }
                if priority != original.priority { fields.priority = .set(priority) }
                if projectPath != original.projectPath { fields.projectPath = .set(projectPath) }
                saved = try await actions.update(task.path, original.hash, fields)
            }
            needsReload = false
            needsRetryConfirmation = false
            return saved
        } catch is CancellationError {
            return nil
        } catch let failure as TaskEditFailure {
            handle(failure)
        } catch {
            saveError = "No se pudo guardar la tarea. Inténtalo de nuevo."
        }
        return nil
    }

    /// El usuario comprobó que el alta o el cambio ambiguo no llegó (o cómo quedó) y permite otro intento.
    func allowRetry() {
        guard needsRetryConfirmation else { return }
        needsRetryConfirmation = false
        saveError = nil
    }

    private func handle(_ failure: TaskEditFailure) {
        switch failure {
        case .invalid:
            saveError = "Revisa el título y los campos de la tarea."
        case .conflict:
            needsReload = true
            saveError = "La tarea cambió en el Mac. No se ha sobrescrito: recarga para ver los cambios antes de guardar."
        case .rejected(let message):
            saveError = message
        case .unavailable:
            saveError = Self.offlineMessage
        case .outcomeUnknown:
            needsRetryConfirmation = true
            saveError = isEditing
                ? "No se pudo confirmar si se guardó el cambio. Comprueba la tarea antes de volver a intentarlo."
                : "No se pudo confirmar si se creó la tarea. Comprueba si ya aparece en la lista antes de volver a intentarlo."
        case .unauthorized:
            saveError = "Se ha retirado el acceso de este dispositivo."
        }
    }

    private static func loadMessage(_ failure: TaskEditFailure) -> String {
        switch failure {
        case .invalid: return "No se pudo cargar el formulario de la tarea."
        case .conflict: return "La tarea cambió en el Mac. Vuelve a abrirla."
        case .rejected(let message): return message
        case .unavailable, .outcomeUnknown: return offlineMessage
        case .unauthorized: return "Se ha retirado el acceso de este dispositivo."
        }
    }

    /// `[[Proyectos/Casa]]`, `[[Casa|alias]]` o una ruta/título directo → ruta del proyecto visible.
    static func resolveProject(ref: String?, projects: [LibraryNote], fallback: String?) -> String? {
        guard let ref, let target = relationTarget(ref) else { return fallback }
        let lower = target.lowercased()
        let noExt = lower.hasSuffix(".md") ? String(lower.dropLast(3)) : lower
        for project in projects {
            let path = project.path.lowercased()
            let pathNoExt = path.hasSuffix(".md") ? String(path.dropLast(3)) : path
            if pathNoExt == noExt || path == lower || project.title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == lower {
                return project.path
            }
        }
        return fallback
    }

    static func relationTarget(_ raw: String) -> String? {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        if let start = text.range(of: "[["), let end = text.range(of: "]]", range: start.upperBound..<text.endIndex) {
            var inner = String(text[start.upperBound..<end.lowerBound])
            if let bar = inner.firstIndex(of: "|") { inner = String(inner[..<bar]) }
            if let hash = inner.firstIndex(of: "#") { inner = String(inner[..<hash]) }
            let cleaned = inner.trimmingCharacters(in: .whitespacesAndNewlines)
            return cleaned.isEmpty ? nil : cleaned
        }
        return text
    }

    // MARK: fechas del selector

    static func date(from iso: String, calendar: Calendar = .current) -> Date? {
        guard ISODay.number(iso) != nil else { return nil }
        let parts = iso.split(separator: "-")
        guard parts.count == 3, let year = Int(parts[0]), let month = Int(parts[1]), let day = Int(parts[2]) else { return nil }
        var components = DateComponents()
        components.calendar = calendar
        components.timeZone = calendar.timeZone
        components.year = year
        components.month = month
        components.day = day
        components.hour = 12
        return calendar.date(from: components)
    }

    static func iso(from date: Date, calendar: Calendar = .current) -> String {
        let components = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", components.year ?? 1970, components.month ?? 1, components.day ?? 1)
    }
}
