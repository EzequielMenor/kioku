import SwiftUI
import UIKit

/// Alta y edición de tareas. Necesita conexión y no pasa por la cola: el alta o la edición se envían directo al Mac
/// y, si no hay confirmación, se pide comprobar el resultado antes de repetir.
struct TaskFormSheet: View {
    @Environment(\.dismiss) private var dismiss
    @StateObject private var model: TaskFormModel
    private let onSaved: () -> Void
    @FocusState private var titleFocused: Bool
    @State private var confirmReload = false

    init(mode: TaskFormModel.Mode, client: CreationClient, onSaved: @escaping () -> Void) {
        _model = StateObject(wrappedValue: TaskFormModel(mode: mode, client: client))
        self.onSaved = onSaved
    }

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
                Form {
                    loadSection
                    Section("Título") {
                        TextField("Título de la tarea", text: $model.title)
                            .focused($titleFocused)
                            .submitLabel(.done)
                            .disabled(model.saving)
                    }
                    Section("Vencimiento") {
                        Toggle("Con vencimiento", isOn: dueToggle)
                            .disabled(model.saving || !model.loaded)
                        if let due = model.due {
                            DatePicker("Fecha", selection: dueBinding(due), displayedComponents: .date)
                                .disabled(model.saving)
                        }
                    }
                    Section("Prioridad") {
                        Picker("Prioridad", selection: $model.priority) {
                            Text("Sin prioridad").tag(Int?.none)
                            Text("Alta").tag(Int?.some(1))
                            Text("Media").tag(Int?.some(2))
                            Text("Baja").tag(Int?.some(3))
                        }
                        .disabled(model.saving || !model.loaded)
                    }
                    projectSection
                    statusSection
                }
                .scrollContentBackground(.hidden)
                .background(Color.kiokuPage)
                .navigationTitle(model.navigationTitle)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancelar") { dismiss() }
                            .disabled(model.saving)
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button(model.saving ? "Guardando…" : "Guardar") { Task { await save(proxy: proxy) } }
                            .fontWeight(.semibold)
                            .disabled(!model.canSave)
                    }
                }
                .task {
                    await model.load()
                    guard !model.isEditing, !Task.isCancelled else { return }
                    try? await Task.sleep(for: .milliseconds(150))
                    titleFocused = true
                }
                .interactiveDismissDisabled(model.saving)
            }
        }
        .privacyShield()
        .alert("¿Recargar desde el Mac?", isPresented: $confirmReload) {
            Button("Recargar y perder cambios", role: .destructive) {
                confirmReload = false
                Task { await model.load() }
            }
            Button("Cancelar", role: .cancel) { confirmReload = false }
        } message: {
            Text(model.reloadWarning ?? "Se perderán los cambios sin guardar y se verá la versión del Mac.")
        }
    }

    @ViewBuilder
    private var loadSection: some View {
        if let error = model.loadError {
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    Label("No se pudo cargar", systemImage: "wifi.exclamationmark")
                        .font(.headline)
                        .foregroundStyle(.orange)
                    Text(error)
                        .font(.subheadline)
                        .fixedSize(horizontal: false, vertical: true)
                    Button("Reintentar") { Task { await model.load() } }
                        .buttonStyle(.bordered)
                        .disabled(model.isLoading)
                }
            }
        } else if model.isLoading, !model.loaded {
            Section {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Cargando…")
                }
            }
        }
    }

    @ViewBuilder
    private var projectSection: some View {
        Section("Proyecto") {
            if model.isLoading, model.projects.isEmpty, !model.loaded {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Cargando proyectos…")
                }
            } else {
                Picker("Proyecto", selection: $model.projectPath) {
                    Text("Sin proyecto").tag(String?.none)
                    if let current = model.projectPath, !model.projects.contains(where: { $0.path == current }) {
                        Text(NoteName.title(fromPath: current)).tag(String?.some(current))
                    }
                    ForEach(model.projects) { project in
                        Text(project.title).tag(String?.some(project.path))
                    }
                }
                .disabled(model.saving || !model.loaded)
            }
        }
    }

    private var statusSection: some View {
        Section {
            VStack(alignment: .leading, spacing: 8) {
                if model.needsRetryConfirmation {
                    Text(model.saveError ?? "")
                        .font(.footnote)
                        .foregroundStyle(.red)
                        .fixedSize(horizontal: false, vertical: true)
                    Button(model.retryConfirmationTitle) { model.allowRetry() }
                        .font(.subheadline)
                } else if model.needsReload {
                    Text(model.saveError ?? "")
                        .font(.footnote)
                        .foregroundStyle(.red)
                        .fixedSize(horizontal: false, vertical: true)
                    Button("Recargar desde el Mac") { requestReload() }
                        .font(.subheadline)
                        .disabled(model.isLoading)
                } else if let error = model.saveError {
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(.red)
                        .fixedSize(horizontal: false, vertical: true)
                } else if let validation = model.validationMessage {
                    Text(validation)
                        .font(.footnote)
                        .foregroundStyle(model.trimmedTitle.isEmpty ? Color.secondary : Color.red)
                        .fixedSize(horizontal: false, vertical: true)
                } else {
                    Text(TaskFormModel.connectionHint)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .id("taskStatus")
        }
        .listRowBackground(Color.kiokuPage)
        .disabled(model.saving)
    }

    private var dueToggle: Binding<Bool> {
        Binding(
            get: { model.due != nil },
            set: { isOn in
                if isOn {
                    if model.due == nil { model.due = ISODay.today() }
                } else {
                    model.due = nil
                }
            }
        )
    }

    private func dueBinding(_ iso: String) -> Binding<Date> {
        Binding(
            get: { TaskFormModel.date(from: iso) ?? Date() },
            set: { model.due = TaskFormModel.iso(from: $0) }
        )
    }

    private func requestReload() {
        if model.hasUnsavedChanges {
            confirmReload = true
        } else {
            Task { await model.load() }
        }
    }

    private func save(proxy: ScrollViewProxy) async {
        guard model.canSave else { return }
        if await model.save() != nil {
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            onSaved()
            dismiss()
        } else {
            UINotificationFeedbackGenerator().notificationOccurred(.error)
            showFailure(proxy: proxy)
        }
    }

    /// Al fallar, cierra el teclado, lleva hasta el aviso y lo anuncia para que no quede escondido.
    private func showFailure(proxy: ScrollViewProxy) {
        titleFocused = false
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        DispatchQueue.main.async {
            withAnimation { proxy.scrollTo("taskStatus", anchor: .bottom) }
        }
        if let message = model.saveError {
            UIAccessibility.post(notification: .announcement, argument: message)
        }
    }
}
