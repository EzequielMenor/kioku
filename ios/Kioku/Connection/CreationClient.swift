import Foundation

/// Por qué no se pudo leer, crear o editar una tarea en línea. No hay reintento automático: un alta o una edición cuyo
/// resultado no se pudo confirmar exige que el usuario compruebe la lista antes de repetirla.
enum TaskEditFailure: Error, Equatable {
    case invalid
    case conflict
    case rejected(String)
    case unavailable
    case outcomeUnknown
    case unauthorized
}

enum TaskEditRules {
    static let maxTitleLength = 200

    static func validTitle(_ trimmed: String) -> Bool {
        !trimmed.isEmpty && trimmed.utf16.count <= maxTitleLength && !trimmed.contains("\r") && !trimmed.contains("\n")
    }

    static func validDue(_ due: String) -> Bool { ISODay.number(due) != nil }

    static func validPriority(_ priority: Int) -> Bool { (1...3).contains(priority) }

    static func validProjectPath(_ path: String) -> Bool { KiokuEndpoint.isValidNotePath(path) }
}

/// Lo que devuelve el Mac al crear o editar una tarea.
struct TaskSaved: Equatable, Sendable {
    let path: String
    let title: String
    let hash: String
}

/// Instantánea de una tarea leída en línea para editar con la versión exacta del Mac.
struct TaskNoteSnapshot: Equatable, Sendable {
    let path: String
    let title: String
    let due: String?
    let priority: Int?
    /// Valor crudo de `project` en el frontmatter (`[[Proyectos/Casa]]` o `[[Casa]]`).
    let projectRef: String?
    let hash: String
}

/// Campos del alta de una tarea; los opcionales vacíos no se envían.
struct TaskCreateFields: Equatable, Sendable {
    let title: String
    let due: String?
    let priority: Int?
    let projectPath: String?
}

/// Un campo en una edición: `unchanged` no viaja; `set(nil)` viaja como `null` para quitarlo.
enum TaskValueChange<Value: Equatable & Sendable>: Equatable, Sendable {
    case unchanged
    case set(Value?)
}

struct TaskUpdateFields: Equatable, Sendable {
    let title: String
    var due: TaskValueChange<String> = .unchanged
    var priority: TaskValueChange<Int> = .unchanged
    var projectPath: TaskValueChange<String> = .unchanged
}

/// Creación online directa; no reintenta escrituras cuyo resultado no se conoce.
struct CreationClient {
    static let maxTitleLength = 300
    static let maxBodyLength = 10_000
    static let maxCaptureTitleLength = 120
    enum Failure: Error, Equatable {
        case invalid
        case rejected(String)
        case unavailable
        case outcomeUnknown
        case unauthorized

        var message: String {
            switch self {
            case .invalid: "Revisa el título y el contenido."
            case .rejected(let text): text
            case .unavailable: "No se pudo conectar. El borrador sigue aquí; inténtalo de nuevo."
            case .outcomeUnknown: "No se pudo confirmar la creación. Comprueba si ya aparece en el Mac antes de volver a intentarlo."
            case .unauthorized: "Se ha retirado el acceso de este dispositivo."
            }
        }
    }

    private let client: KiokuClient
    private let connection: StoredConnection
    private let token: SessionToken
    private let onUnauthorized: @MainActor () -> Void

    init(client: KiokuClient, connection: StoredConnection, token: SessionToken,
         onUnauthorized: @escaping @MainActor () -> Void) {
        self.client = client
        self.connection = connection
        self.token = token
        self.onUnauthorized = onUnauthorized
    }

    func createNote(title: String, body: String) async throws -> String {
        let title = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard valid(title, max: Self.maxTitleLength), body.count <= Self.maxBodyLength else { throw Failure.invalid }
        return try await create(path: "/api/note/create", payload: ["title": title, "type": "note", "body": body])
    }

    /// `POST /api/capture/convert`: convierte la captura en tarea o nota con el título indicado.
    /// Online y sin cola: si falla, la captura sigue en Bandeja.
    func convertCapture(path: String, kind: CaptureConvertKind, title: String) async throws -> String {
        let clean = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard KiokuEndpoint.isValidNotePath(path), valid(clean, max: Self.maxCaptureTitleLength) else { throw Failure.invalid }
        return try await create(path: "/api/capture/convert", payload: ["path": path, "kind": kind.rawValue, "title": clean],
                                rejected: "El Mac no ha aceptado la conversión.",
                                missing: "No se pudo convertir: la captura ya no está disponible o Kioku necesita actualizarse en el Mac.")
    }

    // MARK: tareas en línea

    /// `POST /api/task/create`: alta directa con conexión, sin cola. No se reintenta si no hay confirmación.
    func createTask(_ fields: TaskCreateFields) async throws -> TaskSaved {
        let title = fields.title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard TaskEditRules.validTitle(title) else { throw TaskEditFailure.invalid }
        var payload: [String: Any] = ["title": title]
        if let due = fields.due {
            guard TaskEditRules.validDue(due) else { throw TaskEditFailure.invalid }
            payload["due"] = due
        }
        if let priority = fields.priority {
            guard TaskEditRules.validPriority(priority) else { throw TaskEditFailure.invalid }
            payload["priority"] = priority
        }
        if let projectPath = fields.projectPath {
            guard TaskEditRules.validProjectPath(projectPath) else { throw TaskEditFailure.invalid }
            payload["projectPath"] = projectPath
        }
        return try await saveTask(path: "/api/task/create", payload: payload)
    }

    /// `POST /api/task/update`: solo viajan el título y los campos modificados, con el `hash` de la versión leída.
    /// Un 409 del Mac se convierte en `.conflict` y nunca se reintenta con una versión vieja.
    func updateTask(path: String, hash: String, fields: TaskUpdateFields) async throws -> TaskSaved {
        let title = fields.title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard KiokuEndpoint.isValidNotePath(path), ChangeQueue.isHash(hash), TaskEditRules.validTitle(title) else {
            throw TaskEditFailure.invalid
        }
        var payload: [String: Any] = ["path": path, "hash": hash, "title": title]
        switch fields.due {
        case .unchanged: break
        case .set(let due):
            if let due {
                guard TaskEditRules.validDue(due) else { throw TaskEditFailure.invalid }
                payload["due"] = due
            } else {
                payload["due"] = NSNull()
            }
        }
        switch fields.priority {
        case .unchanged: break
        case .set(let priority):
            if let priority {
                guard TaskEditRules.validPriority(priority) else { throw TaskEditFailure.invalid }
                payload["priority"] = priority
            } else {
                payload["priority"] = NSNull()
            }
        }
        switch fields.projectPath {
        case .unchanged: break
        case .set(let projectPath):
            if let projectPath {
                guard TaskEditRules.validProjectPath(projectPath) else { throw TaskEditFailure.invalid }
                payload["projectPath"] = projectPath
            } else {
                payload["projectPath"] = NSNull()
            }
        }
        return try await saveTask(path: "/api/task/update", payload: payload)
    }

    /// `GET /api/note`: título, fecha, prioridad, proyecto y hash actuales de una tarea.
    func loadTask(path: String) async throws -> TaskNoteSnapshot {
        guard KiokuEndpoint.isValidNotePath(path) else { throw TaskEditFailure.invalid }
        let data = try await taskGet(.note(path: path))
        guard let note = try? JSONDecoder().decode(NoteData.self, from: data),
              let hash = note.hash, ChangeQueue.isHash(hash) else { throw TaskEditFailure.unavailable }
        guard note.info?.type == "task" else { throw TaskEditFailure.rejected("Esa nota no es una tarea válida.") }
        let named = note.info?.title?.trimmingCharacters(in: .whitespacesAndNewlines)
        let title = (named?.isEmpty == false ? named : nil) ?? NoteName.title(fromPath: note.path)
        let fm = note.info?.fm ?? [:]
        let due = Self.textValue(fm["due"])
        let priority = Self.intValue(fm["priority"])
        let projectRef = Self.textValue(fm["project"])
        return TaskNoteSnapshot(path: note.path, title: title, due: due, priority: priority, projectRef: projectRef, hash: hash)
    }

    /// `GET /api/notes?type=project`: proyectos visibles para este dispositivo, para el selector del formulario.
    func loadTaskProjects() async throws -> [LibraryNote] {
        let data = try await taskGet(.projects)
        guard let list = try? JSONDecoder().decode(LossyList<LibraryNote>.self, from: data) else { throw TaskEditFailure.unavailable }
        return list.items
    }

    private func saveTask(path: String, payload: [String: Any]) async throws -> TaskSaved {
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys, .withoutEscapingSlashes]) else {
            throw TaskEditFailure.invalid
        }
        var request = client.baseRequest(url: connection.origin.url(path: path), method: "POST")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(connection.credential, forHTTPHeaderField: KiokuClient.credentialHeader)
        request.httpBody = data

        let responseData: Data
        let response: HTTPURLResponse
        do {
            (responseData, response) = try await client.perform(request, token: token)
        } catch is SessionToken.Ended {
            throw TaskEditFailure.unavailable
        } catch is CancellationError {
            throw TaskEditFailure.outcomeUnknown
        } catch {
            // Una petición enviada pudo llegar a crear o modificar la tarea; nunca se repite a ciegas.
            throw TaskEditFailure.outcomeUnknown
        }
        do {
            try token.perform {}
        } catch {
            throw TaskEditFailure.outcomeUnknown
        }
        if response.statusCode == 401 {
            token.invalidate()
            await onUnauthorized()
            throw TaskEditFailure.unauthorized
        }
        guard responseData.count <= KiokuEndpoint.maxResponseBytes else { throw TaskEditFailure.outcomeUnknown }
        guard response.statusCode == 200 else {
            if response.statusCode == 409 { throw TaskEditFailure.conflict }
            if (400..<500).contains(response.statusCode) {
                throw TaskEditFailure.rejected(Self.serverMessage(responseData) ?? "El Mac no ha aceptado el cambio.")
            }
            throw TaskEditFailure.outcomeUnknown
        }
        struct Receipt: Decodable { let path: String?; let title: String?; let hash: String? }
        guard let receipt = try? JSONDecoder().decode(Receipt.self, from: responseData),
              let savedPath = receipt.path, KiokuEndpoint.isValidNotePath(savedPath) else { throw TaskEditFailure.outcomeUnknown }
        let savedHash = receipt.hash ?? ""
        guard savedHash.isEmpty || ChangeQueue.isHash(savedHash) else { throw TaskEditFailure.outcomeUnknown }
        return TaskSaved(path: savedPath, title: receipt.title ?? NoteName.title(fromPath: savedPath), hash: savedHash)
    }

    private func taskGet(_ endpoint: KiokuEndpoint) async throws -> Data {
        do {
            let data = try await client.getData(endpoint, connection: connection, token: token)
            try token.perform {}
            return data
        } catch is SessionToken.Ended {
            throw TaskEditFailure.unavailable
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as KiokuError {
            switch error {
            case .revoked:
                token.invalidate()
                await onUnauthorized()
                throw TaskEditFailure.unauthorized
            case .notFound:
                throw TaskEditFailure.rejected("La tarea ya no existe en el Mac, o es privada para este dispositivo.")
            case .macOnly:
                throw TaskEditFailure.rejected("Esa nota no se puede leer desde este dispositivo.")
            case .invalidRequest:
                throw TaskEditFailure.invalid
            case .redirected:
                throw TaskEditFailure.rejected(error.message)
            default:
                throw TaskEditFailure.unavailable
            }
        } catch {
            throw TaskEditFailure.unavailable
        }
    }

    private static func textValue(_ value: JSONValue?) -> String? {
        switch value {
        case .string(let text):
            let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
            return clean.isEmpty ? nil : clean
        case .number(let number):
            return number == number.rounded() ? String(Int(number)) : String(number)
        default:
            return nil
        }
    }

    private static func intValue(_ value: JSONValue?) -> Int? {
        switch value {
        case .number(let number):
            return number.isFinite && number == number.rounded() && abs(number) < 1e9 ? Int(number) : nil
        case .string(let text):
            return Int(text.trimmingCharacters(in: .whitespacesAndNewlines))
        default:
            return nil
        }
    }

    // MARK: privado

    private func valid(_ text: String, max: Int) -> Bool {
        !text.isEmpty && text.count <= max && !KiokuEndpoint.hasControlCharacters(text)
    }

    private func create(path: String, payload: [String: String], rejected: String = "El Mac no ha aceptado la creación.",
                        missing: String? = nil) async throws -> String {
        let url = connection.origin.url(path: path)
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys, .withoutEscapingSlashes]) else {
            throw Failure.invalid
        }
        var request = client.baseRequest(url: url, method: "POST")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(connection.credential, forHTTPHeaderField: KiokuClient.credentialHeader)
        request.httpBody = data

        let responseData: Data
        let response: HTTPURLResponse
        do {
            (responseData, response) = try await client.perform(request, token: token)
        } catch is SessionToken.Ended {
            throw Failure.unavailable
        } catch is CancellationError {
            throw Failure.outcomeUnknown
        } catch {
            // Una petición enviada pudo llegar a crear el elemento; nunca repetirla a ciegas.
            throw Failure.outcomeUnknown
        }
        do {
            try token.perform {}
        } catch {
            throw Failure.outcomeUnknown
        }
        if response.statusCode == 401 {
            token.invalidate()
            await onUnauthorized()
            throw Failure.unauthorized
        }
        guard responseData.count <= KiokuEndpoint.maxResponseBytes else { throw Failure.outcomeUnknown }
        guard response.statusCode == 200 else {
            if response.statusCode == 404, let missing { throw Failure.rejected(missing) }
            if (400..<500).contains(response.statusCode) {
                throw Failure.rejected(Self.serverMessage(responseData) ?? rejected)
            }
            throw Failure.outcomeUnknown
        }
        struct Receipt: Decodable { let path: String }
        guard let receipt = try? JSONDecoder().decode(Receipt.self, from: responseData),
              KiokuEndpoint.isValidNotePath(receipt.path) else { throw Failure.outcomeUnknown }
        return receipt.path
    }

    private static func serverMessage(_ data: Data) -> String? {
        struct Body: Decodable { let error: String? }
        guard let text = (try? JSONDecoder().decode(Body.self, from: data))?.error else { return nil }
        let clean = String(text.unicodeScalars.filter { $0.value >= 32 && $0.value != 127 })
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return clean.isEmpty ? nil : String(clean.prefix(200))
    }
}
