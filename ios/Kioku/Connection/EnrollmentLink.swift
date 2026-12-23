import Foundation

/// Origen del Mac al que se conecta el iPhone: siempre `https://<equipo>.<tailnet>.ts.net`,
/// sin puerto, usuario ni ruta. La misma regla que `enrollmentLink` en la web.
struct ServerOrigin: Hashable, Codable {
    let host: String

    init?(host: String) {
        // `\A`/`\z` en lugar de `^`/`$`: `$` admite un salto de línea final.
        guard host.utf8.count <= 253,
              host.utf8.allSatisfy({ ($0 >= 97 && $0 <= 122) || ($0 >= 48 && $0 <= 57) || $0 == 45 || $0 == 46 }),
              host.range(of: #"\A(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+ts\.net\z"#, options: .regularExpression) != nil,
              URL(string: "https://\(host)/") != nil
        else { return nil }
        self.host = host
    }

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer().decode(String.self)
        guard let origin = ServerOrigin(host: value) else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Host no válido"))
        }
        self = origin
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(host)
    }

    func url(path: String) -> URL {
        var components = URLComponents()
        components.scheme = "https"
        components.host = host
        components.path = path
        return components.url!
    }
}

/// Enlace de alta que muestra el Mac en su QR: `https://<host>.ts.net/#/vincular/<token>`.
/// El token vive solo en memoria y nunca se imprime ni se registra.
struct EnrollmentLink: Equatable, CustomStringConvertible, CustomDebugStringConvertible {
    enum ParseError: Error, Equatable {
        case empty
        case notALink
        case notSecure
        case hasPort
        case hasCredentials
        case notTailscaleHost
        case hasQuery
        case wrongPath
        case wrongToken
    }

    let origin: ServerOrigin
    let token: String

    var description: String { "EnrollmentLink(\(origin.host), token: ••••)" }
    var debugDescription: String { description }

    static func parse(_ raw: String) -> Result<EnrollmentLink, ParseError> {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return .failure(.empty) }
        guard text.utf8.count <= 512, let components = URLComponents(string: text), components.scheme != nil, components.host != nil else {
            return .failure(.notALink)
        }
        guard components.scheme == "https" else { return .failure(.notSecure) }
        guard components.user == nil, components.password == nil else { return .failure(.hasCredentials) }
        guard components.port == nil else { return .failure(.hasPort) }
        guard let host = components.host, let origin = ServerOrigin(host: host) else { return .failure(.notTailscaleHost) }
        guard components.query == nil else { return .failure(.hasQuery) }
        guard components.path.isEmpty || components.path == "/" else { return .failure(.wrongPath) }
        let prefix = "/vincular/"
        guard let fragment = components.fragment, fragment.hasPrefix(prefix) else { return .failure(.wrongPath) }
        let token = String(fragment.dropFirst(prefix.count))
        guard token.utf8.count == 64, token.utf8.allSatisfy({ ($0 >= 48 && $0 <= 57) || ($0 >= 97 && $0 <= 102) }) else {
            return .failure(.wrongToken)
        }
        // Solo la forma exacta que genera el Mac: descarta escapes, puertos vacíos, IDN y demás variantes.
        guard text == "https://\(origin.host)/#\(prefix)\(token)" else { return .failure(.notALink) }
        return .success(EnrollmentLink(origin: origin, token: token))
    }
}

/// Nombre con el que el Mac muestra este dispositivo: 1–80 caracteres sin controles.
enum DeviceName {
    static func validated(_ raw: String) -> String? {
        let name = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name.utf16.count <= 80 else { return nil }
        guard !name.unicodeScalars.contains(where: { $0.properties.generalCategory == .control }) else { return nil }
        return name
    }

    /// Nombre propuesto al vincular. `model` es «iPhone» o «iPad»; en el iPad, que iOS solo lo llame «iPad» no dice nada: se propone «Mi iPad».
    static func suggested(systemName: String, model: String) -> String {
        guard let name = validated(systemName), !(model == "iPad" && name == model) else { return "Mi \(model)" }
        return name
    }
}
