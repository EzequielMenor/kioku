import Foundation

/// Transporte HTTP abstracto: en producción es `URLSessionTransport`; en pruebas, un doble.
protocol HTTPTransport {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

/// `URLSession` efímera, sin cookies ni caché, que no sigue ninguna redirección.
final class URLSessionTransport: NSObject, HTTPTransport, URLSessionTaskDelegate {
    private var session: URLSession!

    /// `protocolClasses` solo se usa en pruebas para interceptar la red.
    init(protocolClasses: [AnyClass]? = nil) {
        super.init()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpCookieAcceptPolicy = .never
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        configuration.timeoutIntervalForRequest = 15
        configuration.timeoutIntervalForResource = 30
        configuration.waitsForConnectivity = false
        configuration.tlsMinimumSupportedProtocolVersion = .TLSv12
        if let protocolClasses { configuration.protocolClasses = protocolClasses }
        session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    }

    deinit { session.invalidateAndCancel() }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw KiokuError.badResponse }
        return (data, http)
    }

    /// Ninguna redirección: la credencial nunca viaja a otro destino.
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

struct Enrollment: Equatable, CustomStringConvertible {
    let deviceID: String
    let deviceName: String
    let credential: String
    var description: String { "Enrollment(\(deviceName), credential: ••••)" }
}

struct KiokuClient {
    static let credentialHeader = "x-kioku-key"
    static let cookieName = "kioku_key"

    let transport: HTTPTransport

    /// Canjea el enlace del QR por la credencial de este iPhone (viene en `Set-Cookie`).
    func redeem(link: EnrollmentLink, name: String) async throws -> Enrollment {
        var request = baseRequest(url: link.origin.url(path: "/api/devices/redeem"), method: "POST")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["token": link.token, "name": name], options: [.sortedKeys])
        let (data, response) = try await perform(request)
        switch response.statusCode {
        case 201: break
        case 401: throw KiokuError.linkExpired
        case 400: throw KiokuError.invalidName
        case 409: throw KiokuError.deviceLimit
        case 403: throw KiokuError.notAllowed
        default: throw KiokuError.badResponse
        }
        struct Body: Decodable { let id: String; let name: String }
        guard let body = try? JSONDecoder().decode(Body.self, from: data),
              let credential = Self.credential(fromSetCookie: response.value(forHTTPHeaderField: "Set-Cookie"))
        else { throw KiokuError.badResponse }
        return Enrollment(deviceID: body.id, deviceName: body.name, credential: credential)
    }

    /// Comprueba que la credencial sigue vigente y es de tipo `mobile`.
    func verifySession(origin: ServerOrigin, credential: String) async throws {
        var request = baseRequest(url: origin.url(path: "/api/session"), method: "GET")
        request.setValue(credential, forHTTPHeaderField: Self.credentialHeader)
        let (data, response) = try await perform(request)
        switch response.statusCode {
        case 200: break
        case 401: throw KiokuError.revoked
        case 403: throw KiokuError.notAllowed
        default: throw KiokuError.badResponse
        }
        struct Body: Decodable { let role: String }
        guard let body = try? JSONDecoder().decode(Body.self, from: data) else { throw KiokuError.badResponse }
        guard body.role == "mobile" else { throw KiokuError.wrongRole }
    }

    /// Lectura autenticada: GET con la credencial solo en `x-kioku-key`, sin redirecciones ni cookies, decodificada en un tipo propio.
    func get<T: Decodable>(_ endpoint: KiokuEndpoint, as type: T.Type, connection: StoredConnection) async throws -> T {
        var request = baseRequest(url: try endpoint.url(origin: connection.origin), method: "GET")
        request.setValue(connection.credential, forHTTPHeaderField: Self.credentialHeader)
        let (data, response) = try await perform(request)
        switch response.statusCode {
        case 200: break
        case 401: throw KiokuError.revoked
        case 403: throw KiokuError.macOnly
        case 404: throw KiokuError.notFound
        case 500...599: throw KiokuError.serverError
        default: throw KiokuError.badResponse
        }
        guard data.count <= KiokuEndpoint.maxResponseBytes, let value = try? JSONDecoder().decode(T.self, from: data) else {
            throw KiokuError.badResponse
        }
        return value
    }

    /// Extrae `kioku_key=<64 hex>` de una cabecera `Set-Cookie`. Nada más se acepta.
    static func credential(fromSetCookie header: String?) -> String? {
        guard let header else { return nil }
        let prefix = cookieName + "="
        for part in header.split(whereSeparator: { $0 == ";" || $0 == "," }) {
            let piece = part.trimmingCharacters(in: .whitespaces)
            guard piece.hasPrefix(prefix) else { continue }
            let value = String(piece.dropFirst(prefix.count))
            if isValidCredential(value) { return value }
        }
        return nil
    }

    static func isValidCredential(_ value: String) -> Bool {
        value.utf8.count == 64 && value.utf8.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 97 && $0 <= 102) }
    }

    private func baseRequest(url: URL, method: String) -> URLRequest {
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 15)
        request.httpMethod = method
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        return request
    }

    private func perform(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        do {
            let (data, response) = try await transport.send(request)
            if (300..<400).contains(response.statusCode) { throw KiokuError.redirected }
            if let sent = request.url?.host, let got = response.url?.host, sent != got { throw KiokuError.redirected }
            return (data, response)
        } catch let error as KiokuError {
            throw error
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as URLError {
            switch error.code {
            case .cancelled: throw CancellationError()
            case .secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasBadDate, .serverCertificateHasUnknownRoot,
                 .serverCertificateNotYetValid, .clientCertificateRejected, .clientCertificateRequired, .appTransportSecurityRequiresSecureConnection:
                throw KiokuError.secureConnection
            case .httpTooManyRedirects: throw KiokuError.redirected
            default: throw KiokuError.unreachable
            }
        } catch {
            throw KiokuError.unreachable
        }
    }
}
