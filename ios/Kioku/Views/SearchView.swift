import SwiftUI

struct SearchView: View {
    @ObservedObject var model: SearchModel

    var body: some View {
        content
            .navigationTitle("Buscar")
            .toolbar { ToolbarItem(placement: .topBarTrailing) { CaptureButton() } }
            .searchable(text: $model.query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Buscar en tus notas")
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .onSubmit(of: .search) { model.searchNow() }
    }

    @ViewBuilder
    private var content: some View {
        if model.trimmedQuery.isEmpty {
            ContentUnavailableView {
                Label("Busca en tu bóveda", systemImage: "magnifyingglass")
            } description: {
                Text("Escribe una palabra del título o del texto de una nota, tarea o proyecto.")
            }
        } else if let error = model.error, model.results.isEmpty {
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
                ForEach(model.results) { hit in
                    NavigationLink(value: NoteRoute(path: hit.path)) { SearchRow(hit: hit) }
                }
            }
            .overlay(alignment: .top) { if model.isSearching { ProgressView().padding(.top, 8) } }
        }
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
