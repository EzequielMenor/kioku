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

        // Cambiar de nota en la lista y volver.
        shell.workspace.notesNav.open(second.path, replacing: true)
        await eventually("la otra nota se lee") { self.editor() == nil }
        shell.workspace.notesNav.open(first.path, replacing: true)
        await eventually("vuelve en edición") { self.editor() != nil }
        XCTAssertEqual(editor()?.text, "Hola\na medias")
        XCTAssertEqual(editor()?.selectedRange, NSRange(location: 2, length: 3))

        // A compacto: el mismo trabajo, ahora en la hoja de siempre.
        resize(width: 390, .compact)
        await eventually("hoja en compacto") { self.presented != nil && self.editor() != nil }
        await settle()
        XCTAssertEqual(editor()?.text, "Hola\na medias")
        XCTAssertEqual(editor()?.selectedRange, NSRange(location: 2, length: 3))
        XCTAssertEqual(shell.workspace.notesNav.path, [.note(first)])

        // Y de vuelta a las columnas.
        resize(width: 1366, .regular)
        await eventually("editor en el detalle otra vez") { self.presented == nil && self.editor() != nil }
        await settle()
        XCTAssertNotNil(shell.workspace.editor(for: first.path), "cerrar la hoja al ensanchar no termina la edición")
        XCTAssertEqual(editor()?.text, "Hola\na medias")
        XCTAssertEqual(editor()?.selectedRange, NSRange(location: 2, length: 3))
        XCTAssertEqual(shell.services.drafts.draft(DraftStore.Key.edit(first.path))?.text, "Hola\na medias")
    }

    // MARK: - Apoyo

    private struct Shell {
        let workspace: WorkspaceRouter
        let services: SessionServices
    }

    private func session(_ path: String) -> NoteEditSession {
        NoteEditSession(path: path, title: "Idea", text: "Hola\n", baseHash: String(repeating: "a", count: 64),
                        pendingID: nil, save: { _, _ in })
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
