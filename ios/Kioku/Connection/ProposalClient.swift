import Foundation

enum ProposalAction: String, Equatable, Sendable {
    case apply, reject

    var expectedStatus: String { self == .apply ? "applied" : "rejected" }
}

/// Por qué no se pudo aplicar o descartar una propuesta. El servidor decide: 404 si desapareció o es privada,
/// 400 «La propuesta ya está …» si ya estaba resuelta, y el resto se explica con su mensaje cuando lo da.
enum ProposalActionFailure: Error, Equatable, Sendable {
    case gone
    case rejected(String)
    case unavailable
    case unauthorized
}

extension KiokuClient {
    /// `POST /api/proposals/{id}/{apply|reject}`: sin reintentos ni cola. Solo sale con un id válido del contrato.
    func resolveProposal(id: String, action: ProposalAction, connection: StoredConnection, token: SessionToken? = nil) async throws -> Proposal {
        guard Proposal.isValidID(id) else { throw KiokuError.invalidRequest }
        let url = connection.origin.url(path: "/api/proposals/\(id)/\(action.rawValue)")
        var request = baseRequest(url: url, method: "POST")
        request.setValue(connection.credential, forHTTPHeaderField: Self.credentialHeader)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data("{}".utf8)

        let data: Data
        let response: HTTPURLResponse
        do {
            (data, response) = try await perform(request, token: token)
        } catch is SessionToken.Ended {
            throw CancellationError()
        } catch let error as KiokuError where error == .invalidRequest {
            throw error
        } catch {
            throw ProposalActionFailure.unavailable
        }
        guard response.statusCode != 200 else {
            guard data.count <= KiokuEndpoint.maxResponseBytes,
                  let proposal = try? JSONDecoder().decode(Proposal.self, from: data),
                  proposal.id == id else { throw ProposalActionFailure.unavailable }
            return proposal
        }
        switch response.statusCode {
        case 401:
            throw ProposalActionFailure.unauthorized
        case 404:
            throw ProposalActionFailure.gone
        case 400, 403, 409, 422:
            throw ProposalActionFailure.rejected(Self.serverMessage(in: data) ?? "El Mac no ha aceptado la acción.")
        case 500...599:
            throw ProposalActionFailure.unavailable
        default:
            throw ProposalActionFailure.rejected(Self.serverMessage(in: data) ?? "El Mac ha dado una respuesta que Kioku no entiende.")
        }
    }
}
