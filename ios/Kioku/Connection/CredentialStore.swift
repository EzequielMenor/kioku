import Foundation
import Security

/// Todo lo que Kioku guarda de la conexión. La credencial no sale de aquí salvo en `x-kioku-key`.
struct StoredConnection: Equatable, Codable, CustomStringConvertible {
    let origin: ServerOrigin
    let deviceID: String
    let deviceName: String
    let credential: String
    /// Identificador aleatorio de esta vinculación (32 hexadecimales). Los datos locales viven en `Local/<storageID>`: una vinculación nueva
    /// nunca lee archivos de otra. Vacío en conexiones guardadas por versiones anteriores.
    let storageID: String
    /// Se está retirando este acceso: se guarda ANTES de empezar a borrar para que, si la app se cierra a medias, al arrancar se termine
    /// la retirada en vez de volver a usar la credencial o la réplica.
    let retiring: Bool

    func markedRetiring() -> StoredConnection {
        StoredConnection(origin: origin, deviceID: deviceID, deviceName: deviceName, credential: credential, storageID: storageID, retiring: true)
    }

    var description: String { "StoredConnection(\(origin.host), \(deviceName), credential: ••••)" }

    init(origin: ServerOrigin, deviceID: String, deviceName: String, credential: String, storageID: String = "", retiring: Bool = false) {
        self.origin = origin
        self.deviceID = deviceID
        self.deviceName = deviceName
        self.credential = credential
        self.storageID = storageID
        self.retiring = retiring
    }

    private enum CodingKeys: String, CodingKey { case origin, deviceID, deviceName, credential, storageID, retiring }

    /// Un registro con credencial, id o nombre no válidos se trata como corrupto y no se reutiliza.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        origin = try container.decode(ServerOrigin.self, forKey: .origin)
        deviceID = try container.decode(String.self, forKey: .deviceID)
        deviceName = try container.decode(String.self, forKey: .deviceName)
        credential = try container.decode(String.self, forKey: .credential)
        storageID = try container.decodeIfPresent(String.self, forKey: .storageID) ?? ""
        retiring = try container.decodeIfPresent(Bool.self, forKey: .retiring) ?? false
        guard KiokuClient.isValidCredential(credential),
              storageID.isEmpty || LocalDataStore.isValidStorageID(storageID),
              !deviceID.isEmpty, deviceID.utf8.count <= 128,
              DeviceName.validated(deviceName) == deviceName
        else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Conexión guardada no válida"))
        }
    }
}

protocol CredentialStore {
    func load() throws -> StoredConnection?
    func save(_ connection: StoredConnection) throws
    func delete() throws
}

final class InMemoryCredentialStore: CredentialStore {
    private var connection: StoredConnection?
    init(_ connection: StoredConnection? = nil) { self.connection = connection }
    func load() throws -> StoredConnection? { connection }
    func save(_ connection: StoredConnection) throws { self.connection = connection }
    func delete() throws { connection = nil }
}

/// Un único elemento del llavero, solo en este dispositivo y sin sincronizar con iCloud.
struct KeychainCredentialStore: CredentialStore {
    static let defaultService = "io.github.ezequielmenor.kioku.ios.connection"
    let service: String
    private let account = "device-connection"

    init(service: String = KeychainCredentialStore.defaultService) { self.service = service }

    /// Identifica el elemento. `kSecAttrSynchronizable = false` lo excluye también de las búsquedas de iCloud.
    func matchQuery() -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: false,
        ]
    }

    func addQuery(data: Data) -> [String: Any] {
        var query = matchQuery()
        query[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        query[kSecValueData as String] = data
        return query
    }

    func load() throws -> StoredConnection? {
        var query = matchQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw KiokuError.storage }
        guard let connection = try? JSONDecoder().decode(StoredConnection.self, from: data) else {
            try? delete() // elemento corrupto o con un host no válido: no se reutiliza
            return nil
        }
        return connection
    }

    func save(_ connection: StoredConnection) throws {
        guard let data = try? JSONEncoder().encode(connection) else { throw KiokuError.storage }
        let status = SecItemAdd(addQuery(data: data) as CFDictionary, nil)
        if status == errSecSuccess { return }
        guard status == errSecDuplicateItem else { throw KiokuError.storage }
        let update: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]
        guard SecItemUpdate(matchQuery() as CFDictionary, update as CFDictionary) == errSecSuccess else { throw KiokuError.storage }
    }

    func delete() throws {
        let status = SecItemDelete(matchQuery() as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw KiokuError.storage }
    }
}

/// Marca de «retirada en curso» fuera del llavero y fuera del directorio de cualquier vinculación. Solo se usa si el llavero no deja
/// guardar la marca de retirada en el elemento de conexión.
protocol RetirementMarking {
    func isMarked() -> Bool
    @discardableResult func mark() -> Bool
    @discardableResult func clear() -> Bool
}

struct FileRetirementMarker: RetirementMarking {
    let url: URL

    /// `Application Support/Kioku/retirando`.
    static func standard() -> FileRetirementMarker {
        let base = (try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true))
            ?? FileManager.default.temporaryDirectory
        return FileRetirementMarker(url: base.appendingPathComponent("Kioku", isDirectory: true).appendingPathComponent("retirando"))
    }

    /// Basta con que el archivo exista: con el iPhone bloqueado no se puede leer su contenido, pero sí saber si está.
    func isMarked() -> Bool { FileManager.default.fileExists(atPath: url.path) }

    func mark() -> Bool {
        do {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data("1".utf8).write(to: url, options: [.atomic])
            var target = url
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? target.setResourceValues(values)
            return true
        } catch { return false }
    }

    func clear() -> Bool {
        guard isMarked() else { return true }
        return (try? FileManager.default.removeItem(at: url)) != nil
    }
}
