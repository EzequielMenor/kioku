import SwiftUI

struct SearchView: View {
    @ObservedObject var model: SearchModel
    @ObservedObject var library: LibraryModel
    let openDatabases: () -> Void
    @EnvironmentObject private var workspace: WorkspaceRouter
    @EnvironmentObject private var outbox: OutboxModel
    @State private var searchPresented = false
    private var section: LibraryModel.Section { library.isOffline ? .onIPhone : workspace.librarySection }
    private var localBrowsing: Bool { section == .onIPhone }

    var body: some View {
        Group {
            if section == .recent || localBrowsing {
                searchableContent
            } else {
                libraryContent
            }
        }
        .navigationTitle(section == .recent ? "Notas" : section.rawValue)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { exploreMenu } }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if section == .recent, !searchPresented {
                CaptureButton(title: "Nueva nota", systemImage: "square.and.pencil") {
                    workspace.capture = .newNote
                }
            }
        }
        .task(id: workspace.librarySection) { await reload() }
        .onChange(of: workspace.searchText, initial: true) { _, _ in updateSearch() }
        .onChange(of: section) { _, _ in updateSearch() }
        .onChange(of: library.isOffline) { _, offline in
            // Una consulta escrita sin red sigue siendo local al reconectar.
            if offline, !workspace.searchText.isEmpty { workspace.librarySection = .onIPhone }
        }
    }

    private var searchableContent: some View {
        Group {
            if localBrowsing || model.trimmedQuery.isEmpty { libraryContent }
            else { content }
        }
        .searchable(text: $workspace.searchText, isPresented: $searchPresented, placement: .navigationBarDrawer(displayMode: .always),
                    prompt: localBrowsing ? "Buscar en las copias" : "Buscar en tus notas")
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .onSubmit(of: .search) {
            if !localBrowsing { model.searchNow() }
        }
    }

    private var exploreMenu: some View {
        Menu("Explorar") {
            Picker("Mostrar", selection: Binding(get: { section }, set: selectSection)) {
                ForEach(LibraryModel.Section.allCases) { item in
                    Label(item.rawValue, systemImage: item.symbol).tag(item)
                }
            }
            .pickerStyle(.inline)
            Button("Bases", systemImage: "tablecells") {
                searchPresented = false
                openDatabases()
            }
        }
    }

    private func selectSection(_ section: LibraryModel.Section) {
        searchPresented = false
        workspace.searchText = ""
        if workspace.librarySection == section {
            if library.isOffline, section != .onIPhone { Task { await reload() } }
        } else {
            workspace.librarySection = section
        }
    }

    private func reload() async {
        await library.refresh(workspace.librarySection)
    }

    private func updateSearch() {
        library.filter = localBrowsing ? workspace.searchText : ""
        model.query = section == .recent ? workspace.searchText : ""
    }

    @ViewBuilder
    private var content: some View {
        if let error = model.error, model.results.isEmpty {
            ScrollView {
                LoadFailureView(error: error) { model.searchNow() }
                    .padding()
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        } else if model.results.isEmpty, model.answeredQuery == model.trimmedQuery, !model.isSearching {
            ContentUnavailableView {
                Label("Sin resultados", systemImage: "magnifyingglass")
            } description: {
                Text("Nada coincide con «\(model.trimmedQuery)». Prueba con otras palabras o con menos palabras.")
            }
        } else if model.results.isEmpty {
            LoadingView(text: "Buscando…")
        } else {
            List {
                if let error = model.error { Section { LoadFailureView(error: error) { model.searchNow() } } }
                Section {
                    ForEach(model.results.filter { !outbox.pendingDeletePaths.contains($0.path) }) { hit in
                        ItemRow(item: ItemRef(path: hit.path, title: hit.title, kind: kind(for: hit.type))) {
                            SearchRow(hit: hit)
                        }
                    }
                } header: {
                    Text("Resultados en tus notas")
                } footer: {
                    if model.hasMore {
                        Text(SearchModel.limitNotice)
                            .accessibilityLabel(SearchModel.limitNotice)
                    }
                }
                .listRowBackground(Color.kiokuPage)
            }
            .scrollContentBackground(.hidden)
            .background(Color.kiokuPaper.ignoresSafeArea())
            .overlay(alignment: .top) { if model.isSearching { ProgressView().padding(.top, 8) } }
        }
    }

    private var libraryContent: some View {
        List {
            if library.isOffline {
                Section {
                    Label("Sin conexión al Mac", systemImage: "icloud.slash")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                } footer: {
                    Text("Desliza hacia abajo para volver a intentar la conexión.")
                }
            } else if let error = library.error {
                Section { LoadFailureView(error: error) { Task { await reload() } } }
            }
            if localBrowsing {
                deviceCopies
            } else {
                Section {
                    let notes = library.notes(in: section)
                    if notes.isEmpty, !library.isLoading, library.error == nil {
                        emptyState(emptyMessage, systemImage: section.symbol)
                    } else {
                        noteRows(notes)
                    }
                } header: {
                    if section == .recent { Text("Tus notas") }
                }
                .listRowBackground(Color.kiokuPage)
            }
            if library.isLoading {
                ProgressView("Actualizando…").frame(maxWidth: .infinity).accessibilityLabel("Actualizando biblioteca")
            }
        }
        .scrollContentBackground(.hidden)
        .background(Color.kiokuPaper.ignoresSafeArea())
        .refreshable {
            if library.isOffline, workspace.librarySection == .onIPhone {
                await library.refresh(.recent)
            } else {
                await reload()
            }
        }
    }

    private var visibleCopies: [NoteData] {
        library.filteredDeviceNotes.filter { !outbox.pendingDeletePaths.contains($0.path) }
    }

    private var deviceCopies: some View {
        Section {
            let copies = visibleCopies
            if copies.isEmpty, !library.isLoading {
                emptyState(library.deviceNotes.allSatisfy { outbox.pendingDeletePaths.contains($0.path) }
                               ? "Aún no hay copias en este iPhone" : "No hay copias que coincidan",
                           systemImage: "iphone")
            } else {
                ForEach(copies, id: \.path) { note in
                    ItemRow(item: ItemRef(path: note.path, title: localTitle(for: note),
                                          kind: kind(for: note.info?.type), detail: note.path)) {
                        LibraryRow(title: localTitle(for: note), detail: note.path, type: note.info?.type)
                    }
                }
            }
        } header: {
            Text("Copias sin conexión")
        } footer: {
            Text("Aquí aparecen las últimas notas que has abierto y que este iPhone pudo guardar.")
        }
        .listRowBackground(Color.kiokuPage)
    }

    @ViewBuilder
    private func noteRows(_ notes: [LibraryNote]) -> some View {
        ForEach(notes.filter { !outbox.pendingDeletePaths.contains($0.path) }) { note in
            ItemRow(item: ItemRef(path: note.path, title: note.title, kind: kind(for: note.type),
                                  detail: note.excerpt)) {
                LibraryRow(title: note.title, detail: note.excerpt ?? note.path, type: note.type)
            }
        }
    }

    /// Sin tipo explícito se trata como nota: se abre con un toque.
    private func kind(for type: String?) -> ItemRef.Kind {
        type.flatMap { ItemRef.Kind(rawValue: $0) } ?? .note
    }

    private func emptyState(_ text: String, systemImage: String) -> some View {
        Label(text, systemImage: systemImage)
            .foregroundStyle(.secondary)
            .font(.subheadline)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
    }

    private func localTitle(for note: NoteData) -> String {
        let title = note.info?.title?.trimmingCharacters(in: .whitespacesAndNewlines)
        return title.flatMap { $0.isEmpty ? nil : $0 } ?? NoteName.title(fromPath: note.path)
    }

    private var emptyMessage: String {
        switch section {
        case .recent: "Las notas que crees tú o con Kio aparecerán aquí."
        case .inbox: "La bandeja está vacía."
        case .projects: "No hay proyectos disponibles."
        case .onIPhone: "Aún no hay copias en este iPhone."
        }
    }
}

private struct LibraryRow: View {
    let title: String
    let detail: String
    var type: String? = nil
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if type != "note", let label = NoteTypeLabel.text(type) {
                Text(label).font(.caption.weight(.medium)).foregroundStyle(Color.kiokuInk)
            }
            Text(title).font(.headline)
            Text(detail).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
        }.accessibilityElement(children: .combine)
    }
}

private struct SearchRow: View {
    let hit: SearchHit

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text(hit.title).font(.headline)
                if let type = NoteTypeLabel.text(hit.type) { Text(type).font(.caption).foregroundStyle(.secondary) }
            }
            if let snippet = hit.snippet, !snippet.isEmpty {
                Text(InlineText.searchSnippet(snippet)).font(.subheadline).foregroundStyle(.secondary).lineLimit(3)
            }
        }
        .accessibilityElement(children: .combine)
    }
}
