import SwiftUI
import UIKit

/// La hoja solo espera a que el texto quede en disco. La cola vive fuera de la hoja y lo sincroniza.
@MainActor
final class CaptureModel: ObservableObject {
    @Published private(set) var text = ""
    @Published private(set) var saving = false
    @Published private(set) var saveFailed = false
    @Published private(set) var needsReview = false

    private var drafts: DraftStore?
    private var draftID = UUID().uuidString.lowercased()
    private var restored = false

    var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    var tooLong: Bool { trimmed.count > OutboxModel.maxCaptureLength }
    var canSave: Bool { !saving && !trimmed.isEmpty && !tooLong }

    func restore(from store: DraftStore?) {
        guard !restored else { return }
        restored = true
        drafts = store
        guard let draft = store?.draft(DraftStore.Key.capture) else { return }
        text = draft.text
        needsReview = draft.context["state"] == "sending"
        if let id = draft.context["operation"], UUID(uuidString: id) != nil { draftID = id }
    }

    func update(_ value: String) {
        guard value != text else { return }
        text = value
        draftID = UUID().uuidString.lowercased()
        saveFailed = false
        persistDraft()
    }

    func save(confirmed: Bool, enqueue: @MainActor (String, String) async -> Bool) async -> Bool {
        guard canSave, confirmed || !needsReview else { return false }
        saving = true
        defer { saving = false }
        persistDraft()
        guard await enqueue(trimmed, draftID) else {
            saveFailed = true
            return false
        }
        if drafts?.draft(DraftStore.Key.capture)?.context["operation"] == draftID {
            drafts?.clear(DraftStore.Key.capture)
        }
        return true
    }

    private func persistDraft() {
        guard !trimmed.isEmpty else { drafts?.clear(DraftStore.Key.capture); return }
        var context = ["operation": draftID]
        if needsReview { context["state"] = "sending" }
        drafts?.save(text, for: DraftStore.Key.capture, context: context)
    }
}

struct CaptureSheet: View {
    @EnvironmentObject private var outbox: OutboxModel
    @Environment(\.drafts) private var drafts
    @Environment(\.dismiss) private var dismiss
    @StateObject private var model = CaptureModel()
    @State private var confirmOldDraft = false
    @FocusState private var editing: Bool

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    editor
                    if model.tooLong {
                        Text("La captura admite hasta \(OutboxModel.maxCaptureLength) caracteres.")
                            .foregroundStyle(.red)
                    } else if model.saveFailed {
                        Text("No se pudo guardar en este dispositivo. Tu texto sigue aquí.")
                            .foregroundStyle(.red)
                    } else if model.needsReview {
                        Text("Esta captura pudo haberse enviado desde una versión anterior. Comprueba la Bandeja antes de guardarla otra vez.")
                            .foregroundStyle(.secondary)
                    } else {
                        Text("Se guarda en este dispositivo. Kio la organiza cuando pueda; mientras tanto, la puedes ver en Bandeja.")
                            .foregroundStyle(.secondary)
                    }
                }
                .font(.footnote)
                .padding()
                .disabled(model.saving)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Color.kiokuPage.ignoresSafeArea())
            .navigationTitle("Captura rápida")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cerrar") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Guardar") {
                        if model.needsReview { confirmOldDraft = true }
                        else { Task { await save() } }
                    }
                    .fontWeight(.semibold)
                    .disabled(!model.canSave)
                }
            }
            .alert("¿Guardar otra vez?", isPresented: $confirmOldDraft) {
                Button("Guardar de todos modos") { Task { await save(confirmed: true) } }
                Button("Cancelar", role: .cancel) {}
            } message: {
                Text("Si el Mac ya recibió el texto, podrías crear otra captura.")
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .task {
            model.restore(from: drafts)
            try? await Task.sleep(for: .milliseconds(150))
            guard !Task.isCancelled else { return }
            editing = true
        }
    }

    private var editor: some View {
        TextField("Una idea, una tarea, una cita…", text: Binding(get: { model.text }, set: model.update), axis: .vertical)
            .lineLimit(4...9)
            .font(.body)
            .focused($editing)
            .padding(12)
            .background(Color.kiokuInk.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
            .accessibilityLabel("Texto de la captura rápida")
    }

    private func save(confirmed: Bool = false) async {
        guard await model.save(confirmed: confirmed, enqueue: { text, opId in
            await outbox.capture(text, quickID: opId, offerInbox: true)
        }) else { return }
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        dismiss()
    }
}
