import SwiftUI

struct TasksView: View {
    @ObservedObject var model: TasksModel
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            if model.open != nil {
                list
            } else if let error = model.error {
                FullScreenFailure(error: error) { await model.load() }
            } else {
                LoadingView()
            }
        }
        .navigationTitle("Tareas")
        .searchable(text: $model.filter, prompt: "Filtrar tareas")
        .task { if model.open == nil { await model.load() } }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, model.open != nil { Task { await model.load() } }
        }
    }

    private var list: some View {
        let groups = model.groups
        let today = model.today
        return List {
            if let error = model.error {
                Section { LoadFailureView(error: error) { Task { await model.load() } } }
            }
            ForEach(groups) { group in
                Section {
                    ForEach(group.tasks) { task in
                        NavigationLink(value: NoteRoute(path: task.path)) { TaskRowView(task: task, today: today) }
                    }
                } header: {
                    Text("\(group.title) · \(group.tasks.count)")
                        .accessibilityLabel("\(group.title), \(plural(group.tasks.count, "tarea", "tareas"))")
                }
            }
            if groups.isEmpty, model.error == nil { emptyState }
            Section {
                Toggle("Mostrar completadas", isOn: $model.showCompleted)
            }
        }
        .refreshable { await model.load() }
    }

    @ViewBuilder
    private var emptyState: some View {
        if !model.filter.trimmingCharacters(in: .whitespaces).isEmpty {
            ContentUnavailableView {
                Label("Nada coincide", systemImage: "line.3.horizontal.decrease")
            } description: {
                Text("Ninguna tarea tiene «\(model.filter)». Prueba con otra palabra.")
            }
            .listRowBackground(Color.clear)
        } else {
            ContentUnavailableView {
                Label("Sin tareas", systemImage: "checklist")
            } description: {
                Text(model.showCompleted ? "No hay tareas pendientes ni completadas." : "No tienes tareas pendientes. Las que crees en el Mac aparecerán aquí.")
            }
            .listRowBackground(Color.clear)
        }
    }
}
