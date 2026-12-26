import Foundation

extension KiokuEndpoint {
    /// Solo se replican Hoy, Tareas y las notas abiertas individualmente (la agenda tiene su propia clave por día).
    var replicaKey: String? {
        switch self {
        case .today: return "today"
        case .tasks(let statuses): return "tasks:" + statuses.map(\.rawValue).sorted().joined(separator: ",")
        case .note(let path): return ReplicaStore.notePrefix + path
        case .search, .resolve, .notes, .noteFilters, .filteredNotes, .projects, .inbox, .databases, .database, .calendar, .graph,
             .assistantStatus, .assistantEngine, .assistantActions, .assistantConversations, .assistantConversation, .kioLook,
             .proposals, .trash: return nil
        }
    }
}

/// Réplica de lectura: la última respuesta (tal cual la mandó el Mac) de Hoy, Tareas y las notas abiertas hace poco.
/// Vive en el almacén seguro, aparte de la cola de cambios, y se borra al desconectar.
actor ReplicaStore {
    struct Entry: Codable, Equatable, Sendable {
        var key: String
        var fetchedAt: Date
        var body: Data
    }

    struct ReplicaFile: Codable {
        var version = 1
        var entries: [Entry]
    }

    static let fileName = "replica.json"
    static let notePrefix = "note:"
    /// Copia de la nota de una tarea para poder marcarla sin red aunque no se haya abierto (no cuenta como reciente).
    static let basePrefix = "base:"

    /// Clave de réplica de una lectura: las de `KiokuEndpoint.replicaKey` más la agenda guardada por día.
    static func replicaKey(for endpoint: KiokuEndpoint) -> String? {
        if case .calendar(let from, let to) = endpoint {
            return from == to ? "calendar:\(from)" : "calendar:\(from):\(to)"
        }
        return endpoint.replicaKey
    }

    /// Notas que se conservan (las últimas abiertas) y tamaño máximo de cada una: un tope razonable para un móvil.
    let maxNotes: Int
    let maxEntryBytes: Int

    private let files: SecureFiles
    private var entries: [String: Entry] = [:]
    private var loaded = false
    private var retired = false
    /// La réplica está marcada como no fiable (en esta sesión o por una anterior): no se sirve ni se escribe hasta borrarla.
    private var untrusted = false
    private(set) var recovered = false

    init(files: SecureFiles, maxNotes: Int = 30, maxEntryBytes: Int = 1_000_000) {
        self.files = files
        self.maxNotes = maxNotes
        self.maxEntryBytes = maxEntryBytes
    }

    func entry(for key: String) -> Entry? {
        guard !retired, files.isCurrent else { return nil } // tras borrar los datos locales no se sirve nada que aún esté en memoria
        load()
        guard !untrusted else { return nil }
        return entries[key]
    }

    /// La copia local de una nota (texto y hash del Mac) para usarla como base de un cambio. `nil` si no hay copia o no trae un hash válido.
    /// Vale la nota abierta o, si es más reciente, la copia guardada al cargar las listas de tareas.
    func noteBase(path: String) -> NoteBase? {
        var candidates: [NoteBase] = []
        for key in [Self.notePrefix + path, Self.basePrefix + path] {
            guard let entry = entry(for: key),
                  let note = try? JSONDecoder().decode(NoteData.self, from: entry.body),
                  let hash = note.hash, ChangeQueue.isHash(hash) else { continue }
            candidates.append(NoteBase(text: note.text, hash: hash, asOf: entry.fetchedAt))
        }
        return candidates.max { ($0.asOf ?? .distantPast) < ($1.asOf ?? .distantPast) }
    }

    /// Guarda la base de una tarea (texto y hash del Mac) para marcarla sin red. No aparece en «En este iPhone».
    func storeBase(path: String, text: String, hash: String, at date: Date = Date()) {
        guard KiokuEndpoint.isValidNotePath(path), ChangeQueue.isHash(hash) else { return }
        guard let body = try? JSONSerialization.data(withJSONObject: ["path": path, "text": text, "hash": hash], options: [.sortedKeys]) else { return }
        store(key: Self.basePrefix + path, body: body, at: date)
    }

    /// Copia en la réplica la respuesta de `GET /api/note` de una tarea para poder marcarla sin red más tarde.
    func storeTaskNote(path: String, body: Data, at date: Date = Date()) {
        guard KiokuEndpoint.isValidNotePath(path),
              let note = try? JSONDecoder().decode(NoteData.self, from: body),
              let hash = note.hash, ChangeQueue.isHash(hash) else { return }
        store(key: Self.basePrefix + path, body: body, at: date)
    }

    func storeCreatedNote(_ receipt: ChangeReceipt, title: String, at date: Date) {
        guard let text = receipt.text, KiokuEndpoint.isValidNotePath(receipt.path),
              ChangeQueue.isHash(receipt.hash), entry(for: Self.notePrefix + receipt.path) == nil,
              let body = try? JSONSerialization.data(withJSONObject: [
                "path": receipt.path, "text": text, "hash": receipt.hash, "note": ["title": title, "type": "note"]
              ]) else { return }
        store(key: Self.notePrefix + receipt.path, body: body, at: date)
    }

    func storeEditedNote(_ receipt: ChangeReceipt, replacing baseHash: String?, at date: Date) {
        let key = Self.notePrefix + receipt.path
        guard let text = receipt.text, let current = entry(for: key),
              var payload = (try? JSONSerialization.jsonObject(with: current.body)) as? [String: Any],
              payload["hash"] as? String == baseHash else { return }
        payload["hash"] = receipt.hash
        payload["text"] = text
        if let data = try? JSONSerialization.data(withJSONObject: payload) {
            store(key: key, body: data, at: date)
        }
    }

    /// La biblioteca sin red comparte las mismas garantías de retirada y tamaño que el lector.
    func recentNotes() -> [NoteData] {
        guard !retired, files.isCurrent else { return [] }
        load()
        guard !untrusted else { return [] }
        let decoder = JSONDecoder()
        return entries.values.filter { $0.key.hasPrefix(Self.notePrefix) }
            .sorted { $0.fetchedAt > $1.fetchedAt }
            .compactMap { entry in
                guard let note = try? decoder.decode(NoteData.self, from: entry.body),
                      Self.notePrefix + note.path == entry.key,
                      KiokuEndpoint.isValidNotePath(note.path) else { return nil }
                return note
            }
    }

    var keys: [String] {
        load()
        return untrusted ? [] : entries.keys.sorted()
    }

    func store(key: String, body: Data, at date: Date = Date()) {
        guard !retired else { return }
        load()
        guard loaded, !untrusted else { return } // no se escribe encima de lo que no se ha podido leer ni de una réplica no fiable
        guard body.count <= maxEntryBytes else {
            // La versión nueva es demasiado grande para guardarla: la antigua ya no es cierta, así que tampoco se conserva.
            remove(key)
            return
        }
        entries[key] = Entry(key: key, fetchedAt: date, body: body)
        trimNotes()
        _ = persist()
    }

    /// Quita una entrada de forma persistente. Si no se puede reescribir `replica.json`, se borra la réplica entera; si tampoco se puede
    /// borrar, o si ni siquiera se pudo cargar (no se sabe qué hay dentro), la réplica queda marcada como no fiable de forma persistente
    /// y no se sirve nada de ella hasta haberla borrado del todo.
    func remove(_ key: String) {
        guard !retired else { return }
        load()
        guard loaded, !untrusted else { distrust(); return }
        guard entries.removeValue(forKey: key) != nil else { return }
        if !persist() { purge() }
    }

    /// Borra toda la réplica, en memoria y en disco.
    func purge() {
        entries = [:]
        if (try? files.remove(Self.fileName)) != nil {
            _ = files.clearUntrusted()
            untrusted = false
            loaded = true
        } else {
            distrust()
        }
    }

    func retire() {
        retired = true
        entries = [:]
    }

    /// La réplica no se puede garantizar: se marca (en disco, y en memoria si ni eso se pudo) y se intenta borrar.
    private func distrust() {
        entries = [:]
        untrusted = true
        _ = files.markUntrusted()
        if (try? files.remove(Self.fileName)) != nil {
            _ = files.clearUntrusted()
            untrusted = false
            loaded = true
        }
    }

    /// Avisa una sola vez de que había una copia ilegible que se apartó.
    func takeRecoveredFlag() -> Bool {
        defer { recovered = false }
        return recovered
    }

    private func load() {
        guard !retired else { return }
        if untrusted || files.isUntrusted { // una vinculación marcada en una sesión anterior: antes de nada, se intenta borrar
            untrusted = true
            entries = [:]
            if (try? files.remove(Self.fileName)) != nil {
                _ = files.clearUntrusted()
                untrusted = false
                loaded = true
            }
            return
        }
        guard !loaded else { return }
        switch files.load(ReplicaFile.self, from: Self.fileName) {
        case .missing: loaded = true
        case .loaded(let file):
            entries = Dictionary(file.entries.map { ($0.key, $0) }, uniquingKeysWith: { _, last in last })
            loaded = true
        case .recovered:
            recovered = true
            loaded = true
        case .unavailable: break
        }
    }

    private func trimNotes() {
        let notes = entries.values.filter { $0.key.hasPrefix(Self.notePrefix) }.sorted { $0.fetchedAt > $1.fetchedAt }
        for old in notes.dropFirst(maxNotes) { entries[old.key] = nil }
    }

    /// La copia es opcional: si falla, se sigue sin ella. Devuelve si quedó guardada.
    @discardableResult
    private func persist() -> Bool {
        guard !retired else { return false }
        let ordered = entries.values.sorted { $0.key < $1.key }
        return (try? files.save(ReplicaFile(entries: ordered), as: Self.fileName)) != nil
    }
}
