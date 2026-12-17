import SwiftUI

private struct NoteEditSession: Identifiable {
    let id = UUID()
    let title: String
    let text: String
    let baseHash: String
    let pendingID: String?
}

struct NoteView: View {
    @StateObject private var model: NoteModel
    @EnvironmentObject private var navigator: NoteNavigator
    @EnvironmentObject private var outbox: OutboxModel
    @EnvironmentObject private var workspace: WorkspaceRouter
    @State private var missingTarget: String?
    @State private var resolveError: KiokuError?
    @State private var editSession: NoteEditSession?
    @State private var confirmTrash = false
    @Environment(\.dismiss) private var dismiss
    private var pending: PendingChange? {
        outbox.changes.last { $0.path == model.route.path && $0.kind != .capture && $0.kind != .delete && $0.state == .pending }
    }
    private var hasPendingDelete: Bool {
        outbox.changes.contains { $0.path == model.route.path && $0.kind == .delete && $0.state == .pending }
    }

    init(route: NoteRoute, reader: any KiokuReader) {
        _model = StateObject(wrappedValue: NoteModel(route: route, reader: reader))
    }

    var body: some View {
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
                Button("Preguntar a Kio", systemImage: "sparkles") {
                    workspace.ask(about: model.route.path)
                }
                if model.output?.writable == true {
                    Button("Editar", systemImage: "pencil") { beginEditing() }
                        .disabled(!ChangeQueue.isHash(model.output?.hash ?? "") || pending?.kind == .task || hasPendingDelete)
                }
                Menu("Más opciones", systemImage: "ellipsis.circle") {
                    Button(role: .destructive) { confirmTrash = true } label: {
                        Label("Mover a la papelera", systemImage: "trash")
                    }
                    .disabled(model.output == nil || hasPendingDelete)
                }
            }
        }
        .sheet(item: $editSession) { session in
            NoteEditor(path: model.route.path, title: session.title,
                       text: session.text, baseHash: session.baseHash,
                       save: { text, baseHash in
                           guard model.output != nil else {
                               throw ChangeQueue.QueueError.refused("La nota ya no está disponible.")
                           }
                           try await outbox.enqueueEdit(path: model.route.path, title: session.title, text: text,
                                                        baseHash: baseHash, expectedPendingID: session.pendingID)
                       },
                       dismiss: { editSession = nil })
        }
        .onChange(of: outbox.appliedCount) { _, _ in
            if model.output != nil { Task { await model.load() } }
        }
        .task { await model.load() }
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
            Text("«\(missingTarget ?? "")» no existe todavía en tu bóveda, o no está disponible en el iPhone.")
        }
        .alert(resolveError?.message ?? "", isPresented: Binding(get: { resolveError != nil }, set: { if !$0 { resolveError = nil } })) {
            Button("Entendido", role: .cancel) {}
        } message: {
            Text(resolveError?.advice ?? "")
        }
        .confirmationDialog("¿Mover «\(model.output?.title ?? NoteName.title(fromPath: model.route.path))» a la papelera?", isPresented: $confirmTrash, titleVisibility: .visible) {
            Button("Mover a la papelera", role: .destructive) { trashNote() }
            Button("Cancelar", role: .cancel) {}
        } message: {
            Text("Va a la papelera de Kioku; podrás recuperarla desde el Mac.")
        }
    }

    private func content(_ note: NoteContent) -> some View {
        let pending = self.pending
        let visibleText = pending?.text ?? note.text
        let visibleBlocks = pending == nil ? note.blocks : Markdown.parse(visibleText)
        return ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let cachedAt = model.cachedAt { OfflineBanner(cachedAt: cachedAt) }
                if pending != nil {
                    Label(pending?.kind == .task ? "Podrás editar cuando se sincronice el estado de la tarea." :
                          "Edición pendiente de envío. Kio solo puede consultar la versión del Mac.",
                          systemImage: "clock")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .accessibilityAddTraits(.isStaticText)
                }
                if let error = model.error {
                    LoadFailureView(error: error) { Task { await model.load() } }
                }
                if !note.properties.isEmpty { properties(note.properties) }
                if visibleBlocks.isEmpty {
                    Text("Esta nota está vacía.").foregroundStyle(.secondary)
                } else {
                    MarkdownView(blocks: visibleBlocks)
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

    private func beginEditing() {
        guard let note = model.output, let hash = note.hash, ChangeQueue.isHash(hash) else { return }
        let pending = self.pending
        editSession = NoteEditSession(title: note.title, text: pending?.text ?? note.text,
                                      baseHash: pending?.baseHash ?? hash,
                                      pendingID: pending?.opId)
    }

    private func properties(_ rows: [NoteProperty]) -> some View {
        DisclosureGroup("Propiedades") {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                    VStack(alignment: .leading, spacing: 0) {
                        Text(row.name).font(.caption).foregroundStyle(.secondary)
                        Text(row.value).font(.subheadline)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 6)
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
