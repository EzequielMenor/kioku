import SwiftUI

struct NoteView: View {
    @StateObject private var model: NoteModel
    @EnvironmentObject private var navigator: NoteNavigator
    @State private var missingTarget: String?
    @State private var resolveError: KiokuError?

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
        .task { if model.output == nil { await model.load() } }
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
    }

    private func content(_ note: NoteContent) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let cachedAt = model.cachedAt { OfflineBanner(cachedAt: cachedAt) }
                if let error = model.error {
                    LoadFailureView(error: error) { Task { await model.load() } }
                }
                if !note.properties.isEmpty { properties(note.properties) }
                if note.blocks.isEmpty {
                    Text("Esta nota está vacía.").foregroundStyle(.secondary)
                } else {
                    MarkdownView(blocks: note.blocks)
                }
                if !note.backlinks.isEmpty { backlinks(note.backlinks) }
            }
            .padding()
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .refreshable { await model.load() }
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
