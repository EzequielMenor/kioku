import SwiftUI

/// Cambiar de pestaña conserva la nota y el borrador de Kio. Adjuntar una ruta nunca envía una pregunta.
@MainActor
final class WorkspaceRouter: ObservableObject {
    enum Tab: Hashable { case today, notes, kio, tasks, agenda }
    enum Panel: String, Identifiable {
        case settings, databases
        var id: String { rawValue }
    }
    /// Captura rápida natural (todo lo que hace Kio) o alta manual de una nota real.
    enum CaptureRoute: String, Identifiable {
        case quickCapture, newNote
        var id: String { rawValue }
    }

    @Published var selection: Tab = .today
    @Published var panel: Panel?
    @Published var capture: CaptureRoute?
    @Published var librarySection: LibraryModel.Section = .recent
    @Published var searchText = ""
    /// Sube cuando Hoy, Tareas y Agenda deben volver a leer (vuelve la app, vuelve la conexión o se confirma un cambio).
    @Published var refreshSignal = 0
    let kioNav = NoteNavigator()
    let notesNav = NoteNavigator()
    private let kio: KioModel

    init(kio: KioModel) { self.kio = kio }

    func openInbox() {
        searchText = ""
        librarySection = .inbox
        notesNav.path = []
        selection = .notes
    }

    func ask(about path: String? = nil) {
        if let path {
            guard KiokuEndpoint.isValidNotePath(path) else { return }
            kio.attach(path: path)
        }
        panel = nil
        kioNav.path = []
        selection = .kio
    }
}

struct MainTabView: View {
    @ObservedObject var model: ConnectionModel
    let connection: StoredConnection

    private typealias Tab = WorkspaceRouter.Tab
    @StateObject private var workspace: WorkspaceRouter
    @StateObject private var kio: KioModel
    @StateObject private var kioLook: KioLookModel
    @StateObject private var library: LibraryModel
    @StateObject private var drafts: DraftStore
    @StateObject private var synced: SyncedReader
    @StateObject private var outbox: OutboxModel
    @StateObject private var today: TodayModel
    @StateObject private var tasks: TasksModel
    @StateObject private var search: SearchModel
    @StateObject private var todayNav = NoteNavigator()
    @StateObject private var tasksNav = NoteNavigator()
    @StateObject private var agendaNav = NoteNavigator()
    @StateObject private var basesNav = NoteNavigator()
    @Environment(\.scenePhase) private var scenePhase

    init(model: ConnectionModel, connection: StoredConnection, localData: LocalDataStore) {
        self.model = model
        self.connection = connection
        // Réplica de lectura y cola de cambios comparten el almacén seguro de esta vinculación (su propio directorio).
        let files = localData.makeFiles(storageID: connection.storageID)
        _drafts = StateObject(wrappedValue: DraftStore(files: files))
        let replica = ReplicaStore(files: files)
        let reader = SyncedReader(connection: model, replica: replica)
        let assistant = KioModel(connection: model)
        _workspace = StateObject(wrappedValue: WorkspaceRouter(kio: assistant))
        _kio = StateObject(wrappedValue: assistant)
        _kioLook = StateObject(wrappedValue: KioLookModel(connection: model, origin: connection.origin))
        _library = StateObject(wrappedValue: LibraryModel(reader: reader))
        let session = model.sessionToken
        let queue = ChangeQueue(files: files, transport: model.makeChangeTransport(for: connection), session: session,
                                noteStore: { path, snapshot in await replica.storeBase(path: path, text: snapshot.text, hash: snapshot.hash) })
        _synced = StateObject(wrappedValue: reader)
        _outbox = StateObject(wrappedValue: OutboxModel(queue: queue, replica: replica,
                                                       session: session,
                                                       noteBase: { path in await replica.noteBase(path: path) },
                                                       onUnauthorized: { [weak model] in model?.accessRevoked(for: connection) }))
        let cacheTaskNotes: @MainActor ([String]) async -> Void = { paths in await reader.cacheTaskNotes(paths: paths) }
        _today = StateObject(wrappedValue: TodayModel(reader: reader, cacheTaskNotes: cacheTaskNotes))
        _tasks = StateObject(wrappedValue: TasksModel(reader: reader, cacheTaskNotes: cacheTaskNotes))
        _search = StateObject(wrappedValue: SearchModel(reader: reader))
    }

    var body: some View {
        TabView(selection: $workspace.selection) {
            stack(todayNav) { TodayView(model: today) }
                .tabItem { Label("Hoy", systemImage: "sun.max") }
                .badge(outbox.attentionCount)
                .tag(Tab.today)
            stack(workspace.notesNav) {
                SearchView(model: search, library: library) {
                    basesNav.path = []
                    workspace.panel = .databases
                }
            }
            .tabItem { Label("Notas", systemImage: "book.closed") }
            .tag(Tab.notes)
            stack(workspace.kioNav) { KioView(model: kio) }
                .tabItem { Label("Kio", systemImage: "bubble.left.and.bubble.right") }
                .tag(Tab.kio)
            stack(tasksNav) { TasksView(model: tasks) }
                .tabItem { Label("Tareas", systemImage: "checklist") }
                .tag(Tab.tasks)
            stack(agendaNav) { AgendaView(reader: synced) }
                .tabItem { Label("Agenda", systemImage: "calendar") }
                .tag(Tab.agenda)
        }
        .overlay(alignment: .bottom) {
            if let toast = outbox.toast {
                ToastView(toast: toast, action: toast.action == nil ? nil : { outbox.performToastAction() })
                    .padding(.bottom, 64)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                    .onTapGesture { if toast.action == nil { outbox.dismissToast() } }
            }
        }
        .animation(.default, value: outbox.toast)
        .sheet(item: Binding(get: { workspace.capture == .quickCapture ? workspace.capture : nil },
                             set: { workspace.capture = $0 })) { _ in
            CaptureSheet().privacyShield()
        }
        .fullScreenCover(item: Binding(get: { workspace.capture == .newNote ? workspace.capture : nil },
                                       set: { workspace.capture = $0 })) { _ in
            NoteCreateSheet(creator: model.makeCreator(for: connection)) { path in
                workspace.searchText = ""
                workspace.librarySection = .recent
                workspace.notesNav.path = [.note(NoteRoute(path: path))]
                workspace.selection = .notes
                reload()
            }
            .privacyShield()
        }
        .sheet(item: $workspace.panel) { panel in
            Group {
                switch panel {
                case .settings:
                    NavigationStack {
                        ConnectedView(model: model, connection: connection)
                            .toolbar { Button("Listo") { workspace.panel = nil } }
                    }
                case .databases:
                    stack(basesNav) {
                        DatabasesView(reader: synced)
                            .toolbar { Button("Listo") { workspace.panel = nil } }
                    }
                }
            }
            .privacyShield()
        }
        .environmentObject(outbox)
        .environmentObject(workspace)
        .environment(\.kioLook, kioLook)
        .environment(\.drafts, drafts)
        .task { await kioLook.refresh() }
        // La comprobación de la conexión vive aquí, no en Ajustes: así un acceso retirado se detecta aunque no abras esa pestaña.
        .task { await model.checkConnection() }
        .task { await outbox.start() }
        // Al retirar el acceso (desconexión o 401) lo primero es parar los envíos y cancelar lo que esté en vuelo.
        .onAppear {
            model.setSessionStop { [weak queueModel = outbox, weak assistant = kio] in
                queueModel?.stop()
                assistant?.stop()
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                Task { await model.checkConnection() }
                Task { await kioLook.refresh() }
                outbox.appBecameActive()
                reload()
            }
        }
        // Mientras la app está abierta y el Mac no responde (o se ve una copia), se reintenta solo hasta recuperarlo.
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await recoveryLoop()
        }
        // Cuando el Mac confirma un cambio, o vuelve la red tras enseñar una copia, se recarga lo que se ve.
        .onChange(of: outbox.appliedCount) { _, _ in reload() }
        .onChange(of: kio.revision) { _, _ in reload() }
        .onChange(of: outbox.rowRefresh) { _, _ in reload() }
        .onChange(of: outbox.isOnline) { _, online in
            if online {
                Task { await model.checkConnection() }
                reload()
            }
        }
    }

    /// Si el Mac estaba apagado o dormido, se reintenta con espera creciente y, en cuanto vuelve, se recarga lo visible.
    private func recoveryLoop() async {
        var delay: Double = 2
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(delay))
            if Task.isCancelled { return }
            if model.health != .connected {
                await model.checkConnection()
                if model.health == .connected { reload() }
                delay = model.health == .connected ? 5 : min(delay * 1.5, 15)
            } else if today.cachedAt != nil || tasks.cachedAt != nil || library.isOffline {
                reload()
                delay = min(delay * 1.5, 30)
            } else {
                delay = min(delay * 1.5, 30)
            }
        }
    }

    private func reload() {
        workspace.refreshSignal += 1
        if workspace.selection == .notes, workspace.notesNav.path.isEmpty {
            Task { await library.refresh(workspace.librarySection) }
        }
        Task {
            if today.output != nil || today.error != nil { await today.load() }
            if tasks.open != nil || tasks.error != nil { await tasks.load() }
            outbox.rowsRepainted()
        }
    }

    private func stack<Root: View>(_ navigator: NoteNavigator, @ViewBuilder root: () -> Root) -> some View {
        NoteStack(navigator: navigator, reader: synced, tasks: tasks, root: root())
    }
}

private struct NoteStack<Root: View>: View {
    @ObservedObject var navigator: NoteNavigator
    let reader: SyncedReader
    let tasks: TasksModel
    let root: Root

    var body: some View {
        NavigationStack(path: $navigator.path) {
            root
                .navigationDestination(for: NoteNavigator.Destination.self) { destination in
                    switch destination {
                    case .note(let route): NoteView(route: route, reader: reader)
                    case .graph: NoteGraphView(reader: reader)
                    case .projects: TaskProjectsView(reader: reader)
                    case .project(let path, let title): ProjectTasksView(path: path, title: title, reader: reader, tasks: tasks)
                    }
                }
        }
        .environmentObject(navigator)
    }
}
