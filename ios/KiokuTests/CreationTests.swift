import XCTest
@testable import Kioku

final class CreationTests: XCTestCase {
    private let credential = String(repeating: "c0", count: 32)
    private var connection: StoredConnection {
        StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "device", deviceName: "iPhone", credential: credential)
    }

    override func setUp() { StubURLProtocol.reset() }
    override func tearDown() { StubURLProtocol.reset() }

    private func creator(onUnauthorized: @escaping @MainActor () -> Void = {}) -> CreationClient {
        CreationClient(client: KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self])),
                       connection: connection, token: SessionToken(), onUnauthorized: onUnauthorized)
    }

    func testCreateNoteUsesEndpointAndPayloadAndReturnsValidatedPath() async throws {
        StubURLProtocol.handler = { _ in
            .response(status: 200, headers: [:], body: Data(#"{"path":"Notas/Idea.md","title":"Idea"}"#.utf8))
        }
        let path = try await creator().createNote(title: " Idea ", body: "cuerpo")
        XCTAssertEqual(path, "Notas/Idea.md")
        let request = try XCTUnwrap(StubURLProtocol.requests.first)
        XCTAssertEqual(request.url?.path, "/api/note/create")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-kioku-key"), credential)
        XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: StubURLProtocol.bodies[0]) as? [String: String])
        XCTAssertEqual(body, ["title": "Idea", "type": "note", "body": "cuerpo"])
    }

    @MainActor
    func testUnauthorizedRevokesAndDoesNotRetry() async {
        var revoked = false
        StubURLProtocol.handler = { _ in .response(status: 401, headers: [:], body: Data(#"{"error":"sesión caducada"}"#.utf8)) }
        do {
            _ = try await creator { revoked = true }.createNote(title: "Nota", body: "")
            XCTFail("Debería rechazar el acceso")
        } catch { XCTAssertEqual(error as? CreationClient.Failure, .unauthorized) }
        XCTAssertTrue(revoked)
        XCTAssertEqual(StubURLProtocol.requests.count, 1)
    }

    func testInvalidReturnedPathIsNotAccepted() async {
        StubURLProtocol.handler = { _ in
            .response(status: 200, headers: [:], body: Data(#"{"path":"../privado.md"}"#.utf8))
        }
        do {
            _ = try await creator().createNote(title: "Nota", body: "")
            XCTFail("No debe aceptar rutas inválidas")
        } catch { XCTAssertEqual(error as? CreationClient.Failure, .outcomeUnknown) }
        XCTAssertEqual(StubURLProtocol.requests.count, 1)
    }

    func testValidationDoesNotSendRequest() async {
        do {
            _ = try await creator().createNote(title: " \n ", body: "")
            XCTFail("Debe validar el título")
        } catch { XCTAssertEqual(error as? CreationClient.Failure, .invalid) }
        XCTAssertTrue(StubURLProtocol.requests.isEmpty)
    }

    // MARK: captura natural

    private func ask(_ text: String = " Mueve la cita al viernes ") async throws -> KioReply {
        try await KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self]))
            .askCapture(message: text, conversation: "hilo", connection: connection, token: SessionToken())
    }

    func testCaptureSendsOneNaturalTurnAndKeepsTheThread() async throws {
        StubURLProtocol.handler = { _ in .response(status: 200, headers: [:], body: Data(#"{"answer":"¿Cuál de las dos?"}"#.utf8)) }
        let reply = try await ask()
        XCTAssertEqual(reply.answer, "¿Cuál de las dos?")
        XCTAssertEqual(StubURLProtocol.requests.map { $0.url?.path }, ["/api/assistant/ask"])
        XCTAssertEqual(try JSONSerialization.jsonObject(with: StubURLProtocol.bodies[0]) as? [String: String],
                       ["message": "Mueve la cita al viernes", "conversation": "hilo", "surface": "capture"])
    }

    func testCaptureOnlyFallsBackWhenKioNeverStarted() async {
        for (status, body, expected) in [
            (503, #"{"code":"capture_unavailable"}"#, CaptureAskFailure.captureUnavailable),
            (503, "{}", .unavailable), (502, #"{"error":"Se cortó"}"#, .uncertain), (200, "no es JSON", .uncertain),
        ] {
            StubURLProtocol.reset()
            StubURLProtocol.handler = { _ in .response(status: status, headers: [:], body: Data(body.utf8)) }
            do { _ = try await ask(); XCTFail("Debería fallar con \(status)") }
            catch { XCTAssertEqual(error as? CaptureAskFailure, expected) }
            XCTAssertEqual(StubURLProtocol.requests.count, 1)
        }
    }

    @MainActor
    func testCaptureQueuesLiteralTextOnlyWhenItIsSafe() async throws {
        let engine = try JSONDecoder().decode(KioEngine.self, from: Data(#"{"model":"local","local":true,"origin":null}"#.utf8))
        var queued: [String] = []
        func submit(_ failure: CaptureAskFailure) async -> CaptureModel.Outcome? {
            await CaptureModel(loadEngine: { engine }, ask: { _ in throw failure })
                .submit("Comprar leche", offline: false) { queued.append($0); return true }
        }
        let unavailable = await submit(.captureUnavailable)
        XCTAssertEqual(unavailable, .queued)
        let uncertain = await submit(.uncertain)
        XCTAssertNil(uncertain)
        XCTAssertEqual(queued, ["Comprar leche"])
    }
}

@MainActor
final class CaptureModelTests: XCTestCase {
    private let localEngine = try! JSONDecoder().decode(KioEngine.self, from: Data(#"{"model":"local","local":true,"origin":null}"#.utf8))
    private let externalEngine = try! JSONDecoder().decode(KioEngine.self, from: Data(#"{"model":"gpt","local":false,"origin":"https://api.externo.example"}"#.utf8))

    private func reply(_ text: String) throws -> KioReply {
        try JSONDecoder().decode(KioReply.self, from: Data("{\"answer\":\"\(text)\"}".utf8))
    }

    private func eventually(_ message: String = "", timeout: Double = 3, _ condition: () -> Bool) async {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition(), Date() < deadline { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(condition(), message)
    }

    // MARK: permiso con proveedor externo

    func testConsentOnceSendsWhenEngineMatchesAfterReasking() async throws {
        let answer = try reply("Hecho")
        var engineCalls = 0
        var asks: [String] = []
        let model = CaptureModel(
            loadEngine: { engineCalls += 1; return self.externalEngine },
            ask: { asks.append($0); return answer }
        )

        let first = await model.submit("crea tarea: externa limpia", offline: false, consent: nil) { _ in true }
        XCTAssertEqual(first, .needsConsent(externalEngine))
        XCTAssertEqual(model.pendingConsent, externalEngine)
        XCTAssertTrue(asks.isEmpty)
        XCTAssertEqual(engineCalls, 1)

        // El diálogo se cierra antes de ejecutar la acción: el motor mostrado sigue guardado.
        let second = await model.submit("crea tarea: externa limpia", offline: false, consent: .once) { _ in true }
        XCTAssertEqual(second, .kio("Hecho"))
        XCTAssertEqual(engineCalls, 2)
        XCTAssertEqual(asks, ["crea tarea: externa limpia"])
        XCTAssertNil(model.pendingConsent)
    }

    func testConsentSessionRemembersEngineAndOnceAsksAgain() async throws {
        let answer = try reply("Hecho")
        var asks: [String] = []
        let model = CaptureModel(
            loadEngine: { self.externalEngine },
            ask: { asks.append($0); return answer }
        )

        _ = await model.submit("uno", offline: false, consent: nil) { _ in true }
        let session = await model.submit("uno", offline: false, consent: .session) { _ in true }
        XCTAssertEqual(session, .kio("Hecho"))
        let next = await model.submit("dos", offline: false, consent: nil) { _ in true }
        XCTAssertEqual(next, .kio("Hecho"))
        XCTAssertEqual(asks, ["uno", "dos"])

        // «Solo esta vez» no autoriza la captura siguiente.
        let onceModel = CaptureModel(loadEngine: { self.externalEngine }, ask: { asks.append($0); return answer })
        _ = await onceModel.submit("tres", offline: false, consent: nil) { _ in true }
        _ = await onceModel.submit("tres", offline: false, consent: .once) { _ in true }
        let again = await onceModel.submit("cuatro", offline: false, consent: nil) { _ in true }
        XCTAssertEqual(again, .needsConsent(externalEngine))
        XCTAssertEqual(asks, ["uno", "dos", "tres"])
    }

    func testExplicitCancelForgetsPendingConsent() async throws {
        let answer = try reply("Hecho")
        var asks: [String] = []
        let model = CaptureModel(loadEngine: { self.externalEngine }, ask: { asks.append($0); return answer })
        _ = await model.submit("texto", offline: false, consent: nil) { _ in true }
        model.cancelConsent()
        XCTAssertNil(model.pendingConsent)
        let outcome = await model.submit("texto", offline: false, consent: .once) { _ in true }
        XCTAssertEqual(outcome, .needsConsent(externalEngine))
        XCTAssertTrue(asks.isEmpty)
    }

    // MARK: red colgada

    func testStalledEngineCheckCanBeSavedForLaterWithoutSending() async throws {
        var queued: [String] = []
        let store = DraftStore(files: nil)
        let model = CaptureModel(
            loadEngine: { try await Task.sleep(for: .seconds(10)); return self.localEngine },
            ask: { _ in throw CaptureAskFailure.uncertain },
            drafts: store,
            stallAfter: .milliseconds(40)
        )
        store.save("texto colgado", for: DraftStore.Key.capture)
        let run = Task { await model.submit("texto colgado", offline: false) { value in queued.append(value); return true } }

        await eventually("debía avisar de que el Mac no responde al comprobar el motor") { model.stall == .checkingEngine }
        model.resolveStall(.saveForLater)
        let outcome = await run.value

        XCTAssertEqual(outcome, .queued)
        XCTAssertEqual(queued, ["texto colgado"])
        XCTAssertNil(model.stall)
        XCTAssertFalse(model.busy)
        XCTAssertNil(store.draft(DraftStore.Key.capture), "al encolarla se limpia el borrador")
    }

    func testStalledSendNeverQueuesOrResendsAndKeepsTheText() async throws {
        var asks = 0
        var cancelled = false
        var queued: [String] = []
        let store = DraftStore(files: nil)
        let model = CaptureModel(
            loadEngine: { self.localEngine },
            ask: { _ in
                asks += 1
                do { try await Task.sleep(for: .seconds(10)) } catch { cancelled = true; throw error }
                return try self.reply("tarde")
            },
            drafts: store,
            stallAfter: .milliseconds(40)
        )
        store.save("pudo llegar", for: DraftStore.Key.capture)
        let run = Task { await model.submit("pudo llegar", offline: false) { value in queued.append(value); return true } }

        await eventually("debía avisar de que el Mac no responde al enviar") { model.stall == .sending }
        model.resolveStall(.stopWaiting)
        let outcome = await run.value

        XCTAssertNil(outcome)
        XCTAssertEqual(asks, 1)
        XCTAssertTrue(cancelled, "se cancela la petición de red en curso")
        XCTAssertTrue(queued.isEmpty, "si la petición ya salió no se encola como literal")
        XCTAssertEqual(store.text(DraftStore.Key.capture), "pudo llegar")
        XCTAssertEqual(store.draft(DraftStore.Key.capture)?.context, [:], "ya no está marcada como enviándose")
        XCTAssertNil(model.stall)
        XCTAssertFalse(model.busy)
        let error = try XCTUnwrap(model.error)
        XCTAssertTrue(error.contains("podría haber recibido"), error)
    }

    func testKeepWaitingLetsTheRequestFinishAndDeliversTheReply() async throws {
        var asks = 0
        var queued: [String] = []
        let store = DraftStore(files: nil)
        let model = CaptureModel(
            loadEngine: { self.localEngine },
            ask: { _ in
                asks += 1
                try await Task.sleep(for: .milliseconds(90))
                return try self.reply("Hecho")
            },
            drafts: store,
            stallAfter: .milliseconds(30)
        )
        let run = Task { await model.submit("sigue esperando", offline: false) { value in queued.append(value); return true } }

        await eventually("debía avisar de que el Mac no responde") { model.stall == .sending }
        model.resolveStall(.keepWaiting)
        let outcome = await run.value

        XCTAssertEqual(outcome, .kio("Hecho"))
        XCTAssertEqual(asks, 1)
        XCTAssertTrue(queued.isEmpty)
        XCTAssertNil(model.stall)
        XCTAssertNil(store.draft(DraftStore.Key.capture), "al enviarse con éxito se limpia el borrador")
    }

    func testCancelWhileSendingStopsTheRequestAndKeepsTheText() async throws {
        var cancelled = false
        var queued: [String] = []
        let store = DraftStore(files: nil)
        let model = CaptureModel(
            loadEngine: { self.localEngine },
            ask: { _ in
                do { try await Task.sleep(for: .seconds(10)) } catch { cancelled = true; throw error }
                return try self.reply("nunca")
            },
            drafts: store,
            stallAfter: .seconds(30)
        )
        let run = Task { await model.submit("cancelar envío", offline: false) { value in queued.append(value); return true } }

        await eventually("debía estar enviando") { model.busy && store.draft(DraftStore.Key.capture)?.context == CaptureModel.sendingContext }
        model.cancelSending()
        let outcome = await run.value

        XCTAssertEqual(outcome, .cancelled)
        XCTAssertTrue(cancelled)
        XCTAssertTrue(queued.isEmpty)
        XCTAssertEqual(store.text(DraftStore.Key.capture), "cancelar envío")
        XCTAssertEqual(store.draft(DraftStore.Key.capture)?.context, [:])
        XCTAssertTrue(model.error?.contains("podría haber recibido") == true)
    }

    func testCancelWhileCheckingEngineQueuesLiteralSafely() async throws {
        var queued: [String] = []
        let store = DraftStore(files: nil)
        let model = CaptureModel(
            loadEngine: { try await Task.sleep(for: .seconds(10)); return self.localEngine },
            ask: { _ in throw CaptureAskFailure.uncertain },
            drafts: store,
            stallAfter: .seconds(30)
        )
        let run = Task { await model.submit("antes de salir", offline: false) { value in queued.append(value); return true } }
        await eventually("debía estar comprobando el motor") { model.busy }
        try await Task.sleep(for: .milliseconds(30))
        model.cancelSending()
        let outcome = await run.value

        XCTAssertEqual(outcome, .queued)
        XCTAssertEqual(queued, ["antes de salir"])
        XCTAssertNil(store.draft(DraftStore.Key.capture))
    }

    // MARK: borrador

    func testDraftIsSavedWhileTypingRestoredClearedOnQueueAndDiscard() async throws {
        let store = DraftStore(files: nil)
        let model = CaptureModel(loadEngine: { self.localEngine }, ask: { _ in throw CaptureAskFailure.uncertain }, drafts: store)
        model.draftChanged("borrador a medias")
        XCTAssertEqual(store.text(DraftStore.Key.capture), "borrador a medias")
        XCTAssertEqual(store.draft(DraftStore.Key.capture)?.context, [:])

        let reopened = CaptureModel(loadEngine: { self.localEngine }, ask: { _ in throw CaptureAskFailure.uncertain }, drafts: store)
        let snapshot = reopened.restoreDraft()
        XCTAssertEqual(snapshot.text, "borrador a medias")
        XCTAssertFalse(snapshot.uncertain)
        XCTAssertNil(reopened.draftWarning)

        let queued = await reopened.submit("borrador a medias", offline: true) { _ in true }
        XCTAssertEqual(queued, .queued)
        XCTAssertNil(store.draft(DraftStore.Key.capture))

        reopened.draftChanged("otro borrador")
        reopened.discardDraft()
        XCTAssertNil(store.draft(DraftStore.Key.capture))
    }

    func testSendMarksDraftAsSendingAndReopeningWarnsWithoutAutoSending() async throws {
        let store = DraftStore(files: nil)
        var asks = 0
        let model = CaptureModel(
            loadEngine: { self.localEngine },
            ask: { _ in
                asks += 1
                try await Task.sleep(for: .seconds(10))
                return try self.reply("nunca")
            },
            drafts: store,
            stallAfter: .seconds(30)
        )
        model.draftChanged("texto en vuelo")
        let run = Task { await model.submit("texto en vuelo", offline: false) { _ in true } }

        await eventually("debía marcar el borrador como enviándose") {
            asks == 1 && store.draft(DraftStore.Key.capture)?.context == CaptureModel.sendingContext
        }
        XCTAssertEqual(store.text(DraftStore.Key.capture), "texto en vuelo")

        // La app se reabre mientras el intento anterior sigue en disco (marca sin limpiar).
        let reopened = CaptureModel(
            loadEngine: { self.localEngine },
            ask: { _ in asks += 1; return try self.reply("no") },
            drafts: store
        )
        let restored = reopened.restoreDraft()
        XCTAssertEqual(restored.text, "texto en vuelo")
        XCTAssertTrue(restored.uncertain)
        XCTAssertEqual(reopened.draftWarning, CaptureModel.uncertainDraftMessage)
        XCTAssertEqual(store.text(DraftStore.Key.capture), "texto en vuelo", "deja el texto")
        XCTAssertEqual(store.draft(DraftStore.Key.capture)?.context, CaptureModel.sendingContext)
        XCTAssertEqual(asks, 1, "no se reenvía solo")
        model.cancelSending()
        _ = await run.value
    }

    func testFailedSendKeepsDraftButRemovesSendingMark() async throws {
        let store = DraftStore(files: nil)
        let model = CaptureModel(
            loadEngine: { self.localEngine },
            ask: { _ in throw CaptureAskFailure.uncertain },
            drafts: store
        )
        model.draftChanged("no se pierde")
        let outcome = await model.submit("no se pierde", offline: false) { _ in true }
        XCTAssertNil(outcome)
        XCTAssertEqual(store.text(DraftStore.Key.capture), "no se pierde")
        XCTAssertEqual(store.draft(DraftStore.Key.capture)?.context, [:])
    }
}
