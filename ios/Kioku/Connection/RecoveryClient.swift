import Foundation

/// Una copia de la papelera que este dispositivo puede ver. El Mac decide cuáles: aquí no se filtra nada.
struct TrashItem: Decodable, Identifiable, Equatable, Sendable {
    let id: String
    let path: String
    let title: String
    let type: String
    let trashedAt: String
    /// Huella del contenido: con ella el Mac reconoce un reintento de una restauración que ya hizo.
    let hash: String
}

struct TrashList: Decodable {
    let items: [TrashItem]
}

/// Por qué no se pudo restaurar o deshacer un turno. El texto ya está pensado para enseñarlo.
enum RecoveryFailure: Error, Equatable {
    case refused(String)
    /// No se sabe si el Mac lo hizo: repetirlo es seguro.
    case unconfirmed

    var message: String {
        switch self {
        case .refused(let message): return message
        case .unconfirmed: return "No se pudo confirmar con el Mac. Puedes volver a intentarlo: repetirlo no duplica nada."
        }
    }
}

extension KiokuClient {
    private struct RestoreBody: Encodable { let path: String; let id: String; let hash: String }
    private struct UndoJobBody: Encodable { let sessionId: String }
    private struct UndoneJob: Decodable { let undone: [KioAction] }

    func restoreNote(_ item: TrashItem, connection: StoredConnection, token: SessionToken) async throws {
        guard KiokuEndpoint.isValidNotePath(item.path) else { throw KiokuError.invalidRequest }
        _ = try await recoveryPost("/api/note/restore", body: RestoreBody(path: item.path, id: item.id, hash: item.hash),
                                   unavailable: "Esa copia ya no está disponible en este dispositivo.",
                                   connection: connection, token: token)
    }

    /// Deshace de una vez lo que Kio hizo en un turno de este dispositivo. Devuelve sus acciones, ya deshechas.
    func undoJob(_ sessionId: String, connection: StoredConnection, token: SessionToken) async throws -> [KioAction] {
        // Un Mac anterior responde 403; uno actual, 404 si el turno ya no se puede deshacer entero desde aquí.
        let data = try await recoveryPost("/api/assistant/undo-job", body: UndoJobBody(sessionId: sessionId),
                                          unavailable: "Este turno no se puede deshacer entero desde este dispositivo. Actualiza Kioku en el Mac o revísalo allí.",
                                          connection: connection, token: token)
        guard let job = try? JSONDecoder().decode(UndoneJob.self, from: data), !job.undone.isEmpty,
              job.undone.allSatisfy({ $0.undone != nil }) else { throw RecoveryFailure.unconfirmed }
        return job.undone
    }

    /// Un POST sin reintentos ni cola: estas acciones solo se hacen con el Mac delante.
    private func recoveryPost(_ path: String, body: some Encodable, unavailable: String,
                              connection: StoredConnection, token: SessionToken) async throws -> Data {
        var request = baseRequest(url: connection.origin.url(path: path), method: "POST")
        request.setValue(connection.credential, forHTTPHeaderField: Self.credentialHeader)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)

        let data: Data
        let response: HTTPURLResponse
        do {
            (data, response) = try await perform(request, token: token)
        } catch is SessionToken.Ended {
            throw CancellationError()
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw RecoveryFailure.unconfirmed
        }
        switch response.statusCode {
        case 200 where data.count <= KiokuEndpoint.maxResponseBytes: return data
        case 401: throw KiokuError.revoked
        case 403, 404: throw RecoveryFailure.refused(unavailable)
        case 400, 409: throw RecoveryFailure.refused(Self.serverMessage(in: data) ?? "El Mac no ha aceptado la acción.")
        default: throw RecoveryFailure.unconfirmed
        }
    }
}
