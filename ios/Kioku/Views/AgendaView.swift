import SwiftUI

struct AgendaView: View {
    @StateObject private var model: AgendaModel
    @EnvironmentObject private var workspace: WorkspaceRouter
    @EnvironmentObject private var outbox: OutboxModel
    @Environment(\.scenePhase) private var scenePhase

    init(reader: any KiokuReader) {
        _model = StateObject(wrappedValue: AgendaModel(reader: reader))
    }

    private var retryKey: String {
        let needsRetry = model.cachedAt != nil || (model.data == nil && model.error != nil)
        return "\(needsRetry)-\(scenePhase == .active)"
    }

    var body: some View {
        List {
            Section {
                dateBar
            }
            if let cachedAt = model.cachedAt {
                Section { OfflineBanner(cachedAt: cachedAt) }
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
            }
            if let error = model.error {
                Section { LoadFailureView(error: error) { Task { await model.load() } } }
            }
            if let data = model.data {
                let entries = data.items.filter { !outbox.pendingDeletePaths.contains($0.path) }
                let tasks = model.tasks.filter { !outbox.pendingDeletePaths.contains($0.path) }
                if entries.isEmpty && tasks.isEmpty {
                    ContentUnavailableView("Día tranquilo", systemImage: "calendar", description: Text("No hay eventos ni tareas para esta fecha."))
                        .listRowBackground(Color.clear)
                }
                Section {
                    ForEach(entries) { entry in
                        ItemRow(item: ItemRef(path: entry.path, title: entry.title,
                                              kind: entry.kind == "event" ? .event : .block,
                                              detail: model.detail(for: entry))) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(entry.title).font(.headline)
                                Label(model.detail(for: entry), systemImage: entry.kind == "event" ? "calendar" : "clock")
                                    .font(.subheadline).foregroundStyle(.secondary)
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                } header: {
                    Text(ISODay.human(model.dayKey).capitalizedFirst)
                }
                if !tasks.isEmpty {
                    Section("Tareas") {
                        ForEach(tasks) { task in
                            ItemRow(item: ItemRef(path: task.path, title: task.title, kind: .task, task: task)) {
                                Label(task.title, systemImage: "checklist")
                            }
                        }
                    }
                }
            } else if model.isLoading || model.error == nil {
                Section {
                    ProgressView("Cargando…")
                        .frame(maxWidth: .infinity)
                        .accessibilityLabel("Cargando el día")
                }
                .listRowBackground(Color.clear)
            }
        }
        .scrollContentBackground(.hidden)
        .background(Color.kiokuPaper.ignoresSafeArea())
        .refreshable { await model.load() }
        .navigationTitle("Agenda")
        .task(id: model.dayKey) { await model.load() }
        .onChange(of: workspace.refreshSignal) { _, _ in Task { await model.load() } }
        .task(id: retryKey) { await retryWhileNeeded() }
    }

    private var dateBar: some View {
        HStack(spacing: 8) {
            Button("Anterior", systemImage: "chevron.left") { model.moveDay(by: -1) }
                .labelStyle(.iconOnly)
                .accessibilityLabel("Día anterior")
            DatePicker("Día", selection: $model.selectedDate, displayedComponents: .date)
                .datePickerStyle(.compact)
                .labelsHidden()
                .frame(maxWidth: .infinity, alignment: .leading)
            Button("Hoy") { model.selectToday() }
                .disabled(model.dayKey == AgendaModel.key(Date()))
            Button("Siguiente", systemImage: "chevron.right") { model.moveDay(by: 1) }
                .labelStyle(.iconOnly)
                .accessibilityLabel("Día siguiente")
        }
        .buttonStyle(.borderless)
    }

    /// Si se está viendo la copia de un día (o falló la carga), se reintenta solo con espera creciente hasta recuperar el Mac.
    private func retryWhileNeeded() async {
        guard scenePhase == .active, model.cachedAt != nil || (model.data == nil && model.error != nil) else { return }
        var delay: Double = 2
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(delay))
            if Task.isCancelled { return }
            await model.load()
            if model.cachedAt == nil && model.error == nil { return }
            delay = min(delay * 1.5, 30)
        }
    }
}
