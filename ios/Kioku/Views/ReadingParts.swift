import SwiftUI

/// Error de lectura con su siguiente paso y un botón para reintentar.
struct LoadFailureView: View {
    let error: KiokuError
    let retry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ProblemView(message: error.message, advice: error.advice)
            if error != .macOnly {
                Button(action: retry) { Label("Reintentar", systemImage: "arrow.clockwise") }
                    .buttonStyle(.bordered)
            }
        }
    }
}

/// Pantalla completa de carga inicial.
struct LoadingView: View {
    var text = "Cargando…"

    var body: some View {
        VStack(spacing: 12) {
            ProgressView()
            Text(text).font(.subheadline).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .combine)
    }
}

/// Fallo sin nada que enseñar todavía: ocupa la pantalla y se puede tirar para reintentar.
struct FullScreenFailure: View {
    let error: KiokuError
    let retry: () async -> Void

    var body: some View {
        ScrollView {
            LoadFailureView(error: error) { Task { await retry() } }
                .padding()
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .refreshable { await retry() }
    }
}

/// Etiqueta pequeña (prioridad, fecha, proyecto…). El color no es lo único que dice algo: siempre lleva texto.
struct Chip: View {
    let text: String
    var systemImage: String?
    var tint: Color = .secondary

    var body: some View {
        HStack(spacing: 4) {
            if let systemImage { Image(systemName: systemImage).accessibilityHidden(true) }
            Text(text)
        }
        .font(.caption.weight(.medium))
        .foregroundStyle(tint)
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(tint.opacity(0.14), in: Capsule())
    }
}

/// Fila de tarea: título, prioridad, vencimiento y proyecto.
struct TaskRowView: View {
    let task: TaskItem
    let today: String?
    /// Su cambio de estado aún no ha llegado al Mac.
    var unsent = false

    private var closed: Bool { task.status == .done || task.status == .dropped }
    private var overdue: Bool { !closed && today.map { ISODay.isOverdue(task.due, today: $0) } ?? false }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(task.title)
                .font(.body)
                .strikethrough(closed)
                .foregroundStyle(closed ? .secondary : .primary)
            FlowLayout(spacing: 6) {
                if unsent { Chip(text: "Sin enviar", systemImage: "clock", tint: .orange) }
                if task.status == .doing { Chip(text: "En curso", systemImage: "play.circle", tint: .blue) }
                if let priority = PriorityLabel.text(task.priority) {
                    Chip(text: priority, systemImage: task.priority == 1 ? "flag.fill" : "flag", tint: task.priority == 1 ? .orange : .secondary)
                }
                if let due = task.due, !due.isEmpty {
                    Chip(text: ISODay.relative(due, today: today), systemImage: overdue ? "exclamationmark.circle.fill" : "calendar", tint: overdue ? .red : .secondary)
                }
                if let project = task.projectTitle, !project.isEmpty { Chip(text: project, systemImage: "folder") }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityText)
    }

    private var accessibilityText: String {
        var parts = [task.title]
        if unsent { parts.append("pendiente de enviar al Mac") }
        if closed { parts.append(task.status == .done ? "hecha" : "descartada") }
        if task.status == .doing { parts.append("en curso") }
        if let priority = PriorityLabel.text(task.priority) { parts.append("prioridad \(priority.lowercased())") }
        if let due = task.due, !due.isEmpty { parts.append((overdue ? "vencida, " : "vence ") + ISODay.relative(due, today: today)) }
        if let project = task.projectTitle, !project.isEmpty { parts.append("proyecto \(project)") }
        return parts.joined(separator: ", ")
    }
}

// MARK: - ficha de un elemento

/// Lo que se sabe de un elemento de una lista antes de abrirlo: qué es, cómo se llama y qué se puede hacer con él.
struct ItemRef: Identifiable, Hashable {
    enum Kind: String {
        case note, task, project, event, journal, resource, capture, database, block, area, unknown

        init(type: String?) { self = Kind(rawValue: type ?? "") ?? .unknown }

        var label: String {
            if self == .capture { return "Idea sin organizar" }
            return NoteTypeLabel.text(rawValue) ?? "Entrada"
        }

        /// Las notas se abren con un toque; tareas, eventos y bases conservan su ficha con opciones.
        var opensNoteDirectly: Bool {
            switch self {
            case .note, .resource, .journal, .capture, .project: return true
            case .task, .event, .block, .database, .area, .unknown: return false
            }
        }

        var symbol: String {
            switch self {
            case .note: "doc.text"
            case .task: "checklist"
            case .project: "folder"
            case .event: "calendar"
            case .journal: "book"
            case .resource: "bookmark"
            case .capture: "tray"
            case .database: "tablecells"
            case .block: "clock"
            case .area: "square.grid.2x2"
            case .unknown: "doc"
            }
        }
    }

    let path: String
    let title: String
    let kind: Kind
    var detail: String?
    /// La tarea, cuando la fila la trae: la ficha puede marcarla sin abrir la nota.
    var task: TaskItem?
    /// Nombre a mostrar si no basta el tipo: en una base, el nombre de la base.
    var label: String?

    var id: String { path }
    var displayLabel: String { label ?? kind.label }

    init(path: String, title: String, kind: Kind, detail: String? = nil, task: TaskItem? = nil, label: String? = nil) {
        self.path = path
        self.title = title
        self.kind = kind
        self.detail = detail
        self.task = task
        self.label = label
    }
}

/// Ficha de un elemento: qué es y qué se puede hacer con él. Abrir la nota es una opción más, no la única.
struct ItemSheet: View {
    let item: ItemRef
    @EnvironmentObject private var navigator: NoteNavigator
    @EnvironmentObject private var workspace: WorkspaceRouter
    @EnvironmentObject private var outbox: OutboxModel
    @Environment(\.captureConverter) private var creator
    @Environment(\.dismiss) private var dismiss
    @Environment(\.selectsInDetail) private var selectsInDetail
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @State private var confirmTrash = false
    @State private var editingTask: TaskItem?

    /// La tarea con el estado que ya pidió el usuario, aunque el cambio aún no haya llegado al Mac.
    private var shownTask: TaskItem? {
        guard let task = item.task else { return nil }
        guard let status = outbox.statusOverrides()[task.path], status != task.status else { return task }
        return task.with(status: status, doneAt: task.doneAt)
    }

    var body: some View {
        NavigationStack {
            Group {
                // En horizontal (pantalla baja) las opciones van en fila para que se vean todas aunque la letra sea enorme.
                if verticalSizeClass == .compact { compactContent } else { regularContent }
            }
            .navigationTitle(item.displayLabel)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cerrar") { dismiss() } } }
            // Con alert se ven siempre las dos opciones (en iOS 26 el diálogo de confirmación ocultaba «Cancelar»).
            .alert("¿Mover «\(item.title)» a la papelera?", isPresented: $confirmTrash) {
                Button("Mover a la papelera", role: .destructive) { trashItem() }
                Button("Cancelar", role: .cancel) {}
            } message: {
                Text("Va a la papelera de Kioku; podrás restaurarla en Ajustes → Papelera.")
            }
            // Aunque se cierre sin guardar (por ejemplo, tras un conflicto), la lista y la ficha vuelven a leer.
            .sheet(item: $editingTask, onDismiss: { workspace.refreshSignal += 1 }) { task in
                if let creator {
                    TaskFormSheet(mode: .edit(task), client: creator) {
                        editingTask = nil
                        workspace.refreshSignal += 1
                        dismiss()
                    }
                }
            }
        }
        .privacyShield()
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 8) {
            Chip(text: item.displayLabel, systemImage: item.kind.symbol, tint: Color.kiokuInk)
            if let task = shownTask {
                TaskRowView(task: task, today: ISODay.today())
            } else {
                Text(item.title).font(.headline)
                if let detail = item.detail, !detail.isEmpty {
                    Text(detail).font(.subheadline).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private var regularContent: some View {
        List {
            Section { header }
            if item.kind == .task, let task = shownTask {
                Section("Estado") {
                    ForEach(TaskState.allCases, id: \.self) { state in
                        stateButton(state, task: task)
                    }
                }
            }
            Section("Opciones") {
                if item.kind == .task, item.task != nil, creator != nil {
                    Button { editingTask = item.task } label: { Label("Editar tarea", systemImage: "pencil") }
                }
                Button { openNote() } label: { Label("Abrir nota", systemImage: "doc.text") }
                Button { askKio() } label: { Label("Preguntar a Kio", systemImage: "sparkles") }
                Button(role: .destructive) { confirmTrash = true } label: {
                    Label("Mover a la papelera", systemImage: "trash")
                }
            }
        }
    }

    private var compactContent: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                header
                Divider()
                if item.kind == .task, let task = shownTask {
                    HStack(spacing: 8) {
                        Menu {
                            ForEach(TaskState.allCases, id: \.self) { state in
                                Button {
                                    changeState(state, task: task)
                                } label: {
                                    if isCurrent(state, task: task) {
                                        Label(state.label, systemImage: "checkmark")
                                    } else {
                                        Text(state.label)
                                    }
                                }
                                .disabled(isCurrent(state, task: task))
                            }
                        } label: {
                            Label("Estado: \(TaskState(task.status)?.label ?? "—")", systemImage: "flag")
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .buttonStyle(.bordered)
                        .accessibilityLabel("Cambiar estado de \(task.title)")
                        if item.task != nil, creator != nil {
                            compactOption("Editar tarea", systemImage: "pencil") { editingTask = item.task }
                        }
                    }
                }
                HStack(alignment: .top, spacing: 8) {
                    compactOption("Abrir nota", systemImage: "doc.text") { openNote() }
                    compactOption("Preguntar a Kio", systemImage: "sparkles") { askKio() }
                    compactOption("Mover a la papelera", systemImage: "trash", tint: .red) { confirmTrash = true }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
        }
    }

    private func isCurrent(_ state: TaskState, task: TaskItem) -> Bool {
        TaskState(task.status)?.rawValue == state.rawValue
    }

    private func stateButton(_ state: TaskState, task: TaskItem) -> some View {
        let current = isCurrent(state, task: task)
        return Button {
            changeState(state, task: task)
        } label: {
            HStack {
                Text(state.label)
                Spacer()
                if current {
                    Image(systemName: "checkmark")
                        .foregroundStyle(Color.kiokuInk)
                        .accessibilityHidden(true)
                }
            }
        }
        .disabled(current)
        .accessibilityLabel(current ? "\(state.label), estado actual" : "Cambiar a \(state.label.lowercased())")
    }

    /// Cierra la ficha al cambiar el estado para que el aviso de la cola quede visible en la lista.
    private func changeState(_ state: TaskState, task: TaskItem) {
        Task {
            _ = await outbox.setTask(path: task.path, title: task.title, to: state)
            dismiss()
        }
    }

    private func compactOption(_ title: String, systemImage: String, tint: Color? = nil, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: systemImage)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, minHeight: 44)
        }
        .buttonStyle(.bordered)
        .tint(tint)
        .frame(maxWidth: .infinity)
        .accessibilityLabel(title)
    }

    private func openNote() {
        navigator.open(item.path, replacing: selectsInDetail)
        dismiss()
    }

    private func askKio() {
        workspace.ask(about: item.path)
        dismiss()
    }

    private func trashItem() {
        Task {
            if await outbox.trash(path: item.path, title: item.title) { dismiss() }
        }
    }
}

/// Ficha pedida desde una fila. Lleva la pila y el modo de columnas de esa fila, porque la hoja cuelga de la ventana.
struct ItemSheetRequest: Identifiable {
    var item: ItemRef
    let navigator: NoteNavigator
    let selectsInDetail: Bool
    var id: String { item.id }
}

/// Dónde se presenta la ficha: en la ventana o, si la fila está dentro de una hoja, en esa hoja.
private struct ItemSheetSlotKey: EnvironmentKey {
    static let defaultValue: ReferenceWritableKeyPath<WorkspaceRouter, ItemSheetRequest?> = \.itemSheet
}

extension EnvironmentValues {
    var itemSheetSlot: ReferenceWritableKeyPath<WorkspaceRouter, ItemSheetRequest?> {
        get { self[ItemSheetSlotKey.self] }
        set { self[ItemSheetSlotKey.self] = newValue }
    }
}

extension View {
    /// La ficha, y los formularios que abre, no pueden colgar de una fila: al repintarse la lista SwiftUI los
    /// reconstruía y se perdía lo escrito. Se presentan desde una vista que no cambia.
    func itemSheet(_ request: Binding<ItemSheetRequest?>) -> some View {
        sheet(item: request) { request in
            ItemSheet(item: request.item)
                .environmentObject(request.navigator)
                .environment(\.selectsInDetail, request.selectsInDetail)
        }
    }
}

/// Fila de lista: las notas abren la nota con un toque; tareas, eventos y bases abren su ficha con opciones.
struct ItemRow<Content: View>: View {
    let item: ItemRef
    let chevron: Bool
    let content: Content
    @EnvironmentObject private var navigator: NoteNavigator
    @EnvironmentObject private var outbox: OutboxModel
    @EnvironmentObject private var workspace: WorkspaceRouter
    @Environment(\.selectsInDetail) private var selectsInDetail
    @Environment(\.itemSheetSlot) private var sheetSlot

    init(item: ItemRef, chevron: Bool = true, @ViewBuilder content: () -> Content) {
        self.item = item
        self.chevron = chevron
        self.content = content()
    }

    var body: some View {
        Group {
            if outbox.pendingDeletePaths.contains(item.path) {
                EmptyView()
            } else if item.kind.opensNoteDirectly {
                Button { navigator.open(item.path, replacing: selectsInDetail) } label: { row }
                    .buttonStyle(.plain)
                    .accessibilityHint("Abre la nota")
                    .modifier(SelectedRow(active: selectsInDetail,
                                          selected: navigator.path.first == .note(NoteRoute(path: item.path))))
            } else {
                Button {
                    workspace[keyPath: sheetSlot] = ItemSheetRequest(item: item, navigator: navigator,
                                                                     selectsInDetail: selectsInDetail)
                } label: { row }
                    .buttonStyle(.plain)
                    .accessibilityHint("Abre las opciones de \(item.displayLabel.lowercased())")
                    .onChange(of: item, initial: true) { _, fresh in refreshOpenSheet(with: fresh) }
            }
        }
    }

    /// La ficha abierta guarda lo que tenía la fila al pedirla: cuando la lista se recarga, la fila la pone al día.
    /// Solo la de su misma pila, porque la misma tarea se enseña con otros textos en otras secciones.
    private func refreshOpenSheet(with fresh: ItemRef) {
        guard let open = workspace[keyPath: sheetSlot], open.id == fresh.id, open.navigator === navigator,
              open.item != fresh else { return }
        workspace[keyPath: sheetSlot]?.item = fresh
    }

    private var row: some View {
        HStack(spacing: 8) {
            content
            if chevron {
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.tertiary)
                    .accessibilityHidden(true)
            }
        }
        .contentShape(Rectangle())
    }
}

/// Marca en la lista la nota que está abierta a su lado. Sin lista al lado, la fila no se toca.
private struct SelectedRow: ViewModifier {
    let active: Bool
    let selected: Bool

    func body(content: Content) -> some View {
        if active {
            content
                .listRowBackground(selected ? Color.kiokuInk.opacity(0.14) : Color.kiokuPage)
                .accessibilityAddTraits(selected ? .isSelected : [])
        } else {
            content
        }
    }
}

/// Reparte sus hijos en líneas y baja a la siguiente cuando no caben (con textos grandes no se recorta nada).
struct FlowLayout: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, rowHeight: CGFloat = 0, widest: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(ProposedViewSize(width: maxWidth, height: nil))
            if x > 0, x + size.width > maxWidth { x = 0; y += rowHeight + spacing; rowHeight = 0 }
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
            widest = max(widest, x - spacing)
        }
        return CGSize(width: widest, height: y + rowHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, rowHeight: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(ProposedViewSize(width: bounds.width, height: nil))
            if x > bounds.minX, x + size.width > bounds.maxX { x = bounds.minX; y += rowHeight + spacing; rowHeight = 0 }
            subview.place(at: CGPoint(x: x, y: y), anchor: .topLeading, proposal: ProposedViewSize(size))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
    }
}
