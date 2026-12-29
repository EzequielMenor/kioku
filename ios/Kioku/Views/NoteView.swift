import SwiftUI

struct NoteView: View {
    @StateObject private var model: NoteModel
    @EnvironmentObject private var navigator: NoteNavigator
    @EnvironmentObject private var outbox: OutboxModel
    @EnvironmentObject private var workspace: WorkspaceRouter
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.captureConverter) private var captureConverter
    @State private var missingTarget: String?
    @State private var resolveError: KiokuError?
    @State private var toggleError: String?
    @Environment(\.noteEditorSlot) private var editorSlot
    @Environment(\.editsInline) private var editsInline
    @Environment(\.noteOpenElsewhere) private var openElsewhere
    @Environment(\.drafts) private var drafts
    @Environment(\.noteFocusAction) private var noteFocusAction
    @State private var confirmTrash = false
    @State private var convertCapture = false
    @Environment(\.dismiss) private var dismiss
    private var pending: PendingChange? {
        outbox.changes.last { $0.path == model.route.path && $0.kind != .capture && $0.kind != .delete && $0.state == .pending }
    }
    private var isEditing: Bool { workspace[keyPath: editorSlot]?.path == model.route.path }
    /// Copia aparte que guardó el Mac si la última edición de esta nota tuvo un conflicto.
    private var conflict: PendingChange? {
        outbox.changes.last { $0.path == model.route.path && $0.kind != .capture && $0.state == .conflict }
    }
    private var hasPendingDelete: Bool {
        outbox.changes.contains { $0.path == model.route.path && $0.kind == .delete && $0.state == .pending }
    }
    /// Una revisión rechazada sigue siendo la última versión escrita aquí.
    private var blockedEdit: PendingChange? {
        guard let last = outbox.changes.last(where: { $0.path == model.route.path && $0.kind == .edit }),
              last.noteWriter != nil, last.state == .failed || last.state == .stale else { return nil }
        return last
    }
    private var canEdit: Bool {
        model.output?.writable == true && ChangeQueue.isHash(model.output?.hash ?? "") &&
            pending?.kind != .task && !hasPendingDelete
    }

    init(route: NoteRoute, reader: any KiokuReader) {
        _model = StateObject(wrappedValue: NoteModel(route: route, reader: reader))
    }

    var body: some View {
        if editsInline, openElsewhere != model.route.path, let edit = workspace.editor(for: model.route.path) {
            NoteEditor(session: edit, embedded: true, askKio: { workspace.ask(about: edit.path) },
                       dismiss: { workspace.closeEditor(edit.path) })
        } else {
            reader
        }
    }

    private var reader: some View {
        Group {
            if let note = model.output {
                content(note)
            } else if let error = model.error {
                FullScreenFailure(error: error) { await model.load() }
            } else {
                LoadingView()
            }
        }
        .navigationTitle(model.output?.title ?? NoteName.title(fromPath: model.route.path))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                if let noteFocusAction { NoteFocusButton(action: noteFocusAction) }
                Button("Preguntar a Kio", systemImage: "sparkles") {
                    workspace.ask(about: model.route.path)
                }
                if model.output?.isCapture == true, captureConverter != nil {
                    Button("Convertir", systemImage: "tray.and.arrow.up") { convertCapture = true }
                        .disabled(hasPendingDelete)
                }
                if model.output?.writable == true {
                    Button("Editar", systemImage: "pencil") { beginEditing() }
                        .disabled(!canEdit)
                }
                Menu("Más opciones", systemImage: "ellipsis.circle") {
                    Button(role: .destructive) { confirmTrash = true } label: {
                        Label("Mover a la papelera", systemImage: "trash")
                    }
                    .disabled(model.output == nil || hasPendingDelete)
                }
            }
        }
        .sheet(isPresented: $convertCapture) {
            if let converter = captureConverter, let note = model.output {
                CaptureConvertSheet(path: model.route.path, currentTitle: note.title, converter: converter) { newPath in
                    workspace.refreshSignal += 1
                    navigator.replaceTop(with: newPath)
                }
                .privacyShield()
            }
        }
        .onChange(of: outbox.appliedCount) { _, _ in
            if model.output != nil { Task { await model.load() } }
        }
        .onChange(of: outbox.changes) { old, new in
            guard model.output != nil else { return }
            let path = model.route.path
            let before = old.filter { $0.path == path && $0.kind != .capture }.map { "\($0.opId):\($0.state.rawValue)" }
            let after = new.filter { $0.path == path && $0.kind != .capture }.map { "\($0.opId):\($0.state.rawValue)" }
            guard before != after else { return }
            let terminal = new.contains { change in
                change.path == path && [.conflict, .stale, .applied].contains(change.state)
            }
            if terminal { Task { await model.load() } }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, model.output != nil { Task { await model.load() } }
        }
        .task {
            await model.loadLocal()
            await model.load()
        }
        // Mientras la nota está abierta sin editar, pregunta de vez en cuando para enterarse de cambios hechos en otro sitio.
        // Cada 15 s y solo con la app delante: suficiente para ver lo que cambies en el Mac sin gastar batería.
        .task(id: !isEditing && scenePhase == .active) {
            guard !isEditing, scenePhase == .active else { return }
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
                if model.output != nil { await model.load() }
            }
        }
        // Los enlaces de una nota solo pueden ser: otra nota (wikilink) o una página web http(s). Todo lo demás se ignora.
        .environment(\.openURL, OpenURLAction { url in
            switch LinkPolicy.route(for: url) {
            case .note(let target):
                Task { await openWikilink(target) }
                return .handled
            case .system: return .systemAction
            case .discard: return .discarded
            }
        })
        .alert("No encuentro esa nota", isPresented: Binding(get: { missingTarget != nil }, set: { if !$0 { missingTarget = nil } })) {
            Button("Entendido", role: .cancel) {}
        } message: {
            Text("«\(missingTarget ?? "")» no existe todavía en tu bóveda, o no está disponible en este dispositivo.")
        }
        .alert(resolveError?.message ?? "", isPresented: Binding(get: { resolveError != nil }, set: { if !$0 { resolveError = nil } })) {
            Button("Entendido", role: .cancel) {}
        } message: {
            Text(resolveError?.advice ?? "")
        }
        .alert("No se pudo guardar el cambio", isPresented: Binding(get: { toggleError != nil }, set: { if !$0 { toggleError = nil } })) {
            Button("Entendido", role: .cancel) {}
        } message: {
            Text(toggleError ?? "")
        }
        .confirmationDialog("¿Mover «\(model.output?.title ?? NoteName.title(fromPath: model.route.path))» a la papelera?", isPresented: $confirmTrash, titleVisibility: .visible) {
            Button("Mover a la papelera", role: .destructive) { trashNote() }
            Button("Cancelar", role: .cancel) {}
        } message: {
            Text("Va a la papelera de Kioku; podrás restaurarla en Ajustes → Papelera.")
        }
    }

    private func content(_ note: NoteContent) -> some View {
        let pending = self.pending
        let visibleText = outbox.stagedNote(path: model.route.path)?.text ?? pending?.text ?? blockedEdit?.text ?? note.text
        let visibleBlocks = visibleText == note.text ? note.blocks : Markdown.parse(visibleText)
        return ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let cachedAt = model.cachedAt { OfflineBanner(cachedAt: cachedAt) }
                if let conflict {
                    VStack(alignment: .leading, spacing: 8) {
                        Label(conflict.stateText, systemImage: conflict.stateSymbol)
                            .font(.subheadline)
                            .foregroundStyle(.orange)
                            .fixedSize(horizontal: false, vertical: true)
                        if let copy = conflict.conflictCopyPath {
                            Button("Ver mi versión guardada") { navigator.open(copy) }
                                .font(.subheadline)
                                .buttonStyle(.bordered)
                        }
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
                    .accessibilityElement(children: .contain)
                }
                if pending != nil {
                    Label(pending?.kind == .task ? "Podrás editar cuando se sincronice el estado de la tarea." :
                          "Edición pendiente de envío. Kio solo puede consultar la versión del Mac.",
                          systemImage: "clock")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                         .accessibilityAddTraits(.isStaticText)
                }
                if let blockedEdit {
                    Label(blockedEdit.stateText, systemImage: blockedEdit.stateSymbol)
                        .font(.subheadline)
                        .foregroundStyle(.orange)
                }
                if let error = model.error {
                    LoadFailureView(error: error) { Task { await model.load() } }
                }
                if !note.properties.isEmpty { properties(note.properties) }
                if visibleBlocks.isEmpty {
                    Text("Esta nota está vacía.").foregroundStyle(.secondary)
                } else {
                    let canToggle = outbox.stagedNote(path: model.route.path) == nil &&
                        note.writable && ChangeQueue.isHash(pending?.baseHash ?? note.hash ?? "")
                        && pending?.kind != .task && !hasPendingDelete
                    MarkdownView(blocks: visibleBlocks, onToggleTask: canToggle ? { ordinal in
                        toggleTask(ordinal, in: note, pending: pending)
                    } : nil, onEditBody: canEdit ? { beginEditing(at: $0) } : nil)
                }
                if !note.backlinks.isEmpty { backlinks(note.backlinks) }
            }
            .padding()
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(Color.kiokuPage.ignoresSafeArea())
        .refreshable { await model.load() }
    }

    private func trashNote() {
        guard let note = model.output else { return }
        Task {
            if await outbox.trash(path: model.route.path, title: note.title) { dismiss() }
        }
    }

    /// Marcar o desmarcar una casilla desde la lectura se guarda como una edición normal en la cola.
    private func toggleTask(_ ordinal: Int, in note: NoteContent, pending: PendingChange?) {
        let baseText = pending?.text ?? note.text
        guard let edit = Markdown.toggleTask(in: baseText, ordinal: ordinal) else { return }
        let baseHash = pending?.baseHash ?? note.hash ?? ""
        let title = note.title
        let path = model.route.path
        Task {
            do {
                try await outbox.enqueueEdit(path: path, title: title, text: edit.text,
                                             baseHash: baseHash, expectedPendingID: pending?.opId)
            } catch ChangeQueue.QueueError.refused(let reason) {
                toggleError = reason
            } catch {
                toggleError = "El cambio no se ha podido guardar en este dispositivo. Inténtalo de nuevo."
            }
        }
    }

    private func beginEditing(at paragraph: String? = nil) {
        guard canEdit, let note = model.output, let hash = note.hash else { return }
        // Si ya se está editando en otro sitio de la ventana, esa edición sigue: no se empieza otra encima.
        if editorSlot == \WorkspaceRouter.editing, workspace.editor(for: model.route.path) != nil { return }
        guard !outbox.isEditingNote(model.route.path) else {
            outbox.showNotice("Esta nota ya está abierta para escribir en otra ventana.")
            return
        }
        let pending = self.pending
        let path = model.route.path
        let staged = outbox.stagedNote(path: path)
        let legacyKey = DraftStore.Key.edit(path)
        let legacy = drafts?.draft(legacyKey)
        let legacyHash = legacy.map { draft in
            let saved = draft.context["hash"] ?? ""
            return ChangeQueue.isHash(saved) ? saved : String(repeating: "0", count: 40)
        }
        let baseHash = staged?.baseHash ?? legacyHash ?? pending?.baseHash ?? blockedEdit?.baseHash ?? hash
        let session = NoteEditSession(path: path, title: note.title, text: staged?.text ?? pending?.text ?? blockedEdit?.text ?? note.text,
                                      baseHash: baseHash, pendingID: staged?.pendingID ?? pending?.opId,
                                      writerID: staged?.id ?? blockedEdit?.noteWriter ?? UUID().uuidString.lowercased())
        if let legacy, staged == nil {
            session.body = legacy.text
            session.selection = NSRange(location: (legacy.text as NSString).length, length: 0)
            session.legacyDraftKey = legacyKey
        } else if let paragraph {
            let body = NoteEditor.body(of: session.text) as NSString
            let range = body.range(of: paragraph)
            if range.location != NSNotFound { session.selection = NSRange(location: NSMaxRange(range), length: 0) }
        }
        outbox.registerEditor(session)
        workspace[keyPath: editorSlot] = session
    }

    @ViewBuilder
    private func properties(_ rows: [NoteProperty]) -> some View {
        let shown = NotePropertyPreview.rows(from: rows)
        if !shown.isEmpty {
            DisclosureGroup("Propiedades") {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(Array(shown.enumerated()), id: \.offset) { _, row in
                        if row.tags.isEmpty {
                            HStack(alignment: .firstTextBaseline, spacing: 6) {
                                Text("\(row.label):").font(.subheadline).foregroundStyle(.secondary)
                                Text(row.value).font(.subheadline)
                            }
                            .accessibilityElement(children: .combine)
                        } else {
                            HStack(alignment: .top, spacing: 6) {
                                Text("\(row.label):").font(.subheadline).foregroundStyle(.secondary)
                                FlowLayout(spacing: 6) {
                                    ForEach(row.tags, id: \.self) { tag in
                                        Chip(text: tag, systemImage: "tag", tint: Color.kiokuInk)
                                    }
                                }
                            }
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 6)
            }
        }
    }

    private func backlinks(_ links: [NoteData.Link]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Divider()
            Text("Enlazada desde").font(.headline).accessibilityAddTraits(.isHeader)
            ForEach(links) { link in
                Button { navigator.open(link.path) } label: {
                    Label(link.title, systemImage: "arrow.turn.up.left").frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain)
                .padding(.vertical, 2)
            }
        }
    }

    private func openWikilink(_ target: String) async {
        switch await model.resolve(target: target) {
        case .found(let path): navigator.open(path)
        case .missing: missingTarget = target
        case .failed(let error): resolveError = error
        }
    }
}

/// Cómo se leen las propiedades de una nota: nombres y valores para personas, sin claves internas ni fechas ISO.
enum NotePropertyPreview {
    struct Row: Equatable {
        let label: String
        let value: String
        let tags: [String]
    }

    private static let hidden: Set<String> = ["id", "uid", "parked", "path", "mtime", "fmerror", "source", "properties", "views"]
    private static let labels: [String: String] = [
        "type": "Tipo", "created": "Creada", "updated": "Actualizada", "modified": "Actualizada",
        "status": "Estado", "due": "Para", "priority": "Prioridad", "project": "Proyecto",
        "area": "Área", "title": "Título", "alias": "Otros nombres", "aliases": "Otros nombres"
    ]
    private static let statusValues: [String: String] = [
        "active": "Activo", "done": "Terminado", "paused": "En pausa", "open": "Abierto", "archived": "Archivado", "draft": "Borrador"
    ]

    static func rows(from properties: [NoteProperty], timeZone: TimeZone? = nil) -> [Row] {
        let zone = timeZone ?? .current
        return properties.compactMap { property in
            let key = property.name.trimmingCharacters(in: .whitespacesAndNewlines)
            let lower = key.lowercased()
            if hidden.contains(lower) { return nil }
            if lower == "etiquetas" || lower == "tags" {
                let tags = property.value.split { $0 == " " || $0 == "," || $0 == "\n" || $0 == "\t" }
                    .map { $0.trimmingCharacters(in: CharacterSet(charactersIn: "#")) }
                    .filter { !$0.isEmpty }
                guard !tags.isEmpty else { return nil }
                return Row(label: "Etiquetas", value: "", tags: tags)
            }
            let trimmed = property.value.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return nil }
            let label = labels[lower] ?? humanize(key)
            return Row(label: label, value: displayValue(key: lower, value: trimmed, timeZone: zone), tags: [])
        }
    }

    private static func humanize(_ key: String) -> String {
        key.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: "-", with: " ").capitalizedFirst
    }

    private static func displayValue(key: String, value: String, timeZone: TimeZone) -> String {
        if key == "type", let label = NoteTypeLabel.text(value) { return label }
        if key == "priority", let number = Int(value), let label = PriorityLabel.text(number) { return label }
        if key == "status" { return statusValues[value.lowercased()] ?? value.capitalizedFirst }
        if let date = readableDate(value, timeZone: timeZone) { return date }
        return value
    }

    /// «2026-12-17T17:27:18.896Z» → «17 dic 2026, 17:27»; «2026-12-17» → «17 dic 2026».
    private static func readableDate(_ value: String, timeZone: TimeZone) -> String? {
        if value.count == 10, let day = ISODay.number(value) {
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "es_ES")
            formatter.timeZone = TimeZone(identifier: "UTC")
            formatter.dateFormat = "d MMM yyyy"
            let date = Date(timeIntervalSince1970: TimeInterval(day) * 86_400)
            return formatter.string(from: date).replacingOccurrences(of: ".", with: "")
        }
        guard value.contains("T"), value.hasPrefix("20") || value.hasPrefix("19") else { return nil }
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        var date = parser.date(from: value)
        if date == nil {
            parser.formatOptions = [.withInternetDateTime]
            date = parser.date(from: value)
        }
        guard let date else { return nil }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "es_ES")
        formatter.timeZone = timeZone
        formatter.dateFormat = "d MMM yyyy, HH:mm"
        return formatter.string(from: date).replacingOccurrences(of: ".", with: "")
    }
}
