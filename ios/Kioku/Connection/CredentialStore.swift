import Foundation
import Security

/// Todo lo que Kioku guarda de la conexión. La credencial no sale de aquí salvo en `x-kioku-key`.
struct StoredConnection: Equatable, Codable, CustomStringConvertible {
    let origin: ServerOrigin
    let deviceID: String
    let deviceName: String
    let credential: String

    var description: String { "StoredConnection(\(origin.host), \(deviceName), credential: ••••)" }

    init(origin: ServerOrigin, deviceID: String, deviceName: String, credential: String) {
        self.origin = origin
        self.deviceID = deviceID
        self.deviceName = deviceName
        self.credential = credential
    }

    private enum CodingKeys: String, CodingKey { case origin, deviceID, deviceName, credential }

    /// Un registro con credencial, id o nombre no válidos se trata como corrupto y no se reutiliza.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        origin = try container.decode(ServerOrigin.self, forKey: .origin)
        deviceID = try container.decode(String.self, forKey: .deviceID)
        deviceName = try container.decode(String.self, forKey: .deviceName)
        credential = try container.decode(String.self, forKey: .credential)
        guard KiokuClient.isValidCredential(credential),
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
