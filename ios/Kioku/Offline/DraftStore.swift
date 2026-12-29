import SwiftUI

/// Borradores a medio escribir (captura, nota nueva, edición de una nota, mensaje a Kio). Sobreviven a que iOS cierre la app.
/// Viven en el almacén seguro de la vinculación (`drafts.json`, ilegible con el iPhone bloqueado y borrado al desconectar).
/// Se guarda solo texto y la ruta o conversación a la que pertenece; nunca credenciales.
@MainActor
final class DraftStore: ObservableObject {
    struct Draft: Codable, Equatable {
        var text: String
        /// Lo que haga falta para retomarlo (p. ej. el `hash` de partida al editar una nota). Opcional.
        var context: [String: String] = [:]
        var savedAt = Date()
    }

    /// Claves estables, una por sitio donde se escribe.
    enum Key {
        static let capture = "capture"
        static let newNote = "new-note"
        static let kio = "kio"
        static func edit(_ path: String) -> String { "edit:\(path)" }
        static let noteWritePrefix = "note-write:"
        static func noteWrite(_ id: String) -> String { noteWritePrefix + id }
    }

    nonisolated static let fileName = "drafts.json"
    private let files: SecureFiles?
    private var drafts: [String: Draft] = [:]
    /// Si el archivo no se pudo leer (iPhone bloqueado), no se escribe encima.
    private var readable = true

    init(files: SecureFiles?) {
        self.files = files
        guard let files else { return }
        switch files.load([String: Draft].self, from: Self.fileName) {
        case .loaded(let saved): drafts = saved
        case .unavailable: readable = false
        case .missing, .recovered: break
        }
    }

    func draft(_ key: String) -> Draft? { drafts[key] }
    func text(_ key: String) -> String? { drafts[key]?.text }
    func hasNoteWrite(_ id: String) -> Bool { drafts[Key.noteWrite(id)] != nil }

    var noteWrites: [NoteWrite] {
        drafts.sorted { $0.value.savedAt > $1.value.savedAt }.compactMap { key, draft in
            guard key.hasPrefix(Key.noteWritePrefix), let title = draft.context["title"],
                  let revision = draft.context["revision"] else { return nil }
            return NoteWrite(id: String(key.dropFirst(Key.noteWritePrefix.count)), path: draft.context["path"],
                             title: title, text: draft.text, baseHash: draft.context["hash"],
                             pendingID: draft.context["pending"], revision: revision)
        }
    }

    func saveNote(_ write: NoteWrite, replacing legacyKey: String?) throws {
        let key = Key.noteWrite(write.id)
        var context = ["title": write.title, "revision": write.revision]
        context["path"] = write.path
        context["hash"] = write.baseHash
        context["pending"] = write.pendingID
        let next = Draft(text: write.text, context: context)
        var updated = drafts
        if let legacyKey { updated[legacyKey] = nil }
        updated[key] = next
        try commitNoteDrafts(updated)
    }

    func finishNote(_ write: NoteWrite) throws {
        let key = Key.noteWrite(write.id)
        guard drafts[key]?.context["revision"] == write.revision else { return }
        var updated = drafts
        updated[key] = nil
        try commitNoteDrafts(updated)
    }

    private func commitNoteDrafts(_ updated: [String: Draft]) throws {
        guard readable, let files else { throw ChangeQueue.QueueError.storage }
        try files.save(updated, as: Self.fileName)
        drafts = updated
    }

    /// Guarda en cuanto cambia. Un texto vacío (sin contexto) borra el borrador.
    func save(_ text: String, for key: String, context: [String: String] = [:]) {
        if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && context.isEmpty { return clear(key) }
        let next = Draft(text: text, context: context)
        guard drafts[key]?.text != next.text || drafts[key]?.context != next.context else { return }
        drafts[key] = next
        persist()
    }

    func clear(_ key: String) {
        guard drafts.removeValue(forKey: key) != nil else { return }
        persist()
    }

    private func persist() {
        guard readable, let files else { return }
        try? files.save(drafts, as: Self.fileName)
    }
}

private struct DraftStoreKey: EnvironmentKey { static let defaultValue: DraftStore? = nil }

extension EnvironmentValues {
    /// `nil` fuera de la vista conectada (y en las pruebas): sin almacén, no se guarda ningún borrador.
    var drafts: DraftStore? {
        get { self[DraftStoreKey.self] }
        set { self[DraftStoreKey.self] = newValue }
    }
}
