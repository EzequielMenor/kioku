import SwiftUI

struct TasksView: View {
    @ObservedObject var model: TasksModel
    @EnvironmentObject private var outbox: OutboxModel
    @EnvironmentObject private var workspace: WorkspaceRouter
    @State private var searchPresented = false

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
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !searchPresented { captureButton }
        }
        .searchable(text: $model.filter, isPresented: $searchPresented, prompt: "Filtrar tareas")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu("Opciones de tareas", systemImage: "ellipsis.circle") {
                    Toggle("Mostrar completadas", isOn: $model.showCompleted)
                }
            }
        }
        .task { if model.open == nil { await model.load() } }
    }

    private var captureButton: some View {
        CaptureButton(title: "Captura rápida", systemImage: "square.and.pencil") { workspace.capture = .quickCapture }
    }

    private var list: some View {
        let deleted = outbox.pendingDeletePaths
        let groups = model.groups(overrides: outbox.statusOverrides()).map { group in
            TaskGroup(kind: group.kind, tasks: group.tasks.filter { !deleted.contains($0.path) })
        }.filter { !$0.tasks.isEmpty }
        let today = model.today
        let unsent = outbox.pendingTaskPaths
        return List {
            if let cachedAt = model.cachedAt {
                Section { OfflineBanner(cachedAt: cachedAt) }
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
            }
            if let error = model.error {
                Section { LoadFailureView(error: error) { Task { await model.load() } } }
            }
            ForEach(groups) { group in
                Section {
                    ForEach(group.tasks) { task in
                        HStack(alignment: .top, spacing: 4) {
                            TaskCheckbox(task: task)
                            ItemRow(item: ItemRef(path: task.path, title: task.title, kind: .task, task: task)) {
                                TaskRowView(task: task, today: today, unsent: unsent.contains(task.path))
                            }
                        }
                    }
                } header: {
                    Text("\(group.title) · \(group.tasks.count)")
                        .accessibilityLabel("\(group.title), \(plural(group.tasks.count, "tarea", "tareas"))")
                }
            }
            if groups.isEmpty, model.error == nil { emptyState }
        }
        .scrollContentBackground(.hidden)
        .background(Color.kiokuPaper.ignoresSafeArea())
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
                Text(model.showCompleted ? "No hay tareas pendientes ni completadas." : "Cuéntale a Kio en «Captura rápida» lo que tienes pendiente.")
            }
            .listRowBackground(Color.clear)
        }
    }
}
