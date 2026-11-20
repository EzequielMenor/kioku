import SwiftUI

/// Las cuatro pestañas de la app conectada. Cada una tiene su propia pila de navegación para abrir notas.
struct MainTabView: View {
    @ObservedObject var model: ConnectionModel
    let connection: StoredConnection

    private enum Tab: Hashable { case today, tasks, search, settings }

    @State private var selection: Tab = .today
    @StateObject private var today: TodayModel
    @StateObject private var tasks: TasksModel
    @StateObject private var search: SearchModel
    @StateObject private var todayNav = NoteNavigator()
    @StateObject private var tasksNav = NoteNavigator()
    @StateObject private var searchNav = NoteNavigator()
    @Environment(\.scenePhase) private var scenePhase

    init(model: ConnectionModel, connection: StoredConnection) {
        self.model = model
        self.connection = connection
        _today = StateObject(wrappedValue: TodayModel(reader: model))
        _tasks = StateObject(wrappedValue: TasksModel(reader: model))
        _search = StateObject(wrappedValue: SearchModel(reader: model))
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
                .tag(Tab.settings)
        }
        // La comprobación de la conexión vive aquí, no en Ajustes: así un acceso retirado se detecta aunque no abras esa pestaña.
        .task { await model.checkConnection() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await model.checkConnection() } }
        }
    }

    private func stack<Root: View>(_ navigator: NoteNavigator, @ViewBuilder root: () -> Root) -> some View {
        NavigationStack(path: Binding(get: { navigator.path }, set: { navigator.path = $0 })) {
            root()
                .navigationDestination(for: NoteRoute.self) { route in
                    NoteView(route: route, reader: model)
                }
        }
        .environmentObject(navigator)
    }
}
