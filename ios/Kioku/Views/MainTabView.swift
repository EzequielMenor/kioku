import SwiftUI

/// Cambiar de pestaña conserva la nota y el borrador de Kio. Adjuntar una ruta nunca envía una pregunta.
@MainActor
final class WorkspaceRouter: ObservableObject {
    enum Tab: Hashable, CaseIterable { case today, notes, kio, tasks, agenda }
    enum Panel: String, Identifiable {
        case settings, databases, proposals
        var id: String { rawValue }
    }
    /// Captura rápida natural (todo lo que hace Kio) o alta manual de una nota real.
    enum CaptureRoute: String, Identifiable {
        case quickCapture, newNote
        var id: String { rawValue }
    }

    @Published var selection: Tab = .today
    @Published var panel: Panel?
    /// La base con la que se abre el panel de Bases.
    private(set) var databasePath: String?
    @Published var capture: CaptureRoute?
    @Published var localNoteID: String?
    @Published var librarySection: LibraryModel.Section = .recent
    @Published var searchText = ""
    /// Sube cuando Inicio, Tareas y Agenda deben volver a leer (vuelve la app, vuelve la conexión o se confirma un cambio).
    @Published var refreshSignal = 0
    /// Notas en edición en la ventana, por ruta: mirar otra nota no cierra la edición de la anterior.
    @Published private var editors: [String: NoteEditSession] = [:]
    /// Si el editor de la nota visible va ahora en su columna. La hoja lo consulta al cerrarse, por eso vive aquí.
    var editsInColumn = false
    /// El panel de Kio, al lado de la sección (solo en ancho regular).
    @Published var kioPanel = false
    @Published var kioWantsFocus = false
    @Published var noteExpanded = false
    /// Si la ventana enseña Kio al lado en vez de ir a su sección. Lo fija la vista según el ancho.
    var usesKioPanel = false
    var showsKioPanel: Bool { kioPanel && selection != .kio }
    /// La hoja de Bases lleva la suya aparte.
    @Published var panelEditing: NoteEditSession?
    /// La ficha de una fila (tarea, evento o base), presentada desde la ventana o desde la hoja de Bases.
    @Published var itemSheet: ItemSheetRequest?
    @Published var panelItemSheet: ItemSheetRequest?
    let todayNav = NoteNavigator()
    let kioNav = NoteNavigator()
    let notesNav = NoteNavigator()
    let tasksNav = NoteNavigator()
    let agendaNav = NoteNavigator()
    let basesNav = NoteNavigator()
    private let kio: KioModel

    init(kio: KioModel) { self.kio = kio }

    func navigator(for tab: Tab) -> NoteNavigator {
        switch tab {
        case .today: todayNav
        case .notes: notesNav
        case .kio: kioNav
        case .tasks: tasksNav
        case .agenda: agendaNav
        }
    }

    /// La edición de la nota que se está viendo en la sección actual.
    var editing: NoteEditSession? {
        get { navigator(for: selection).visibleNotePath.flatMap { editors[$0] } }
        set {
            if let newValue { editors[newValue.path] = newValue }
            else if let path = navigator(for: selection).visibleNotePath { editors[path] = nil }
        }
    }

    func editor(for path: String) -> NoteEditSession? { editors[path] }
    func closeEditor(_ path: String) { editors[path] = nil }

    /// Abre Bases; con `path`, ya en esa base.
    func openDatabases(at path: String? = nil) {
        basesNav.path = []
        databasePath = path
        panel = .databases
    }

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
        if usesKioPanel, selection != .kio {
            kioPanel = true
            kioWantsFocus = true
        } else {
            selection = .kio
        }
    }
}

/// La vista conectada de una ventana. Los datos (cola, réplica, borradores y Kio) son de `SessionServices`, comunes a todas;
/// aquí solo vive la navegación y lo que esta ventana está mirando. Todo ello queda por encima del contenedor, así que pasar
/// de pestañas a barra lateral (o al revés) no lo recrea.
struct MainTabView: View {
    @ObservedObject var model: ConnectionModel
    let connection: StoredConnection

    private typealias Tab = WorkspaceRouter.Tab
    @StateObject private var workspace: WorkspaceRouter
    @ObservedObject private var kio: KioModel
    @ObservedObject private var kioLook: KioLookModel
    @StateObject private var library: LibraryModel
    @ObservedObject private var drafts: DraftStore
    @ObservedObject private var synced: SyncedReader
    @ObservedObject private var outbox: OutboxModel
    @StateObject private var today: TodayModel
    @StateObject private var tasks: TasksModel
    @StateObject private var search: SearchModel
    @StateObject private var agenda: AgendaModel
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.horizontalSizeClass) private var widthClass

    /// `workspace` y `agenda` solo se pasan en las pruebas; cada ventana crea los suyos.
    init(model: ConnectionModel, connection: StoredConnection, services: SessionServices,
         workspace: WorkspaceRouter? = nil, agenda: AgendaModel? = nil) {
        self.model = model
        self.connection = connection
        _drafts = ObservedObject(wrappedValue: services.drafts)
        _synced = ObservedObject(wrappedValue: services.synced)
        _outbox = ObservedObject(wrappedValue: services.outbox)
        _kio = ObservedObject(wrappedValue: services.kio)
        _kioLook = ObservedObject(wrappedValue: services.kioLook)
        let reader = services.synced
        let assistant = services.kio
        _workspace = StateObject(wrappedValue: workspace ?? WorkspaceRouter(kio: assistant))
        _library = StateObject(wrappedValue: LibraryModel(reader: reader))
        let cacheTaskNotes: @MainActor ([String]) async -> Void = { paths in await reader.cacheTaskNotes(paths: paths) }
        _today = StateObject(wrappedValue: TodayModel(reader: reader, cacheTaskNotes: cacheTaskNotes))
        _tasks = StateObject(wrappedValue: TasksModel(reader: reader, cacheTaskNotes: cacheTaskNotes))
        _search = StateObject(wrappedValue: SearchModel(reader: reader))
        _agenda = StateObject(wrappedValue: agenda ?? AgendaModel(reader: reader))
    }

    private var layout: ShellLayout { ShellLayout(widthClass) }
    @State private var windowWidth: CGFloat = 0
    @State private var columns: NavigationSplitViewVisibility = .doubleColumn

    var body: some View {
        let expandedNote = workspace.selection == .notes && workspace.noteExpanded && workspace.notesNav.visibleNotePath != nil
        workspace.usesKioPanel = layout == .sidebar && (windowWidth == 0 || windowWidth >= 1000) && !expandedNote
        // Un ZStack y no un Group: las hojas y tareas de abajo deben colgar de una vista que no cambia con el ancho.
        return ZStack {
            switch layout {
            case .tabs: tabs
            case .sidebar: split
            }
        }
        .overlay(alignment: .bottom) {
            if let toast = outbox.toast {
                ToastView(toast: toast, action: toastAction(toast))
                    .padding(.bottom, layout == .tabs ? 64 : 16)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                    .onTapGesture { if toastAction(toast) == nil { outbox.dismissToast() } }
            }
        }
        .animation(.default, value: outbox.toast)
        .sheet(item: Binding(get: { workspace.capture == .quickCapture ? workspace.capture : nil },
                             set: { workspace.capture = $0 })) { _ in
            CaptureSheet().privacyShield()
        }
        .onChange(of: workspace.capture) { _, route in
            if route == .newNote {
                workspace.capture = nil
                workspace.localNoteID = UUID().uuidString.lowercased()
            }
        }
        .fullScreenCover(item: Binding(get: { workspace.localNoteID.map(LocalNotePresentation.init(id:)) },
                                       set: { workspace.localNoteID = $0?.id })) { presentation in
            NoteCreateSheet(id: presentation.id, local: outbox.newNotes.first { $0.id == presentation.id }) { path in
                workspace.searchText = ""
                workspace.librarySection = .recent
                workspace.selection = .notes
                workspace.notesNav.path = path.map { [.note(NoteRoute(path: $0))] } ?? []
                reload()
            }.privacyShield()
        }
        .sheet(item: $workspace.panel, onDismiss: { workspace.panelEditing = nil; workspace.panelItemSheet = nil }) { panel in
            Group {
                switch panel {
                case .settings:
                    NavigationStack {
                        ConnectedView(model: model, connection: connection)
                            .toolbar { Button("Listo") { workspace.panel = nil } }
                    }
                case .databases:
                    stack(workspace.basesNav) {
                        DatabasesView(reader: synced, selecting: workspace.databasePath)
                            .toolbar { Button("Listo") { workspace.panel = nil } }
                    }
                    .noteEditorSheet($workspace.panelEditing)
                    .itemSheet($workspace.panelItemSheet)
                    .environment(\.noteEditorSlot, \.panelEditing)
                    .environment(\.itemSheetSlot, \.panelItemSheet)
                case .proposals:
                    NavigationStack {
                        ProposalsView(model: model)
                            .toolbar { Button("Listo") { workspace.panel = nil } }
                    }
                }
            }
            .privacyShield()
        }
        .modifier(WindowNoteEditor(workspace: workspace, navigator: workspace.navigator(for: workspace.selection),
                                    inline: workspace.selection == .notes))
        .itemSheet($workspace.itemSheet)
        .environmentObject(outbox)
        .environmentObject(workspace)
        .environment(\.kioLook, kioLook)
        .environment(\.drafts, drafts)
        .environment(\.captureConverter, Optional(model.makeCreator(for: connection)))
        .task { await kioLook.refresh() }
        // La comprobación de la conexión vive aquí, no en Ajustes: así un acceso retirado se detecta aunque no abras esa pestaña.
        .task { await model.checkConnection() }
        .task { await outbox.start() }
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
        // «Inicio» y «Tareas» se recargan aquí, y no en sus vistas, para que estén al día aunque se mire otra sección.
        .onChange(of: workspace.refreshSignal) { _, _ in
            if today.output != nil || today.error != nil { Task { await today.load() } }
            Task {
                if tasks.open != nil || tasks.error != nil { await tasks.load() }
                outbox.rowsRepainted()
            }
        }
        .onChange(of: outbox.rowRefresh) { _, _ in reload() }
        .onChange(of: outbox.isOnline) { _, online in
            if online {
                Task { await model.checkConnection() }
                reload()
            }
        }
    }

    private var tabs: some View {
        TabView(selection: $workspace.selection) {
            ForEach(Tab.allCases, id: \.self) { tab in
                section(tab)
                    .tabItem { Label(tab.title, systemImage: tab.symbol) }
                    .badge(tab == .today ? outbox.attentionCount : 0)
                    .tag(tab)
            }
        }
    }

    private var split: some View {
        VisibleNote(navigator: workspace.navigator(for: workspace.selection)) { notePath in
            let narrow = windowWidth > 0 && windowWidth < 760
            let inNotes = workspace.selection == .notes && notePath != nil
            let focused = inNotes && (narrow || workspace.noteExpanded)
            HStack(spacing: 0) {
                sections(visibility: Binding(get: { focused ? .detailOnly : columns }, set: { newValue in
                    guard newValue != .detailOnly, !narrow else { return }
                    if workspace.noteExpanded { workspace.noteExpanded = false }
                    let visible: NavigationSplitViewVisibility = newValue == .all ? .all : .doubleColumn
                    if columns != visible { columns = visible }
                }), action: inNotes ? NoteFocusAction(active: focused, narrow: narrow, toggle: {
                    if narrow {
                        workspace.notesNav.path = []
                    } else {
                        workspace.noteExpanded.toggle()
                    }
                }) : nil)
                if workspace.showsKioPanel && !focused && (windowWidth == 0 || windowWidth >= 1000) {
                    Divider().ignoresSafeArea()
                    kioPanel.frame(width: KioPanelLayout.width(in: windowWidth))
                }
            }
        }
        .background(GeometryReader { space in
            Color.clear.onChange(of: space.size.width, initial: true) { _, width in windowWidth = width }
        })
    }

    private func sections(visibility: Binding<NavigationSplitViewVisibility>, action: NoteFocusAction?) -> some View {
        ZStack {
            // Notas pone la lista entre la barra lateral y la nota. Qué columnas caben a cada ancho lo decide el sistema.
            // La nota va en su propia columna porque NavigationSplitView se apropia de la pila que haya en el detalle.
            if workspace.selection == .notes {
                NavigationSplitView(columnVisibility: visibility) {
                    sidebar
                } content: {
                    notesList
                        .environmentObject(workspace.notesNav)
                        .environment(\.selectsInDetail, true)
                        // Por debajo de esto, el título y los filtros de la lista se cortan.
                        .navigationSplitViewColumnWidth(min: 300, ideal: 340, max: 420)
                } detail: {
                    stack(workspace.notesNav, editsInline: true, hidesFirstBack: true, focusAction: action) { NotePlaceholder() }
                }
            } else {
                NavigationSplitView {
                    sidebar
                } detail: {
                    section(workspace.selection).environment(\.hasSidebar, true)
                }
            }
        }
    }

    /// Kio con su propia pila: las fuentes se abren aquí dentro, sin mover lo que estás viendo.
    private var kioPanel: some View {
        VisibleNote(navigator: workspace.navigator(for: workspace.selection)) { mainNote in
            stack(workspace.kioNav, editsInline: true) {
                KioView(model: kio).toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Ocultar Kio", systemImage: "xmark") { workspace.kioPanel = false }
                    }
                }
            }
            .environment(\.noteOpenElsewhere, mainNote)
            .environment(\.kioWantsFocus, $workspace.kioWantsFocus)
        }
    }

    /// Con un ancho fijo, la barra lateral no cambia de tamaño al entrar y salir de Notas.
    private var sidebar: some View {
        WorkspaceSidebar(workspace: workspace, outbox: outbox).navigationSplitViewColumnWidth(290)
    }

    /// El contenido de cada sección, igual en pestañas y en el detalle. Las columnas propias de una sección en ancho
    /// regular (lista y detalle, o Kio al lado) se añaden aquí.
    @ViewBuilder
    private func section(_ tab: Tab) -> some View {
        switch tab {
        case .today:
            stack(workspace.todayNav) { TodayView(model: today) }
        case .notes:
            stack(workspace.notesNav, editsInline: true) { notesList }
        case .kio:
            stack(workspace.kioNav) { KioView(model: kio) }
        case .tasks:
            stack(workspace.tasksNav) { TasksView(model: tasks) }
        case .agenda:
            stack(workspace.agendaNav) { AgendaView(model: agenda) }
        }
    }

    private var notesList: some View {
        SearchView(model: search, library: library) { workspace.openDatabases() }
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

    private func toastAction(_ toast: OutboxModel.Toast) -> (() -> Void)? {
        if toast.opensInbox {
            return {
                outbox.dismissToast()
                workspace.openInbox()
            }
        }
        return toast.action == nil ? nil : { outbox.performToastAction() }
    }

    private func reload() {
        workspace.refreshSignal += 1
        if workspace.selection == .notes, workspace.notesNav.path.isEmpty {
            Task { await library.refresh(workspace.librarySection) }
        }
    }

    private func stack<Root: View>(_ navigator: NoteNavigator, editsInline: Bool = false, hidesFirstBack: Bool = false,
                                   focusAction: NoteFocusAction? = nil,
                                   @ViewBuilder root: () -> Root) -> some View {
        NoteStack(navigator: navigator, reader: synced, tasks: tasks, editsInline: editsInline,
                   hidesFirstBack: hidesFirstBack, focusAction: focusAction, root: root())
    }
}

private struct LocalNotePresentation: Identifiable {
    let id: String
}

private struct NoteStack<Root: View>: View {
    @ObservedObject var navigator: NoteNavigator
    let reader: SyncedReader
    let tasks: TasksModel
    /// Las notas se editan en su sitio, sin hoja.
    let editsInline: Bool
    /// La pila está al lado de su lista: «atrás» desde la primera nota solo llevaría a un hueco vacío.
    let hidesFirstBack: Bool
    let focusAction: NoteFocusAction?
    let root: Root

    var body: some View {
        NavigationStack(path: $navigator.path) {
            root
                .navigationDestination(for: NoteNavigator.Destination.self) { destination in
                    // Dentro de una columna el destino no hereda lo que se pone sobre la propia pila: sin esto, tocar
                    // un enlace o una fila en una vista apilada del iPad cerraba la app.
                    Group {
                        switch destination {
                        case .note(let route):
                            NoteView(route: route, reader: reader).id(route.path)
                                .environment(\.editsInline, editsInline)
                                .environment(\.noteFocusAction, focusAction)
                                .navigationBarBackButtonHidden(hidesFirstBack && navigator.path.count <= 1)
                        case .graph: NoteGraphView(reader: reader)
                        case .projects: TaskProjectsView(reader: reader)
                        case .project(let path, let title): ProjectTasksView(path: path, title: title, reader: reader, tasks: tasks)
                        }
                    }
                    .environmentObject(navigator)
                }
        }
        .environmentObject(navigator)
    }
}
