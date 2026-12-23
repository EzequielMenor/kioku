import SwiftUI

/// Papelera: lo borrado en Kioku se restaura a su carpeta original, con confirmación.
struct TrashView: View {
    @StateObject private var model: TrashModel
    @State private var pending: TrashItem?

    init(connection: ConnectionModel, restored: @escaping () -> Void) {
        _model = StateObject(wrappedValue: TrashModel(connection: connection, restored: restored))
    }

    var body: some View {
        List {
            switch model.phase {
            case .loading:
                LoadingView(text: "Cargando la papelera…")
            case .outdated:
                ProblemView(message: "Tu Mac todavía no permite ver la papelera desde este dispositivo.",
                            advice: "Actualiza Kioku en el Mac. Mientras tanto, restaura desde la Papelera del Mac.")
            case .failed(let error):
                LoadFailureView(error: error) { Task { await model.load() } }
            case .ready:
                if model.items.isEmpty {
                    ContentUnavailableView("Nada que restaurar", systemImage: "trash",
                                           description: Text("Lo que borres en Kioku aparecerá aquí. Lo borrado sin conexión, cuando llegue al Mac."))
                } else {
                    Section {
                        ForEach(model.items) { row($0) }
                    } footer: {
                        Text("Se restaura en su carpeta original. Si allí ya hay otra nota, no se toca ninguna.")
                    }
                }
            }
        }
        .navigationTitle("Papelera")
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.load() }
        .refreshable { await model.load() }
        .confirmationDialog("¿Restaurar «\(pending?.title ?? "")»?",
                            isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
                            titleVisibility: .visible) {
            if let item = pending {
                Button("Restaurar") { Task { await model.restore(item) } }
            }
            Button("Cancelar", role: .cancel) {}
        } message: {
            Text("Volverá a «\(pending?.path ?? "")» en tu Mac.")
        }
        .alert("No se ha restaurado", isPresented: Binding(get: { model.problem != nil }, set: { if !$0 { model.problem = nil } })) {
            Button("Entendido", role: .cancel) {}
        } message: {
            Text(model.problem ?? "")
        }
        .tint(.primary)
    }

    private func row(_ item: TrashItem) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(item.title).font(.body)
            Text(item.path).font(.caption).foregroundStyle(.secondary)
            Text([NoteTypeLabel.text(item.type), item.deletedTime].compactMap { $0 }.joined(separator: " · "))
                .font(.caption).foregroundStyle(.secondary)
            if model.busyID == item.id {
                ProgressView().accessibilityLabel("Restaurando")
            } else {
                Button("Restaurar", systemImage: "arrow.uturn.backward") { pending = item }
                    .buttonStyle(.bordered)
                    .disabled(model.busyID != nil)
                    .accessibilityLabel("Restaurar \(item.title)")
            }
        }
        .padding(.vertical, 4)
    }
}

extension TrashItem {
    var deletedTime: String {
        let date = try? Date(trashedAt, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))
        return "Borrado " + (date?.formatted(date: .abbreviated, time: .shortened) ?? trashedAt)
    }
}
