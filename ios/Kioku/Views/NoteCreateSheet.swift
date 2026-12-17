import SwiftUI
import UIKit

/// Nota manual real: usa el mismo editor con estilo en vivo y la misma barra de formato que «Editar»,
/// con el campo de título arriba. Necesita conexión y no pasa por la cola.
struct NoteCreateSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.drafts) private var drafts
    private let creator: CreationClient
    private let onCreated: (String) -> Void

    @State private var title = ""
    @State private var bodyText = ""
    @State private var selection = NSRange(location: 0, length: 0)
    @State private var saving = false
    @State private var unknownDraft: String?
    @State private var error: String?
    @State private var confirmDiscard = false
    @State private var recoveredDraft = false
    @State private var didRestoreDraft = false
    @StateObject private var editor = MarkdownEditorController()
    @FocusState private var titleFocused: Bool

    private let draftKey = DraftStore.Key.newNote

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
            VStack(alignment: .leading, spacing: 0) {
                if recoveredDraft {
                    RecoveredDraftBanner { discardRecoveredDraft() }
                        .padding(.horizontal, 22)
                        .padding(.top, 8)
                }
                VStack(alignment: .leading, spacing: 0) {
                    TextField("Título de la nota", text: $title)
                        .font(.system(.title2, design: .serif, weight: .semibold))
                        .padding(.vertical, 8)
                        .focused($titleFocused)
                        .submitLabel(.next)
                        .onSubmit { editor.focus() }
                        .disabled(saving)
                    Divider()
                }
                .padding(.horizontal, 22)
                .padding(.top, recoveredDraft ? 0 : 8)
                MarkdownTextView(text: $bodyText, selection: $selection, isEditable: !saving,
                                 controller: editor, autoFocus: false)
                    .overlay(alignment: .topLeading) {
                        if bodyText.isEmpty {
                            Text("Escribe aquí (opcional)")
                                .foregroundStyle(.secondary)
                                .padding(.top, 12)
                                .padding(.leading, 13)
                                .allowsHitTesting(false)
                                .accessibilityHidden(true)
                        }
                    }
                    .padding(.horizontal, 12)
            }
            .background(Color.kiokuPage.ignoresSafeArea())
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 0) {
                    status
                    MarkdownFormatBar(apply: { apply($0) }, onHeading: { applyHeading(level: $0) })
                }
            }
            .navigationTitle("Nueva nota")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancelar") {
                        if !hasDraft {
                            drafts?.clear(draftKey)
                            dismiss()
                        } else {
                            confirmDiscard = true
                        }
                    }
                    .disabled(saving)
                }
                ToolbarItemGroup(placement: .confirmationAction) {
                    Button { editor.undo() } label: { Image(systemName: "arrow.uturn.backward") }
                        .disabled(!editor.canUndo || saving)
                        .accessibilityLabel("Deshacer")
                    Button { editor.redo() } label: { Image(systemName: "arrow.uturn.forward") }
                        .disabled(!editor.canRedo || saving)
                        .accessibilityLabel("Rehacer")
                    Button(saving ? "Guardando…" : "Guardar") { Task { await save() } }
                        .fontWeight(.semibold)
                        .disabled(!canSave)
                }
            }
            .confirmationDialog("¿Descartar el borrador?", isPresented: $confirmDiscard, titleVisibility: .visible) {
                Button("Descartar", role: .destructive) {
                    drafts?.clear(draftKey)
                    title = ""
                    bodyText = ""
                    dismiss()
                }
                Button("Seguir escribiendo", role: .cancel) {}
            }
        }
        .task {
            do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
            titleFocused = true
        }
        .onAppear { restoreDraftIfNeeded() }
        .onChange(of: bodyText) { _, _ in persistDraft() }
        .onChange(of: title) { _, _ in persistDraft() }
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

    private func apply(_ format: MarkdownFormat) {
        guard !saving else { return }
        let edit = MarkdownFormatter.apply(format, to: bodyText, selection: selection)
        bodyText = edit.text
        selection = edit.selection
    }

    private func applyHeading(level: Int) {
        guard !saving else { return }
        let edit = MarkdownFormatter.applyHeading(level: level, to: bodyText, selection: selection)
        bodyText = edit.text
        selection = edit.selection
    }

    private func restoreDraftIfNeeded() {
        guard !didRestoreDraft else { return }
        didRestoreDraft = true
        guard let draft = drafts?.draft(draftKey) else { return }
        let storedTitle = draft.context["title"] ?? ""
        if !storedTitle.isEmpty || !draft.text.isEmpty {
            title = storedTitle
            bodyText = draft.text
            selection = NSRange(location: (draft.text as NSString).length, length: 0)
            recoveredDraft = true
        } else {
            drafts?.clear(draftKey)
        }
    }

    private func persistDraft() {
        guard didRestoreDraft, !saving else { return }
        if !hasDraft {
            drafts?.clear(draftKey)
            if recoveredDraft { recoveredDraft = false }
        } else {
            let context = trimmedTitle.isEmpty ? [:] : ["title": title]
            drafts?.save(bodyText, for: draftKey, context: context)
        }
    }

    private func discardRecoveredDraft() {
        title = ""
        bodyText = ""
        selection = NSRange(location: 0, length: 0)
        recoveredDraft = false
        drafts?.clear(draftKey)
    }

    private func save() async {
        guard canSave else { return }
        saving = true
        defer { saving = false }
        do {
            let path = try await creator.createNote(title: trimmedTitle, body: bodyText)
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            drafts?.clear(draftKey)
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
