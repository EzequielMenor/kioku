import SwiftUI
import UIKit

/// La primera línea da nombre a la nota al publicarla. Todo el texto pertenece al mismo editor.
struct NoteCreateSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.drafts) private var drafts
    @EnvironmentObject private var outbox: OutboxModel
    private let id: String
    private let onClosed: (String?) -> Void

    @State private var bodyText: String
    @State private var selection: NSRange
    @State private var couldNotSave = false
    @State private var hasWritten: Bool
    @State private var restoredLegacy = false
    @State private var editableHere = false
    @StateObject private var editor = MarkdownEditorController()

    init(id: String, local: NoteWrite?, onClosed: @escaping (String?) -> Void) {
        self.id = id
        self.onClosed = onClosed
        let text = local?.text ?? ""
        _bodyText = State(initialValue: text)
        _selection = State(initialValue: NSRange(location: (text as NSString).length, length: 0))
        _hasWritten = State(initialValue: local != nil)
    }

    var body: some View {
        NavigationStack {
            MarkdownTextView(text: Binding(get: { bodyText }, set: updateText), selection: $selection,
                             isEditable: editableHere, controller: editor)
                .overlay(alignment: .topLeading) {
                    if bodyText.isEmpty {
                        Text("Empieza a escribir")
                            .foregroundStyle(.secondary)
                            .padding(.top, 12)
                            .padding(.leading, 13)
                            .allowsHitTesting(false)
                            .accessibilityHidden(true)
                    }
                }
                .padding(.horizontal, 12)
                .background(Color.kiokuPage.ignoresSafeArea())
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    VStack(spacing: 0) {
                        if !editableHere {
                            Text("Esta nota se está editando en otra ventana.")
                                .font(.footnote).foregroundStyle(.secondary).padding(8)
                        } else if couldNotSave {
                            NoteStorageWarning { persist() }
                        } else if let problem = outbox.noteCreationFailure(id) {
                            Text(problem).font(.footnote).foregroundStyle(.secondary).padding(8)
                        }
                        MarkdownFormatBar(editor: editor, apply: apply, onHeading: applyHeading)
                            .disabled(!editableHere)
                    }
                }
                .navigationTitle("Nueva nota")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .primaryAction) {
                        Button("Listo") {
                            if couldNotSave { persist() }
                            guard !couldNotSave else { return }
                            onClosed(outbox.createdNote(id)?.path)
                            dismiss()
                        }.fontWeight(.semibold)
                    }
                }
        }
        .interactiveDismissDisabled(couldNotSave)
        .onAppear {
            editableHere = outbox.claimNewEditor(id, editor: editor)
            if editableHere { restoreLegacy() }
        }
        .onDisappear {
            outbox.releaseNewEditor(id, editor: editor)
            outbox.sendNotesSoon()
        }
    }

    private func updateText(_ value: String) {
        guard bodyText != value else { return }
        bodyText = value
        if hasWritten || !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            hasWritten = true
            persist()
        }
    }

    private func apply(_ format: MarkdownFormat) {
        let edit = MarkdownFormatter.apply(format, to: bodyText, selection: selection)
        updateText(edit.text)
        selection = edit.selection
    }

    private func applyHeading(_ level: Int) {
        let edit = MarkdownFormatter.applyHeading(level: level, to: bodyText, selection: selection)
        updateText(edit.text)
        selection = edit.selection
    }

    private func persist() {
        let line = bodyText.split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
        let first = String(line.drop(while: { $0 == "#" || $0.isWhitespace }))
        let plain = InlineParser.plain(InlineParser.parse(first)).trimmingCharacters(in: .whitespacesAndNewlines)
        let title = plain.isEmpty ? "Sin título" : String(plain.prefix(100))
        let write = NoteWrite(id: id, path: nil, title: title, text: bodyText, baseHash: nil,
                              pendingID: nil, revision: UUID().uuidString.lowercased())
        do {
            try outbox.stageNote(write, replacing: restoredLegacy ? DraftStore.Key.newNote : nil)
            restoredLegacy = false
            couldNotSave = false
        } catch {
            couldNotSave = true
        }
    }

    private func restoreLegacy() {
        guard !hasWritten, let draft = drafts?.draft(DraftStore.Key.newNote) else { return }
        let title = draft.context["title"] ?? ""
        let text = title.isEmpty ? draft.text : title + (draft.text.isEmpty ? "" : "\n\n" + draft.text)
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        bodyText = text
        selection = NSRange(location: (text as NSString).length, length: 0)
        hasWritten = true
        restoredLegacy = true
        persist()
    }
}
