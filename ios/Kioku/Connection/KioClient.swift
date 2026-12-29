import Foundation

enum KioClientError: Error, Equatable {
    case privacyChanged
    case timedOut
    case messageTooLarge
    case unavailable
}

enum KioProgress {
    case status(label: String, activity: String?)
    case delta(String)
}

extension KiokuClient {
    // Los motores del Mac pueden trabajar hasta 21 minutos en una consulta.
    static let assistantResponseTimeout: TimeInterval = 22 * 60
    static let maxAssistantRequestBytes = 5_000_000 // Límite JSON de readJson en el Mac.
    /// El Mac manda una señal cada 15 s mientras trabaja. Sin nada durante este tiempo, la conexión está muerta.
    static let assistantStreamSilence: TimeInterval = 40
    private static let assistantStreamType = "application/x-ndjson"

    @MainActor
    func askAssistant(body: Data, connection: StoredConnection, token: SessionToken,
                      progress: (KioProgress) -> Void) async throws -> KioReply {
        var request = assistantPost("/api/assistant/ask", body: body, connection: connection, timeout: Self.assistantResponseTimeout)
        request.setValue(Self.assistantStreamType, forHTTPHeaderField: "Accept")
        let response = transport.stream(request, token: token)
        let watch = StreamWatch()
        let watchdog = Task { @MainActor in
            while !Task.isCancelled {
                try await Task.sleep(for: .seconds(5))
                guard watch.active, Date().timeIntervalSince(watch.lastByte) > Self.assistantStreamSilence else { continue }
                watch.stalled = true
                response.cancel()
                return
            }
        }
        defer { watchdog.cancel(); response.cancel() }
        var isStream = false
        var receivedHeader = false
        var buffer = Data()
        var received = 0
        let decoder = JSONDecoder()
        do {
            for try await part in response.parts {
                try Task.checkCancellation()
                try token.perform {}
                watch.lastByte = Date()
                switch part {
                case .response(let header):
                    guard !receivedHeader else { throw KiokuError.badResponse }
                    guard header.url == request.url, !(300..<400).contains(header.statusCode) else { throw KiokuError.redirected }
                    try Self.checkStatus(header.statusCode, asking: true)
                    isStream = header.mimeType?.lowercased() == Self.assistantStreamType
                    watch.active = isStream
                    receivedHeader = true
                case .body(let data):
                    guard receivedHeader else { throw KiokuError.badResponse }
                    received += data.count
                    guard received <= KiokuEndpoint.maxResponseBytes + (isStream ? 1_000_000 : 0) else { throw KiokuError.tooLarge }
                    buffer.append(data)
                    guard isStream else { continue }
                    var start = buffer.startIndex
                    while let newline = buffer[start...].firstIndex(of: 10) {
                        let line = buffer[start..<newline]
                        start = buffer.index(after: newline)
                        if line.isEmpty { continue }
                        guard line.count <= KiokuEndpoint.maxResponseBytes,
                              let frame = try? decoder.decode(StreamFrame.self, from: line) else { throw KiokuError.badResponse }
                        switch frame.type {
                        case "status":
                            if let label = frame.label { progress(.status(label: label, activity: frame.activity)) }
                        case "delta":
                            if let text = frame.text { progress(.delta(text)) }
                        case "done":
                            guard let reply = try? decoder.decode(KioReply.self, from: line) else { throw KiokuError.badResponse }
                            return reply
                        case "error":
                            try Self.checkStatus(frame.status ?? 502, asking: true)
                            throw KiokuError.badResponse
                        default: break
                        }
                    }
                    buffer.removeSubrange(buffer.startIndex..<start)
                }
            }
            // Un Mac con una versión anterior contesta JSON al mismo POST. Nunca repetir la petición.
            guard !isStream, receivedHeader, let reply = try? decoder.decode(KioReply.self, from: buffer) else {
                throw KiokuError.badResponse
            }
            return reply
        } catch is SessionToken.Ended {
            throw CancellationError()
        } catch {
            if watch.stalled { throw KiokuError.unreachable }
            throw Self.transportError(error, timeoutError: KioClientError.timedOut)
        }
    }

    @MainActor
    private final class StreamWatch {
        var active = false
        var stalled = false
        var lastByte = Date()
    }

    private struct StreamFrame: Decodable {
        let type: String
        let label: String?
        let activity: String?
        let text: String?
        let status: Int?
    }

    /// Solicitudes del asistente móvil. Sin redirecciones, reintentos ni cola local.
    func assistantRequest(path: String, body: Data, connection: StoredConnection,
                          token: SessionToken, timeout: TimeInterval = 15) async throws -> Data {
        guard ["/api/assistant/ask", "/api/assistant/undo", "/api/assistant/cancel-mobile", "/api/assistant/capture-consent", "/api/assistant/permissions"].contains(path) else {
            throw KiokuError.invalidRequest
        }
        let request = assistantPost(path, body: body, connection: connection, timeout: timeout)
        let data: Data
        let response: HTTPURLResponse
        do {
            (data, response) = try await perform(request, token: token, timeoutError: KioClientError.timedOut)
        } catch is SessionToken.Ended {
            throw CancellationError()
        }
        try Self.checkStatus(response.statusCode, asking: path == "/api/assistant/ask")
        guard data.count <= KiokuEndpoint.maxResponseBytes else { throw KiokuError.tooLarge }
        return data
    }

    private func assistantPost(_ path: String, body: Data, connection: StoredConnection, timeout: TimeInterval) -> URLRequest {
        var request = baseRequest(url: connection.origin.url(path: path), method: "POST")
        request.timeoutInterval = timeout
        request.setValue(connection.credential, forHTTPHeaderField: Self.credentialHeader)
        request.httpBody = body
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        return request
    }

    private static func checkStatus(_ status: Int, asking: Bool) throws {
        switch status {
        case 200: return
        case 401: throw KiokuError.revoked
        case 403: throw KiokuError.macOnly
        case 404: throw KiokuError.notFound
        case 409 where asking: throw KioClientError.privacyChanged
        case 413 where asking: throw KioClientError.messageTooLarge
        case 503 where asking: throw KioClientError.unavailable
        case 504: throw KioClientError.timedOut
        case 500...599: throw KiokuError.serverError
        default: throw KiokuError.badResponse
        }
    }
}
