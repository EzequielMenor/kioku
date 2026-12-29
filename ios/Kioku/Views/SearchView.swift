import SwiftUI

struct SearchView: View {
    @ObservedObject var model: SearchModel
    @ObservedObject var library: LibraryModel
    let openDatabases: () -> Void
    @EnvironmentObject private var workspace: WorkspaceRouter
    @EnvironmentObject private var outbox: OutboxModel
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.selectsInDetail) private var selectsInDetail
    @State private var searchPresented = false
    @State private var filterPicker: NoteFilterPicker.Kind?

    private struct ListRequest: Hashable {
        let section: LibraryModel.Section
        let filter: NoteLibraryFilter
    }

    private var section: LibraryModel.Section {
        library.isOffline && workspace.librarySection != .inbox ? .onIPhone : workspace.librarySection
    }
    private var localBrowsing: Bool { section == .onIPhone }
    private var listRequest: ListRequest {
        ListRequest(section: workspace.librarySection,
                    filter: workspace.librarySection == .recent ? library.noteFilter : .init())
    }

    var body: some View {
        Group {
            if section == .recent || localBrowsing {
                searchableContent
            } else {
                libraryContent
            }
        }
        .navigationTitle(section == .recent ? "Notas" : section.rawValue)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            // En columnas la barra lateral puede estar oculta: la captura sigue a mano junto a la lista.
            if selectsInDetail {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Captura rápida", systemImage: "square.and.pencil.circle") { workspace.capture = .quickCapture }
                }
            }
            ToolbarItem(placement: .topBarTrailing) { exploreMenu }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if (section == .recent || localBrowsing), !searchPresented {
                CaptureButton(title: "Nueva nota", systemImage: "square.and.pencil") {
                    workspace.capture = .newNote
                }
            }
        }
        .task(id: listRequest) { await reload() }
        .sheet(item: $filterPicker) { kind in
            NoteFilterPicker(kind: kind, selected: kind == .folder ? library.noteFilter.folder : library.noteFilter.tag,
                             load: library.loadNoteOptions) { value in
                var filter = library.noteFilter
                switch kind {
                case .folder: filter.folder = value
                case .tag: filter.tag = value
                }
                library.setNoteFilter(filter)
            }
            .privacyShield()
        }
        .onChange(of: workspace.searchText, initial: true) { _, _ in updateSearch() }
        .onChange(of: workspace.refreshSignal) { _, _ in Task { await reload() } }
        .onChange(of: library.noteFilter) { _, _ in updateSearch() }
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
        .safeAreaInset(edge: .top, spacing: 0) {
            if section == .recent { filterBar }
        }
    }

    private var filterBar: some View {
        let layout = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
                                                  : AnyLayout(HStackLayout(spacing: 8))
        return layout {
            filterButton(.folder, value: library.noteFilter.folder)
            filterButton(.tag, value: library.noteFilter.tag)
            if !library.noteFilter.isEmpty {
                Button { library.setNoteFilter(.init()) } label: {
                    if textSize.isAccessibilitySize { Label("Quitar filtros", systemImage: "xmark.circle") }
                    else { Image(systemName: "xmark.circle") }
                }
                    .frame(minWidth: 44, minHeight: 44)
                    .accessibilityLabel("Quitar filtros")
            }
        }
        .tint(.kiokuInk)
        .padding(.horizontal)
        .padding(.vertical, 4)
        .background(Color.kiokuPaper)
    }

    private func filterButton(_ kind: NoteFilterPicker.Kind, value: String?) -> some View {
        Button { filterPicker = kind } label: {
            Label(value.map(kind.label(for:)) ?? kind.title, systemImage: kind.symbol)
                .font(.subheadline)
                .lineLimit(textSize.isAccessibilitySize ? nil : 1)
                .truncationMode(.middle)
                .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
        }
        .buttonStyle(.bordered)
        .tint(value == nil ? .secondary : .kiokuInk)
        .accessibilityLabel(value.map { "\(kind.title): \(kind.label(for: $0))" } ?? kind.title)
    }

    private var exploreMenu: some View {
        Menu("Explorar") {
            Picker("Mostrar", selection: Binding(get: { section }, set: selectSection)) {
                ForEach(LibraryModel.Section.allCases) { item in
                    Label(item.rawValue, systemImage: item.symbol).tag(item)
                }
            }
            .pickerStyle(.inline)
            Button("Grafo", systemImage: "point.3.connected.trianglepath.dotted") {
                searchPresented = false
                workspace.notesNav.path.append(.graph)
            }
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
        model.update(query: section == .recent ? workspace.searchText : "",
                     filter: section == .recent ? library.noteFilter : .init())
    }

    @ViewBuilder
    private var content: some View {
        if let error = model.error, model.results.isEmpty, visibleLocalNotes.isEmpty {
            ScrollView {
                readFailure(error) { model.searchNow() }
                    .padding()
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        } else if model.results.isEmpty, model.answeredQuery == model.trimmedQuery, !model.isSearching, visibleLocalNotes.isEmpty {
            ContentUnavailableView {
                Label("Sin resultados", systemImage: "magnifyingglass")
            } description: {
                Text(library.noteFilter.isEmpty
                     ? "Nada coincide con «\(model.trimmedQuery)». Prueba con otras palabras o con menos palabras."
                     : "Nada coincide con «\(model.trimmedQuery)» en estos filtros.")
            } actions: {
                if !library.noteFilter.isEmpty {
                    Button("Quitar filtros") { library.setNoteFilter(.init()) }
                }
            }
        } else if model.results.isEmpty, visibleLocalNotes.isEmpty {
            LoadingView(text: "Buscando…")
        } else {
            List {
                localNoteRows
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
                Section { readFailure(error) { Task { await reload() } } }
            }
            if section == .inbox, !outbox.pendingCaptures.isEmpty {
                Section("Guardadas en este dispositivo") {
                    ForEach(outbox.pendingCaptures) { capture in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(capture.text ?? capture.title)
                            Text(capture.failure ?? "Se enviará al Mac cuando vuelva la conexión.")
                                .font(.footnote).foregroundStyle(.secondary)
                            if capture.state == .failed {
                                Button("Reintentar") { Task { await outbox.retry(capture) } }
                            }
                        }
                    }
                }
                .listRowBackground(Color.kiokuPage)
            }
            if section == .recent || localBrowsing { localNoteRows }
            if localBrowsing || (section == .recent && library.isLoading && library.noteFilter.isEmpty &&
                library.notes(in: section).isEmpty && !visibleCopies.isEmpty) {
                deviceCopies
            } else {
                Section {
                    let notes = library.notes(in: section).filter { !outbox.pendingDeletePaths.contains($0.path) }
                    if notes.isEmpty, !library.isLoading, library.error == nil,
                       section != .inbox || outbox.pendingCaptures.isEmpty {
                        emptyState(emptyMessage, systemImage: section.symbol)
                        if section == .recent && !library.noteFilter.isEmpty {
                            Button("Quitar filtros") { library.setNoteFilter(.init()) }
                        }
                    } else {
                        noteRows(notes)
                    }
                } header: {
                    if section == .recent { Text("Tus notas") }
                } footer: {
                    if section == .recent && library.hasMoreFilteredNotes {
                        Text("Mostrando las \(LibraryModel.noteLimit) más recientes. Combina filtros o busca para acotar la lista.")
                    }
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

    private var visibleLocalNotes: [NoteWrite] {
        let query = workspace.searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        return outbox.newNotes.filter { query.isEmpty || $0.text.localizedCaseInsensitiveContains(query) }
    }

    @ViewBuilder private var localNoteRows: some View {
        if !visibleLocalNotes.isEmpty {
            Section("Notas en este dispositivo") {
                ForEach(visibleLocalNotes) { note in
                    Button {
                        searchPresented = false
                        workspace.localNoteID = note.id
                    } label: {
                        LibraryRow(title: note.title, detail: outbox.noteCreationFailure(note.id)
                                   ?? "Guardada aquí · pendiente de sincronizar", type: "note")
                    }
                }
            }
            .listRowBackground(Color.kiokuPage)
        }
    }

    @ViewBuilder
    private func readFailure(_ error: KiokuError, retry: @escaping () -> Void) -> some View {
        if section == .recent, !library.noteFilter.isEmpty, error == .notFound {
            VStack(alignment: .leading, spacing: 8) {
                Text("No se pudo usar este filtro. Puede que la carpeta ya no esté disponible o que Kioku necesite actualizarse en el Mac.")
                    .font(.subheadline)
                Button("Ver todas las notas") { library.setNoteFilter(.init()) }
            }
        } else {
            LoadFailureView(error: error, retry: retry)
        }
    }

    private var deviceCopies: some View {
        Section {
            let copies = visibleCopies
            if copies.isEmpty, !library.isLoading {
                emptyState(library.deviceNotes.allSatisfy { outbox.pendingDeletePaths.contains($0.path) }
                               ? "Aún no hay copias en este dispositivo" : "No hay copias que coincidan",
                           systemImage: "ipad.and.iphone")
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
            Text("Aquí aparecen las últimas notas que has abierto y que este dispositivo pudo guardar.")
        }
        .listRowBackground(Color.kiokuPage)
    }

    @ViewBuilder
    private func noteRows(_ notes: [LibraryNote]) -> some View {
        ForEach(notes) { note in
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
        case .recent: library.noteFilter.isEmpty ? "Las notas que crees tú o con Kio aparecerán aquí." : "No hay notas con estos filtros."
        case .inbox: "La bandeja está vacía."
        case .projects: "No hay proyectos disponibles."
        case .onIPhone: "Aún no hay copias en este dispositivo."
        }
    }
}

private struct NoteFilterPicker: View {
    enum Kind: String, Identifiable {
        case folder, tag
        var id: String { rawValue }
        var title: String { self == .folder ? "Carpetas" : "Etiquetas" }
        var symbol: String { self == .folder ? "folder" : "tag" }
        var all: String { self == .folder ? "Todas las carpetas" : "Todas las etiquetas" }

        func label(for value: String) -> String {
            if self == .tag { return "#\(value)" }
            return value.isEmpty ? "Raíz de la bóveda" : value
        }
    }

    let kind: Kind
    let selected: String?
    let load: () async throws -> NoteLibraryOptions
    let choose: (String?) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var options: NoteLibraryOptions?
    @State private var error: KiokuError?

    var body: some View {
        NavigationStack {
            Group {
                if let options {
                    let all = kind == .folder ? options.folders : options.tags
                    let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
                    let matching = text.isEmpty ? all : all.filter { kind.label(for: $0.value).localizedStandardContains(text) }
                    List {
                        if text.isEmpty { row(kind.all, value: nil) }
                        ForEach(matching) { option in
                            row(kind.label(for: option.value), value: option.value, count: option.count)
                        }
                        if matching.isEmpty {
                            Text(text.isEmpty ? "Todavía no hay \(kind.title.lowercased())." : "No hay coincidencias.")
                                .foregroundStyle(.secondary)
                        }
                    }
                    .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Buscar \(kind.title.lowercased())")
                } else if error == .notFound {
                    ContentUnavailableView("Filtros no disponibles", systemImage: "line.3.horizontal.decrease.circle",
                                           description: Text("Actualiza Kioku en el Mac para filtrar por carpetas y etiquetas."))
                } else if let error {
                    FullScreenFailure(error: error) { await refresh() }
                } else {
                    LoadingView(text: "Cargando \(kind.title.lowercased())…")
                }
            }
            .navigationTitle(kind.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cerrar") { dismiss() } } }
        }
        .task { await refresh() }
    }

    private func row(_ title: String, value: String?, count: Int? = nil) -> some View {
        Button {
            choose(value)
            dismiss()
        } label: {
            HStack(spacing: 10) {
                Text(title).foregroundStyle(.primary)
                Spacer()
                if let count {
                    Text(count, format: .number).foregroundStyle(.secondary).monospacedDigit()
                        .accessibilityLabel(count == 1 ? "1 nota" : "\(count) notas")
                }
                if selected == value {
                    Image(systemName: "checkmark").foregroundStyle(Color.kiokuInk).accessibilityHidden(true)
                }
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .accessibilityAddTraits(selected == value ? .isSelected : [])
    }

    @MainActor
    private func refresh() async {
        error = nil
        do {
            let result = try await load()
            if !Task.isCancelled { options = result }
        } catch {
            if !Task.isCancelled { self.error = KiokuError.displayable(error) }
        }
    }
}

struct LibraryRow: View {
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
