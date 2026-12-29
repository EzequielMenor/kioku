import Foundation

/// Escrituras autenticadas hacia el Mac. Igual que las lecturas: la credencial solo viaja en `x-kioku-key`,
/// sin cookies, sin caché y sin redirecciones. Cada error se traduce a uno de los tres `ChangeFailure`.
extension KiokuClient {
    static let operationHeader = "x-kioku-op"
    static let maxErrorMessage = 200

    /// `POST /api/capture` con `x-kioku-op` y `natural: true`: el servidor guarda el resultado por `opId`, así que reenviar no duplica,
    /// y conserva el texto íntegro sin interpretar prefijos de Quick (lo hará Kio cuando pueda; si no, queda en Bandeja).
    func postCapture(text: String, opId: String, connection: StoredConnection, token: SessionToken? = nil) async throws {
        var request = try jsonRequest(path: "/api/capture", body: ["text": text, "natural": true], connection: connection)
        request.setValue(opId, forHTTPHeaderField: Self.operationHeader)
        let (data, response) = try await performChange(request, token: token)
        guard response.statusCode == 200 else { throw Self.failure(status: response.statusCode, data: data) }
    }

    func postQuickCapture(text: String, opId: String, connection: StoredConnection, token: SessionToken?) async throws {
        var request = try jsonRequest(path: "/api/mobile/quick-capture", body: ["text": text], connection: connection)
        request.setValue(opId, forHTTPHeaderField: Self.operationHeader)
        let (data, response) = try await performChange(request, token: token)
        if response.statusCode == 404 {
            throw ChangeFailure.rejected("Actualiza Kioku en el Mac y luego pulsa «Reintentar». La captura está guardada en este dispositivo.")
        }
        guard response.statusCode == 200 else { throw Self.failure(status: response.statusCode, data: data) }
        struct Ack: Decodable { let ok: Bool }
        guard (try? JSONDecoder().decode(Ack.self, from: data))?.ok == true else { throw ChangeFailure.retryLater }
    }

    func postNoteCreation(title: String, body: String, opId: String, connection: StoredConnection,
                          token: SessionToken?) async throws -> ChangeReceipt {
        var request = try jsonRequest(path: "/api/mobile/note/create", body: ["title": title, "body": body], connection: connection)
        request.setValue(opId, forHTTPHeaderField: Self.operationHeader)
        let (data, response) = try await performChange(request, token: token)
        if response.statusCode == 404 || (response.statusCode == 403 &&
            Self.serverMessage(in: data) == "Eso no se puede hacer desde el móvil: hazlo en el portátil") {
            throw ChangeFailure.rejected("Actualiza Kioku en el Mac y luego pulsa «Reintentar» en Ajustes. Tu nota sigue en este dispositivo.")
        }
        guard response.statusCode == 200 else { throw Self.failure(status: response.statusCode, data: data) }
        guard let receipt = Self.receipt(from: data, expecting: "applied"), receipt.text != nil else {
            throw ChangeFailure.retryLater
        }
        return receipt
    }

    /// `POST /api/mobile/operation`: `200 applied` o `409 mobile-conflict`.
    func postOperation(_ body: MobileOperationBody, connection: StoredConnection, token: SessionToken? = nil) async throws -> ChangeOutcome {
        guard let json = try? KiokuClientEncoding.encode(body) else { throw ChangeFailure.rejected("Este cambio no es válido.") }
        var request = baseRequest(url: connection.origin.url(path: "/api/mobile/operation"), method: "POST")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(connection.credential, forHTTPHeaderField: Self.credentialHeader)
        request.httpBody = json
        let (data, response) = try await performChange(request, token: token)
        switch response.statusCode {
        case 200:
            guard let receipt = Self.receipt(from: data, expecting: "applied") else { throw ChangeFailure.retryLater }
            return .applied(receipt)
        case 409:
            guard let receipt = Self.conflictReceipt(from: data) else { throw ChangeFailure.rejected(ChangeFailure.message(forStatus: 409)) }
            return .conflict(receipt)
        default:
            throw Self.failure(status: response.statusCode, data: data)
        }
    }

    /// Texto y hash actuales de una nota (`hash` es el que el servidor compara como `baseHash`).
    func fetchNoteSnapshot(path: String, connection: StoredConnection, token: SessionToken? = nil) async throws -> NoteSnapshot {
        do {
            let data = try await getData(.note(path: path), connection: connection, token: token)
            guard let note = try? JSONDecoder().decode(NoteData.self, from: data),
                  let hash = note.hash, ChangeQueue.isHash(hash) else { throw ChangeFailure.retryLater }
            return NoteSnapshot(text: note.text, hash: hash)
        } catch let failure as ChangeFailure {
            throw failure
        } catch let ended as SessionToken.Ended {
            throw ended
        } catch let error as KiokuError {
            switch error {
            case .revoked: throw ChangeFailure.unauthorized
            case .notFound: throw ChangeFailure.rejected("La nota ya no existe en el Mac, o es privada para este dispositivo.")
            case .macOnly: throw ChangeFailure.rejected(ChangeFailure.message(forStatus: 403))
            case .invalidRequest: throw ChangeFailure.rejected("Este cambio no es válido.")
            default: throw ChangeFailure.retryLater
            }
        } catch {
            throw ChangeFailure.retryLater
        }
    }

    // MARK: privado

    private func jsonRequest(path: String, body: [String: Any], connection: StoredConnection) throws -> URLRequest {
        guard let json = try? JSONSerialization.data(withJSONObject: body, options: [.sortedKeys, .withoutEscapingSlashes]) else {
            throw ChangeFailure.rejected("Este cambio no es válido.")
        }
        var request = baseRequest(url: connection.origin.url(path: path), method: "POST")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(connection.credential, forHTTPHeaderField: Self.credentialHeader)
        request.httpBody = json
        return request
    }

    private func performChange(_ request: URLRequest, token: SessionToken?) async throws -> (Data, HTTPURLResponse) {
        do {
            return try await perform(request, token: token)
        } catch let ended as SessionToken.Ended {
            throw ended // sesión terminada: no es un fallo de red que haya que reintentar
        } catch let error as KiokuError {
            if error == .redirected { throw ChangeFailure.rejected(error.message) }
            throw ChangeFailure.retryLater
        } catch {
            throw ChangeFailure.retryLater
        }
    }

    static func failure(status: Int, data: Data) -> ChangeFailure {
        switch status {
        case 401: return .unauthorized
        case 408, 425, 429, 500...599: return .retryLater
        case 400...499: return .rejected(serverMessage(in: data) ?? ChangeFailure.message(forStatus: status))
        default: return .retryLater
        }
    }

    /// Mensaje `error` del servidor, recortado y sin caracteres de control.
    static func serverMessage(in data: Data) -> String? {
        struct Body: Decodable { let error: String? }
        guard let text = (try? JSONDecoder().decode(Body.self, from: data))?.error else { return nil }
        let clean = String(String.UnicodeScalarView(text.unicodeScalars.filter { !$0.properties.isDefaultIgnorableCodePoint && $0.value >= 32 && $0.value != 127 }))
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return nil }
        return String(clean.prefix(maxErrorMessage))
    }

    private struct Applied: Decodable {
        let outcome: String
        let path: String
        let hash: String
        let text: String?
    }

    private static func receipt(from data: Data, expecting outcome: String) -> ChangeReceipt? {
        guard let body = try? JSONDecoder().decode(Applied.self, from: data), body.outcome == outcome, ChangeQueue.isHash(body.hash),
              KiokuEndpoint.isValidNotePath(body.path) else { return nil }
        return ChangeReceipt(path: body.path, hash: body.hash, text: body.text)
    }

    private static func conflictReceipt(from data: Data) -> ChangeReceipt? {
        struct Body: Decodable {
            let code: String
            let result: Applied
        }
        guard let body = try? JSONDecoder().decode(Body.self, from: data), body.code == "mobile-conflict", body.result.outcome == "conflict",
              ChangeQueue.isHash(body.result.hash), KiokuEndpoint.isValidNotePath(body.result.path) else { return nil }
        return ChangeReceipt(path: body.result.path, hash: body.result.hash, text: nil)
    }
}

enum KiokuClientEncoding {
    static func encode(_ body: MobileOperationBody) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(body)
    }
}

/// El transporte de la cola en producción: el cliente HTTP más la conexión de este iPhone.
struct KiokuChangeTransport: ChangeTransport, @unchecked Sendable {
    let client: KiokuClient
    let connection: StoredConnection
    /// Sesión a la que pertenece: si se invalida, ninguna petición más llega a crearse.
    var session: SessionToken?

    func capture(text: String, opId: String) async throws {
        try await client.postCapture(text: text, opId: opId, connection: connection, token: session)
    }

    func quickCapture(text: String, opId: String) async throws {
        try await client.postQuickCapture(text: text, opId: opId, connection: connection, token: session)
    }

    func createNote(title: String, body: String, opId: String) async throws -> ChangeReceipt {
        try await client.postNoteCreation(title: title, body: body, opId: opId, connection: connection, token: session)
    }

    func fetchNote(path: String) async throws -> NoteSnapshot {
        try await client.fetchNoteSnapshot(path: path, connection: connection, token: session)
    }

    func send(_ body: MobileOperationBody) async throws -> ChangeOutcome {
        try await client.postOperation(body, connection: connection, token: session)
    }
}
