import SwiftUI
import UIKit

/// Edita el cuerpo Markdown y conserva sin cambios los bytes de las propiedades de la nota.
struct NoteEditor: View {
    let path: String
    let title: String
    let text: String
    let baseHash: String
    let save: (String, String) async throws -> Void
    let dismiss: () -> Void

    @State private var bodyText: String
    @State private var selection = NSRange(location: 0, length: 0)
    @State private var isSaving = false
    @State private var showDiscardConfirmation = false
    @State private var errorMessage: String?

    init(path: String, title: String, text: String, baseHash: String,
         save: @escaping (String, String) async throws -> Void, dismiss: @escaping () -> Void) {
        self.path = path
        self.title = title
        self.text = text
        self.baseHash = baseHash
        self.save = save
        self.dismiss = dismiss
        _bodyText = State(initialValue: Self.body(of: text))
    }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 8) {
                if Self.frontmatter(in: text) != nil {
                    Label("Las propiedades de la nota se mantienen.", systemImage: "lock")
                        .font(.caption).foregroundStyle(.secondary)
                }
                MarkdownTextView(text: $bodyText, selection: $selection, isEditable: !isSaving)
            }
            .padding(.horizontal)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                MarkdownFormatBar { apply($0) }
            }
            .background(Color.kiokuPage.ignoresSafeArea())
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancelar") { requestDismiss() }.disabled(isSaving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Guardar") { Task { await saveDraft() } }.disabled(isSaving || !isDirty)
                }
            }
            .alert("No se pudo guardar", isPresented: Binding(
                get: { errorMessage != nil }, set: { if !$0 { errorMessage = nil } }
            )) {
                Button("Seguir editando", role: .cancel) {}
            } message: { Text(errorMessage ?? "") }
            .confirmationDialog("¿Descartar los cambios?", isPresented: $showDiscardConfirmation, titleVisibility: .visible) {
                Button("Descartar", role: .destructive) { dismiss() }
                Button("Seguir editando", role: .cancel) {}
            } message: { Text("El texto que has cambiado no se guardará.") }
        }
        .interactiveDismissDisabled(isDirty || isSaving)
        .privacyShield()
    }

    private var isDirty: Bool { bodyText != Self.body(of: text) }

    private func apply(_ format: MarkdownFormat) {
        guard !isSaving else { return }
        let edit = MarkdownFormatter.apply(format, to: bodyText, selection: selection)
        bodyText = edit.text
        selection = edit.selection
    }

    private func saveDraft() async {
        guard !isSaving, isDirty else { return }
        isSaving = true
        defer { isSaving = false }
        let completeText = Self.completeText(original: text, body: bodyText)
        do {
            try await save(completeText, baseHash)
            dismiss()
        } catch ChangeQueue.QueueError.refused(let reason) {
            errorMessage = "\(reason) Copia tu texto antes de cerrar el editor."
        } catch {
            errorMessage = "Tu texto sigue aquí. Comprueba el almacenamiento del iPhone e inténtalo de nuevo."
        }
    }

    private func requestDismiss() {
        if bodyText != Self.body(of: text) { showDiscardConfirmation = true }
        else { dismiss() }
    }

    nonisolated static func frontmatter(in text: String) -> String? {
        let value = text as NSString
        let bomLength = text.hasPrefix("\u{FEFF}") ? 1 : 0
        guard value.length >= bomLength + 4, value.substring(with: NSRange(location: bomLength, length: 3)) == "---" else { return nil }
        let firstBreak = bomLength + 3
        guard firstBreak < value.length else { return nil }
        var cursor = firstBreak
        if value.character(at: cursor) == 13 {
            cursor += 1
            guard cursor < value.length, value.character(at: cursor) == 10 else { return nil }
            cursor += 1
        } else if value.character(at: cursor) == 10 {
            cursor += 1
        } else {
            return nil
        }
        while cursor <= value.length {
            let lineStart = cursor
            while cursor < value.length, value.character(at: cursor) != 10, value.character(at: cursor) != 13 {
                cursor += 1
            }
            if value.substring(with: NSRange(location: lineStart, length: cursor - lineStart)) == "---" {
                if cursor < value.length, value.character(at: cursor) == 13 {
                    cursor += 1
                    if cursor < value.length, value.character(at: cursor) == 10 { cursor += 1 }
                } else if cursor < value.length {
                    cursor += 1
                }
                return value.substring(to: cursor)
            }
            guard cursor < value.length else { break }
            if value.character(at: cursor) == 13, cursor + 1 < value.length, value.character(at: cursor + 1) == 10 {
                cursor += 2
            } else {
                cursor += 1
            }
        }
        return nil
    }

    nonisolated static func body(of text: String) -> String {
        if let frontmatter = frontmatter(in: text) {
            return String((text as NSString).substring(from: (frontmatter as NSString).length))
        }
        return text.hasPrefix("\u{FEFF}") ? String(text.dropFirst()) : text
    }

    nonisolated static func completeText(original: String, body: String) -> String {
        guard let prefix = frontmatter(in: original) else {
            return (original.hasPrefix("\u{FEFF}") ? "\u{FEFF}" : "") + body
        }
        let separator = prefix.last?.isNewline == true ? "" : (prefix.contains("\r\n") ? "\r\n" : "\n")
        return prefix + separator + body
    }
}

// MARK: - atajos de formato

/// Lo que hace cada botón de la barra del editor.
enum MarkdownFormat: String, CaseIterable, Identifiable {
    case heading, bold, italic, code, bullet, todo, quote, link
    var id: String { rawValue }

    var symbol: String {
        switch self {
        case .heading: "textformat.size"
        case .bold: "bold"
        case .italic: "italic"
        case .code: "chevron.left.forwardslash.chevron.right"
        case .bullet: "list.bullet"
        case .todo: "checklist"
        case .quote: "text.quote"
        case .link: "link"
        }
    }

    var label: String {
        switch self {
        case .heading: "Título"
        case .bold: "Negrita"
        case .italic: "Cursiva"
        case .code: "Código"
        case .bullet: "Lista"
        case .todo: "Casilla"
        case .quote: "Cita"
        case .link: "Enlace"
        }
    }
}

/// Texto resultante y dónde queda la selección después de aplicar un atajo.
struct MarkdownEdit: Equatable {
    let text: String
    let selection: NSRange
}

/// Aplica un atajo de formato al texto y a la selección del editor, sin tocar nada más.
enum MarkdownFormatter {
    static func apply(_ format: MarkdownFormat, to text: String, selection: NSRange) -> MarkdownEdit {
        let ns = text as NSString
        let length = ns.length
        let start = min(max(selection.location, 0), length)
        let end = min(max(start, selection.location + selection.length), length)
        switch format {
        case .bold: return wrap(ns, start: start, end: end, open: "**", close: "**")
        case .italic: return wrap(ns, start: start, end: end, open: "*", close: "*")
        case .code: return wrap(ns, start: start, end: end, open: "`", close: "`")
        case .link: return wrap(ns, start: start, end: end, open: "[[", close: "]]")
        case .heading: return lines(ns, start: start, end: end, transform: headingLines)
        case .bullet: return lines(ns, start: start, end: end, transform: bulletLines)
        case .todo: return lines(ns, start: start, end: end, transform: todoLines)
        case .quote: return lines(ns, start: start, end: end, transform: quoteLines)
        }
    }

    // MARK: marcas en línea

    private static func wrap(_ ns: NSString, start: Int, end: Int, open: String, close: String) -> MarkdownEdit {
        let before = ns.substring(to: start)
        let selected = ns.substring(with: NSRange(location: start, length: end - start))
        let after = ns.substring(from: end)
        let openLength = (open as NSString).length

        if selected.isEmpty {
            return MarkdownEdit(text: before + open + close + after,
                                selection: NSRange(location: start + openLength, length: 0))
        }
        // Ya está rodeado por las mismas marcas: quitarlas.
        if markedOutside(before, after, open: open, close: close) {
            let text = String(before.dropLast(open.count)) + selected + String(after.dropFirst(close.count))
            return MarkdownEdit(text: text, selection: NSRange(location: start - openLength, length: end - start))
        }
        // La selección incluye las marcas: quitarlas.
        if markedInside(selected, open: open, close: close) {
            let inner = String(selected.dropFirst(open.count).dropLast(close.count))
            return MarkdownEdit(text: before + inner + after,
                                selection: NSRange(location: start, length: (inner as NSString).length))
        }
        return MarkdownEdit(text: before + open + selected + close + after,
                            selection: NSRange(location: start + openLength, length: end - start))
    }

    private static func markedOutside(_ before: String, _ after: String, open: String, close: String) -> Bool {
        guard before.hasSuffix(open), after.hasPrefix(close) else { return false }
        // Un asterisco suelto no debe comerse la mitad de una negrita (`**hola**` sigue siendo negrita).
        if open == close, open.count == 1, let mark = open.first {
            return before.reversed().prefix { $0 == mark }.count % 2 == 1
                && after.prefix { $0 == mark }.count % 2 == 1
        }
        return true
    }

    private static func markedInside(_ selected: String, open: String, close: String) -> Bool {
        guard selected.hasPrefix(open), selected.hasSuffix(close) else { return false }
        let inner = String(selected.dropFirst(open.count).dropLast(close.count))
        guard !inner.isEmpty else { return false }
        if open == close, open.count == 1, let mark = open.first {
            return !inner.hasPrefix(String(mark)) && !inner.hasSuffix(String(mark))
        }
        return true
    }

    // MARK: marcas de línea

    private static func lines(_ ns: NSString, start: Int, end: Int, transform: ([String]) -> [String]) -> MarkdownEdit {
        let block = blockRange(ns, start: start, end: end)
        let updated = transform(ns.substring(with: block).components(separatedBy: "\n")).joined(separator: "\n")
        let length = (updated as NSString).length
        // Sin selección, el cursor sigue junto a la misma letra: solo lo desplaza la marca que se pone o se quita delante.
        let selection = start == end ? NSRange(location: max(block.location, start + length - block.length), length: 0)
                                     : NSRange(location: block.location, length: length)
        return MarkdownEdit(text: ns.replacingCharacters(in: block, with: updated), selection: selection)
    }

    /// Las líneas que toca la selección, sin el salto final. Si termina justo en el salto de línea, la siguiente no entra.
    private static func blockRange(_ ns: NSString, start: Int, end: Int) -> NSRange {
        var probe = end
        if probe > start, ns.character(at: probe - 1) == 10 { probe -= 1 }
        let previous = ns.range(of: "\n", options: .backwards, range: NSRange(location: 0, length: start))
        let lineStart = previous.location == NSNotFound ? 0 : previous.location + 1
        let next = ns.range(of: "\n", range: NSRange(location: probe, length: ns.length - probe))
        let lineEnd = next.location == NSNotFound ? ns.length : next.location
        return NSRange(location: lineStart, length: max(0, lineEnd - lineStart))
    }

    /// Título: sin marca → `#` → `##` → `###` → sin marca.
    private static func headingLines(_ lines: [String]) -> [String] {
        let next = headingLevel(lines.first ?? "") >= 3 ? 0 : headingLevel(lines.first ?? "") + 1
        return lines.map { line in
            let level = headingLevel(line)
            let rest = level == 0 ? line : String(line.dropFirst(level + 1))
            return next == 0 ? rest : String(repeating: "#", count: next) + " " + rest
        }
    }

    private static func headingLevel(_ line: String) -> Int {
        let hashes = line.prefix { $0 == "#" }.count
        guard hashes >= 1, hashes <= 6 else { return 0 }
        let rest = line.dropFirst(hashes)
        return rest.isEmpty || rest.first == " " ? hashes : 0
    }

    private static func bulletLines(_ lines: [String]) -> [String] {
        guard lines.allSatisfy({ $0.hasPrefix("- ") }) else {
            return lines.map { line in
                if let todo = todoPrefix(line) { return "- " + line.dropFirst(todo.count) }
                return "- " + line
            }
        }
        return lines.map { String($0.dropFirst(2)) }
    }

    private static func todoLines(_ lines: [String]) -> [String] {
        guard lines.allSatisfy({ todoPrefix($0) != nil }) else {
            return lines.map { line in
                line.hasPrefix("- ") ? "- [ ] " + line.dropFirst(2) : "- [ ] " + line
            }
        }
        return lines.map { String($0.dropFirst(todoPrefix($0)?.count ?? 0)) }
    }

    private static func quoteLines(_ lines: [String]) -> [String] {
        guard lines.allSatisfy({ $0.hasPrefix("> ") }) else { return lines.map { "> " + $0 } }
        return lines.map { String($0.dropFirst(2)) }
    }

    private static func todoPrefix(_ line: String) -> String? {
        ["- [ ] ", "- [x] ", "- [X] "].first { line.hasPrefix($0) }
    }
}

/// `UITextView` con la selección a la vista: los atajos de formato necesitan saber dónde está el cursor.
struct MarkdownTextView: UIViewRepresentable {
    @Binding var text: String
    @Binding var selection: NSRange
    let isEditable: Bool

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.delegate = context.coordinator
        view.font = .monospacedSystemFont(ofSize: UIFont.preferredFont(forTextStyle: .body).pointSize, weight: .regular)
        view.adjustsFontForContentSizeCategory = true
        view.backgroundColor = .clear
        view.accessibilityLabel = "Texto de la nota"
        view.keyboardDismissMode = .interactive
        // Markdown literal: ni comillas ni guiones «inteligentes».
        view.smartQuotesType = .no
        view.smartDashesType = .no
        context.coordinator.assign(text, selection, isEditable, to: view)
        DispatchQueue.main.async { view.becomeFirstResponder() }
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.parent = self
        context.coordinator.assign(text, selection, isEditable, to: view)
        if !context.coordinator.didFocus, isEditable, view.window != nil {
            context.coordinator.didFocus = true
            view.becomeFirstResponder()
        }
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: MarkdownTextView
        var didFocus = false
        private var isAssigning = false

        init(_ parent: MarkdownTextView) { self.parent = parent }

        /// Lo que se escribe desde fuera (el atajo de formato) no debe rebotar como si lo hubiera escrito el usuario.
        func assign(_ text: String, _ selection: NSRange, _ isEditable: Bool, to view: UITextView) {
            isAssigning = true
            defer { isAssigning = false }
            if view.text != text { replaceChanged(in: view, with: text) }
            if view.selectedRange != selection { view.selectedRange = selection }
            if view.isEditable != isEditable { view.isEditable = isEditable }
        }

        /// Cambia solo el trozo distinto. Asignar `view.text` entero manda el cursor y la vista al final de la nota y borra
        /// el historial de deshacer.
        private func replaceChanged(in view: UITextView, with text: String) {
            let old = view.text as NSString, new = text as NSString
            guard old.length > 0 else { view.text = text; return }
            let shortest = min(old.length, new.length)
            var prefix = 0
            while prefix < shortest, old.character(at: prefix) == new.character(at: prefix) { prefix += 1 }
            // Sin partir un emoji o una letra con tilde compuesta.
            if prefix < old.length { prefix = min(prefix, old.rangeOfComposedCharacterSequence(at: prefix).location) }
            if prefix < new.length { prefix = min(prefix, new.rangeOfComposedCharacterSequence(at: prefix).location) }
            var suffix = 0
            while suffix < shortest - prefix, old.character(at: old.length - suffix - 1) == new.character(at: new.length - suffix - 1) { suffix += 1 }
            if suffix > 0 {
                let cut = old.rangeOfComposedCharacterSequence(at: old.length - suffix)
                if cut.location < old.length - suffix { suffix = old.length - NSMaxRange(cut) }
            }
            let changed = NSRange(location: prefix, length: old.length - prefix - suffix)
            guard let from = view.position(from: view.beginningOfDocument, offset: changed.location),
                  let to = view.position(from: from, offset: changed.length),
                  let range = view.textRange(from: from, to: to) else { view.text = text; return }
            let offset = view.contentOffset
            view.replace(range, withText: new.substring(with: NSRange(location: prefix, length: new.length - prefix - suffix)))
            view.setContentOffset(offset, animated: false)
        }

        func textViewDidChange(_ textView: UITextView) {
            guard !isAssigning else { return }
            parent.text = textView.text
        }

        func textViewDidChangeSelection(_ textView: UITextView) {
            guard !isAssigning else { return }
            let range = textView.selectedRange
            if parent.selection != range { parent.selection = range }
        }
    }
}

/// Atajos de formato al pie del editor: quedan pegados al teclado mientras se escribe y no lo cierran.
struct MarkdownFormatBar: View {
    let apply: (MarkdownFormat) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 2) {
                ForEach(MarkdownFormat.allCases) { format in
                    Button { apply(format) } label: {
                        Image(systemName: format.symbol)
                            .font(.body)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(format.label)
                }
            }
            .padding(.horizontal, 8)
        }
        .frame(height: 52)
        .background(.bar)
    }
}
