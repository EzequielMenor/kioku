import SwiftUI
import UIKit

/// Edita el cuerpo Markdown y conserva sin cambios los bytes de las propiedades de la nota.
struct NoteEditor: View {
    let title: String
    let dismiss: () -> Void
    private let session: NoteEditSession
    /// Dentro de una columna usa la barra de navegación de esa pila, sin la suya.
    private let embedded: Bool
    /// Solo en columna: abre Kio al lado con esta nota de referencia.
    private let askKio: (() -> Void)?

    @EnvironmentObject private var outbox: OutboxModel
    @Environment(\.noteFocusAction) private var noteFocusAction
    @State private var bodyText: String
    @State private var selection = NSRange(location: 0, length: 0)
    @State private var couldNotSave = false
    @StateObject private var editor = MarkdownEditorController()

    init(session: NoteEditSession, embedded: Bool = false, askKio: (() -> Void)? = nil, dismiss: @escaping () -> Void) {
        self.askKio = askKio
        title = session.title
        self.dismiss = dismiss
        self.session = session
        self.embedded = embedded
        _bodyText = State(initialValue: session.body ?? Self.body(of: session.text))
        _selection = State(initialValue: session.selection)
        _couldNotSave = State(initialValue: session.unsavedLocally)
    }

    var body: some View {
        if embedded {
            content
        } else {
            NavigationStack { content }
                .interactiveDismissDisabled(couldNotSave)
                .privacyShield()
        }
    }

    private var content: some View {
        MarkdownTextView(text: Binding(get: { bodyText }, set: updateText), selection: $selection,
                         isEditable: true, controller: editor, initialOffset: session.scrollOffset,
                         onScroll: { session.scrollOffset = $0 }, initialUndo: session.beforeLastEdit)
            .padding(.horizontal, 12)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 0) {
                    if couldNotSave { NoteStorageWarning(retry: persist) }
                    MarkdownFormatBar(editor: editor, apply: apply, onHeading: applyHeading)
                }
            }
            .background(Color.kiokuPage.ignoresSafeArea())
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if let noteFocusAction { NoteFocusButton(action: noteFocusAction) }
                    Button("Listo") {
                        if couldNotSave { persist() }
                        guard !couldNotSave else { return }
                        editor.textView?.resignFirstResponder()
                        outbox.releaseEditor(session)
                        dismiss()
                    }.fontWeight(.semibold)
                }
                if let askKio {
                    ToolbarItem(placement: .secondaryAction) {
                        Button("Preguntar a Kio", systemImage: "sparkles", action: askKio)
                    }
                }
            }
        .onAppear {
            if session.legacyDraftKey != nil || couldNotSave { persist() }
        }
        .onDisappear { outbox.sendNotesSoon() }
        .onChange(of: selection) { _, value in session.selection = value }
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

    private func updateText(_ value: String) {
        guard bodyText != value else { return }
        session.beforeLastEdit = EditorSnapshot(text: bodyText, selection: selection)
        bodyText = value
        session.body = value
        persist()
    }

    private func persist() {
        let write = NoteWrite(id: session.writerID, path: session.path, title: title,
                              text: Self.completeText(original: session.text, body: bodyText),
                              baseHash: session.baseHash, pendingID: session.pendingID,
                              revision: UUID().uuidString.lowercased())
        do {
            try outbox.stageNote(write, replacing: session.legacyDraftKey)
            session.legacyDraftKey = nil
            couldNotSave = false
            session.unsavedLocally = false
        } catch {
            couldNotSave = true
            session.unsavedLocally = true
        }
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

struct NoteStorageWarning: View {
    let retry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("No se ha podido guardar el último texto en este dispositivo.")
                .font(.footnote)
            Button("Volver a intentar", action: retry)
                .font(.subheadline)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal)
        .padding(.vertical, 6)
        .background(.bar)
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
        case .bold: return wrap(.strong, text, ns, start: start, end: end, open: "**", close: "**")
        case .italic: return wrap(.emphasis, text, ns, start: start, end: end, open: "*", close: "*")
        case .code: return wrap(.code, text, ns, start: start, end: end, open: "`", close: "`")
        case .link: return wrap(.wikilink, text, ns, start: start, end: end, open: "[[", close: "]]")
        case .heading: return lines(ns, start: start, end: end, transform: headingCycleLines)
        case .bullet: return lines(ns, start: start, end: end, transform: bulletLines)
        case .todo: return lines(ns, start: start, end: end, transform: todoLines)
        case .quote: return lines(ns, start: start, end: end, transform: quoteLines)
        }
    }

    /// El menú «Título» fija un nivel concreto: 1 Título, 2 Subtítulo, 3 Apartado y 0 Texto normal.
    static func applyHeading(level: Int, to text: String, selection: NSRange) -> MarkdownEdit {
        let ns = text as NSString
        let length = ns.length
        let start = min(max(selection.location, 0), length)
        let end = min(max(start, selection.location + selection.length), length)
        let target = min(max(level, 0), 6)
        return lines(ns, start: start, end: end) { lines in
            lines.map { line in
                let rest = stripHeading(line)
                return target == 0 ? rest : String(repeating: "#", count: target) + " " + rest
            }
        }
    }

    // MARK: marcas en línea

    private static func wrap(_ kind: InlineFormatSpan.Kind, _ text: String, _ ns: NSString, start: Int, end: Int, open: String, close: String) -> MarkdownEdit {
        let openLength = (open as NSString).length
        let closeLength = (close as NSString).length
        let selectedRange = NSRange(location: start, length: end - start)
        if selectedRange.length == 0, let removed = removeEmptyPair(kind, text, ns, at: start) {
            return removed
        }
        let spans = InlineSpanScanner.spans(in: text)
        if let span = bestSpan(kind, in: spans, selection: selectedRange) {
            return remove(span, from: text, selection: selectedRange)
        }
        let before = ns.substring(to: start)
        let selected = ns.substring(with: NSRange(location: start, length: end - start))
        let after = ns.substring(from: end)
        if selected.isEmpty {
            return MarkdownEdit(text: before + open + close + after,
                                selection: NSRange(location: start + openLength, length: 0))
        }
        return MarkdownEdit(text: before + open + selected + close + after,
                            selection: NSRange(location: start + openLength, length: end - start))
    }

    /// La pareja vacía que dejó una pulsación anterior (p. ej. `**|**` o `[[|]]`) se quita al volver a pulsar.
    private static func removeEmptyPair(_ kind: InlineFormatSpan.Kind, _ text: String, _ ns: NSString, at caret: Int) -> MarkdownEdit? {
        let star: unichar = 42
        let tick: unichar = 96
        let openLength: Int
        let closeLength: Int
        switch kind {
        case .strong:
            let before = trailingCount(star, in: ns, end: caret)
            let after = leadingCount(star, in: ns, from: caret)
            guard before >= 2, after >= 2 else { return nil }
            openLength = 2; closeLength = 2
        case .emphasis:
            let before = trailingCount(star, in: ns, end: caret)
            let after = leadingCount(star, in: ns, from: caret)
            guard before % 2 == 1, after % 2 == 1 else { return nil }
            openLength = 1; closeLength = 1
        case .code:
            let before = trailingCount(tick, in: ns, end: caret)
            let after = leadingCount(tick, in: ns, from: caret)
            guard before > 0, before == after else { return nil }
            openLength = 1; closeLength = 1
        case .wikilink:
            guard caret >= 2, caret + 2 <= ns.length,
                  ns.character(at: caret - 2) == 91, ns.character(at: caret - 1) == 91,
                  ns.character(at: caret) == 93, ns.character(at: caret + 1) == 93 else { return nil }
            openLength = 2; closeLength = 2
        }
        guard caret >= openLength, caret + closeLength <= ns.length else { return nil }
        let before = ns.substring(to: caret - openLength)
        let after = ns.substring(from: caret + closeLength)
        return MarkdownEdit(text: before + after, selection: NSRange(location: caret - openLength, length: 0))
    }

    private static func trailingCount(_ char: unichar, in ns: NSString, end: Int) -> Int {
        var count = 0
        var index = end - 1
        while index >= 0, ns.character(at: index) == char { count += 1; index -= 1 }
        return count
    }

    private static func leadingCount(_ char: unichar, in ns: NSString, from start: Int) -> Int {
        var count = 0
        var index = start
        while index < ns.length, ns.character(at: index) == char { count += 1; index += 1 }
        return count
    }

    /// El tramo que se quita es el que envuelve la selección o el cursor, aunque haya otros formatos dentro.
    private static func bestSpan(_ kind: InlineFormatSpan.Kind, in spans: [InlineFormatSpan], selection: NSRange) -> InlineFormatSpan? {
        let matching = spans.filter { $0.kind == kind }
        if let exact = matching.first(where: { $0.fullRange == selection }) { return exact }
        let starts = selection.location
        let ends = NSMaxRange(selection)
        let containing = matching.filter { span in
            let content = span.contentRange
            if selection.length == 0 {
                return content.location <= starts && starts <= NSMaxRange(content)
            }
            return content.location <= starts && ends <= NSMaxRange(content)
        }
        return containing.min { $0.contentRange.length < $1.contentRange.length }
    }

    private static func remove(_ span: InlineFormatSpan, from text: String, selection: NSRange) -> MarkdownEdit {
        let ns = text as NSString
        let ranges = [span.openRange, span.closeRange].sorted { $0.location > $1.location }
        var updated = text
        for range in ranges { updated = (updated as NSString).replacingCharacters(in: range, with: "") }
        let mappedStart = map(selection.location, removing: [span.openRange, span.closeRange])
        let mappedEnd = map(NSMaxRange(selection), removing: [span.openRange, span.closeRange])
        return MarkdownEdit(text: updated, selection: NSRange(location: mappedStart, length: max(0, mappedEnd - mappedStart)))
    }

    /// Dónde queda un punto del texto después de borrar unos rangos.
    private static func map(_ offset: Int, removing ranges: [NSRange]) -> Int {
        var delta = 0
        for range in ranges.sorted(by: { $0.location < $1.location }) {
            if offset >= NSMaxRange(range) {
                delta += range.length
            } else if offset > range.location {
                return range.location - delta
            } else {
                break
            }
        }
        return offset - delta
    }

    // MARK: marcas de línea

    private static func lines(_ ns: NSString, start: Int, end: Int, transform: ([String]) -> [String]) -> MarkdownEdit {
        let block = blockRange(ns, start: start, end: end)
        let originalLines = ns.substring(with: block).components(separatedBy: "\n")
        let updatedLines = transform(originalLines)
        let updated = updatedLines.joined(separator: "\n")
        let updatedLength = (updated as NSString).length
        let selection: NSRange
        if start == end {
            let relative = start - block.location
            var lineIndex = 0
            var consumed = 0
            for (index, line) in originalLines.enumerated() {
                let lineLength = (line as NSString).length
                if relative <= consumed + lineLength { lineIndex = index; break }
                consumed += lineLength + 1
                lineIndex = index
            }
            let oldLength = (originalLines[lineIndex] as NSString).length
            let newLength = (updatedLines[lineIndex] as NSString).length
            let inside = min(max(relative - consumed, 0), oldLength)
            let newInside = min(max(inside + (newLength - oldLength), 0), newLength)
            var beforeNew = 0
            for index in 0..<lineIndex { beforeNew += (updatedLines[index] as NSString).length + 1 }
            selection = NSRange(location: block.location + beforeNew + newInside, length: 0)
        } else {
            selection = NSRange(location: block.location, length: updatedLength)
        }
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

    /// Título como atajo de compatibilidad: sin marca → `#` → `##` → `###` → sin marca. La barra usa `applyHeading`.
    private static func headingCycleLines(_ lines: [String]) -> [String] {
        let next = headingLevel(lines.first ?? "") >= 3 ? 0 : headingLevel(lines.first ?? "") + 1
        return lines.map { line in
            let rest = stripHeading(line)
            return next == 0 ? rest : String(repeating: "#", count: next) + " " + rest
        }
    }

    private static func headingLevel(_ line: String) -> Int {
        let hashes = line.prefix { $0 == "#" }.count
        guard hashes >= 1, hashes <= 6 else { return 0 }
        let rest = line.dropFirst(hashes)
        return rest.isEmpty || rest.first == " " || rest.first == "\t" ? hashes : 0
    }

    private static func stripHeading(_ line: String) -> String {
        let hashes = line.prefix { $0 == "#" }.count
        guard (1...6).contains(hashes) else { return line }
        let rest = line.dropFirst(hashes)
        guard rest.isEmpty || rest.first == " " || rest.first == "\t" else { return line }
        if rest.isEmpty { return "" }
        return String(rest.dropFirst())
    }

    private static func bulletLines(_ lines: [String]) -> [String] {
        let allBullets = lines.allSatisfy(isBullet)
        return lines.map { line in
            if allBullets { return String(line.dropFirst(2)) }
            if let todo = todoPrefix(line) { return "- " + line.dropFirst(todo.count) }
            if isBullet(line) { return line }
            return "- " + line
        }
    }

    private static func isBullet(_ line: String) -> Bool {
        line.hasPrefix("- ") && todoPrefix(line) == nil
    }

    private static func todoLines(_ lines: [String]) -> [String] {
        guard lines.allSatisfy({ todoPrefix($0) != nil }) else {
            return lines.map { line in
                if todoPrefix(line) != nil { return line }
                if line.hasPrefix("- ") { return "- [ ] " + line.dropFirst(2) }
                return "- [ ] " + line
            }
        }
        return lines.map { String($0.dropFirst(todoPrefix($0)?.count ?? 0)) }
    }

    private static func quoteLines(_ lines: [String]) -> [String] {
        guard lines.allSatisfy({ quotePrefixLength($0) > 0 }) else {
            return lines.map { line in
                if quotePrefixLength(line) > 0 { return line }
                return "> " + line
            }
        }
        return lines.map { line in
            let length = quotePrefixLength(line)
            return String(line.dropFirst(length))
        }
    }

    private static func quotePrefixLength(_ line: String) -> Int {
        if line.hasPrefix("> ") { return 2 }
        if line.hasPrefix(">") { return 1 }
        return 0
    }

    private static func todoPrefix(_ line: String) -> String? {
        ["- [ ] ", "- [x] ", "- [X] ", "- [ ]", "- [x]", "- [X]"].first { line.hasPrefix($0) }
    }
}

/// Qué hacer al pulsar Intro: seguir la lista, casilla, lista numerada o cita; en un elemento vacío, quitarla y salir.
enum MarkdownEnter {
    static func apply(to text: String, selection: NSRange) -> MarkdownEdit {
        let ns = text as NSString
        let length = ns.length
        let start = min(max(selection.location, 0), length)
        let end = min(max(start, selection.location + selection.length), length)
        let plain = MarkdownEdit(text: ns.replacingCharacters(in: NSRange(location: start, length: end - start), with: "\n"),
                                 selection: NSRange(location: start + 1, length: 0))
        guard start == end else { return plain }
        let line = lineRange(in: ns, at: start)
        let content = ns.substring(with: line)
        let offset = start - line.location
        guard let prefix = continuation(of: content, cursor: offset) else { return plain }
        if prefix.isLineEmpty {
            let updated = ns.replacingCharacters(in: NSRange(location: line.location, length: prefix.length), with: "")
            return MarkdownEdit(text: updated, selection: NSRange(location: line.location, length: 0))
        }
        let insert = "\n" + prefix.next
        let updated = ns.replacingCharacters(in: NSRange(location: start, length: 0), with: insert)
        return MarkdownEdit(text: updated, selection: NSRange(location: start + (insert as NSString).length, length: 0))
    }

    private struct Continuation {
        let length: Int
        let next: String
        let isLineEmpty: Bool
    }

    private static func lineRange(in ns: NSString, at location: Int) -> NSRange {
        let previous = ns.range(of: "\n", options: .backwards, range: NSRange(location: 0, length: location))
        let lineStart = previous.location == NSNotFound ? 0 : previous.location + 1
        let next = ns.range(of: "\n", range: NSRange(location: location, length: ns.length - location))
        let lineEnd = next.location == NSNotFound ? ns.length : next.location
        return NSRange(location: lineStart, length: lineEnd - lineStart)
    }

    private static func continuation(of line: String, cursor: Int) -> Continuation? {
        var index = line.startIndex
        while index < line.endIndex, line[index] == " " || line[index] == "\t" { index = line.index(after: index) }
        let indent = String(line[line.startIndex..<index])
        let indentLength = indent.utf16.count
        let rest = line[index...]

        func result(prefix raw: String, rest after: Substring, next: String) -> Continuation? {
            let prefix = indent + raw
            let prefixLength = prefix.utf16.count
            guard cursor >= prefixLength else { return nil }
            let isEmpty = after.trimmingCharacters(in: .whitespaces).isEmpty
            return Continuation(length: prefixLength, next: indent + next, isLineEmpty: isEmpty)
        }

        // Casilla: - [ ] texto / - [x] texto
        for marker in ["- [ ] ", "- [x] ", "- [X] "] where rest.hasPrefix(marker) {
            return result(prefix: marker, rest: rest.dropFirst(marker.count), next: "- [ ] ")
        }
        if rest == "- [ ]" || rest == "- [x]" || rest == "- [X]" {
            return result(prefix: String(rest), rest: "", next: "- [ ] ")
        }
        // Viñeta: - / * / + seguido de espacio o sola.
        if let first = rest.first, "-*+".contains(first) {
            let afterMarker = rest.dropFirst()
            if afterMarker.isEmpty {
                return result(prefix: String(first), rest: "", next: "\(first) ")
            }
            if let space = afterMarker.first, space == " " || space == "\t" {
                return result(prefix: String(first) + String(space), rest: afterMarker.dropFirst(), next: "\(first) ")
            }
        }
        // Lista numerada: 1. texto / 2) texto
        let digits = rest.prefix { $0.isASCII && $0.isNumber }
        if !digits.isEmpty, digits.count <= 9, let number = Int(digits) {
            let afterDigits = rest.dropFirst(digits.count)
            if let delimiter = afterDigits.first, delimiter == "." || delimiter == ")" {
                let tail = afterDigits.dropFirst()
                if tail.isEmpty {
                    return result(prefix: String(digits) + String(delimiter), rest: "", next: "\(number + 1)\(delimiter) ")
                }
                if let space = tail.first, space == " " || space == "\t" {
                    return result(prefix: String(digits) + String(delimiter) + String(space), rest: tail.dropFirst(),
                                  next: "\(number + 1)\(delimiter) ")
                }
            }
        }
        // Cita: > texto
        if rest.hasPrefix("> ") {
            return result(prefix: "> ", rest: rest.dropFirst(2), next: "> ")
        }
        if rest.hasPrefix(">") {
            return result(prefix: ">", rest: rest.dropFirst(), next: "> ")
        }
        return nil
    }
}

/// Botones Deshacer/Rehacer del editor: actúan sobre el `undoManager` del `UITextView`.
struct EditorSnapshot {
    let text: String
    let selection: NSRange
}

@MainActor
final class MarkdownEditorController: ObservableObject {
    @Published private(set) var canUndo = false
    @Published private(set) var canRedo = false
    weak var textView: UITextView?

    func attach(_ view: UITextView) {
        guard textView !== view else { return }
        textView = view
        DispatchQueue.main.async { [weak self] in self?.refresh() }
    }

    func refresh() {
        let manager = textView?.undoManager
        let undoable = manager?.canUndo ?? false
        let redoable = manager?.canRedo ?? false
        if canUndo != undoable { canUndo = undoable }
        if canRedo != redoable { canRedo = redoable }
    }

    func undo() {
        guard let manager = textView?.undoManager, manager.canUndo else { return }
        manager.undo()
        (textView?.delegate as? MarkdownTextView.Coordinator)?.syncFromTextView()
        refresh()
    }

    func redo() {
        guard let manager = textView?.undoManager, manager.canRedo else { return }
        manager.redo()
        (textView?.delegate as? MarkdownTextView.Coordinator)?.syncFromTextView()
        refresh()
    }

}

/// Lo que necesita el `NSLayoutManager` para ocultar marcas y dibujar casillas, viñetas y citas.
final class LiveStyleStore {
    var lines: [LiveMarkdown.Line] = []
    var hidden: [NSRange] = []
    var revealed: Set<Int> = []
    var bodyFont: UIFont = .preferredFont(forTextStyle: .body)
    var markerIndent: CGFloat = 28
    var quoteIndent: CGFloat = 18
    var accentColor: UIColor = .systemBlue

    /// Búsqueda binaria en los rangos ocultos, ordenados por posición.
    func containsHidden(_ characterIndex: Int) -> Bool {
        var low = 0
        var high = hidden.count - 1
        while low <= high {
            let mid = (low + high) / 2
            let range = hidden[mid]
            if characterIndex < range.location {
                high = mid - 1
            } else if characterIndex >= NSMaxRange(range) {
                low = mid + 1
            } else {
                return true
            }
        }
        return false
    }
}

/// TextKit 1 con generación de glifos a medida: `.null` para las marcas fuera de la línea del cursor
/// y casillas, viñetas, números y barras de cita dibujadas en el margen.
final class LiveLayoutManager: NSLayoutManager, NSLayoutManagerDelegate {
    var store = LiveStyleStore()

    override init() {
        super.init()
        delegate = self
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        delegate = self
    }

    func layoutManager(_ layoutManager: NSLayoutManager, shouldGenerateGlyphs glyphs: UnsafePointer<CGGlyph>,
                       properties props: UnsafePointer<NSLayoutManager.GlyphProperty>,
                       characterIndexes charIndexes: UnsafePointer<Int>, font aFont: UIFont,
                       forGlyphRange glyphRange: NSRange) -> Int {
        let count = glyphRange.length
        guard count > 0, !store.hidden.isEmpty else { return 0 }
        var properties = Array(UnsafeBufferPointer(start: props, count: count))
        var glyphValues = Array(UnsafeBufferPointer(start: glyphs, count: count))
        var anyHidden = false
        for index in 0..<count where store.containsHidden(charIndexes[index]) {
            properties[index] = .null
            glyphValues[index] = 0
            anyHidden = true
        }
        guard anyHidden else { return 0 }
        let indexes = Array(UnsafeBufferPointer(start: charIndexes, count: count))
        glyphValues.withUnsafeBufferPointer { glyphsPointer in
            properties.withUnsafeBufferPointer { propertiesPointer in
                indexes.withUnsafeBufferPointer { indexesPointer in
                    layoutManager.setGlyphs(glyphsPointer.baseAddress!, properties: propertiesPointer.baseAddress!,
                                            characterIndexes: indexesPointer.baseAddress!, font: aFont, forGlyphRange: glyphRange)
                }
            }
        }
        return count
    }

    override func drawGlyphs(forGlyphRange glyphsToShow: NSRange, at origin: CGPoint) {
        super.drawGlyphs(forGlyphRange: glyphsToShow, at: origin)
        guard !store.lines.isEmpty else { return }
        let padding = textContainers.first?.lineFragmentPadding ?? 5
        let font = store.bodyFont
        for (index, line) in store.lines.enumerated() {
            if store.revealed.contains(index) { continue }
            switch line.kind {
            case .bullet, .todo, .ordered, .quote: break
            default: continue
            }
            let lineGlyphs = glyphRange(forCharacterRange: line.range, actualCharacterRange: nil)
            guard NSIntersectionRange(lineGlyphs, glyphsToShow).length > 0,
                  let fragment = firstFragment(of: line) else { continue }
            let baseX = origin.x + fragment.minX + padding
            let midY = origin.y + fragment.minY + fragment.height / 2
            switch line.kind {
            case .bullet:
                drawMark("•", font: font, color: .secondaryLabel,
                         at: CGPoint(x: baseX + max(2, store.markerIndent * 0.2), y: midY - font.lineHeight / 2))
            case .todo(let checked):
                drawMark(checked ? "☑" : "☐", font: font, color: checked ? store.accentColor : .secondaryLabel,
                         at: CGPoint(x: baseX + 2, y: midY - font.lineHeight / 2))
            case .ordered(let number):
                let label = "\(number)."
                let size = (label as NSString).size(withAttributes: [.font: font])
                drawMark(label, font: font, color: .secondaryLabel,
                         at: CGPoint(x: baseX + max(0, store.markerIndent - size.width - 4), y: midY - size.height / 2))
            case .quote:
                let bar = CGRect(x: baseX + 1, y: origin.y + fragment.minY + 2, width: 3, height: max(0, fragment.height - 4))
                store.accentColor.withAlphaComponent(0.6).setFill()
                UIBezierPath(rect: bar).fill()
            default:
                break
            }
        }
    }

    /// Primer renglón de la línea. Se busca por el texto visible: las marcas ocultas del principio (glifos `.null`)
    /// las coloca TextKit en el renglón anterior, y anclarse a ellas dibujaba la casilla una línea más arriba.
    func firstFragment(of line: LiveMarkdown.Line) -> CGRect? {
        let length = textStorage?.length ?? 0
        guard length > 0 else { return nil }
        // El contenido, o si está vacío el final de la línea (su salto, que es de esa misma línea).
        let anchor = line.contentRange.length > 0 ? line.contentRange.location : NSMaxRange(line.range)
        let glyph = glyphIndexForCharacter(at: min(anchor, length - 1))
        guard glyph < numberOfGlyphs else { return nil }
        var fragment = lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
        // Línea vacía al final del texto: el «renglón extra» de TextKit.
        if anchor >= length, !extraLineFragmentRect.isEmpty { fragment = extraLineFragmentRect }
        return fragment
    }

    private func drawMark(_ text: String, font: UIFont, color: UIColor, at point: CGPoint) {
        let attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color]
        NSAttributedString(string: text, attributes: attributes).draw(at: point)
    }
}

/// `UITextView` con estilo en vivo (opción A) y la selección a la vista: los atajos de formato saben dónde está el cursor.
struct MarkdownTextView: UIViewRepresentable {
    @Binding var text: String
    @Binding var selection: NSRange
    let isEditable: Bool
    var controller: MarkdownEditorController? = nil
    var autoFocus = true
    var initialOffset: CGFloat? = nil
    var onScroll: ((CGFloat) -> Void)? = nil
    var initialUndo: EditorSnapshot? = nil

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UITextView {
        // TextKit 1 explícito para poder ocultar glifos y dibujar decoraciones con el NSLayoutManager.
        let storage = NSTextStorage()
        let layout = LiveLayoutManager()
        layout.store = context.coordinator.styleStore
        storage.addLayoutManager(layout)
        let container = NSTextContainer(size: CGSize(width: 0, height: CGFloat.greatestFiniteMagnitude))
        container.widthTracksTextView = true
        layout.addTextContainer(container)
        let view = UITextView(frame: .zero, textContainer: container)
        view.delegate = context.coordinator
        view.adjustsFontForContentSizeCategory = true
        view.backgroundColor = .clear
        view.accessibilityLabel = "Texto de la nota"
        view.keyboardDismissMode = .interactive
        // Markdown literal: ni comillas ni guiones «inteligentes».
        view.smartQuotesType = .no
        view.smartDashesType = .no
        view.textContainerInset = UIEdgeInsets(top: 12, left: 8, bottom: 12, right: 8)
        context.coordinator.attach(view: view, layout: layout)
        context.coordinator.assign(text, selection, isEditable, to: view)
        DispatchQueue.main.async {
            if autoFocus && isEditable { view.becomeFirstResponder() }
            if let initialUndo, initialUndo.text != view.text {
                context.coordinator.registerUndo(to: initialUndo)
            }
            if let initialOffset {
                view.layoutIfNeeded()
                let minY = -view.adjustedContentInset.top
                let maxY = max(minY, view.contentSize.height + view.adjustedContentInset.bottom - view.bounds.height)
                view.setContentOffset(CGPoint(x: 0, y: min(max(initialOffset, minY), maxY)), animated: false)
            }
            context.coordinator.didRestoreOffset = true
        }
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.parent = self
        context.coordinator.assign(text, selection, isEditable, to: view)
        if !context.coordinator.didFocus, autoFocus, isEditable, view.window != nil {
            context.coordinator.didFocus = true
            view.becomeFirstResponder()
        }
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate {
        var parent: MarkdownTextView
        var didFocus = false
        var didRestoreOffset = false
        var styleStore = LiveStyleStore()
        private var isAssigning = false
        private var hasStyled = false
        private var lastText = ""
        private var lines: [LiveMarkdown.Line] = []
        private weak var textView: UITextView?
        private weak var liveManager: LiveLayoutManager?
        private var accentColor: UIColor = .systemBlue

        init(_ parent: MarkdownTextView) {
            self.parent = parent
            super.init()
            NotificationCenter.default.addObserver(self, selector: #selector(contentSizeChanged),
                                                   name: UIContentSizeCategory.didChangeNotification, object: nil)
        }

        deinit {
            NotificationCenter.default.removeObserver(self)
        }

        func attach(view: UITextView, layout: LiveLayoutManager) {
            textView = view
            liveManager = layout
            accentColor = view.tintColor
            styleStore.accentColor = accentColor
            let tap = UITapGestureRecognizer(target: self, action: #selector(handleTap(_:)))
            tap.cancelsTouchesInView = true
            tap.delegate = self
            view.addGestureRecognizer(tap)
            parent.controller?.attach(view)
        }

        // MARK: sincronizar texto y estilo

        /// Lo que se escribe desde fuera (el atajo de formato, una casilla o Deshacer) no rebota como si lo hubiera escrito el usuario.
        func assign(_ text: String, _ selection: NSRange, _ isEditable: Bool, to view: UITextView) {
            isAssigning = true
            defer { isAssigning = false }
            let oldText = view.text ?? ""
            let offset = view.contentOffset
            if view.text != text {
                // Cargar el contenido inicial no es una edición y no entra en Deshacer.
                if hasStyled { replaceChanged(in: view, with: text) }
                else { view.text = text }
                view.setContentOffset(offset, animated: false)
            }
            let selection = clamped(selection, to: view.textStorage.length)
            if view.selectedRange != selection { view.selectedRange = selection }
            if view.isEditable != isEditable { view.isEditable = isEditable }
            accentColor = view.tintColor
            let newText = view.text ?? ""
            let replaced = newText != oldText
            if !hasStyled || newText != lastText {
                refreshStyles(in: view, oldText: oldText, newText: newText, selection: selection, forceAll: !hasStyled)
                hasStyled = true
            } else {
                updateRevealed(in: view, selection: selection)
            }
            if let controller = parent.controller {
                if controller.textView !== view { controller.attach(view) }
                else if replaced { DispatchQueue.main.async { [weak controller] in controller?.refresh() } }
            }
        }

        /// Si iPadOS reconstruye el editor, conserva como mínimo el último cambio de la sesión.
        func registerUndo(to snapshot: EditorSnapshot) {
            guard let view = textView, let manager = view.undoManager else { return }
            manager.registerUndo(withTarget: self) { coordinator in
                guard let view = coordinator.textView, let manager = view.undoManager else { return }
                let current = EditorSnapshot(text: view.text ?? "", selection: view.selectedRange)
                coordinator.registerUndo(to: current)
                manager.disableUndoRegistration()
                coordinator.applyEdit(in: view, text: snapshot.text, selection: snapshot.selection)
                manager.enableUndoRegistration()
            }
            parent.controller?.refresh()
        }

        private func applyEdit(in view: UITextView, text: String, selection: NSRange) {
            guard !isAssigning else { return }
            isAssigning = true
            defer { isAssigning = false }
            let oldText = view.text ?? ""
            let offset = view.contentOffset
            replaceChanged(in: view, with: text)
            view.setContentOffset(offset, animated: false)
            let selection = clamped(selection, to: view.textStorage.length)
            view.selectedRange = selection
            let newText = view.text ?? ""
            refreshStyles(in: view, oldText: oldText, newText: newText, selection: selection, forceAll: !hasStyled)
            hasStyled = true
            parent.text = newText
            parent.selection = selection
            parent.controller?.refresh()
        }

        private func clamped(_ selection: NSRange, to textLength: Int) -> NSRange {
            let start = min(selection.location, textLength)
            return NSRange(location: start, length: min(selection.length, textLength - start))
        }

        /// Cambia solo el trozo distinto. Asignar `view.text` entero manda el cursor y la vista al final de la nota y borra
        /// el historial de deshacer.
        private func replaceChanged(in view: UITextView, with text: String) {
            let old = view.text as NSString, new = text as NSString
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

        private func changedRange(old: NSString, new: NSString) -> (old: NSRange, new: NSRange) {
            let shortest = min(old.length, new.length)
            var prefix = 0
            while prefix < shortest, old.character(at: prefix) == new.character(at: prefix) { prefix += 1 }
            if prefix < old.length { prefix = min(prefix, old.rangeOfComposedCharacterSequence(at: prefix).location) }
            if prefix < new.length { prefix = min(prefix, new.rangeOfComposedCharacterSequence(at: prefix).location) }
            var suffix = 0
            while suffix < shortest - prefix, old.character(at: old.length - suffix - 1) == new.character(at: new.length - suffix - 1) { suffix += 1 }
            if suffix > 0 {
                let cut = old.rangeOfComposedCharacterSequence(at: old.length - suffix)
                if cut.location < old.length - suffix { suffix = old.length - NSMaxRange(cut) }
            }
            return (NSRange(location: prefix, length: old.length - prefix - suffix),
                    NSRange(location: prefix, length: new.length - prefix - suffix))
        }

        private func refreshStyles(in view: UITextView, oldText: String, newText: String, selection: NSRange, forceAll: Bool) {
            let newLines = LiveMarkdown.parse(newText)
            let oldRevealed = styleStore.revealed
            lines = newLines
            styleStore.lines = newLines
            styleStore.accentColor = accentColor
            let newRevealed = LiveMarkdown.revealedLineIndices(lines: newLines, selection: selection)
            styleStore.revealed = newRevealed
            styleStore.hidden = LiveMarkdown.hiddenRanges(lines: newLines, selection: selection)

            let ns = newText as NSString
            let newLength = ns.length
            let styleRange: NSRange
            if forceAll {
                styleRange = NSRange(location: 0, length: newLength)
            } else if oldText == newText {
                styleRange = NSRange(location: NSNotFound, length: 0)
            } else {
                let changed = changedRange(old: oldText as NSString, new: ns)
                styleRange = affectedRange(lines: newLines, newRange: changed.new, textLength: newLength, ns: ns)
            }
            if styleRange.location != NSNotFound {
                applyAttributes(to: view.textStorage, lines: newLines, range: styleRange)
                if let manager = liveManager {
                    manager.invalidateGlyphs(forCharacterRange: styleRange, changeInLength: 0, actualCharacterRange: nil)
                    manager.invalidateLayout(forCharacterRange: styleRange, actualCharacterRange: nil)
                    manager.invalidateDisplay(forCharacterRange: styleRange)
                }
            }
            let changedLines = oldRevealed.symmetricDifference(newRevealed)
            invalidateLines(changedLines, in: view)
            lastText = newText
            view.setNeedsDisplay()
        }

        private func updateRevealed(in view: UITextView, selection: NSRange) {
            let newRevealed = LiveMarkdown.revealedLineIndices(lines: lines, selection: selection)
            let oldRevealed = styleStore.revealed
            let newHidden = LiveMarkdown.hiddenRanges(lines: lines, selection: selection)
            if oldRevealed == newRevealed && styleStore.hidden == newHidden { return }
            styleStore.revealed = newRevealed
            styleStore.hidden = newHidden
            invalidateLines(oldRevealed.symmetricDifference(newRevealed), in: view)
            view.setNeedsDisplay()
        }

        private func invalidateLines(_ indices: Set<Int>, in view: UITextView) {
            guard let manager = liveManager, !indices.isEmpty else { return }
            let textLength = view.textStorage.length
            for index in indices where index >= 0 && index < lines.count {
                let range = displayRange(of: lines[index], textLength: textLength)
                guard range.length > 0, NSMaxRange(range) <= textLength else { continue }
                manager.invalidateGlyphs(forCharacterRange: range, changeInLength: 0, actualCharacterRange: nil)
                manager.invalidateLayout(forCharacterRange: range, actualCharacterRange: nil)
                manager.invalidateDisplay(forCharacterRange: range)
            }
        }

        private func displayRange(of line: LiveMarkdown.Line, textLength: Int) -> NSRange {
            var range = line.range
            if NSMaxRange(range) < textLength { range.length += 1 }
            return range
        }

        private func affectedRange(lines: [LiveMarkdown.Line], newRange: NSRange, textLength: Int, ns: NSString) -> NSRange {
            guard !lines.isEmpty else { return NSRange(location: 0, length: textLength) }
            let startLoc = min(max(newRange.location, 0), textLength)
            let endLoc = min(max(NSMaxRange(newRange), startLoc), textLength)
            let startIndex = LiveMarkdown.lineIndex(at: startLoc, in: lines) ?? max(0, lines.count - 1)
            var lastIndex = startIndex
            if endLoc > startLoc {
                let pos = endLoc - 1
                lastIndex = LiveMarkdown.lineIndex(at: pos, in: lines) ?? startIndex
                if pos < textLength, ns.character(at: pos) == 10 {
                    lastIndex = min(lastIndex + 1, lines.count - 1)
                }
            } else {
                lastIndex = LiveMarkdown.lineIndex(at: startLoc, in: lines) ?? startIndex
            }
            if lastIndex < startIndex { lastIndex = startIndex }
            let startChar = lines[startIndex].range.location
            var endChar = NSMaxRange(lines[lastIndex].range)
            if endChar < textLength, ns.character(at: endChar) == 10 { endChar += 1 }
            return NSRange(location: startChar, length: max(0, endChar - startChar))
        }

        // MARK: atributos de estilo en vivo

        private func applyAttributes(to storage: NSTextStorage, lines: [LiveMarkdown.Line], range: NSRange) {
            let textLength = storage.length
            let bodyFont = UIFont.preferredFont(forTextStyle: .body)
            let markerIndent = max(26, bodyFont.lineHeight * 1.35)
            let quoteIndent = max(16, bodyFont.pointSize * 0.95)
            styleStore.bodyFont = bodyFont
            styleStore.markerIndent = markerIndent
            styleStore.quoteIndent = quoteIndent
            storage.beginEditing()
            for line in lines {
                let display = displayRange(of: line, textLength: textLength)
                let touches = NSIntersectionRange(display, range).length > 0
                    || (display.length == 0 && range.location == display.location)
                guard touches, display.length > 0 else { continue }
                applyLine(line, display: display, storage: storage, bodyFont: bodyFont,
                          markerIndent: markerIndent, quoteIndent: quoteIndent)
            }
            storage.endEditing()
        }

        private func applyLine(_ line: LiveMarkdown.Line, display: NSRange, storage: NSTextStorage,
                               bodyFont: UIFont, markerIndent: CGFloat, quoteIndent: CGFloat) {
            let paragraph = NSMutableParagraphStyle()
            paragraph.lineSpacing = 3
            paragraph.paragraphSpacing = 4
            let font: UIFont
            var color: UIColor = .label
            switch line.kind {
            case .heading(let level):
                font = headingFont(level)
                paragraph.paragraphSpacingBefore = level <= 2 ? 8 : 4
                paragraph.paragraphSpacing = 6
            case .quote:
                font = bodyFont
                paragraph.firstLineHeadIndent = quoteIndent
                paragraph.headIndent = quoteIndent
                color = .secondaryLabel
            case .bullet, .todo, .ordered:
                font = bodyFont
                paragraph.firstLineHeadIndent = markerIndent
                paragraph.headIndent = markerIndent
            case .paragraph, .blank:
                font = bodyFont
            }
            let base: [NSAttributedString.Key: Any] = [
                .font: font,
                .paragraphStyle: paragraph,
                .foregroundColor: color,
            ]
            storage.setAttributes(base, range: display)

            let markerColor: UIColor = .tertiaryLabel
            if let prefix = line.prefixRange, prefix.length > 0 {
                storage.addAttribute(.foregroundColor, value: markerColor, range: prefix)
            }
            for marker in line.markers where marker.length > 0 {
                storage.addAttribute(.foregroundColor, value: markerColor, range: marker)
            }

            let sorted = line.spans.sorted { $0.range.length > $1.range.length }
            for span in sorted where span.range.length > 0 {
                switch span.kind {
                case .strong:
                    addTrait(.traitBold, range: span.range, storage: storage, fallback: font)
                case .emphasis:
                    addTrait(.traitItalic, range: span.range, storage: storage, fallback: font)
                case .code:
                    applyCodeFont(range: span.range, storage: storage)
                case .wikilink:
                    storage.addAttribute(.foregroundColor, value: UIColor.link, range: span.range)
                }
            }
            if case .todo(let checked) = line.kind, checked, line.contentRange.length > 0 {
                storage.addAttributes([
                    .strikethroughStyle: NSUnderlineStyle.single.rawValue,
                    .foregroundColor: UIColor.secondaryLabel,
                ], range: line.contentRange)
            }
        }

        private func headingFont(_ level: Int) -> UIFont {
            let style: UIFont.TextStyle
            switch level {
            case 1: style = .title1
            case 2: style = .title2
            case 3: style = .title3
            case 4: style = .headline
            case 5: style = .subheadline
            default: style = .body
            }
            let base = UIFont.preferredFont(forTextStyle: style)
            let traits = base.fontDescriptor.symbolicTraits.union(.traitBold)
            if let descriptor = base.fontDescriptor.withSymbolicTraits(traits) {
                return UIFont(descriptor: descriptor, size: base.pointSize)
            }
            return base
        }

        private func addTrait(_ trait: UIFontDescriptor.SymbolicTraits, range: NSRange, storage: NSTextStorage, fallback: UIFont) {
            var updates: [(NSRange, UIFont)] = []
            storage.enumerateAttribute(.font, in: range, options: []) { value, subrange, _ in
                let current = (value as? UIFont) ?? fallback
                let traits = current.fontDescriptor.symbolicTraits.union(trait)
                if let descriptor = current.fontDescriptor.withSymbolicTraits(traits) {
                    updates.append((subrange, UIFont(descriptor: descriptor, size: current.pointSize)))
                }
            }
            for (subrange, font) in updates {
                storage.addAttribute(.font, value: font, range: subrange)
            }
        }

        private func applyCodeFont(range: NSRange, storage: NSTextStorage) {
            var updates: [(NSRange, UIFont)] = []
            storage.enumerateAttribute(.font, in: range, options: []) { value, subrange, _ in
                let current = (value as? UIFont) ?? .preferredFont(forTextStyle: .body)
                let traits = current.fontDescriptor.symbolicTraits
                let weight: UIFont.Weight = traits.contains(.traitBold) ? .bold : .regular
                var font = UIFont.monospacedSystemFont(ofSize: current.pointSize, weight: weight)
                if traits.contains(.traitItalic), let descriptor = font.fontDescriptor.withSymbolicTraits(traits) {
                    font = UIFont(descriptor: descriptor, size: current.pointSize)
                }
                updates.append((subrange, font))
            }
            for (subrange, font) in updates {
                storage.addAttribute(.font, value: font, range: subrange)
            }
        }

        @objc private func contentSizeChanged() {
            guard let view = textView, hasStyled, !isAssigning else { return }
            let selection = view.selectedRange
            let offset = view.contentOffset
            refreshStyles(in: view, oldText: lastText, newText: view.text ?? "", selection: selection, forceAll: true)
            view.setContentOffset(offset, animated: false)
        }

        // MARK: eventos del UITextView

        func textViewDidChange(_ textView: UITextView) {
            guard !isAssigning else { return }
            let newText = textView.text ?? ""
            let selection = textView.selectedRange
            if parent.text != newText { parent.text = newText }
            if parent.selection != selection { parent.selection = selection }
            if newText != lastText || !hasStyled {
                refreshStyles(in: textView, oldText: lastText, newText: newText, selection: selection, forceAll: !hasStyled)
                hasStyled = true
            } else {
                updateRevealed(in: textView, selection: selection)
            }
            parent.controller?.refresh()
        }

        func textViewDidChangeSelection(_ textView: UITextView) {
            guard !isAssigning else { return }
            let range = textView.selectedRange
            if parent.selection != range { parent.selection = range }
            // Al deshacer o pegar, UIKit puede mover el cursor antes de notificar el nuevo texto.
            if textView.text == lastText { updateRevealed(in: textView, selection: range) }
        }

        func scrollViewDidScroll(_ scrollView: UIScrollView) {
            if didRestoreOffset { parent.onScroll?(scrollView.contentOffset.y) }
        }

        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            guard text == "\n", !isAssigning, textView.isEditable else { return true }
            let edit = MarkdownEnter.apply(to: textView.text ?? "", selection: range)
            applyEdit(in: textView, text: edit.text, selection: edit.selection)
            return false
        }

        /// Después de Deshacer/Rehacer: pone al día el texto, la selección y el estilo aunque el sistema no avise al delegado.
        func syncFromTextView() {
            guard let view = textView else { return }
            textViewDidChange(view)
            let selection = view.selectedRange
            if parent.selection != selection { parent.selection = selection }
            updateRevealed(in: view, selection: selection)
        }

        // MARK: casillas pulsadas en el editor

        @objc private func handleTap(_ gesture: UITapGestureRecognizer) {
            guard let view = textView ?? (gesture.view as? UITextView),
                  let lineIndex = checkboxLineIndex(at: gesture.location(in: view), in: view),
                  let edit = LiveMarkdown.toggleCheckbox(in: view.text ?? "", lineIndex: lineIndex, selection: view.selectedRange) else { return }
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            applyEdit(in: view, text: edit.text, selection: edit.selection)
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let tap = gestureRecognizer as? UITapGestureRecognizer,
                  let view = tap.view as? UITextView, view.isEditable else { return false }
            return checkboxLineIndex(at: tap.location(in: view), in: view) != nil
        }

        func checkboxLineIndex(at point: CGPoint, in view: UITextView) -> Int? {
            guard let manager = liveManager, !lines.isEmpty else { return nil }
            let p = CGPoint(x: point.x - view.textContainerInset.left, y: point.y - view.textContainerInset.top)
            let glyph = manager.glyphIndex(for: p, in: view.textContainer)
            guard glyph < manager.numberOfGlyphs else { return nil }
            let fragment = manager.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
            guard p.y >= fragment.minY, p.y <= fragment.maxY else { return nil }
            let padding = view.textContainer.lineFragmentPadding
            let xInLine = p.x - fragment.minX
            guard xInLine >= -4, xInLine <= padding + styleStore.markerIndent + 4 else { return nil }
            // La línea es la que tiene su primer renglón aquí (el mismo cálculo con el que se dibuja la casilla).
            guard let index = lines.firstIndex(where: { line in
                guard case .todo = line.kind, let rect = manager.firstFragment(of: line) else { return false }
                return abs(rect.minY - fragment.minY) < 0.5
            }), !styleStore.revealed.contains(index) else { return nil }
            return index
        }
    }
}

/// Atajos de formato al pie del editor: cada botón lleva icono y nombre corto, con 44 pt de toque.
/// El título abre un menú de niveles; «Más» guarda cursiva, código, cita y enlace.
struct MarkdownFormatBar: View {
    @ObservedObject var editor: MarkdownEditorController
    let apply: (MarkdownFormat) -> Void
    var onHeading: (Int) -> Void = { _ in }

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 2) {
                Menu {
                    Button { onHeading(1) } label: { Label("Título", systemImage: "textformat.size") }
                    Button { onHeading(2) } label: { Label("Subtítulo", systemImage: "textformat.size") }
                    Button { onHeading(3) } label: { Label("Apartado", systemImage: "textformat.size") }
                    Divider()
                    Button { onHeading(0) } label: { Label("Texto normal", systemImage: "textformat") }
                } label: {
                    FormatBarLabel(title: "Título", symbol: MarkdownFormat.heading.symbol)
                }
                .accessibilityLabel("Título")

                formatButton(.bold)
                formatButton(.bullet)
                formatButton(.todo)

                Menu {
                    otherFormatButton(.italic)
                    otherFormatButton(.code)
                    otherFormatButton(.quote)
                    otherFormatButton(.link)
                } label: {
                    FormatBarLabel(title: "Más", symbol: "ellipsis.circle")
                }
                .accessibilityLabel("Más formatos")

                Divider().frame(height: 24).padding(.horizontal, 4)
                Button("Deshacer", systemImage: "arrow.uturn.backward") { editor.undo() }
                    .disabled(!editor.canUndo)
                    .labelStyle(.iconOnly)
                    .frame(minWidth: 44, minHeight: 44)
                Button("Rehacer", systemImage: "arrow.uturn.forward") { editor.redo() }
                    .disabled(!editor.canRedo)
                    .labelStyle(.iconOnly)
                    .frame(minWidth: 44, minHeight: 44)
            }
            .padding(.horizontal, 6)
        }
        .frame(minHeight: 62)
        .background(.bar)
    }

    private func formatButton(_ format: MarkdownFormat) -> some View {
        Button { apply(format) } label: {
            FormatBarLabel(title: format.label, symbol: format.symbol)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(format.label)
    }

    private func otherFormatButton(_ format: MarkdownFormat) -> some View {
        Button { apply(format) } label: {
            Label(format.label, systemImage: format.symbol)
        }
    }
}

private struct FormatBarLabel: View {
    let title: String
    let symbol: String

    var body: some View {
        VStack(spacing: 2) {
            Image(systemName: symbol)
                .font(.body.weight(.medium))
                .frame(minHeight: 24)
            Text(title)
                .font(.caption2)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
        }
        .foregroundStyle(Color.primary)
        .frame(minWidth: 47, minHeight: 48)
        .contentShape(Rectangle())
    }
}
