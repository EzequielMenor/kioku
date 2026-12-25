import XCTest
import SwiftUI
@testable import Kioku

/// Barra lateral en ancho regular y pestañas en compacto, sin perder nada al pasar de una disposición a otra.
@MainActor
final class WorkspaceShellTests: XCTestCase {
    private var local: LocalDataStore!
    private var http: ScriptedHTTPTransport!
    private var defaults: UserDefaults!
    private var suite: String!
    private var window: UIWindow?

    override func setUp() {
        local = Fixture.tempStore()
        http = ScriptedHTTPTransport()
        http.handler = { _ in (500, [:], Data()) }
        suite = "kioku-tests-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suite)
    }

    override func tearDown() {
        window?.isHidden = true
        window?.rootViewController = nil
        window = nil
        defaults.removePersistentDomain(forName: suite)
        try? FileManager.default.removeItem(at: local.root)
    }

    func testOnlyARegularWidthGetsTheSidebar() {
        XCTAssertEqual(ShellLayout(.regular), .sidebar)
        XCTAssertEqual(ShellLayout(.compact), .tabs)
        XCTAssertEqual(ShellLayout(nil), .tabs)
    }

    func testSidebarAndTabsOfferTheSameSectionsInTheSameOrder() {
        XCTAssertEqual(WorkspaceRouter.Tab.allCases.map(\.title), ["Inicio", "Notas", "Kio", "Tareas", "Agenda"])
        XCTAssertEqual(WorkspaceRouter.Tab.allCases.map(\.symbol),
                       ["house", "book.closed", "bubble.left.and.bubble.right", "checklist", "calendar"])
    }

    func testEachSectionKeepsItsOwnNavigator() {
        let model = connectedModel()
        let workspace = WorkspaceRouter(kio: services(model).kio)
        let navigators = WorkspaceRouter.Tab.allCases.map { ObjectIdentifier(workspace.navigator(for: $0)) }
        XCTAssertEqual(Set(navigators).count, WorkspaceRouter.Tab.allCases.count)
        XCTAssertTrue(workspace.navigator(for: .notes) === workspace.notesNav)
        XCTAssertTrue(workspace.navigator(for: .kio) === workspace.kioNav)
    }

    func testQueueStatusPutsWhatNeedsAttentionFirst() {
        XCTAssertEqual(QueueStatus(attention: 1, unsent: 3, sending: true, online: false).text, "1 cambio por revisar")
        XCTAssertEqual(QueueStatus(attention: 2, unsent: 0, sending: false, online: true).text, "2 cambios por revisar")
        XCTAssertEqual(QueueStatus(attention: 0, unsent: 2, sending: true, online: true).text, "Enviando 2 cambios…")
        XCTAssertEqual(QueueStatus(attention: 0, unsent: 1, sending: false, online: true).text, "1 cambio sin enviar")
        XCTAssertEqual(QueueStatus(attention: 0, unsent: 0, sending: false, online: false).text, "Sin red")
        XCTAssertEqual(QueueStatus(attention: 0, unsent: 0, sending: false, online: true).text, "Nada pendiente")
    }

    // MARK: - La vista conectada en una ventana

    func testResizingSwapsTheContainerAndKeepsWhereYouWere() async throws {
        let shell = try makeShell(.compact)
        await eventually("pestañas en compacto") { self.has(UITabBarController.self) }
        XCTAssertFalse(has(UISplitViewController.self))

        let note = NoteNavigator.Destination.note(NoteRoute(path: "Notas/Idea.md"))
        shell.workspace.selection = .notes
        // Una consulta sobre las copias: la combinación que se conserva también sin conexión.
        shell.workspace.searchText = "idea"
        shell.workspace.librarySection = .onIPhone
        shell.workspace.notesNav.path = [note]
        shell.workspace.navigator(for: .tasks).path = [.projects]
        shell.services.kio.attach(path: "Notas/Idea.md")
        shell.services.kio.draft = "¿qué me queda?"
        shell.agenda.moveDay(by: 3)
        let day = shell.agenda.dayKey
        await settle()

        for width in [UserInterfaceSizeClass.regular, .compact, .regular] {
            resize(width)
            await eventually("contenedor de \(width)") {
                self.has(UISplitViewController.self) == (width == .regular) && self.has(UITabBarController.self) == (width == .compact)
            }
            await settle()

            XCTAssertEqual(shell.workspace.selection, .notes)
            XCTAssertEqual(shell.workspace.notesNav.path, [note])
            XCTAssertEqual(shell.workspace.navigator(for: .tasks).path, [.projects])
            XCTAssertEqual(shell.workspace.searchText, "idea")
            XCTAssertEqual(shell.workspace.librarySection, .onIPhone)
            XCTAssertEqual(shell.services.kio.draft, "¿qué me queda?")
            XCTAssertEqual(shell.services.kio.attachedPath, "Notas/Idea.md")
            XCTAssertEqual(shell.agenda.dayKey, day)
        }
    }

    func testEverySectionOpensFromTheSidebar() async throws {
        let shell = try makeShell(.regular)
        for tab in WorkspaceRouter.Tab.allCases {
            shell.workspace.selection = tab
            shell.workspace.navigator(for: tab).path = [.graph]
            await settle()
            XCTAssertEqual(shell.workspace.selection, tab)
            XCTAssertEqual(shell.workspace.navigator(for: tab).path, [.graph], "\(tab)")
        }
        // Ni cambiar de sección ni volver a una anterior borra lo que cada una tenía abierto.
        for tab in WorkspaceRouter.Tab.allCases + WorkspaceRouter.Tab.allCases.reversed() {
            shell.workspace.selection = tab
            await settle(milliseconds: 400)
            for other in WorkspaceRouter.Tab.allCases {
                XCTAssertEqual(shell.workspace.navigator(for: other).path, [.graph], "\(other) al pasar a \(tab)")
            }
        }
    }

    func testResizingKeepsTheOpenNoteOfWhicheverSectionIsShown() async throws {
        let shell = try makeShell(.compact)
        let note = NoteNavigator.Destination.note(NoteRoute(path: "Notas/Idea.md"))
        for tab in WorkspaceRouter.Tab.allCases { shell.workspace.navigator(for: tab).path = [note] }
        for tab in WorkspaceRouter.Tab.allCases {
            shell.workspace.selection = tab
            await settle()
            for width in [UserInterfaceSizeClass.regular, .compact] {
                resize(width)
                await settle()
                XCTAssertEqual(shell.workspace.selection, tab)
                for other in WorkspaceRouter.Tab.allCases {
                    XCTAssertEqual(shell.workspace.navigator(for: other).path, [note], "\(other) con \(tab) en \(width)")
                }
            }
        }
    }

    func testTheOpenEditorSurvivesAResizeWithWhatWasTyped() async throws {
        let shell = try makeShell(.compact)
        // El editor es de la nota que se ve.
        shell.workspace.todayNav.path = [.note(NoteRoute(path: "Notas/Idea.md"))]
        shell.workspace.editing = NoteEditSession(path: "Notas/Idea.md", title: "Idea", text: "Hola\n",
                                                  baseHash: String(repeating: "a", count: 64), pendingID: nil,
                                                  save: { _, _ in })
        await eventually("editor abierto") { self.editor() != nil }
        let textView = try XCTUnwrap(editor())
        textView.selectedRange = NSRange(location: (textView.text as NSString).length, length: 0)
        textView.insertText("a medias")
        await settle()

        for width in [UserInterfaceSizeClass.regular, .compact] {
            resize(width)
            await settle()
            XCTAssertNotNil(shell.workspace.editing)
            XCTAssertTrue(editor() === textView, "el editor no se vuelve a crear")
            XCTAssertEqual(textView.text, "Hola\na medias")
        }
        XCTAssertEqual(shell.services.drafts.draft(DraftStore.Key.edit("Notas/Idea.md"))?.text, "Hola\na medias")
    }

    func testCaptureAndSettingsStayOpenAcrossAResize() async throws {
        let shell = try makeShell(.compact)
        shell.workspace.panel = .settings
        await eventually("ajustes abiertos") { self.presented != nil }
        let sheet = presented

        resize(.regular)
        await settle()

        XCTAssertEqual(shell.workspace.panel, .settings)
        XCTAssertTrue(presented === sheet)
    }

    /// La ficha colgaba de la fila: al repintarse la ventana se reconstruía y cerraba el formulario abierto encima.
    func testTheItemSheetStaysThroughRepaintsAndResizes() async throws {
        let shell = try makeShell(.compact)
        let task = TaskItem(path: "Tareas/Pintar.md", title: "Pintar")
        shell.workspace.itemSheet = ItemSheetRequest(
            item: ItemRef(path: task.path, title: task.title, kind: .task, task: task),
            navigator: shell.workspace.tasksNav, selectsInDetail: false)
        await eventually("ficha abierta") { self.presented != nil }
        let sheet = presented

        shell.workspace.selection = .tasks
        shell.workspace.refreshSignal += 1
        resize(.regular)
        await settle()

        XCTAssertNotNil(shell.workspace.itemSheet)
        XCTAssertTrue(presented === sheet)
    }

    func testTheOpenItemSheetFollowsItsRowAfterAReload() async throws {
        let title = LockedText("Pintar hoy")
        http.handler = { request in
            guard request.url?.path == "/api/tasks" else { return (500, [:], Data()) }
            return (200, [:], Data(#"[{"path":"Tareas/Pintar.md","title":"\#(title.value)","status":"todo"}]"#.utf8))
        }
        let shell = try makeShell(.compact)
        shell.workspace.selection = .tasks
        let stale = TaskItem(path: "Tareas/Pintar.md", title: "Pintar ayer")
        shell.workspace.itemSheet = ItemSheetRequest(
            item: ItemRef(path: stale.path, title: stale.title, kind: .task, task: stale),
            navigator: shell.workspace.tasksNav, selectsInDetail: false)
        await eventually("la ficha toma lo que enseña la lista") {
            shell.workspace.itemSheet?.item.task?.title == "Pintar hoy"
        }

        title.value = "Pintar mañana"
        shell.workspace.refreshSignal += 1
        await eventually("y lo nuevo tras recargar") {
            shell.workspace.itemSheet?.item.task?.title == "Pintar mañana"
        }
    }

    // MARK: - Kio al lado

    private let idea = NoteRoute(path: "Notas/Idea.md")
    private let other = NoteRoute(path: "Notas/Otra.md")

    func testAskingFromANoteOpensKioBesideItWithoutLeavingTheNote() {
        let kio = services(connectedModel()).kio
        let workspace = WorkspaceRouter(kio: kio)
        workspace.usesKioPanel = true
        workspace.selection = .notes
        workspace.notesNav.path = [.note(idea)]
        workspace.kioNav.path = [.graph]

        workspace.ask(about: idea.path)

        XCTAssertEqual(workspace.selection, .notes)
        XCTAssertEqual(workspace.notesNav.path, [.note(idea)])
        XCTAssertTrue(workspace.showsKioPanel)
        XCTAssertTrue(workspace.kioWantsFocus)
        XCTAssertEqual(kio.attachedPath, idea.path)
        XCTAssertTrue(workspace.kioNav.path.isEmpty, "el panel vuelve a la conversación")

        workspace.selection = .kio
        XCTAssertFalse(workspace.showsKioPanel, "en la sección Kio no se repite al lado")
    }

    func testWithTabsAskingStillGoesToTheKioTab() {
        let kio = services(connectedModel()).kio
        let workspace = WorkspaceRouter(kio: kio)
        workspace.selection = .notes

        workspace.ask(about: idea.path)

        XCTAssertEqual(workspace.selection, .kio)
        XCTAssertFalse(workspace.kioPanel)
        XCTAssertEqual(kio.attachedPath, idea.path)
    }

    func testTheNoteAndKioShareTheWindowAndNothingIsLostWhenItChanges() async throws {
        http.handler = Self.quietKio
        let shell = try makeShell(.regular)
        window?.frame = CGRect(x: 0, y: 0, width: 1210, height: 834)
        shell.workspace.selection = .notes
        shell.workspace.notesNav.path = [.note(idea)]
        await settle()
        XCTAssertNil(composer(), "Kio no ocupa sitio hasta que se pide")

        shell.workspace.ask(about: idea.path)
        await eventually("panel con el cursor en la pregunta") { self.composer()?.isFirstResponder == true }
        let input = try XCTUnwrap(composer())
        XCTAssertGreaterThan(frame(input).minX, 605, "a la derecha, junto a la nota")
        XCTAssertEqual(shell.workspace.notesNav.path, [.note(idea)])
        XCTAssertNil(presented)
        (input as? UIKeyInput)?.insertText("¿qué me queda?")
        await settle()
        XCTAssertEqual(shell.services.kio.draft, "¿qué me queda?")

        shell.workspace.kioPanel = false
        await eventually("panel oculto") { self.composer() == nil }
        shell.workspace.kioPanel = true
        await eventually("vuelve con lo escrito") { self.text(self.composer()) == "¿qué me queda?" }

        resize(.compact)
        await eventually("pestañas sin panel") { self.has(UITabBarController.self) && self.composer() == nil }
        XCTAssertEqual(shell.workspace.selection, .notes)
        XCTAssertEqual(shell.workspace.notesNav.path, [.note(idea)])
        XCTAssertEqual(shell.services.kio.draft, "¿qué me queda?")
        XCTAssertEqual(shell.services.kio.attachedPath, idea.path)

        resize(.regular)
        await eventually("el panel vuelve al ensanchar") { self.text(self.composer()) == "¿qué me queda?" }

        // Con teclado físico, ⌘↩ envía lo escrito junto con la nota de referencia.
        await eventually("Kio disponible") { shell.services.kio.available == true && self.composer() != nil }
        composer()?.becomeFirstResponder()
        await settle()
        let command = try XCTUnwrap(sendCommand())
        UIApplication.shared.sendAction(try XCTUnwrap(command.action), to: nil, from: command, for: nil)
        await eventually("pregunta enviada") { self.question() != nil }
        XCTAssertTrue(question()?.contains("¿qué me queda?") == true)
        XCTAssertTrue(question()?.contains("Idea.md") == true)
    }

    func testANoteOpenInKioAndBesideItIsEditedInOnePlaceOnly() async throws {
        http.handler = Self.quietKio
        let shell = try makeShell(.regular)
        window?.frame = CGRect(x: 0, y: 0, width: 1210, height: 834)
        shell.workspace.selection = .notes
        shell.workspace.notesNav.path = [.note(other)]
        // Una fuente abierta dentro del panel, y en edición.
        shell.workspace.kioPanel = true
        shell.workspace.kioNav.path = [.note(idea)]
        await settle()
        shell.workspace.editing = NoteEditSession(path: idea.path, title: "Idea", text: "Hola\n",
                                                  baseHash: String(repeating: "a", count: 40), pendingID: nil,
                                                  save: { _, _ in })
        await eventually("editor en el panel") { self.noteEditors().count == 1 }
        let inPanel = try XCTUnwrap(noteEditors().first)
        XCTAssertGreaterThan(frame(inPanel).minX, 605)
        inPanel.selectedRange = NSRange(location: (inPanel.text as NSString).length, length: 0)
        inPanel.insertText("a medias")
        await settle()

        // La misma nota pasa a la zona principal: el editor se muda con lo escrito, sin duplicarse.
        shell.workspace.notesNav.path = [.note(idea)]
        await eventually("editor solo en la nota") {
            self.noteEditors().count == 1 && self.frame(self.noteEditors()[0]).minX < 605
        }
        await settle()
        XCTAssertEqual(noteEditors().first?.text, "Hola\na medias")
    }

    // MARK: - Apoyo

    /// Un Mac que responde a Kio sin conversación previa.
    private static let quietKio: (URLRequest) -> (Int, [String: String], Data) = { request in
        switch request.url?.path {
        case "/api/assistant/status": (200, [:], Data(#"{"ok":true}"#.utf8))
        case "/api/assistant/engine": (200, [:], Data(#"{"model":"local","local":true}"#.utf8))
        default: (500, [:], Data())
        }
    }

    private func sendCommand() -> UIKeyCommand? {
        var responder: UIResponder? = composer()
        while let current = responder {
            if let command = current.keyCommands?.first(where: { $0.input == "\r" && $0.modifierFlags == .command }) {
                return command
            }
            responder = current.next
        }
        return nil
    }

    /// Lo que se ha preguntado al Mac.
    private func question() -> String? {
        http.requests.first { $0.url?.path == "/api/assistant/ask" }?.httpBody.map { String(decoding: $0, as: UTF8.self) }
    }

    /// Los cuadros de texto a la vista, sin contar los buscadores.
    private func inputs() -> [UIView] {
        func search(_ view: UIView) -> [UIView] {
            if view is UISearchBar || view.isHidden { return [] }
            if (view as? UITextView)?.isEditable == true || view is UITextField { return [view] }
            return view.subviews.flatMap(search)
        }
        return window.map(search) ?? []
    }

    private func text(_ view: UIView?) -> String? { (view as? UITextView)?.text ?? (view as? UITextField)?.text }
    private func noteEditors() -> [UITextView] {
        inputs().compactMap { $0 as? UITextView }.filter { $0.text.hasPrefix("Hola") }
    }
    private func composer() -> UIView? { inputs().first { text($0)?.hasPrefix("Hola") != true } }
    private func frame(_ view: UIView) -> CGRect { view.convert(view.bounds, to: window) }

    private struct Shell {
        let workspace: WorkspaceRouter
        let agenda: AgendaModel
        let services: SessionServices
    }

    private func connectedModel() -> ConnectionModel {
        let model = ConnectionModel(store: InMemoryCredentialStore(ConnectionFixture.connection),
                                    client: KiokuClient(transport: http), localData: local)
        model.start()
        return model
    }

    private func services(_ model: ConnectionModel) -> SessionServices {
        SessionRegistry(localData: local, monitor: { FakeNetworkMonitor() }, defaults: defaults)
            .services(for: ConnectionFixture.connection, model: model)
    }

    private func makeShell(_ width: UserInterfaceSizeClass) throws -> Shell {
        let model = connectedModel()
        let services = services(model)
        let workspace = WorkspaceRouter(kio: services.kio)
        let agenda = AgendaModel(reader: services.synced)
        let view = MainTabView(model: model, connection: ConnectionFixture.connection, services: services,
                               workspace: workspace, agenda: agenda)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.traitOverrides.horizontalSizeClass = width == .regular ? .regular : .compact
        window.rootViewController = UIHostingController(rootView: view)
        window.makeKeyAndVisible()
        self.window = window
        return Shell(workspace: workspace, agenda: agenda, services: services)
    }

    private func resize(_ width: UserInterfaceSizeClass) {
        window?.traitOverrides.horizontalSizeClass = width == .regular ? .regular : .compact
    }

    private var presented: UIViewController? { window?.rootViewController?.presentedViewController }

    /// Si la ventana enseña ahora mismo un contenedor de ese tipo.
    private func has<T: UIViewController>(_ type: T.Type) -> Bool {
        func search(_ controller: UIViewController) -> Bool {
            (controller is T && controller.viewIfLoaded?.window != nil) || controller.children.contains(where: search)
        }
        return window?.rootViewController.map(search) ?? false
    }

    private func editor() -> UITextView? {
        func search(_ view: UIView) -> UITextView? {
            if let text = view as? UITextView, text.isEditable { return text }
            return view.subviews.lazy.compactMap(search).first
        }
        return presented?.view.window.flatMap { _ in presented.flatMap { search($0.view) } }
    }

    private func settle(milliseconds: Int = 700) async { try? await Task.sleep(for: .milliseconds(milliseconds)) }

    private func eventually(_ message: String, timeout: Double = 5, _ condition: () -> Bool) async {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition(), Date() < deadline { try? await Task.sleep(for: .milliseconds(50)) }
        XCTAssertTrue(condition(), message)
    }
}

private final class LockedText: @unchecked Sendable {
    private let lock = NSLock()
    private var text: String
    init(_ text: String) { self.text = text }
    var value: String {
        get { lock.withLock { text } }
        set { lock.withLock { text = newValue } }
    }
}
