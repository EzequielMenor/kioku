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

    func testInvalidReturnedPathIsNotAccepted() async throws {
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

    func testQuickCaptureSendsLiteralTextWithOperationID() async throws {
        StubURLProtocol.handler = { _ in .response(status: 200, headers: [:], body: Data(#"{"ok":true}"#.utf8)) }
        let client = KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self]))
        let id = UUID().uuidString.lowercased()
        try await client.postQuickCapture(text: "t Llamar a Marta", opId: id, connection: connection, token: SessionToken())
        let request = try XCTUnwrap(StubURLProtocol.requests.first)
        XCTAssertEqual(request.url?.path, "/api/mobile/quick-capture")
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-kioku-op"), id)
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-kioku-key"), credential)
        XCTAssertEqual(try JSONSerialization.jsonObject(with: StubURLProtocol.bodies[0]) as? [String: String],
                       ["text": "t Llamar a Marta"])
    }

    func testOlderMacDoesNotReceiveCaptureOnAnotherEndpoint() async {
        StubURLProtocol.handler = { _ in .response(status: 404, headers: [:], body: Data()) }
        let client = KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self]))
        do {
            try await client.postQuickCapture(text: "Idea", opId: UUID().uuidString, connection: connection, token: SessionToken())
            XCTFail("El Mac anterior no confirmó la captura")
        } catch ChangeFailure.rejected(let message) {
            XCTAssertTrue(message.contains("Actualiza Kioku en el Mac"))
        } catch { XCTFail("Error inesperado: \(error)") }
        XCTAssertEqual(StubURLProtocol.requests.map { $0.url?.path }, ["/api/mobile/quick-capture"])
    }
}

@MainActor
final class TaskEditingTests: XCTestCase {
    private let credential = String(repeating: "c0", count: 32)
    private let hashA = String(repeating: "a", count: 40)
    private let hashB = String(repeating: "b", count: 40)
    private var connection: StoredConnection {
        StoredConnection(origin: ServerOrigin(host: "mac.tail1234.ts.net")!, deviceID: "device", deviceName: "iPhone", credential: credential)
    }

    override func setUp() { StubURLProtocol.reset() }
    override func tearDown() { StubURLProtocol.reset() }

    private func client(onUnauthorized: @escaping @MainActor () -> Void = {}) -> CreationClient {
        CreationClient(client: KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self])),
                       connection: connection, token: SessionToken(), onUnauthorized: onUnauthorized)
    }

    private func reply(_ status: Int, _ body: String) {
        StubURLProtocol.handler = { _ in .response(status: status, headers: [:], body: Data(body.utf8)) }
    }

    private func bodyJSON(_ index: Int = 0) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: StubURLProtocol.bodies[index]) as? [String: Any])
    }

    // MARK: crear

    func testCreateTaskSendsFieldsAndReturnsSavedTask() async throws {
        reply(200, #"{"path":"Tareas/Pintar.md","title":"Pintar","hash":"\#(hashB)"}"#)
        let saved = try await client().createTask(TaskCreateFields(title: " Pintar ", due: "2026-11-05", priority: 2, projectPath: "Proyectos/Casa.md"))
        XCTAssertEqual(saved, TaskSaved(path: "Tareas/Pintar.md", title: "Pintar", hash: hashB))
        let request = try XCTUnwrap(StubURLProtocol.requests.first)
        XCTAssertEqual(request.url?.path, "/api/task/create")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-kioku-key"), credential)
        XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
        let json = try bodyJSON()
        XCTAssertEqual(Set(json.keys), ["title", "due", "priority", "projectPath"])
        XCTAssertEqual(json["title"] as? String, "Pintar")
        XCTAssertEqual(json["due"] as? String, "2026-11-05")
        XCTAssertEqual(json["priority"] as? Int, 2)
        XCTAssertEqual(json["projectPath"] as? String, "Proyectos/Casa.md")
    }

    func testCreateTaskOmitsUnsetOptionalFields() async throws {
        reply(200, #"{"path":"Tareas/Pintar.md","title":"Pintar"}"#)
        _ = try await client().createTask(TaskCreateFields(title: "Pintar", due: nil, priority: nil, projectPath: nil))
        XCTAssertEqual(Set(try bodyJSON().keys), ["title"])
    }

    func testCreateTaskValidatesBeforeSending() async {
        let bad = [
            TaskCreateFields(title: "   ", due: nil, priority: nil, projectPath: nil),
            TaskCreateFields(title: "Dos\nlíneas", due: nil, priority: nil, projectPath: nil),
            TaskCreateFields(title: String(repeating: "a", count: 201), due: nil, priority: nil, projectPath: nil),
            TaskCreateFields(title: "Pintar", due: "2026-02-30", priority: nil, projectPath: nil),
            TaskCreateFields(title: "Pintar", due: nil, priority: 4, projectPath: nil),
            TaskCreateFields(title: "Pintar", due: nil, priority: nil, projectPath: "../Privado.md"),
        ]
        for fields in bad {
            do { _ = try await client().createTask(fields); XCTFail("debía rechazar \(fields)") } catch {
                XCTAssertEqual(error as? TaskEditFailure, .invalid)
            }
        }
        XCTAssertTrue(StubURLProtocol.requests.isEmpty)
    }

    func testCreateTaskMapsUnauthorizedAndAmbiguousOutcome() async {
        var revoked = false
        reply(401, #"{"error":"sesión caducada"}"#)
        do { _ = try await client { revoked = true }.createTask(TaskCreateFields(title: "Pintar", due: nil, priority: nil, projectPath: nil)); XCTFail() }
        catch { XCTAssertEqual(error as? TaskEditFailure, .unauthorized) }
        XCTAssertTrue(revoked)

        reply(400, #"{"error":"Escribí un título"}"#)
        do { _ = try await client().createTask(TaskCreateFields(title: "Pintar", due: nil, priority: nil, projectPath: nil)); XCTFail() }
        catch { XCTAssertEqual(error as? TaskEditFailure, .rejected("Escribí un título")) }

        StubURLProtocol.handler = { _ in .failure(URLError(.timedOut)) }
        do { _ = try await client().createTask(TaskCreateFields(title: "Pintar", due: nil, priority: nil, projectPath: nil)); XCTFail() }
        catch { XCTAssertEqual(error as? TaskEditFailure, .outcomeUnknown) }
    }

    // MARK: editar

    func testUpdateTaskSendsPatchWithExplicitNullsToClearFields() async throws {
        reply(200, #"{"path":"Tareas/Pintar.md","title":"Pintar","hash":"\#(hashB)"}"#)
        let fields = TaskUpdateFields(title: "Pintar", due: .set(nil), priority: .set(2), projectPath: .set(nil))
        let saved = try await client().updateTask(path: "Tareas/Pintar.md", hash: hashA, fields: fields)
        XCTAssertEqual(saved.hash, hashB)
        let request = try XCTUnwrap(StubURLProtocol.requests.first)
        XCTAssertEqual(request.url?.path, "/api/task/update")
        let json = try bodyJSON()
        XCTAssertEqual(json["path"] as? String, "Tareas/Pintar.md")
        XCTAssertEqual(json["hash"] as? String, hashA)
        XCTAssertEqual(json["title"] as? String, "Pintar")
        XCTAssertTrue(json["due"] is NSNull)
        XCTAssertEqual(json["priority"] as? Int, 2)
        XCTAssertTrue(json["projectPath"] is NSNull)
    }

    func testUpdateTaskOmitsUnchangedFields() async throws {
        reply(200, #"{"path":"Tareas/Pintar.md","title":"Pintar","hash":"\#(hashB)"}"#)
        _ = try await client().updateTask(path: "Tareas/Pintar.md", hash: hashA, fields: TaskUpdateFields(title: "Pintar"))
        XCTAssertEqual(Set(try bodyJSON().keys), ["path", "hash", "title"])
    }

    func testUpdateTaskConflictIsExplainedWithoutRetryingOrOverwriting() async {
        reply(409, #"{"error":"La tarea cambió: recargá antes de modificarla","code":"conflict"}"#)
        do {
            _ = try await client().updateTask(path: "Tareas/Pintar.md", hash: hashA, fields: TaskUpdateFields(title: "Otra"))
            XCTFail("un hash viejo no se aplica")
        } catch { XCTAssertEqual(error as? TaskEditFailure, .conflict) }
        XCTAssertEqual(StubURLProtocol.requests.count, 1)
    }

    func testUpdateTaskValidatesPathHashAndFieldsBeforeSending() async {
        let cases: [(String, String, TaskUpdateFields)] = [
            ("../Privado.md", hashA, TaskUpdateFields(title: "x")),
            ("Tareas/Pintar.md", "corta", TaskUpdateFields(title: "x")),
            ("Tareas/Pintar.md", hashA, TaskUpdateFields(title: " ")),
            ("Tareas/Pintar.md", hashA, TaskUpdateFields(title: "x", due: .set("mañana"))),
        ]
        for (path, hash, fields) in cases {
            do { _ = try await client().updateTask(path: path, hash: hash, fields: fields); XCTFail("debía rechazar \(path)") } catch {
                XCTAssertEqual(error as? TaskEditFailure, .invalid)
            }
        }
        XCTAssertTrue(StubURLProtocol.requests.isEmpty)
    }

    // MARK: leer tarea y proyectos

    func testLoadTaskReadsSnapshotFromNoteWithoutCookies() async throws {
        reply(200, #"{"path":"Tareas/Pintar.md","text":"---\ntype: task\nstatus: todo\ntitle: Pintar\ndue: 2026-11-05\npriority: 2\nproject: \"[[Proyectos/Casa]]\"\n---\n","hash":"\#(hashA)","note":{"title":"Pintar","type":"task","tags":[],"fm":{"title":"Pintar","status":"todo","due":"2026-11-05","priority":2,"project":"[[Proyectos/Casa]]"}}}"#)
        let snapshot = try await client().loadTask(path: "Tareas/Pintar.md")
        XCTAssertEqual(snapshot, TaskNoteSnapshot(path: "Tareas/Pintar.md", title: "Pintar", due: "2026-11-05", priority: 2,
                                                  projectRef: "[[Proyectos/Casa]]", hash: hashA))
        let request = try XCTUnwrap(StubURLProtocol.requests.first)
        XCTAssertEqual(request.url?.path, "/api/note")
        XCTAssertEqual(request.url?.query, "path=Tareas%2FPintar.md")
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-kioku-key"), credential)
        XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
    }

    func testLoadTaskRejectsNotesThatAreNotTasks() async {
        reply(200, #"{"path":"Notas/X.md","text":"---\ntype: note\n---\n","hash":"\#(hashA)","note":{"title":"X","type":"note","tags":[],"fm":{"type":"note"}}}"#)
        do { _ = try await client().loadTask(path: "Notas/X.md"); XCTFail() } catch {
            XCTAssertEqual(error as? TaskEditFailure, .rejected("Esa nota no es una tarea válida."))
        }
    }

    func testLoadTaskRevokesAccessOn401() async {
        var revoked = false
        reply(401, #"{"error":"sesión caducada"}"#)
        do { _ = try await client { revoked = true }.loadTask(path: "Tareas/Pintar.md"); XCTFail() } catch {
            XCTAssertEqual(error as? TaskEditFailure, .unauthorized)
        }
        XCTAssertTrue(revoked)
    }

    func testLoadProjectsReadsVisibleProjects() async throws {
        reply(200, #"[{"path":"Proyectos/Casa.md","title":"Casa","type":"project"},{"path":"Proyectos/Viaje.md","title":"Viaje"}]"#)
        let projects = try await client().loadTaskProjects()
        XCTAssertEqual(projects.map(\.path), ["Proyectos/Casa.md", "Proyectos/Viaje.md"])
        XCTAssertEqual(projects.map(\.title), ["Casa", "Viaje"])
        let request = try XCTUnwrap(StubURLProtocol.requests.first)
        XCTAssertEqual(request.url?.path, "/api/notes")
        XCTAssertEqual(request.url?.query, "type=project")
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-kioku-key"), credential)
    }

    // MARK: modelo del formulario

    private final class FakeTaskActions: @unchecked Sendable {
        var projects: Result<[LibraryNote], Error> = .success([])
        var loaded: Result<TaskNoteSnapshot, Error> = .failure(TaskEditFailure.unavailable)
        var createResult: Result<TaskSaved, Error> = .success(TaskSaved(path: "Tareas/Nueva.md", title: "Nueva", hash: String(repeating: "b", count: 40)))
        var updateResult: Result<TaskSaved, Error> = .success(TaskSaved(path: "Tareas/Pintar.md", title: "Pintar", hash: String(repeating: "b", count: 40)))
        var creates: [TaskCreateFields] = []
        var updates: [(path: String, hash: String, fields: TaskUpdateFields)] = []

        func actions() -> TaskFormModel.Actions {
            TaskFormModel.Actions(
                loadProjects: { try self.projects.get() },
                loadTask: { _ in try self.loaded.get() },
                create: { fields in self.creates.append(fields); return try self.createResult.get() },
                update: { path, hash, fields in self.updates.append((path, hash, fields)); return try self.updateResult.get() }
            )
        }
    }

    private let project = LibraryNote(path: "Proyectos/Casa.md", title: "Casa", type: "project")

    func testCreateFormWaitsForProjectsAndSendsTrimmedFields() async {
        let fake = FakeTaskActions()
        fake.projects = .success([project])
        let model = TaskFormModel(mode: .create, actions: fake.actions())
        model.title = "  Pintar  "
        model.due = "2026-11-05"
        model.priority = 2
        model.projectPath = "Proyectos/Casa.md"
        XCTAssertFalse(model.canSave, "sin cargar proyectos todavía no se puede crear")
        await model.load()
        XCTAssertTrue(model.canSave)
        let saved = await model.save()
        XCTAssertEqual(saved?.path, "Tareas/Nueva.md")
        XCTAssertEqual(fake.creates, [TaskCreateFields(title: "Pintar", due: "2026-11-05", priority: 2, projectPath: "Proyectos/Casa.md")])
    }

    func testCreateFormValidatesTitleAndFieldsBeforeSending() async {
        let fake = FakeTaskActions()
        fake.projects = .success([])
        let model = TaskFormModel(mode: .create, actions: fake.actions())
        await model.load()
        model.title = "   "
        XCTAssertFalse(model.canSave)
        let invalid = await model.save()
        XCTAssertNil(invalid)
        model.title = "Dos\nlíneas"
        XCTAssertFalse(model.canSave)
        model.title = String(repeating: "a", count: 201)
        XCTAssertFalse(model.canSave)
        model.title = "Pintar"
        model.due = "2026-02-30"
        XCTAssertFalse(model.canSave)
        model.due = nil
        model.priority = 4
        XCTAssertFalse(model.canSave)
        model.priority = 2
        XCTAssertTrue(model.canSave)
        model.projectPath = "../Privado.md"
        XCTAssertFalse(model.canSave)
        XCTAssertTrue(fake.creates.isEmpty)
    }

    func testEditFormLoadsFreshSnapshotAndResolvesProjectReference() async {
        let fake = FakeTaskActions()
        fake.projects = .success([project])
        fake.loaded = .success(TaskNoteSnapshot(path: "Tareas/Pintar.md", title: "Pintar actual", due: "2026-11-01", priority: 1,
                                                projectRef: "[[Proyectos/Casa]]", hash: hashA))
        let task = TaskItem(path: "Tareas/Pintar.md", title: "Viejo", status: .todo, projectPath: nil, projectTitle: nil, due: nil, priority: nil)
        let model = TaskFormModel(mode: .edit(task), actions: fake.actions())
        await model.load()
        XCTAssertEqual(model.title, "Pintar actual")
        XCTAssertEqual(model.due, "2026-11-01")
        XCTAssertEqual(model.priority, 1)
        XCTAssertEqual(model.projectPath, "Proyectos/Casa.md")
        XCTAssertTrue(model.canSave)
    }

    func testEditFormSendsOnlyChangedFieldsAndClearsWithNulls() async throws {
        let fake = FakeTaskActions()
        fake.projects = .success([project])
        fake.loaded = .success(TaskNoteSnapshot(path: "Tareas/Pintar.md", title: "Pintar", due: "2026-11-01", priority: 1,
                                                projectRef: "[[Proyectos/Casa]]", hash: hashA))
        let task = TaskItem(path: "Tareas/Pintar.md", title: "Pintar", status: .todo)
        let model = TaskFormModel(mode: .edit(task), actions: fake.actions())
        await model.load()
        model.title = "Pintar la sala"
        model.due = nil
        model.priority = nil
        model.projectPath = nil
        _ = await model.save()
        let update = try XCTUnwrap(fake.updates.first)
        XCTAssertEqual(update.path, "Tareas/Pintar.md")
        XCTAssertEqual(update.hash, hashA)
        XCTAssertEqual(update.fields.title, "Pintar la sala")
        XCTAssertEqual(update.fields.due, TaskValueChange<String>.set(nil))
        XCTAssertEqual(update.fields.priority, TaskValueChange<Int>.set(nil))
        XCTAssertEqual(update.fields.projectPath, TaskValueChange<String>.set(nil))
    }

    func testEditFormLeavesUntouchedFieldsOutOfThePatch() async throws {
        let fake = FakeTaskActions()
        fake.projects = .success([project])
        fake.loaded = .success(TaskNoteSnapshot(path: "Tareas/Pintar.md", title: "Pintar", due: "2026-11-01", priority: 1,
                                                projectRef: "[[Proyectos/Casa]]", hash: hashA))
        let task = TaskItem(path: "Tareas/Pintar.md", title: "Pintar", status: .todo)
        let model = TaskFormModel(mode: .edit(task), actions: fake.actions())
        await model.load()
        _ = await model.save()
        let update = try XCTUnwrap(fake.updates.first)
        XCTAssertEqual(update.fields.due, TaskValueChange<String>.unchanged)
        XCTAssertEqual(update.fields.priority, TaskValueChange<Int>.unchanged)
        XCTAssertEqual(update.fields.projectPath, TaskValueChange<String>.unchanged)
    }

    func testEditFormUnchangedUnknownDueAndPriorityDoNotBlockOrGetCleared() async throws {
        let fake = FakeTaskActions()
        fake.projects = .success([])
        // Valores que el formulario no entiende (due con hora, priority 4) pero que no se han tocado.
        fake.loaded = .success(TaskNoteSnapshot(path: "Tareas/Pintar.md", title: "Pintar", due: "2026-11-05T10:00", priority: 4,
                                                projectRef: nil, hash: hashA))
        let task = TaskItem(path: "Tareas/Pintar.md", title: "Pintar", status: .todo)
        let model = TaskFormModel(mode: .edit(task), actions: fake.actions())
        await model.load()
        XCTAssertNil(model.validationMessage)
        XCTAssertTrue(model.canSave, "un valor viejo que no se cambia no impide cambiar el título")
        model.title = "Pintar la sala"
        let saved = await model.save()
        XCTAssertEqual(saved?.path, "Tareas/Pintar.md")
        let update = try XCTUnwrap(fake.updates.first)
        XCTAssertEqual(update.fields.title, "Pintar la sala")
        XCTAssertEqual(update.fields.due, TaskValueChange<String>.unchanged)
        XCTAssertEqual(update.fields.priority, TaskValueChange<Int>.unchanged)
        XCTAssertEqual(update.fields.projectPath, TaskValueChange<String>.unchanged)
    }

    func testEditFormRejectsChangedInvalidDueOrPriority() async {
        let fake = FakeTaskActions()
        fake.projects = .success([])
        fake.loaded = .success(TaskNoteSnapshot(path: "Tareas/Pintar.md", title: "Pintar", due: "2026-11-05", priority: 2,
                                                projectRef: nil, hash: hashA))
        let task = TaskItem(path: "Tareas/Pintar.md", title: "Pintar", status: .todo)
        let model = TaskFormModel(mode: .edit(task), actions: fake.actions())
        await model.load()
        model.due = "mañana"
        XCTAssertNotNil(model.validationMessage)
        XCTAssertFalse(model.canSave)
        model.due = "2026-11-05"
        model.priority = 4
        XCTAssertNotNil(model.validationMessage)
        XCTAssertFalse(model.canSave)
        model.priority = 2
        model.title = "Pintar"
        XCTAssertTrue(model.canSave)
    }

    func testFormSaysOfflineAndCannotSaveWhenProjectsDoNotLoad() async {
        let fake = FakeTaskActions()
        fake.projects = .failure(TaskEditFailure.unavailable)
        let task = TaskItem(path: "Tareas/Pintar.md", title: "Pintar", status: .todo)
        let model = TaskFormModel(mode: .edit(task), actions: fake.actions())
        await model.load()
        XCTAssertFalse(model.loaded)
        XCTAssertFalse(model.canSave)
        XCTAssertTrue(model.loadError?.contains("necesita conexión") == true)
        let offline = await model.save()
        XCTAssertNil(offline)
        XCTAssertTrue(fake.updates.isEmpty)
    }

    func testConflictBlocksSavingUntilTheUserReloadsFromTheMac() async {
        let fake = FakeTaskActions()
        fake.projects = .success([project])
        fake.loaded = .success(TaskNoteSnapshot(path: "Tareas/Pintar.md", title: "Pintar", due: nil, priority: nil,
                                                projectRef: nil, hash: hashA))
        fake.updateResult = .failure(TaskEditFailure.conflict)
        let task = TaskItem(path: "Tareas/Pintar.md", title: "Pintar", status: .todo)
        let model = TaskFormModel(mode: .edit(task), actions: fake.actions())
        await model.load()
        model.title = "Otra"
        let conflicted = await model.save()
        XCTAssertNil(conflicted)
        XCTAssertTrue(model.needsReload)
        XCTAssertTrue(model.saveError?.contains("No se ha sobrescrito") == true)
        XCTAssertFalse(model.canSave)
        let blocked = await model.save()
        XCTAssertNil(blocked)
        XCTAssertEqual(fake.updates.count, 1, "no se reintenta con la versión vieja")

        fake.loaded = .success(TaskNoteSnapshot(path: "Tareas/Pintar.md", title: "Cambiada en el Mac", due: nil, priority: nil,
                                                projectRef: nil, hash: hashB))
        await model.load()
        XCTAssertFalse(model.needsReload)
        XCTAssertEqual(model.title, "Cambiada en el Mac")
        XCTAssertTrue(model.canSave)
    }

    func testReloadFromMacOnlyWarnsWhenThereAreUnsavedChanges() async {
        let fake = FakeTaskActions()
        fake.projects = .success([project])
        fake.loaded = .success(TaskNoteSnapshot(path: "Tareas/Pintar.md", title: "Pintar", due: "2026-11-01", priority: 1,
                                                projectRef: "[[Proyectos/Casa]]", hash: hashA))
        let task = TaskItem(path: "Tareas/Pintar.md", title: "Pintar", status: .todo)
        let model = TaskFormModel(mode: .edit(task), actions: fake.actions())
        await model.load()
        XCTAssertFalse(model.hasUnsavedChanges)
        XCTAssertNil(model.reloadWarning)

        model.title = "Otra"
        model.priority = 3
        XCTAssertTrue(model.hasUnsavedChanges)
        XCTAssertEqual(model.unsavedFields, ["el título", "la prioridad"])
        let warning = model.reloadWarning ?? ""
        XCTAssertTrue(warning.contains("perderán"), warning)
        XCTAssertTrue(warning.contains("título"), warning)
        XCTAssertTrue(warning.contains("prioridad"), warning)

        fake.loaded = .success(TaskNoteSnapshot(path: "Tareas/Pintar.md", title: "Cambiada en el Mac", due: nil, priority: nil,
                                                projectRef: nil, hash: hashB))
        await model.load()
        XCTAssertEqual(model.title, "Cambiada en el Mac")
        XCTAssertFalse(model.hasUnsavedChanges)
        XCTAssertNil(model.reloadWarning)
    }

    func testCreateFormKnowsThereIsSomethingToLoseBeforeClosing() async {
        let fake = FakeTaskActions()
        fake.projects = .success([])
        let model = TaskFormModel(mode: .create, actions: fake.actions())
        await model.load()
        XCTAssertFalse(model.hasUnsavedChanges)

        model.title = "   "
        XCTAssertFalse(model.hasUnsavedChanges)
        model.title = "Llamar"
        XCTAssertTrue(model.hasUnsavedChanges)
        model.title = ""
        model.due = "2026-12-24"
        XCTAssertTrue(model.hasUnsavedChanges)
        model.due = nil
        model.priority = 1
        XCTAssertTrue(model.hasUnsavedChanges)
        model.priority = nil
        model.projectPath = "Proyectos/Casa.md"
        XCTAssertTrue(model.hasUnsavedChanges)
    }

    func testEditFormCountsWhatWasTypedBeforeTheMacAnswered() {
        let task = TaskItem(path: "Tareas/Pintar.md", title: "Pintar")
        let model = TaskFormModel(mode: .edit(task), actions: FakeTaskActions().actions())
        XCTAssertFalse(model.hasUnsavedChanges)
        model.title = "Pintar el salón"
        XCTAssertTrue(model.hasUnsavedChanges)
    }

    func testAmbiguousOutcomeRequiresExplicitConfirmationBeforeRetrying() async {
        let fake = FakeTaskActions()
        fake.projects = .success([])
        fake.createResult = .failure(TaskEditFailure.outcomeUnknown)
        let model = TaskFormModel(mode: .create, actions: fake.actions())
        await model.load()
        model.title = "Nueva"
        let firstAttempt = await model.save()
        XCTAssertNil(firstAttempt)
        XCTAssertTrue(model.needsRetryConfirmation)
        XCTAssertFalse(model.canSave)
        let blockedAttempt = await model.save()
        XCTAssertNil(blockedAttempt)
        XCTAssertEqual(fake.creates.count, 1)

        fake.createResult = .success(TaskSaved(path: "Tareas/Nueva.md", title: "Nueva", hash: hashB))
        model.allowRetry()
        XCTAssertTrue(model.canSave)
        let saved = await model.save()
        XCTAssertEqual(saved?.path, "Tareas/Nueva.md")
        XCTAssertEqual(fake.creates.count, 2)
    }

    func testResolveProjectMatchesPathOrTitleAndKeepsFallbackWhenUnknown() {
        XCTAssertEqual(TaskFormModel.resolveProject(ref: "[[Proyectos/Casa]]", projects: [project], fallback: nil), "Proyectos/Casa.md")
        XCTAssertEqual(TaskFormModel.resolveProject(ref: "[[Casa|la casa]]", projects: [project], fallback: nil), "Proyectos/Casa.md")
        XCTAssertEqual(TaskFormModel.resolveProject(ref: "Proyectos/Casa.md", projects: [project], fallback: nil), "Proyectos/Casa.md")
        XCTAssertEqual(TaskFormModel.resolveProject(ref: "[[Proyectos/Desconocido]]", projects: [project], fallback: "Proyectos/Otro.md"), "Proyectos/Otro.md")
        XCTAssertNil(TaskFormModel.resolveProject(ref: nil, projects: [project], fallback: nil))
    }
}

@MainActor
final class CaptureModelTests: XCTestCase {
    func testClosesAfterLocalSaveAndKeepsDraftAndIDIfSaveFails() async {
        let store = DraftStore(files: nil)
        let first = CaptureModel()
        first.restore(from: store)
        first.update("  Comprar leche\n ")
        var operation: String?
        let failed = await first.save(confirmed: false) { _, id in operation = id; return false }
        XCTAssertFalse(failed)
        XCTAssertTrue(first.saveFailed)
        XCTAssertEqual(store.text(DraftStore.Key.capture), "  Comprar leche\n ")

        let reopened = CaptureModel()
        reopened.restore(from: store)
        let saved = await reopened.save(confirmed: false) { text, id in
            XCTAssertEqual(text, "Comprar leche")
            XCTAssertEqual(id, operation)
            return true
        }
        XCTAssertTrue(saved)
        XCTAssertNil(store.draft(DraftStore.Key.capture))
    }

    func testLegacyUncertainDraftRequiresConfirmation() async {
        let store = DraftStore(files: nil)
        store.save("Esta cita", for: DraftStore.Key.capture, context: ["state": "sending"])
        let model = CaptureModel()
        model.restore(from: store)
        XCTAssertTrue(model.needsReview)
        let unconfirmed = await model.save(confirmed: false) { _, _ in
            XCTFail("Podría duplicar una captura de la versión anterior")
            return true
        }
        XCTAssertFalse(unconfirmed)
        let confirmed = await model.save(confirmed: true) { _, _ in true }
        XCTAssertTrue(confirmed)
    }
}
