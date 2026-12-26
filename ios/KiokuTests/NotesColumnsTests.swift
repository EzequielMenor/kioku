import XCTest
import SwiftUI
@testable import Kioku

/// Notas en dos columnas en ancho regular: la lista y la nota conviven, y el editor vive en el detalle.
@MainActor
final class NotesColumnsTests: XCTestCase {
    private var local: LocalDataStore!
    private var http: ScriptedHTTPTransport!
    private var defaults: UserDefaults!
    private var suite: String!
    private var window: UIWindow?

    private let first = NoteRoute(path: "Notas/Idea.md")
    private let second = NoteRoute(path: "Notas/Otra.md")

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

    func testChoosingARowReplacesTheNoteWhileALinkStacksOnIt() {
        let navigator = NoteNavigator()
        navigator.open(first.path, replacing: true)
        navigator.open(second.path)
        XCTAssertEqual(navigator.path, [.note(first), .note(second)])
        navigator.open(second.path, replacing: true)
        XCTAssertEqual(navigator.path, [.note(second)])
        navigator.open("../fuera.md", replacing: true)
        XCTAssertEqual(navigator.path, [.note(second)], "una ruta no válida no toca nada")
    }

    func testEachNoteKeepsItsOwnEditUntilItIsClosed() {
        let workspace = WorkspaceRouter(kio: services(connectedModel()).kio)
        workspace.selection = .notes
        workspace.notesNav.path = [.note(first)]
        let edit = session(first.path)
        workspace.editing = edit

        workspace.notesNav.path = [.note(second)]
        XCTAssertNil(workspace.editing, "la nota que se ve no está en edición")
        XCTAssertTrue(workspace.editor(for: first.path) === edit)

        workspace.notesNav.path = [.note(first)]
        XCTAssertTrue(workspace.editing === edit)

        workspace.closeEditor(first.path)
        XCTAssertNil(workspace.editing)
    }

    // MARK: - En una ventana

    func testNotesPutsTheListBesideTheNoteAndOtherSectionsDoNot() async throws {
        let shell = try makeShell(width: 1366, .regular)
        shell.workspace.selection = .notes
        shell.workspace.notesNav.path = [.note(first)]
        await eventually("tres columnas") { self.split()?.style == .tripleColumn }
        await settle()
        XCTAssertNotNil(listSearchBar(), "la lista sigue a la vista con la nota abierta")

        shell.workspace.selection = .today
        await eventually("dos columnas") { self.split()?.style == .doubleColumn }
        shell.workspace.selection = .notes
        await eventually("tres columnas otra vez") { self.split()?.style == .tripleColumn }
        XCTAssertEqual(shell.workspace.notesNav.path, [.note(first)])
    }

    func testTheEditorLivesInTheDetailAndSurvivesSwitchingNotesAndWidths() async throws {
        let shell = try makeShell(width: 1366, .regular)
        shell.workspace.selection = .notes
        shell.workspace.notesNav.path = [.note(first)]
        await eventually("tres columnas") { self.split()?.style == .tripleColumn }
        shell.workspace.editing = session(first.path)

        await eventually("editor en el detalle") { self.editor() != nil }
        XCTAssertNil(presented, "en columnas no se abre ninguna hoja")
        await settle()
        let textView = try XCTUnwrap(editor())
        let search = try XCTUnwrap(listSearchBar(), "se edita con la lista a la vista")
        XCTAssertGreaterThanOrEqual(frame(textView).minX, frame(search).maxX - 1, "editor al lado de la lista, sin taparla")
        textView.selectedRange = NSRange(location: (textView.text as NSString).length, length: 0)
        textView.insertText("a medias")
        textView.selectedRange = NSRange(location: 2, length: 3)
        await settle()

        let columnWidth = frame(textView).width
        shell.workspace.noteExpanded = true
        await eventually("la nota gana el ancho de la lista") {
            self.editor().map { self.frame($0).width > columnWidth + 100 } == true
        }
        XCTAssertEqual(editor()?.text, "Hola\na medias")
        XCTAssertEqual(editor()?.selectedRange, NSRange(location: 2, length: 3))
        shell.workspace.noteExpanded = false
        await settle()

        // Cambiar de nota en la lista y volver.
        shell.workspace.notesNav.open(second.path, replacing: true)
        await eventually("la otra nota se lee") { self.editor() == nil }
        shell.workspace.notesNav.open(first.path, replacing: true)
        await eventually("vuelve en edición") { self.editor() != nil }
        XCTAssertEqual(editor()?.text, "Hola\na medias")
        XCTAssertEqual(editor()?.selectedRange, NSRange(location: 2, length: 3))

        let reopened = try XCTUnwrap(editor())
        await eventually("se puede deshacer al volver") { reopened.undoManager?.canUndo == true }
        reopened.undoManager?.undo()
        XCTAssertEqual(reopened.text, "Hola\n")
        reopened.undoManager?.redo()
        XCTAssertEqual(reopened.text, "Hola\na medias")

        // A compacto: el mismo trabajo, ahora en la nota a una sola columna.
        resize(width: 390, .compact)
        await eventually("nota en compacto") { self.presented == nil && self.editor() != nil }
        await settle()
        XCTAssertEqual(editor()?.text, "Hola\na medias")
        XCTAssertEqual(editor()?.selectedRange, NSRange(location: 2, length: 3))
        XCTAssertEqual(shell.workspace.notesNav.path, [.note(first)])

        // Y de vuelta a las columnas.
        resize(width: 1366, .regular)
        await eventually("editor en el detalle otra vez") { self.presented == nil && self.editor() != nil }
        await settle()
        XCTAssertNotNil(shell.workspace.editor(for: first.path))
        XCTAssertEqual(editor()?.text, "Hola\na medias")
        XCTAssertEqual(editor()?.selectedRange, NSRange(location: 2, length: 3))
        let local = shell.services.drafts.noteWrites.first { $0.path == first.path }?.text
        let queued = shell.services.outbox.changes.last { $0.path == first.path }?.text
        XCTAssertEqual(local ?? queued, "Hola\na medias")
    }

    /// En columnas, lo apilado no heredaba el `NoteNavigator` de su pila: pulsar un enlace cerraba la app.
    /// Se pulsa el retroenlace de verdad en la pila de cada sección; sin el entorno, el proceso de pruebas se cae.
    func testViewsStackedInEveryColumnReceiveTheirNavigator() async throws {
        try enableAccessibility()
        http.handler = { request in
            guard request.url?.path == "/api/note" else { return (500, [:], Data()) }
            let backlink = #"{"path":"Notas/Otra.md","title":"Enlaza aquí","type":"note","context":"ver"}"#
            return (200, [:], Data(#"{"path":"Notas/Idea.md","text":"Hola","note":{"title":"Idea"},"backlinks":[\#(backlink)],"outgoing":[]}"#.utf8))
        }
        let shell = try makeShell(width: 1366, .regular)
        for tab in WorkspaceRouter.Tab.allCases {
            let navigator = shell.workspace.navigator(for: tab)
            shell.workspace.selection = tab
            navigator.path = [.note(first)]
            await eventually("retroenlace a la vista en \(tab.title)") { self.element(labeled: "Enlaza aquí") != nil }
            await settle()
            let backlink = try XCTUnwrap(element(labeled: "Enlaza aquí"), tab.title)
            XCTAssertTrue(backlink.accessibilityActivate(), tab.title)
            await eventually("el retroenlace abre su nota en \(tab.title)") { navigator.path.count == 2 }
            navigator.path = []
            await settle()
        }
    }

    // MARK: - Apoyo

    /// SwiftUI solo construye el árbol de accesibilidad cuando algo lo usa: se enciende como hacen las pruebas de interfaz.
    private func enableAccessibility() throws {
        let root = ProcessInfo.processInfo.environment["IPHONE_SIMULATOR_ROOT"] ?? ""
        let library = try XCTUnwrap(dlopen(root + "/usr/lib/libAccessibility.dylib", RTLD_NOW))
        let symbol = try XCTUnwrap(dlsym(library, "_AXSSetAutomationEnabled"))
        unsafeBitCast(symbol, to: (@convention(c) (Int32) -> Void).self)(1)
    }

    private func element(labeled text: String) -> NSObject? {
        func search(_ object: NSObject) -> NSObject? {
            if object.accessibilityTraits.contains(.button), object.accessibilityLabel?.contains(text) == true { return object }
            var children: [Any] = object.accessibilityElements ?? []
            let count = object.accessibilityElementCount()
            if children.isEmpty, count != NSNotFound, count > 0 {
                children = (0..<count).compactMap { object.accessibilityElement(at: $0) }
            }
            if let view = object as? UIView { children += view.subviews }
            return children.lazy.compactMap { ($0 as? NSObject).flatMap(search) }.first
        }
        return window.flatMap { search($0) }
    }

    private struct Shell {
        let workspace: WorkspaceRouter
        let services: SessionServices
    }

    private func session(_ path: String) -> NoteEditSession {
        NoteEditSession(path: path, title: "Idea", text: "Hola\n", baseHash: String(repeating: "a", count: 40),
                        pendingID: nil)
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

    private func makeShell(width: CGFloat, _ size: UserInterfaceSizeClass) throws -> Shell {
        let model = connectedModel()
        let services = services(model)
        let workspace = WorkspaceRouter(kio: services.kio)
        let view = MainTabView(model: model, connection: ConnectionFixture.connection, services: services,
                               workspace: workspace)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.traitOverrides.horizontalSizeClass = size == .regular ? .regular : .compact
        window.rootViewController = UIHostingController(rootView: view)
        window.makeKeyAndVisible()
        // Después de mostrarla: antes, la escena le impone su tamaño.
        window.frame = CGRect(x: 0, y: 0, width: width, height: 1024)
        self.window = window
        return Shell(workspace: workspace, services: services)
    }

    private func resize(width: CGFloat, _ size: UserInterfaceSizeClass) {
        window?.traitOverrides.horizontalSizeClass = size == .regular ? .regular : .compact
        window?.frame.size.width = width
    }

    private var presented: UIViewController? { window?.rootViewController?.presentedViewController }

    private func split() -> UISplitViewController? {
        func search(_ controller: UIViewController) -> UISplitViewController? {
            if let split = controller as? UISplitViewController, split.viewIfLoaded?.window != nil { return split }
            return controller.children.lazy.compactMap(search).first
        }
        return window?.rootViewController.flatMap(search)
    }

    /// El buscador de la lista de notas.
    private func listSearchBar() -> UISearchBar? {
        func search(_ view: UIView) -> UISearchBar? {
            if let bar = view as? UISearchBar, !bar.isHidden, bar.bounds.width > 0 { return bar }
            return view.subviews.lazy.compactMap(search).first
        }
        return window.flatMap(search)
    }

    private func frame(_ view: UIView) -> CGRect { view.convert(view.bounds, to: window) }

    /// El cuadro de texto del editor, esté en la columna o en una hoja.
    private func editor() -> UITextView? {
        func search(_ view: UIView) -> UITextView? {
            if let text = view as? UITextView, text.isEditable { return text }
            return view.subviews.lazy.compactMap(search).first
        }
        return window.flatMap(search)
    }

    private func settle() async { try? await Task.sleep(for: .milliseconds(700)) }

    private func eventually(_ message: String, timeout: Double = 5, _ condition: () -> Bool) async {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition(), Date() < deadline { try? await Task.sleep(for: .milliseconds(50)) }
        XCTAssertTrue(condition(), message)
    }
}
