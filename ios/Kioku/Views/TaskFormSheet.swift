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
    @State private var confirmDiscard = false

    init(mode: TaskFormModel.Mode, client: CreationClient, onSaved: @escaping () -> Void) {
        _model = StateObject(wrappedValue: TaskFormModel(mode: mode, client: client))
        self.onSaved = onSaved
    }

    var body: some View {
        NavigationStack {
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
                // Con un fallo al guardar, el mensaje pasa al aviso fijo de abajo.
                if model.saveError == nil { statusSection }
            }
            .scrollContentBackground(.hidden)
            .background(Color.kiokuPage)
            // Queda encima del teclado, sin depender de desplazar la lista ni de quitar el foco.
            .safeAreaInset(edge: .bottom, spacing: 0) { saveNotice }
            .alert("¿Descartar los cambios?", isPresented: $confirmDiscard) {
                Button("Descartar", role: .destructive) { dismiss() }
                Button("Seguir editando", role: .cancel) {}
            } message: {
                Text("Lo que has cambiado en este formulario no se guardará.")
            }
            .navigationTitle(model.navigationTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancelar") { requestClose() }
                        .disabled(model.saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(model.saving ? "Guardando…" : "Guardar") { Task { await save() } }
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
            .interactiveDismissDisabled(model.saving || model.hasUnsavedChanges)
            .background(DismissAttemptObserver { if !model.saving { confirmDiscard = true } })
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
            Group {
                if let validation = model.validationMessage {
                    Text(validation)
                        .foregroundStyle(model.trimmedTitle.isEmpty ? Color.secondary : Color.red)
                } else {
                    Text(TaskFormModel.connectionHint)
                        .foregroundStyle(.secondary)
                }
            }
            .font(.footnote)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .listRowBackground(Color.kiokuPage)
    }

    @ViewBuilder
    private var saveNotice: some View {
        if let error = model.saveError {
            if model.needsRetryConfirmation {
                PinnedNotice(message: error, actionTitle: model.retryConfirmationTitle) { model.allowRetry() }
            } else if model.needsReload {
                PinnedNotice(message: error, actionTitle: "Recargar desde el Mac") { requestReload() }
                    .disabled(model.isLoading)
            } else {
                PinnedNotice(message: error)
            }
        }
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

    private func requestClose() {
        if model.hasUnsavedChanges {
            confirmDiscard = true
        } else {
            dismiss()
        }
    }

    private func requestReload() {
        if model.hasUnsavedChanges {
            confirmReload = true
        } else {
            Task { await model.load() }
        }
    }

    private func save() async {
        guard model.canSave else { return }
        if await model.save() != nil {
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            onSaved()
            dismiss()
        } else {
            UINotificationFeedbackGenerator().notificationOccurred(.error)
            if let message = model.saveError {
                UIAccessibility.post(notification: .announcement, argument: message)
            }
        }
    }
}

/// Aviso con su acción, fijo al pie de un formulario. Con letra grande o en horizontal el texto se desplaza dentro de
/// su hueco para no comerse la pantalla; el botón queda siempre a la vista.
private struct PinnedNotice: View {
    let message: String
    var actionTitle: String?
    var action: () -> Void = {}
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @State private var textHeight: CGFloat = 0

    private var compact: Bool { verticalSizeClass == .compact }

    var body: some View {
        let layout = compact ? AnyLayout(HStackLayout(spacing: 12)) : AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
        layout {
            ScrollView {
                Text(message)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { textHeight = $0 }
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(height: min(textHeight, compact ? 64 : 140))
            if let actionTitle {
                Button(action: action) {
                    Text(actionTitle).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                }
                .buttonStyle(.bordered)
                .font(.subheadline)
                .frame(maxWidth: compact ? 260 : nil)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, compact ? 6 : 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.kiokuPage)
        .overlay(alignment: .top) { Divider() }
        .dynamicTypeSize(...DynamicTypeSize.accessibility2)
    }
}

/// SwiftUI no avisa cuando alguien intenta cerrar deslizando una hoja bloqueada con `interactiveDismissDisabled`;
/// UIKit sí. Se intercala en el delegado de la hoja sin quitarle a SwiftUI el resto de avisos.
private struct DismissAttemptObserver: UIViewControllerRepresentable {
    let onAttempt: () -> Void

    func makeUIViewController(context: Context) -> Controller { Controller() }

    func updateUIViewController(_ controller: Controller, context: Context) {
        controller.proxy.onAttempt = onAttempt
        DispatchQueue.main.async { controller.attach() }
    }

    final class Controller: UIViewController {
        let proxy = Proxy()

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            attach()
        }

        func attach() {
            var top: UIViewController = self
            while let parent = top.parent { top = parent }
            guard let presentation = top.presentationController, presentation.delegate !== proxy else { return }
            proxy.original = presentation.delegate
            presentation.delegate = proxy
        }
    }

    final class Proxy: NSObject, UIAdaptivePresentationControllerDelegate {
        var onAttempt: () -> Void = {}
        weak var original: UIAdaptivePresentationControllerDelegate?

        func presentationControllerDidAttemptToDismiss(_ presentationController: UIPresentationController) {
            original?.presentationControllerDidAttemptToDismiss?(presentationController)
            onAttempt()
        }

        override func responds(to selector: Selector!) -> Bool {
            super.responds(to: selector) || original?.responds(to: selector) == true
        }

        override func forwardingTarget(for selector: Selector!) -> Any? {
            original?.responds(to: selector) == true ? original : super.forwardingTarget(for: selector)
        }
    }
}
