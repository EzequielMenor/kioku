import SwiftUI

/// Las cuatro pestañas de la app conectada. Cada una tiene su propia pila de navegación para abrir notas.
struct MainTabView: View {
    @ObservedObject var model: ConnectionModel
    let connection: StoredConnection

    private enum Tab: Hashable { case today, tasks, search, settings }

    @State private var selection: Tab = .today
    @StateObject private var synced: SyncedReader
    @StateObject private var outbox: OutboxModel
    @StateObject private var today: TodayModel
    @StateObject private var tasks: TasksModel
    @StateObject private var search: SearchModel
    @StateObject private var todayNav = NoteNavigator()
    @StateObject private var tasksNav = NoteNavigator()
    @StateObject private var searchNav = NoteNavigator()
    @Environment(\.scenePhase) private var scenePhase

    init(model: ConnectionModel, connection: StoredConnection, localData: LocalDataStore) {
        self.model = model
        self.connection = connection
        // Réplica de lectura y cola de cambios comparten el almacén seguro de esta vinculación (su propio directorio).
        let files = localData.makeFiles(storageID: connection.storageID)
        let replica = ReplicaStore(files: files)
        let reader = SyncedReader(connection: model, replica: replica)
        let session = model.sessionToken
        let queue = ChangeQueue(files: files, transport: model.makeChangeTransport(for: connection), session: session)
        _synced = StateObject(wrappedValue: reader)
        _outbox = StateObject(wrappedValue: OutboxModel(queue: queue, replica: replica,
                                                       session: session,
                                                       noteBase: { path in await replica.noteBase(path: path) },
                                                       onUnauthorized: { [weak model] in model?.accessRevoked(for: connection) }))
        _today = StateObject(wrappedValue: TodayModel(reader: reader))
        _tasks = StateObject(wrappedValue: TasksModel(reader: reader))
        _search = StateObject(wrappedValue: SearchModel(reader: reader))
    }

    var body: some View {
        TabView(selection: $selection) {
            stack(todayNav) { TodayView(model: today) }
                .tabItem { Label("Hoy", systemImage: "sun.max") }
                .tag(Tab.today)
            stack(tasksNav) { TasksView(model: tasks) }
                .tabItem { Label("Tareas", systemImage: "checklist") }
                .tag(Tab.tasks)
            stack(searchNav) { SearchView(model: search) }
                .tabItem { Label("Buscar", systemImage: "magnifyingglass") }
                .tag(Tab.search)
            NavigationStack { ConnectedView(model: model, connection: connection) }
                .tabItem { Label("Ajustes", systemImage: "gearshape") }
                .badge(outbox.attentionCount)
                .tag(Tab.settings)
        }
        .environmentObject(outbox)
        .overlay(alignment: .bottom) {
            if let toast = outbox.toast {
                ToastView(toast: toast)
                    .padding(.bottom, 64)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                    .onTapGesture { outbox.dismissToast() }
            }
        }
        .animation(.default, value: outbox.toast)
        .sheet(isPresented: $outbox.isCapturePresented) {
            CaptureSheet().environmentObject(outbox)
        }
        // La comprobación de la conexión vive aquí, no en Ajustes: así un acceso retirado se detecta aunque no abras esa pestaña.
        .task { await model.checkConnection() }
        .task { await outbox.start() }
        // Al retirar el acceso (desconexión o 401) lo primero es parar los envíos y cancelar lo que esté en vuelo.
        .onAppear { model.setSessionStop { [weak outbox] in outbox?.stop() } }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                Task { await model.checkConnection() }
                outbox.appBecameActive()
            }
        }
        // Cuando el Mac confirma un cambio, o vuelve la red tras enseñar una copia, se recarga lo que se ve.
        .onChange(of: outbox.appliedCount) { _, _ in reload() }
        .onChange(of: outbox.rowRefresh) { _, _ in reload() }
        .onChange(of: outbox.isOnline) { _, online in
            if online, today.cachedAt != nil || tasks.cachedAt != nil { reload() }
        }
    }

    private func reload() {
        Task {
            if today.output != nil { await today.load() }
            if tasks.open != nil { await tasks.load() }
            outbox.rowsRepainted()
        }
    }

    private func stack<Root: View>(_ navigator: NoteNavigator, @ViewBuilder root: () -> Root) -> some View {
        NavigationStack(path: Binding(get: { navigator.path }, set: { navigator.path = $0 })) {
            root()
                .navigationDestination(for: NoteRoute.self) { route in
                    NoteView(route: route, reader: synced)
                }
        }
        .environmentObject(navigator)
    }
}
