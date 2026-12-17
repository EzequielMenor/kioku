import SwiftUI
import UIKit

/// Nota manual real: el único alta manual que conserva el iPhone. Necesita conexión y no pasa por la cola.
struct NoteCreateSheet: View {
    @Environment(\.dismiss) private var dismiss
    private let creator: CreationClient
    private let onCreated: (String) -> Void

    @State private var title = ""
    @State private var bodyText = ""
    @State private var saving = false
    @State private var unknownDraft: String?
    @State private var error: String?
    @State private var confirmDiscard = false
    @FocusState private var focused: Field?

    private enum Field: Hashable { case title, body }

    init(creator: CreationClient, onCreated: @escaping (String) -> Void) {
        self.creator = creator
        self.onCreated = onCreated
    }

    private var trimmedTitle: String { title.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var hasDraft: Bool { !trimmedTitle.isEmpty || !bodyText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var currentDraft: String { title + "\u{0}" + bodyText }
    private var lengthWarning: String? {
        if trimmedTitle.count > CreationClient.maxTitleLength {
            return "El título admite hasta \(CreationClient.maxTitleLength) caracteres."
        }
        if bodyText.count > CreationClient.maxBodyLength {
            return "La nota admite hasta \(CreationClient.maxBodyLength) caracteres."
        }
        return nil
    }
    private var canSave: Bool {
        !saving && unknownDraft != currentDraft && lengthWarning == nil && !trimmedTitle.isEmpty
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    TextField("Título de la nota", text: $title)
                        .font(.system(.title2, design: .serif, weight: .semibold))
                        .padding(.vertical, 8)
                        .focused($focused, equals: .title)
                        .submitLabel(.next)
                        .onSubmit { focused = .body }
                    Divider()
                    ZStack(alignment: .topLeading) {
                        TextEditor(text: $bodyText)
                            .focused($focused, equals: .body)
                            .font(.body)
                            .scrollContentBackground(.hidden)
                            .frame(minHeight: 210)
                            .accessibilityLabel("Texto de la nota")
                        if bodyText.isEmpty {
                            Text("Escribe aquí (opcional)")
                                .foregroundStyle(.secondary)
                                .padding(.top, 8)
                                .padding(.leading, 5)
                                .allowsHitTesting(false)
                                .accessibilityHidden(true)
                        }
                    }
                }
                .padding(.horizontal, 22)
                .padding(.vertical, 16)
                .disabled(saving)
            }
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom, spacing: 0) { status }
            .background(Color.kiokuPage.ignoresSafeArea())
            .navigationTitle("Nueva nota")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancelar") {
                        if !hasDraft { dismiss() }
                        else { confirmDiscard = true }
                    }
                    .disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "Guardando…" : "Guardar") { Task { await save() } }
                        .fontWeight(.semibold)
                        .disabled(!canSave)
                }
            }
            .confirmationDialog("¿Descartar el borrador?", isPresented: $confirmDiscard, titleVisibility: .visible) {
                Button("Descartar", role: .destructive) { dismiss() }
                Button("Seguir escribiendo", role: .cancel) {}
            }
        }
        .task {
            do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
            focused = .title
        }
    }

    @ViewBuilder private var status: some View {
        VStack(alignment: .leading, spacing: 6) {
            if unknownDraft == currentDraft {
                Text(CreationClient.Failure.outcomeUnknown.message).font(.footnote)
                Button("He comprobado que no se creó. Permitir otro intento") {
                    unknownDraft = nil
                    error = nil
                }
                .font(.subheadline)
            } else if let error = lengthWarning ?? error {
                Text(error).font(.footnote).foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text("Se guarda en el Mac. Necesitas conexión.")
                    .font(.footnote).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 22)
        .padding(.vertical, 10)
        .background(Color.kiokuPage)
        .disabled(saving)
    }

    private func save() async {
        guard canSave else { return }
        saving = true
        defer { saving = false }
        do {
            let path = try await creator.createNote(title: trimmedTitle, body: bodyText)
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            onCreated(path)
            title = ""
            bodyText = ""
            dismiss()
        } catch let failure as CreationClient.Failure {
            error = failure.message
            if failure == .outcomeUnknown { unknownDraft = currentDraft }
            UINotificationFeedbackGenerator().notificationOccurred(.error)
        } catch {
            self.error = "No se pudo crear. El borrador sigue aquí."
            UINotificationFeedbackGenerator().notificationOccurred(.error)
        }
    }
}
