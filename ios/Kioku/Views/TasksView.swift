import SwiftUI

struct TasksView: View {
    @ObservedObject var model: TasksModel
    @EnvironmentObject private var outbox: OutboxModel
    @EnvironmentObject private var workspace: WorkspaceRouter
    @Environment(\.captureConverter) private var creator
    @State private var searchPresented = false
    @State private var creatingTask = false

    private var hasSearch: Bool {
        !model.filter.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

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
                if creator != nil {
                    Button { creatingTask = true } label: {
                        Image(systemName: "plus")
                    }
                    .accessibilityLabel("Nueva tarea")
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                NavigationLink("Proyectos", value: NoteNavigator.Destination.projects)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu("Opciones de tareas", systemImage: "ellipsis.circle") {
                    Toggle("Mostrar completadas", isOn: $model.showCompleted)
                }
            }
        }
        .sheet(isPresented: $creatingTask) {
            if let creator {
                TaskFormSheet(mode: .create, client: creator) {
                    workspace.refreshSignal += 1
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
                if group.kind == .later, !hasSearch {
                    Section {
                        DisclosureGroup(isExpanded: $model.laterExpanded) {
                            TaskMonthRows(months: group.months, today: today, unsent: unsent)
                        } label: {
                            groupTitle(group)
                        }
                    }
                } else {
                    Section {
                        if group.kind == .later {
                            TaskMonthRows(months: group.months, today: today, unsent: unsent)
                        } else {
                            TaskRows(tasks: group.tasks, today: today, unsent: unsent)
                        }
                    } header: {
                        groupTitle(group)
                    }
                }
            }
            if groups.isEmpty, model.error == nil { emptyState }
        }
        .scrollContentBackground(.hidden)
        .background(Color.kiokuPaper.ignoresSafeArea())
        .refreshable { await model.load() }
    }

    private func groupTitle(_ group: TaskGroup) -> some View {
        Text("\(group.title) · \(group.tasks.count)")
            .accessibilityLabel("\(group.title), \(plural(group.tasks.count, "tarea", "tareas"))")
    }

    @ViewBuilder
    private var emptyState: some View {
        if hasSearch {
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
                Text(model.showCompleted ? "No hay tareas pendientes ni completadas." : "Cuéntale a Kio en «Captura rápida» lo que tienes pendiente o crea una tarea aquí.")
            } actions: {
                if creator != nil {
                    Button("Nueva tarea") { creatingTask = true }
                        .buttonStyle(.borderedProminent)
                }
            }
            .listRowBackground(Color.clear)
        }
    }
}

private struct TaskMonthRows: View {
    let months: [TaskGroup.Month]
    let today: String
    let unsent: Set<String>

    var body: some View {
        ForEach(months) { month in
            Text(month.title)
                .font(.subheadline.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
            TaskRows(tasks: month.tasks, today: today, unsent: unsent)
        }
    }
}

private struct TaskRows: View {
    let tasks: [TaskItem]
    let today: String
    let unsent: Set<String>

    var body: some View {
        ForEach(tasks) { task in
            HStack(alignment: .top, spacing: 4) {
                TaskCheckbox(task: task)
                ItemRow(item: ItemRef(path: task.path, title: task.title, kind: .task, task: task)) {
                    TaskRowView(task: task, today: today, unsent: unsent.contains(task.path))
                }
            }
        }
    }
}

struct TaskProjectsView: View {
    @StateObject private var library: LibraryModel
    @EnvironmentObject private var outbox: OutboxModel
    @EnvironmentObject private var workspace: WorkspaceRouter

    init(reader: SyncedReader) {
        _library = StateObject(wrappedValue: LibraryModel(reader: reader))
    }

    var body: some View {
        let projects = library.notes(in: .projects).filter { !outbox.pendingDeletePaths.contains($0.path) }
        Group {
            if let error = library.error {
                FullScreenFailure(error: error) { await reload() }
            } else if projects.isEmpty && library.isLoading {
                LoadingView()
            } else {
                List {
                    if projects.isEmpty {
                        ContentUnavailableView("Sin proyectos", systemImage: "folder")
                            .listRowBackground(Color.clear)
                    }
                    ForEach(projects) { project in
                        NavigationLink(value: NoteNavigator.Destination.project(path: project.path, title: project.title)) {
                            LibraryRow(title: project.title, detail: project.excerpt ?? project.path)
                        }
                    }
                }
                .scrollContentBackground(.hidden)
                .refreshable { await reload() }
            }
        }
        .background(Color.kiokuPaper.ignoresSafeArea())
        .navigationTitle("Proyectos")
        .task(id: workspace.refreshSignal) { await reload() }
    }

    private func reload() async { await library.refresh(.projects) }
}

struct ProjectTasksView: View {
    let title: String
    @ObservedObject var tasks: TasksModel
    @StateObject private var note: NoteModel
    @EnvironmentObject private var outbox: OutboxModel
    @EnvironmentObject private var navigator: NoteNavigator
    @EnvironmentObject private var workspace: WorkspaceRouter

    init(path: String, title: String, reader: any KiokuReader, tasks: TasksModel) {
        self.title = title
        self.tasks = tasks
        _note = StateObject(wrappedValue: NoteModel(route: NoteRoute(path: path), reader: reader))
    }

    var body: some View {
        Group {
            if let project = note.output {
                detail(project)
            } else if let error = note.error {
                FullScreenFailure(error: error) { await note.load() }
            } else {
                LoadingView()
            }
        }
        .background(Color.kiokuPaper.ignoresSafeArea())
        .navigationTitle(note.output?.title ?? title)
        .task(id: workspace.refreshSignal) {
            await note.load()
            if tasks.open == nil && !tasks.isLoading { await tasks.load() }
        }
    }

    private func detail(_ project: NoteContent) -> some View {
        let deleted = outbox.pendingDeletePaths
        let groups = tasks.groups(overrides: outbox.statusOverrides(), projectPath: project.path).map { group in
            TaskGroup(kind: group.kind, tasks: group.tasks.filter { !deleted.contains($0.path) })
        }.filter { !$0.tasks.isEmpty }
        let layout = TaskGrouping.projectLayout(groups)
        let objective = project.projectObjective
        let unsent = outbox.pendingTaskPaths
        return List {
            if let cachedAt = note.cachedAt ?? tasks.cachedAt {
                Section { OfflineBanner(cachedAt: cachedAt) }
                    .listRowBackground(Color.clear)
            }
            if !objective.isEmpty {
                Section("Objetivo") {
                    MarkdownView(blocks: objective)
                        .environment(\.openURL, OpenURLAction { url in
                            switch LinkPolicy.route(for: url) {
                            case .note(let target):
                                Task { if case .found(let path) = await note.resolve(target: target) { navigator.open(path) } }
                                return .handled
                            case .system: return .systemAction
                            case .discard: return .discarded
                            }
                        })
                }
            }
            if let error = tasks.error {
                Section { LoadFailureView(error: error) { Task { await tasks.load() } } }
            }
            if let next = layout.next {
                Section("Siguiente paso") {
                    TaskRows(tasks: [next], today: tasks.today, unsent: unsent)
                }
            }
            if !layout.pending.isEmpty || layout.next == nil {
                Section("Pendientes") {
                    if tasks.open == nil, tasks.error == nil {
                        ProgressView()
                    } else if layout.pending.isEmpty, tasks.error == nil {
                        Text("No hay tareas pendientes.").foregroundStyle(.secondary)
                    } else {
                        TaskRows(tasks: layout.pending, today: tasks.today, unsent: unsent)
                    }
                }
            }
            if let later = layout.later {
                Section(later.title) { TaskMonthRows(months: later.months, today: tasks.today, unsent: unsent) }
            }
            Section {
                NavigationLink(value: NoteNavigator.Destination.note(note.route)) {
                    Label("Abrir nota del proyecto", systemImage: "doc.text")
                }
            }
        }
        .scrollContentBackground(.hidden)
        .refreshable {
            async let reloadNote: () = note.load()
            async let reloadTasks: () = tasks.load()
            _ = await (reloadNote, reloadTasks)
        }
    }
}
