import Foundation
import Security

/// Resultado de borrar los datos locales.
struct LocalWipe: Equatable {
    /// Cambios que estaban sin enviar (pendientes, rechazados o no enviados por haber cambiado la nota) en la cola guardada en disco. Un conflicto no cuenta: su copia ya está en el Mac.
    var lostChanges: Int
    /// Identificadores (`opId`) de esos cambios: permiten contar cada uno una sola vez entre reintentos del borrado.
    var lostIDs: Set<String> = []
    /// Algo no se pudo borrar: los datos pueden seguir en el iPhone y no se debe dar la desconexión por hecha.
    var failed: Bool
}

/// Quien sabe borrar todo lo que Kioku guarda en el iPhone (réplica de lectura y cola de cambios).
/// Se usa al desconectar o al perder el acceso: un dispositivo retirado no debe conservar datos.
protocol LocalDataWiping: AnyObject {
    /// Borra todo, sin silenciar errores, y dice cuántos cambios sin enviar había en disco.
    @discardableResult func wipeAll() -> LocalWipe
    /// Borra los directorios que no sean de la vinculación actual (`nil`: no hay ninguna, se borra todo).
    func prune(keeping storageID: String?)
}

enum SecureFilesError: Error, Equatable {
    /// El archivo existe pero no se puede leer (p. ej. el iPhone está bloqueado): NO es un archivo corrupto.
    case unreadable
    /// La sesión a la que pertenecía este acceso ya terminó (desconexión o acceso retirado): no se escribe nada más.
    case retired
    case writeFailed
}

/// Resultado de leer un JSON del almacén.
enum LoadResult<Value> {
    case missing
    case loaded(Value)
    /// No se pudo decodificar: el archivo se apartó (no se sobrescribe) con este nombre.
    case recovered(String)
    /// No se pudo leer ahora (bloqueado, permisos…). Quien llama no debe escribir encima.
    case unavailable
}

/// Carpeta privada de Kioku en Application Support: `FileProtectionType.complete` (ilegible con el iPhone bloqueado),
/// excluida de la copia de seguridad y escrita siempre de forma atómica.
/// Cada vinculación usa su propio subdirectorio (`Local/<storageID>`, con el identificador aleatorio que se guarda junto a la conexión
/// en el llavero): una vinculación nueva nunca lee archivos de otra. Cada sesión conectada recibe su acceso (`SecureFiles`) con una época;
/// al borrar todo la época cambia y los accesos antiguos dejan de poder leer, escribir y enviar.
final class LocalDataStore: LocalDataWiping, @unchecked Sendable {
    static let legacyID = "legacy"

    let root: URL
    private let lock = NSLock()
    private var epoch = 0

    /// Respaldo de la marca «no fiable» cuando no se puede escribir en disco (normalmente, el llavero).
    let untrustedFallback: (any UntrustedFlagging)?

    init(root: URL, untrustedFallback: (any UntrustedFlagging)? = nil) {
        self.root = root
        self.untrustedFallback = untrustedFallback
    }

    /// `Application Support/Kioku/Local`.
    static func standard() -> LocalDataStore {
        let base = (try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true))
            ?? FileManager.default.temporaryDirectory
        return LocalDataStore(root: base.appendingPathComponent("Kioku", isDirectory: true).appendingPathComponent("Local", isDirectory: true),
                              untrustedFallback: KeychainUntrustedFlags())
    }

    /// Identificador aleatorio de una vinculación: 32 hexadecimales en minúsculas.
    static func newStorageID() -> String {
        UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "")
    }

    static func isValidStorageID(_ value: String) -> Bool {
        value.utf8.count == 32 && value.utf8.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 97 && $0 <= 102) }
    }

    /// Acceso al directorio de una vinculación. Una conexión guardada por una versión antigua (sin identificador) usa `legacy`.
    func makeFiles(storageID: String = "") -> SecureFiles {
        let name = Self.isValidStorageID(storageID) ? storageID : Self.legacyID
        lock.lock(); defer { lock.unlock() }
        return SecureFiles(store: self, epoch: epoch, directory: root.appendingPathComponent(name, isDirectory: true))
    }

    @discardableResult
    func wipeAll() -> LocalWipe {
        lock.lock(); defer { lock.unlock() }
        epoch += 1
        let fm = FileManager.default
        var failed = false
        let lost = unsentChangesOnDisk(failed: &failed)
        untrustedFallback?.clearAll()   // dentro del mismo bloqueo que el borrado, leído de lo que de verdad hay en disco
        try? fm.removeItem(at: root)
        if fm.fileExists(atPath: root.path) { // si el directorio resiste, se borra su contenido uno a uno
            switch listing(root) {
            case .items(let items): for item in items { try? fm.removeItem(at: item) }
            case .unreadable: failed = true
            }
        }
        if fm.fileExists(atPath: root.path) {
            switch listing(root) {
            case .items(let remaining): if !remaining.isEmpty { failed = true }
            case .unreadable: failed = true   // no se puede ni enumerar: no se sabe qué queda, así que no se da por borrado
            }
        }
        return LocalWipe(lostChanges: lost.count, lostIDs: lost, failed: failed)
    }

    func prune(keeping storageID: String?) {
        lock.lock(); defer { lock.unlock() }
        let fm = FileManager.default
        guard let storageID else { try? fm.removeItem(at: root); return }
        let keep = Self.isValidStorageID(storageID) ? storageID : Self.legacyID
        guard case .items(let items) = listing(root) else { return }
        for item in items where item.lastPathComponent != keep && item.lastPathComponent != Self.untrustedMarkerName(for: keep) {
            try? fm.removeItem(at: item)
        }
    }

    /// Archivo que marca como «no fiable» la réplica de una vinculación. Está fuera de su directorio y lo borra el borrado total.
    static func untrustedMarkerName(for id: String) -> String { ".no-fiable-\(id)" }

    private enum Listing {
        case items([URL])
        case unreadable
    }

    /// Lista un directorio. Que no exista es una lista vacía; que exista y no se pueda enumerar es `.unreadable`, no una lista vacía.
    private func listing(_ url: URL) -> Listing {
        let fm = FileManager.default
        guard fm.fileExists(atPath: url.path) else { return .items([]) }
        do { return .items(try fm.contentsOfDirectory(at: url, includingPropertiesForKeys: nil)) } catch { return .unreadable }
    }

    fileprivate func withLock<T>(_ body: (Int) throws -> T) rethrows -> T {
        lock.lock(); defer { lock.unlock() }
        return try body(epoch)
    }

    /// Pendientes, rechazados y no enviados de las colas guardadas (los aplicados ya están en el Mac; los conflictos, también, como copia).
    /// Si no se puede enumerar el directorio, `failed` pasa a `true`.
    private func unsentChangesOnDisk(failed: inout Bool) -> Set<String> {
        struct Probe: Decodable {
            struct Change: Decodable { let opId: String; let state: String; let noteWriter: String? }
            let changes: [Change]
        }
        struct DraftProbe: Decodable {}
        var total: Set<String> = []
        switch listing(root) {
        case .unreadable: failed = true
        case .items(let dirs):
            for dir in dirs {
                let queueData = try? Data(contentsOf: dir.appendingPathComponent(ChangeQueue.fileName))
                let queue = queueData.flatMap { try? JSONDecoder().decode(Probe.self, from: $0) }
                let queued = queue?.changes.filter { $0.state == "pending" || $0.state == "failed" || $0.state == "stale" } ?? []
                total.formUnion(queued.map { "\(dir.lastPathComponent)/\($0.opId)" })
                let writers = Set(queued.compactMap(\.noteWriter))
                if let data = try? Data(contentsOf: dir.appendingPathComponent(DraftStore.fileName)),
                   let drafts = try? JSONDecoder().decode([String: DraftProbe].self, from: data) {
                    for key in drafts.keys where key.hasPrefix(DraftStore.Key.noteWritePrefix) {
                        let writer = String(key.dropFirst(DraftStore.Key.noteWritePrefix.count))
                        if !writers.contains(writer) { total.insert("\(dir.lastPathComponent)/\(key)") }
                    }
                }
            }
        }
        return total
    }
}

struct SecureFiles: @unchecked Sendable {
    static let protection: FileProtectionType = .complete
    static let keptQuarantined = 3

    let store: LocalDataStore
    let epoch: Int
    let directory: URL

    /// La sesión a la que pertenece este acceso sigue vigente (no se ha borrado todo desde que se creó).
    var isCurrent: Bool { store.withLock { $0 == epoch } }

    // MARK: réplica no fiable

    private var untrustedMarker: URL { store.root.appendingPathComponent(LocalDataStore.untrustedMarkerName(for: directory.lastPathComponent)) }

    /// La réplica de esta vinculación está marcada como no fiable (no se pudo quitar algo que debía desaparecer).
    var isUntrusted: Bool {
        store.withLock {
            $0 == epoch && (FileManager.default.fileExists(atPath: untrustedMarker.path)
                            || store.untrustedFallback?.isFlagged(directory.lastPathComponent) == true)
        }
    }

    @discardableResult
    func markUntrusted() -> Bool {
        store.withLock { current in
            guard current == epoch else { return false }
            do {
                try FileManager.default.createDirectory(at: store.root, withIntermediateDirectories: true, attributes: [.protectionKey: Self.protection])
                try Data("1".utf8).write(to: untrustedMarker, options: [.atomic])
                return true
            } catch {
                // Sin disco, la marca va al llavero: la invalidación no puede quedarse solo en memoria.
                return store.untrustedFallback?.flag(directory.lastPathComponent) ?? false
            }
        }
    }

    @discardableResult
    func clearUntrusted() -> Bool {
        store.withLock { current in
            guard current == epoch else { return false }
            let fileCleared = !FileManager.default.fileExists(atPath: untrustedMarker.path)
                || (try? FileManager.default.removeItem(at: untrustedMarker)) != nil
            let fallbackCleared = store.untrustedFallback?.unflag(directory.lastPathComponent) ?? true
            return fileCleared && fallbackCleared
        }
    }

    // MARK: bytes

    /// `nil` si no existe. Cualquier otro fallo de lectura es `.unreadable` (no se trata como archivo corrupto).
    func read(_ name: String) throws -> Data? {
        try store.withLock { current in
            guard current == epoch else { throw SecureFilesError.retired }
            do {
                return try Data(contentsOf: directory.appendingPathComponent(name))
            } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
                return nil
            } catch {
                throw SecureFilesError.unreadable
            }
        }
    }

    func write(_ data: Data, as name: String) throws {
        try store.withLock { current in
            guard current == epoch else { throw SecureFilesError.retired }
            do {
                try Self.prepareDirectory(directory)
                let url = directory.appendingPathComponent(name)
                try data.write(to: url, options: [.atomic, .completeFileProtection])
                try Self.exclude(url)
            } catch {
                throw SecureFilesError.writeFailed
            }
        }
    }

    /// Borra un archivo. Que no exista no es un error; cualquier otro fallo sí.
    func remove(_ name: String) throws {
        try store.withLock { current in
            guard current == epoch else { throw SecureFilesError.retired }
            let url = directory.appendingPathComponent(name)
            guard FileManager.default.fileExists(atPath: url.path) else { return }
            do { try FileManager.default.removeItem(at: url) } catch { throw SecureFilesError.writeFailed }
        }
    }

    /// Aparta un archivo ilegible (sin sobrescribirlo ni borrarlo) y conserva solo los últimos apartados.
    @discardableResult
    func quarantine(_ name: String) -> String? {
        store.withLock { current in
            guard current == epoch else { return nil }
            let fm = FileManager.default
            let aside = "\(name).corrupto-\(Int(Date().timeIntervalSince1970 * 1000))"
            do { try fm.moveItem(at: directory.appendingPathComponent(name), to: directory.appendingPathComponent(aside)) } catch { return nil }
            let kept = ((try? fm.contentsOfDirectory(atPath: directory.path)) ?? []).filter { $0.hasPrefix("\(name).corrupto-") }.sorted()
            for old in kept.dropLast(Self.keptQuarantined) { try? fm.removeItem(at: directory.appendingPathComponent(old)) }
            return aside
        }
    }

    // MARK: JSON

    static func makeEncoder() -> JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        encoder.dateEncodingStrategy = .iso8601
        return encoder
    }

    static func makeDecoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }

    func load<Value: Decodable>(_ type: Value.Type, from name: String) -> LoadResult<Value> {
        let data: Data?
        do { data = try read(name) } catch { return .unavailable }
        guard let data else { return .missing }
        if let value = try? Self.makeDecoder().decode(Value.self, from: data) { return .loaded(value) }
        guard let aside = quarantine(name) else { return .unavailable }
        return .recovered(aside)
    }

    func save<Value: Encodable>(_ value: Value, as name: String) throws {
        guard let data = try? Self.makeEncoder().encode(value) else { throw SecureFilesError.writeFailed }
        try write(data, as: name)
    }

    // MARK: atributos

    private static func prepareDirectory(_ url: URL) throws {
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true,
                                                attributes: [.protectionKey: protection])
        try exclude(url)
        try exclude(url.deletingLastPathComponent())
    }

    private static func exclude(_ url: URL) throws {
        var target = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try target.setResourceValues(values)
    }
}

/// Marca «réplica no fiable» por vinculación fuera del sistema de archivos.
protocol UntrustedFlagging: AnyObject {
    func isFlagged(_ id: String) -> Bool
    @discardableResult func flag(_ id: String) -> Bool
    @discardableResult func unflag(_ id: String) -> Bool
    func clearAll()
}

/// Respaldo en el llavero: solo en este dispositivo y sin sincronizar.
final class KeychainUntrustedFlags: UntrustedFlagging, @unchecked Sendable {
    let service: String
    init(service: String = "io.github.ezequielmenor.kioku.ios.replica-untrusted") { self.service = service }

    private func query(_ id: String?) -> [String: Any] {
        var q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrSynchronizable as String: false,
        ]
        if let id { q[kSecAttrAccount as String] = id }
        return q
    }

    func isFlagged(_ id: String) -> Bool {
        SecItemCopyMatching(query(id) as CFDictionary, nil) == errSecSuccess
    }

    func flag(_ id: String) -> Bool {
        var q = query(id)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        q[kSecValueData as String] = Data("1".utf8)
        let status = SecItemAdd(q as CFDictionary, nil)
        return status == errSecSuccess || status == errSecDuplicateItem
    }

    func unflag(_ id: String) -> Bool {
        let status = SecItemDelete(query(id) as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound
    }

    func clearAll() { SecItemDelete(query(nil) as CFDictionary) }
}
