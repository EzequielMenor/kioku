import SwiftUI
import UIKit

/// Captura rápida: las ideas conservan el envío offline; notas y tareas se crean en el Mac.
struct CaptureSheet: View {
    enum Kind: String, CaseIterable, Identifiable {
        case idea = "Idea", note = "Nota", task = "Tarea"
        var id: String { rawValue }
        var title: String { "Nueva \(rawValue.lowercased())" }
    }

    @EnvironmentObject private var outbox: OutboxModel
    @Environment(\.dismiss) private var dismiss
    private let initialKind: Kind
    private let creator: CreationClient
    private let onCreated: (String) -> Void

    @State private var kind: Kind
    @State private var idea = ""
    @State private var noteTitle = ""
    @State private var noteBody = ""
    @State private var taskTitle = ""
    @State private var dueDate: Date?
    @State private var saving = false
    @State private var unknownDrafts: [Kind: String] = [:]
    @State private var error: String?
    @State private var confirmDiscard = false
    @FocusState private var focused: Field?

    private enum Field: Hashable { case idea, noteTitle, noteBody, taskTitle }

    init(initialKind: Kind, creator: CreationClient, onCreated: @escaping (String) -> Void) {
        self.initialKind = initialKind
        self.creator = creator
        self.onCreated = onCreated
        _kind = State(initialValue: initialKind)
    }

    private var hasAnyDraft: Bool {
        [idea, noteTitle, noteBody, taskTitle].contains { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            || dueDate != nil
    }
    private var currentDraft: String {
        switch kind {
        case .idea: idea
        case .note: noteTitle + "\u{0}" + noteBody
        case .task: taskTitle + "\u{0}" + (dueDate.map { String(describing: $0) } ?? "")
        }
    }
    private var trimmedIdea: String { idea.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var title: String {
        (kind == .note ? noteTitle : taskTitle).trimmingCharacters(in: .whitespacesAndNewlines)
    }
    private var canSave: Bool {
        guard !saving else { return false }
        if unknownDrafts[kind] == currentDraft || lengthWarning != nil { return false }
        switch kind {
        case .idea: return !trimmedIdea.isEmpty
        case .note, .task: return !title.isEmpty
        }
    }

    private var lengthWarning: String? {
        if kind == .idea, trimmedIdea.count > OutboxModel.maxCaptureLength {
            return "La idea admite hasta \(OutboxModel.maxCaptureLength) caracteres."
        }
        if kind != .idea, title.count > CreationClient.maxTitleLength {
            return "El título admite hasta \(CreationClient.maxTitleLength) caracteres."
        }
        if kind == .note, noteBody.count > CreationClient.maxBodyLength {
            return "La nota admite hasta \(CreationClient.maxBodyLength) caracteres."
        }
        return nil
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if initialKind == .idea {
                        Picker("Tipo de creación", selection: $kind) {
                            ForEach(Kind.allCases) { Text($0.rawValue).tag($0) }
                        }
                        .pickerStyle(.segmented)
                    }

                    switch kind {
                    case .idea:
                        editor($idea, placeholder: "¿Qué quieres guardar?", field: .idea, label: "Texto de la idea")
                    case .note:
                        TextField("Título de la nota", text: $noteTitle)
                            .font(.system(.title2, design: .serif, weight: .semibold))
                            .padding(.vertical, 8)
                            .focused($focused, equals: .noteTitle)
                            .submitLabel(.next)
                            .onSubmit { focused = .noteBody }
                        Divider()
                        editor($noteBody, placeholder: "Escribe aquí (opcional)", field: .noteBody, label: "Texto de la nota")
                    case .task:
                        TextField("Tarea", text: $taskTitle)
                            .textFieldStyle(.roundedBorder)
                            .focused($focused, equals: .taskTitle)
                            .submitLabel(.done)
                            .accessibilityLabel("Título de la tarea")
                        Toggle("Añadir vencimiento", isOn: Binding(
                            get: { dueDate != nil },
                            set: { dueDate = $0 ? Calendar.current.startOfDay(for: .now) : nil }
                        ))
                        .accessibilityHint("Opcional")
                        if dueDate != nil {
                            DatePicker("Vencimiento", selection: Binding(
                                get: { dueDate ?? Calendar.current.startOfDay(for: .now) },
                                set: { dueDate = $0 }
                            ), displayedComponents: .date)
                        }
                    }
                }
                .padding(.horizontal, 22)
                .padding(.vertical, 16)
            }
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom, spacing: 0) { status }
            .background(Color.kiokuPage.ignoresSafeArea())
            .navigationTitle(kind.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancelar") {
                        if !hasAnyDraft { dismiss() }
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
            .disabled(saving)
            .confirmationDialog("¿Descartar el borrador?", isPresented: $confirmDiscard, titleVisibility: .visible) {
                Button("Descartar", role: .destructive) { dismiss() }
                Button("Seguir escribiendo", role: .cancel) {}
            }
            .onChange(of: kind) { _, newKind in
                error = nil
                focusFirstField(of: newKind)
            }
        }
        .task {
            do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
            focusFirstField(of: kind)
        }
    }

    /// Avisos y pista de guardado al pie, junto al teclado: no ocupan el centro de la pantalla ni se mezclan con el formulario.
    @ViewBuilder private var status: some View {
        VStack(alignment: .leading, spacing: 6) {
            if unknownDrafts[kind] == currentDraft {
                Text(CreationClient.Failure.outcomeUnknown.message).font(.footnote)
                Button("He comprobado que no se creó. Permitir otro intento") {
                    unknownDrafts[kind] = nil
                    error = nil
                }
                .font(.subheadline)
            } else if let error = lengthWarning ?? error {
                Text(error).font(.footnote).foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text(kind == .idea ? "Se envía a la bandeja cuando haya conexión." : "Se guarda en el Mac. Necesitas conexión.")
                    .font(.footnote).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 22)
        .padding(.vertical, 10)
        .background(Color.kiokuPage)
    }

    private func focusFirstField(of kind: Kind) {
        switch kind {
        case .idea: focused = .idea
        case .note: focused = .noteTitle
        case .task: focused = .taskTitle
        }
    }

    private func editor(_ value: Binding<String>, placeholder: String, field: Field, label: String) -> some View {
        ZStack(alignment: .topLeading) {
            TextEditor(text: value)
                .focused($focused, equals: field)
                .font(.body)
                .scrollContentBackground(.hidden)
                .accessibilityLabel(label)
            if value.wrappedValue.isEmpty {
                Text(placeholder)
                    .foregroundStyle(.secondary)
                    .padding(.top, 8).padding(.leading, 5)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
        .frame(minHeight: field == .noteBody ? 210 : 120)
    }

    private func save() async {
        guard canSave else { return }
        saving = true
        defer { saving = false }
        switch kind {
        case .idea:
            if await outbox.capture(idea) {
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                clearSavedDraft(for: .idea)
                if hasAnyDraft {
                    error = "Guardado. El otro borrador sigue aquí."
                    focused = nil
                } else {
                    dismiss()
                }
            } else {
                UINotificationFeedbackGenerator().notificationOccurred(.error)
                error = "No se pudo guardar. El texto sigue aquí."
            }
        case .note, .task:
            do {
                let path: String
                if kind == .note {
                    path = try await creator.createNote(title: title, body: noteBody)
                } else {
                    path = try await creator.createTask(title: title, due: dueDate)
                }
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                onCreated(path)
                clearSavedDraft(for: kind)
                if hasAnyDraft {
                    error = "Guardado. El otro borrador sigue aquí."
                    focused = nil
                } else {
                    dismiss()
                }
            } catch let failure as CreationClient.Failure {
                error = failure.message
                if failure == .outcomeUnknown {
                    unknownDrafts[kind] = currentDraft
                }
                UINotificationFeedbackGenerator().notificationOccurred(.error)
            } catch {
                self.error = "No se pudo crear. El borrador sigue aquí."
                UINotificationFeedbackGenerator().notificationOccurred(.error)
            }
        }
    }

    private func clearSavedDraft(for savedKind: Kind) {
        switch savedKind {
        case .idea: idea = ""
        case .note: noteTitle = ""; noteBody = ""
        case .task: taskTitle = ""; dueDate = nil
        }
    }
}
