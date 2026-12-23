import Foundation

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
