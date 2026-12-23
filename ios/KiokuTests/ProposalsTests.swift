import XCTest
@testable import Kioku

final class ProposalsTests: XCTestCase {
    private let credential = String(repeating: "c0", count: 32)
    private var origin: ServerOrigin { ServerOrigin(host: "mac.tail1234.ts.net")! }
    private var connection: StoredConnection {
        StoredConnection(origin: origin, deviceID: "0123456789abcdef0123456789abcdef", deviceName: "Mi iPhone", credential: credential)
    }
    private let proposalID = "01J" + String(repeating: "0", count: 23)

    override func setUp() { StubURLProtocol.reset() }
    override func tearDown() { StubURLProtocol.reset() }

    private func makeClient() -> KiokuClient {
        KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self]))
    }

    @MainActor
    private func connectedModel() -> ConnectionModel {
        let model = ConnectionModel(store: InMemoryCredentialStore(connection), client: makeClient())
        model.start()
        return model
    }

    private func reply(_ status: Int, _ body: String = "{}") {
        StubURLProtocol.handler = { _ in .response(status: status, headers: [:], body: Data(body.utf8)) }
    }

    private func proposalJSON(id: String = "01J00000000000000000000000", status: String = "pending", title: String = "Borrar nota") -> String {
        let failure = status == "failed" ? #","error":"No se pudo aplicar""# : ""
        return #"{"id":"\#(id)","createdAt":"2026-12-22T10:00:00.000Z","source":"llm:modelo","status":"\#(status)","title":"\#(title)","rationale":"Ya no hace falta","ops":[{"op":"trash","path":"Notas/Publica.md","before":"a"}]\#(failure)}"#
    }

    // MARK: lectura y modelo

    func testProposalEndpointUsesPendingAndRejectsUnknownStatus() throws {
        XCTAssertEqual(try KiokuEndpoint.proposals(status: "pending").url(origin: origin).absoluteString,
                       "https://mac.tail1234.ts.net/api/proposals?status=pending")
        XCTAssertNil(KiokuEndpoint.proposals(status: "pending").replicaKey)
        XCTAssertThrowsError(try KiokuEndpoint.proposals(status: "otra").url(origin: origin)) {
            XCTAssertEqual($0 as? KiokuError, .invalidRequest)
        }
    }

    func testProposalDecodesOpsAndSummarisesRoutesAndPropertyChanges() throws {
        let json = #"""
        [{"id":"01J00000000000000000000000","createdAt":"2026-12-22T10:00:00.000Z","source":"llm:modelo","status":"pending",
          "title":"Limpiar","rationale":"Sobra","ops":[
            {"op":"trash","path":"Notas/Vieja.md","before":"a"},
            {"op":"move","from":"Bandeja/A.md","to":"Notas/A.md","before":"b"},
            {"op":"setProp","path":"Notas/B.md","before":"c","props":{"status":"done"},"current":{"status":"todo"}},
            {"op":"create","path":"Notas/Nueva.md","text":"Hola"}
          ]}]
        """#
        let list = try JSONDecoder().decode(LossyList<Proposal>.self, from: Data(json.utf8)).items
        let proposal = try XCTUnwrap(list.first)
        XCTAssertEqual(proposal.title, "Limpiar")
        XCTAssertEqual(proposal.ops.count, 4)
        XCTAssertEqual(proposal.ops[0].actionLabel, "Mover a la papelera")
        XCTAssertEqual(proposal.ops[0].routeSummary, "Notas/Vieja.md")
        XCTAssertEqual(proposal.ops[1].actionLabel, "Mover")
        XCTAssertEqual(proposal.ops[1].routeSummary, "Bandeja/A.md → Notas/A.md")
        XCTAssertEqual(proposal.ops[2].actionLabel, "Cambiar propiedades de")
        XCTAssertEqual(proposal.ops[2].routeSummary, "Notas/B.md")
        XCTAssertEqual(proposal.ops[2].propertyChanges.map { "\($0.name):\($0.before) → \($0.after)" }, ["status:todo → done"])
        XCTAssertEqual(proposal.ops[3].actionLabel, "Crear")
        XCTAssertEqual(proposal.ops[3].routeSummary, "Notas/Nueva.md")
    }

    @MainActor
    func testModelLoadsVisiblePendingProposalsAndSurfacesLoadFailure() async {
        reply(200, "[\(proposalJSON())]")
        let model = ProposalsModel(connection: connectedModel())
        await model.load()
        XCTAssertEqual(model.proposals.map(\.id), [proposalID])
        XCTAssertNil(model.error)
        XCTAssertTrue(model.proposals.allSatisfy { Proposal.isValidID($0.id) })

        reply(404, #"{"error":"No existe"}"#)
        await model.load()
        XCTAssertEqual(model.error, .notFound)
        XCTAssertTrue(model.proposals.isEmpty, "lo que ya no está disponible no se sigue enseñando")
    }

    // MARK: acciones con contrato del servidor

    func testResolveProposalSendsValidatedPostWithCredentialOnlyInHeaders() async throws {
        reply(200, proposalJSON(status: "applied"))
        let response = try await makeClient().resolveProposal(id: proposalID, action: .apply, connection: connection, token: SessionToken())
        XCTAssertEqual(response.id, proposalID)
        XCTAssertEqual(response.status, "applied")

        let request = try XCTUnwrap(StubURLProtocol.requests.first)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.absoluteString, "https://mac.tail1234.ts.net/api/proposals/\(proposalID)/apply")
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-kioku-key"), credential)
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
        XCTAssertEqual(try JSONSerialization.jsonObject(with: StubURLProtocol.bodies[0]) as? [String: String], [:])
    }

    func testResolveProposalRejectsInvalidIDWithoutSending() async {
        for id in ["", "corta", "../../privado", String(repeating: "a", count: 26), String(repeating: "0", count: 27)] {
            do {
                _ = try await makeClient().resolveProposal(id: id, action: .apply, connection: connection, token: SessionToken())
                XCTFail("Debe rechazar \(id)")
            } catch { XCTAssertEqual(error as? KiokuError, .invalidRequest) }
        }
        XCTAssertTrue(StubURLProtocol.requests.isEmpty)
    }

    func testResolveProposalMapsContractErrors() async {
        let cases: [(Int, String, ProposalActionFailure)] = [
            (404, #"{"error":"No existe"}"#, .gone),
            (400, #"{"error":"La propuesta ya está rejected"}"#, .rejected("La propuesta ya está rejected")),
            (409, #"{"error":"«Notas/Publica.md» cambió desde que se hizo la propuesta; no se aplica nada"}"#,
             .rejected("«Notas/Publica.md» cambió desde que se hizo la propuesta; no se aplica nada")),
            (403, #"{"error":"Eso se hace desde el Mac."}"#, .rejected("Eso se hace desde el Mac.")),
            (401, #"{"error":"No existe"}"#, .unauthorized),
            (500, #"{"error":"fallo"}"#, .unavailable),
        ]
        for (status, body, expected) in cases {
            reply(status, body)
            do {
                _ = try await makeClient().resolveProposal(id: proposalID, action: .reject, connection: connection, token: SessionToken())
                XCTFail("Debe fallar con \(status)")
            } catch {
                XCTAssertEqual(error as? ProposalActionFailure, expected, "estado \(status)")
            }
        }
        StubURLProtocol.handler = { _ in .failure(URLError(.cannotConnectToHost)) }
        do {
            _ = try await makeClient().resolveProposal(id: proposalID, action: .apply, connection: connection, token: SessionToken())
            XCTFail("Debe fallar sin red")
        } catch { XCTAssertEqual(error as? ProposalActionFailure, .unavailable) }
    }

    // MARK: modelo y experiencia

    @MainActor
    func testApplyingRemovesTheProposalAndRefreshesTheList() async {
        nonisolated(unsafe) var resolved = false
        StubURLProtocol.handler = { [self] request in
            switch (request.httpMethod, request.url?.path) {
            case ("GET", "/api/proposals"):
                let body = resolved ? "[]" : "[\(proposalJSON())]"
                return .response(status: 200, headers: [:], body: Data(body.utf8))
            case ("POST", "/api/proposals/\(proposalID)/apply"):
                resolved = true
                return .response(status: 200, headers: [:], body: Data(proposalJSON(status: "applied").utf8))
            default:
                return .failure(URLError(.unsupportedURL))
            }
        }
        let model = ProposalsModel(connection: connectedModel())
        await model.load()
        XCTAssertEqual(model.proposals.count, 1)
        let proposal = try! XCTUnwrap(model.proposals.first)
        await model.resolve(proposal, action: .apply)
        XCTAssertEqual(model.proposals, [])
        XCTAssertEqual(model.notice?.title, "Propuesta aplicada")
        XCTAssertEqual(model.notice?.isError, false)
        XCTAssertEqual(model.revision, 1)
        XCTAssertNil(model.busyID)
        let requests = StubURLProtocol.requests
        XCTAssertEqual(requests.map(\.httpMethod), ["GET", "POST", "GET"])
        XCTAssertEqual(requests.last?.url?.path, "/api/proposals")
    }

    @MainActor
    func testGone404IsExplainedAndRefreshesTheList() async {
        nonisolated(unsafe) var gone = false
        StubURLProtocol.handler = { [self] request in
            switch (request.httpMethod, request.url?.path) {
            case ("GET", "/api/proposals"):
                let body = gone ? "[]" : "[\(proposalJSON())]"
                return .response(status: 200, headers: [:], body: Data(body.utf8))
            case ("POST", "/api/proposals/\(proposalID)/reject"):
                gone = true
                return .response(status: 404, headers: [:], body: Data(#"{"error":"No existe"}"#.utf8))
            default:
                return .failure(URLError(.unsupportedURL))
            }
        }
        let model = ProposalsModel(connection: connectedModel())
        await model.load()
        await model.resolve(try! XCTUnwrap(model.proposals.first), action: .reject)
        XCTAssertEqual(model.proposals, [])
        XCTAssertEqual(model.notice?.title, "La propuesta ya no está disponible")
        XCTAssertEqual(model.notice?.isError, true)
        XCTAssertTrue(model.notice?.message.contains("carpeta privada") == true)
        XCTAssertTrue(model.notice?.message.contains("lista se ha actualizado") == true)
        XCTAssertEqual(model.revision, 1)
        XCTAssertEqual(StubURLProtocol.requests.map(\.httpMethod), ["GET", "POST", "GET"])
    }

    @MainActor
    func testAlreadyResolved400IsExplainedForEachStateAndRefreshes() async {
        let cases: [(String, String)] = [
            ("applied", "ya se aplicó"),
            ("rejected", "ya se descartó"),
            ("failed", "falló"),
        ]
        for (state, expected) in cases {
            StubURLProtocol.reset()
            nonisolated(unsafe) var resolved = false
            StubURLProtocol.handler = { [self] request in
                switch (request.httpMethod, request.url?.path) {
                case ("GET", "/api/proposals"):
                    let body = resolved ? "[]" : "[\(proposalJSON())]"
                    return .response(status: 200, headers: [:], body: Data(body.utf8))
                case ("POST", "/api/proposals/\(proposalID)/apply"):
                    resolved = true
                    return .response(status: 400, headers: [:], body: Data(#"{"error":"La propuesta ya está \#(state)"}"#.utf8))
                default:
                    return .failure(URLError(.unsupportedURL))
                }
            }
            let model = ProposalsModel(connection: connectedModel())
            await model.load()
            await model.resolve(try! XCTUnwrap(model.proposals.first), action: .apply)
            XCTAssertEqual(model.proposals, [], state)
            XCTAssertEqual(model.notice?.title, "La propuesta ya se resolvió", state)
            XCTAssertTrue(model.notice?.message.contains(expected) == true, "\(state): \(model.notice?.message ?? "")")
            XCTAssertTrue(model.notice?.message.contains("lista se ha actualizado") == true, state)
            XCTAssertEqual(StubURLProtocol.requests.map(\.httpMethod), ["GET", "POST", "GET"], state)
        }
    }

    @MainActor
    func testConflictMessageFromMacIsShownAndRefreshes() async {
        nonisolated(unsafe) var refreshed = false
        StubURLProtocol.handler = { [self] request in
            switch (request.httpMethod, request.url?.path) {
            case ("GET", "/api/proposals"):
                if refreshed { return .response(status: 200, headers: [:], body: Data("[]".utf8)) }
                return .response(status: 200, headers: [:], body: Data("[\(proposalJSON())]".utf8))
            case ("POST", "/api/proposals/\(proposalID)/apply"):
                refreshed = true
                return .response(status: 409, headers: [:],
                                 body: Data(#"{"error":"«Notas/Publica.md» cambió desde que se hizo la propuesta; no se aplica nada","code":"conflict"}"#.utf8))
            default:
                return .failure(URLError(.unsupportedURL))
            }
        }
        let model = ProposalsModel(connection: connectedModel())
        await model.load()
        await model.resolve(try! XCTUnwrap(model.proposals.first), action: .apply)
        XCTAssertEqual(model.notice?.title, "No se pudo resolver la propuesta")
        XCTAssertTrue(model.notice?.message.contains("cambió desde que se hizo la propuesta") == true)
        XCTAssertEqual(StubURLProtocol.requests.map(\.httpMethod), ["GET", "POST", "GET"])
    }

    @MainActor
    func testUnauthorizedActionRevokesTheSession() async {
        reply(401, #"{"error":"No existe"}"#)
        let session = connectedModel()
        do {
            _ = try await session.resolveProposal(proposalID, action: .apply)
            XCTFail("Debe retirar el acceso")
        } catch { XCTAssertEqual(error as? KiokuError, .revoked) }
        XCTAssertEqual(session.phase, .welcome)
        XCTAssertEqual(session.notice, .accessRevoked)
    }
}
