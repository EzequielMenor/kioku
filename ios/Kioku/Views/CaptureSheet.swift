import SwiftUI
import UIKit

/// Captura rápida: se abre con el teclado activo, guarda en el iPhone al instante y se envía sola cuando hay conexión.
struct CaptureSheet: View {
    @EnvironmentObject private var outbox: OutboxModel
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var saving = false
    @State private var confirmDiscard = false
    @FocusState private var focused: Bool

    private var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var tooLong: Bool { trimmed.count > OutboxModel.maxCaptureLength }
    private var canSave: Bool { !trimmed.isEmpty && !tooLong && !saving }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 8) {
                ZStack(alignment: .topLeading) {
                    TextEditor(text: $text)
                        .focused($focused)
                        .font(.body)
                        .scrollContentBackground(.hidden)
                        .accessibilityLabel("Texto de la captura")
                    if text.isEmpty {
                        Text("¿Qué quieres guardar? Una idea, una tarea, una nota…")
                            .foregroundStyle(.secondary)
                            .padding(.top, 8).padding(.leading, 5)
                            .allowsHitTesting(false)
                            .accessibilityHidden(true)
                    }
                }
                if tooLong {
                    Label("Es demasiado largo: máximo \(OutboxModel.maxCaptureLength.formatted()) caracteres.", systemImage: "exclamationmark.triangle.fill")
                        .font(.footnote).foregroundStyle(.orange)
                } else {
                    Text("Va a tu bandeja. Si no hay conexión, se queda en el iPhone y se envía sola cuando vuelva.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal)
            .padding(.top, 8)
            .navigationTitle("Nueva captura")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancelar") {
                        if trimmed.isEmpty { dismiss() } else { confirmDiscard = true }
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Guardar") { Task { await save() } }
                        .fontWeight(.semibold)
                        .disabled(!canSave)
                }
            }
            .confirmationDialog("¿Descartar esta captura?", isPresented: $confirmDiscard, titleVisibility: .visible) {
                Button("Descartar", role: .destructive) { dismiss() }
                Button("Seguir escribiendo", role: .cancel) {}
            }
        }
        .interactiveDismissDisabled(!trimmed.isEmpty)
        .presentationDetents([.medium, .large])
        .task {
            try? await Task.sleep(for: .milliseconds(150)) // la hoja tiene que estar en pantalla para que el teclado salga
            focused = true
        }
    }

    private func save() async {
        saving = true
        defer { saving = false }
        if await outbox.capture(text) {
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            dismiss()
        } else {
            UINotificationFeedbackGenerator().notificationOccurred(.error)
        }
    }
}
