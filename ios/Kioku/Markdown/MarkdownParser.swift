import Foundation

/// Analizador de Markdown de las notas de Kioku (CommonMark básico + lo habitual de Obsidian):
/// encabezados, párrafos, listas anidadas, casillas, citas, avisos `> [!nota]`, código, tablas, énfasis y wikilinks.
/// Es una función pura: no toca la red ni el disco, y nunca carga imágenes.
enum Markdown {
    static let maxDepth = 6

    static func parse(_ text: String) -> [MarkdownBlock] {
        var blocks = parseBlocks(lines(of: stripFrontmatter(text)), depth: 0)
        var next = 0
        assignTaskIndices(&blocks, next: &next)
        return blocks
    }

    /// Numera las casillas en el orden en que se leen (padres antes que hijos), para poder marcarlas desde la lectura.
    private static func assignTaskIndices(_ blocks: inout [MarkdownBlock], next: inout Int) {
        for index in blocks.indices {
            switch blocks[index] {
            case .list(let ordered, let start, var items):
                for itemIndex in items.indices {
                    if items[itemIndex].task != nil {
                        items[itemIndex].taskIndex = next
                        next += 1
                    }
                    assignTaskIndices(&items[itemIndex].children, next: &next)
                }
                blocks[index] = .list(ordered: ordered, start: start, items: items)
            case .quote(var inner):
                assignTaskIndices(&inner, next: &next)
                blocks[index] = .quote(inner)
            case .callout(let kind, let title, var body):
                assignTaskIndices(&body, next: &next)
                blocks[index] = .callout(kind: kind, title: title, body: body)
            default:
                break
            }
        }
    }

    /// Quita el bloque `---` … `---` del principio. Si no está cerrado, no se toca nada.
    static func stripFrontmatter(_ text: String) -> String {
        let all = lines(of: text)
        guard let first = all.first, first.trimmingCharacters(in: .whitespaces) == "---" else { return all.joined(separator: "\n") }
        guard let closing = all.indices.dropFirst().first(where: { ["---", "..."].contains(all[$0].trimmingCharacters(in: .whitespaces)) }) else {
            return all.joined(separator: "\n")
        }
        return all[(closing + 1)...].joined(separator: "\n")
    }

    static func lines(of text: String) -> [String] {
        var text = text
        if text.hasPrefix("\u{FEFF}") { text.removeFirst() }
        return text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
            .split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
    }

    // MARK: bloques

    static func parseBlocks(_ lines: [String], depth: Int) -> [MarkdownBlock] {
        var blocks: [MarkdownBlock] = []
        var i = 0
        while i < lines.count {
            let line = lines[i]
            if isBlank(line) { i += 1; continue }
            if depth >= maxDepth { // anidación absurda: se muestra como texto
                blocks.append(.paragraph(InlineParser.parse(lines[i...].joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines))))
                break
            }
            if let fence = fenceOpening(line) {
                var body: [String] = []
                i += 1
                while i < lines.count, !isFenceClosing(lines[i], fence) { body.append(removeIndent(lines[i], upTo: fence.indent)); i += 1 }
                i += 1 // línea de cierre (si falta, el bloque llega hasta el final)
                blocks.append(.code(language: fence.language, text: body.joined(separator: "\n")))
                continue
            }
            if let (level, text) = heading(line) {
                blocks.append(.heading(level: level, text: InlineParser.parse(text)))
                i += 1; continue
            }
            if isRule(line) { blocks.append(.rule); i += 1; continue }
            if isQuote(line) {
                var inner: [String] = []
                while i < lines.count, isQuote(lines[i]) { inner.append(unquote(lines[i])); i += 1 }
                blocks.append(quoteBlock(inner, depth: depth))
                continue
            }
            if i + 1 < lines.count, let table = tableStart(lines, i) {
                blocks.append(table.block)
                i = table.next
                continue
            }
            if let marker = listMarker(line) {
                let (block, next) = parseList(lines, from: i, first: marker, depth: depth)
                blocks.append(block)
                i = next
                continue
            }
            // Párrafo: hasta una línea en blanco o el comienzo de otro bloque.
            var text: [String] = [line]
            i += 1
            while i < lines.count, !isBlank(lines[i]), !startsBlock(lines, i) { text.append(lines[i]); i += 1 }
            blocks.append(.paragraph(InlineParser.parse(text.map { $0.trimmingCharacters(in: .whitespaces) }.joined(separator: "\n"))))
        }
        return blocks
    }

    // MARK: líneas

    private static func isBlank(_ line: String) -> Bool { line.allSatisfy { $0 == " " || $0 == "\t" } }

    /// Sangría en columnas (un tabulador = 4).
    private static func indentWidth(_ line: String) -> Int {
        var width = 0
        for c in line {
            if c == " " { width += 1 } else if c == "\t" { width += 4 - width % 4 } else { break }
        }
        return width
    }

    private static func removeIndent(_ line: String, upTo count: Int) -> String {
        var removed = 0
        var index = line.startIndex
        while index < line.endIndex, removed < count, line[index] == " " || line[index] == "\t" {
            removed += line[index] == "\t" ? 4 : 1
            index = line.index(after: index)
        }
        return String(line[index...])
    }

    private static func content(_ line: String) -> Substring { line.drop(while: { $0 == " " || $0 == "\t" }) }

    private struct Fence { let character: Character; let length: Int; let indent: Int; let language: String? }

    private static func fenceOpening(_ line: String) -> Fence? {
        let indent = indentWidth(line)
        guard indent < 4 else { return nil }
        let rest = content(line)
        guard let first = rest.first, first == "`" || first == "~" else { return nil }
        let length = rest.prefix(while: { $0 == first }).count
        guard length >= 3 else { return nil }
        let info = rest.dropFirst(length).trimmingCharacters(in: .whitespaces)
        if first == "`", info.contains("`") { return nil }
        let language = info.split(separator: " ").first.map(String.init)
        return Fence(character: first, length: length, indent: indent, language: language)
    }

    private static func isFenceClosing(_ line: String, _ fence: Fence) -> Bool {
        guard indentWidth(line) < 4 else { return false }
        let rest = content(line).trimmingCharacters(in: .whitespaces)
        return rest.count >= fence.length && rest.allSatisfy { $0 == fence.character }
    }

    private static func heading(_ line: String) -> (Int, String)? {
        guard indentWidth(line) < 4 else { return nil }
        let rest = content(line)
        let level = rest.prefix(while: { $0 == "#" }).count
        guard (1...6).contains(level) else { return nil }
        let after = rest.dropFirst(level)
        guard after.isEmpty || after.first == " " || after.first == "\t" else { return nil }
        var text = after.trimmingCharacters(in: .whitespaces)
        if let range = text.range(of: #"(?:^|\s)#+\s*\z"#, options: .regularExpression) { text.removeSubrange(range) }
        return (level, text.trimmingCharacters(in: .whitespaces))
    }

    private static func isRule(_ line: String) -> Bool {
        guard indentWidth(line) < 4 else { return false }
        let chars = line.filter { $0 != " " && $0 != "\t" }
        guard chars.count >= 3, let first = chars.first, "-*_".contains(first) else { return false }
        return chars.allSatisfy { $0 == first }
    }

    private static func isQuote(_ line: String) -> Bool { indentWidth(line) < 4 && content(line).hasPrefix(">") }

    private static func unquote(_ line: String) -> String {
        var rest = content(line).dropFirst()
        if rest.first == " " { rest = rest.dropFirst() }
        return String(rest)
    }

    private static func quoteBlock(_ inner: [String], depth: Int) -> MarkdownBlock {
        if let first = inner.first?.trimmingCharacters(in: .whitespaces), first.hasPrefix("[!"), let close = first.firstIndex(of: "]") {
            let kind = first[first.index(first.startIndex, offsetBy: 2)..<close].lowercased()
            if !kind.isEmpty, kind.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }) {
                var title = String(first[first.index(after: close)...]).trimmingCharacters(in: .whitespaces)
                if let fold = title.first, fold == "+" || fold == "-" { title = String(title.dropFirst()).trimmingCharacters(in: .whitespaces) }
                let shown = title.isEmpty ? kind.prefix(1).uppercased() + kind.dropFirst() : title
                return .callout(kind: kind, title: InlineParser.parse(shown), body: parseBlocks(Array(inner.dropFirst()), depth: depth + 1))
            }
        }
        return .quote(parseBlocks(inner, depth: depth + 1))
    }

    // MARK: listas

    /// Cambia la casilla que ocupa la posición `ordinal` entre las casillas de la nota (en el orden en que se leen).
    static func toggleTask(in text: String, ordinal: Int) -> MarkdownEdit? {
        guard ordinal >= 0 else { return nil }
        let ns = text as NSString
        var seen = 0
        var lineStart = 0
        while lineStart <= ns.length {
            let search = NSRange(location: lineStart, length: ns.length - lineStart)
            let newline = ns.range(of: "\n", options: [], range: search)
            let lineEnd = newline.location == NSNotFound ? ns.length : newline.location
            let line = ns.substring(with: NSRange(location: lineStart, length: lineEnd - lineStart))
            if let marker = taskBracket(in: line) {
                if seen == ordinal {
                    let range = NSRange(location: lineStart + marker.location, length: 3)
                    let updated = ns.replacingCharacters(in: range, with: marker.checked ? "[ ]" : "[x]")
                    return MarkdownEdit(text: updated, selection: NSRange(location: 0, length: 0))
                }
                seen += 1
            }
            if newline.location == NSNotFound { break }
            lineStart = lineEnd + 1
        }
        return nil
    }

    /// Posición y estado del `[ ]`/`[x]` de una línea que es casilla (también dentro de cita, lista anidada u ordenada).
    private static func taskBracket(in line: String) -> (location: Int, checked: Bool)? {
        var index = line.startIndex
        let end = line.endIndex
        var consumed = 0
        func skipSpaces() {
            while index < end, line[index] == " " || line[index] == "\t" {
                index = line.index(after: index)
                consumed += 1
            }
        }
        skipSpaces()
        while index < end, line[index] == ">" {
            index = line.index(after: index)
            consumed += 1
            if index < end, line[index] == " " {
                index = line.index(after: index)
                consumed += 1
            }
            skipSpaces()
        }
        guard index < end else { return nil }
        if "-*+".contains(line[index]) {
            index = line.index(after: index)
            consumed += 1
            guard index < end, line[index] == " " || line[index] == "\t" else { return nil }
            skipSpaces()
        } else {
            var digits = 0
            while index < end, line[index].isASCII, line[index].isNumber {
                index = line.index(after: index)
                digits += 1
                consumed += 1
            }
            guard (1...9).contains(digits), index < end, line[index] == "." || line[index] == ")" else { return nil }
            index = line.index(after: index)
            consumed += 1
            guard index < end, line[index] == " " || line[index] == "\t" else { return nil }
            skipSpaces()
        }
        let rest = line[index...]
        if rest.hasPrefix("[ ] ") || rest == "[ ]" { return (consumed, false) }
        if rest.hasPrefix("[x] ") || rest == "[x]" || rest.hasPrefix("[X] ") || rest == "[X]" { return (consumed, true) }
        return nil
    }

    private struct ListMarker { let indent: Int; let ordered: Bool; let number: Int; let contentStart: Int; let text: String }

    private static func listMarker(_ line: String) -> ListMarker? {
        let indent = indentWidth(line)
        let rest = content(line)
        guard let first = rest.first else { return nil }
        if "-*+".contains(first) {
            let after = rest.dropFirst()
            guard after.isEmpty || after.first == " " || after.first == "\t" else { return nil }
            if isRule(line) { return nil }
            return ListMarker(indent: indent, ordered: false, number: 1, contentStart: indent + 2, text: after.trimmingCharacters(in: .whitespaces))
        }
        let digits = rest.prefix(while: { $0.isASCII && $0.isNumber })
        guard (1...9).contains(digits.count), let number = Int(digits) else { return nil }
        let after = rest.dropFirst(digits.count)
        guard let delimiter = after.first, delimiter == "." || delimiter == ")" else { return nil }
        let tail = after.dropFirst()
        guard tail.isEmpty || tail.first == " " || tail.first == "\t" else { return nil }
        return ListMarker(indent: indent, ordered: true, number: number, contentStart: indent + digits.count + 2, text: tail.trimmingCharacters(in: .whitespaces))
    }

    private static func parseList(_ lines: [String], from start: Int, first: ListMarker, depth: Int) -> (MarkdownBlock, Int) {
        var items: [MarkdownListItem] = []
        var i = start
        let base = first.indent
        while i < lines.count {
            // Una lista con líneas en blanco entre elementos sigue siendo la misma lista.
            if isBlank(lines[i]) {
                var j = i
                while j < lines.count, isBlank(lines[j]) { j += 1 }
                guard j < lines.count, let next = listMarker(lines[j]), next.ordered == first.ordered, next.indent < base + 2, next.indent >= base - 1 else { break }
                i = j
            }
            guard let marker = listMarker(lines[i]), marker.indent < base + 2, marker.indent >= base - 1, marker.ordered == first.ordered else { break }
            var firstText = marker.text
            var textLines: [String] = []
            var childLines: [String] = []
            i += 1
            // Líneas del elemento: continuación del texto, sangradas (hijos) y en blanco entre ellas.
            while i < lines.count {
                let line = lines[i]
                if isBlank(line) {
                    // Un hueco sigue dentro del elemento solo si lo que viene después está sangrado más que la viñeta.
                    var j = i
                    while j < lines.count, isBlank(lines[j]) { j += 1 }
                    guard j < lines.count, indentWidth(lines[j]) >= base + 2 else { break }
                    for _ in i..<j { childLines.append("") }
                    i = j
                    continue
                }
                if indentWidth(line) >= base + 2 {
                    childLines.append(removeIndent(line, upTo: base + 2)); i += 1
                } else if listMarker(line) == nil, childLines.isEmpty, !startsBlock(lines, i) {
                    textLines.append(line.trimmingCharacters(in: .whitespaces)); i += 1 // continuación perezosa
                } else { break }
            }
            var task: Bool?
            if firstText.hasPrefix("[ ] ") || firstText == "[ ]" { task = false; firstText = String(firstText.dropFirst(3)).trimmingCharacters(in: .whitespaces) }
            else if firstText.lowercased().hasPrefix("[x] ") || firstText.lowercased() == "[x]" { task = true; firstText = String(firstText.dropFirst(3)).trimmingCharacters(in: .whitespaces) }
            let text = ([firstText] + textLines).joined(separator: "\n")
            items.append(MarkdownListItem(task: task, content: InlineParser.parse(text), children: parseBlocks(childLines, depth: depth + 1)))
        }
        return (.list(ordered: first.ordered, start: first.number, items: items), i)
    }

    // MARK: tablas

    private static func tableStart(_ lines: [String], _ i: Int) -> (block: MarkdownBlock, next: Int)? {
        guard lines[i].contains("|"), i + 1 < lines.count else { return nil }
        let header = cells(lines[i])
        let separator = cells(lines[i + 1])
        guard header.count >= 1, separator.count == header.count, lines[i + 1].contains("-"),
              separator.allSatisfy({ $0.range(of: #"\A:?-+:?\z"#, options: .regularExpression) != nil }) else { return nil }
        var rows: [[[MarkdownInline]]] = []
        var next = i + 2
        while next < lines.count, !isBlank(lines[next]), lines[next].contains("|") {
            var row = cells(lines[next]).map { InlineParser.parse($0) }
            if row.count > header.count { row = Array(row.prefix(header.count)) }
            while row.count < header.count { row.append([]) }
            rows.append(row)
            next += 1
        }
        return (.table(header: header.map { InlineParser.parse($0) }, rows: rows), next)
    }

    /// Celdas de una fila; `\|` no separa y los `|` del borde no cuentan.
    private static func cells(_ line: String) -> [String] {
        var parts: [String] = []
        var current = ""
        var escaped = false
        for c in line.trimmingCharacters(in: .whitespaces) {
            if escaped { current.append(c); escaped = false }
            else if c == "\\" { escaped = true; current.append(c) }
            else if c == "|" { parts.append(current); current = "" }
            else { current.append(c) }
        }
        parts.append(current)
        var trimmed = parts.map { $0.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "\\|", with: "|") }
        if line.trimmingCharacters(in: .whitespaces).hasPrefix("|"), trimmed.first == "" { trimmed.removeFirst() }
        if line.trimmingCharacters(in: .whitespaces).hasSuffix("|"), trimmed.last == "" { trimmed.removeLast() }
        return trimmed
    }

    // MARK: ¿empieza otro bloque?

    private static func startsBlock(_ lines: [String], _ i: Int) -> Bool {
        let line = lines[i]
        if fenceOpening(line) != nil || heading(line) != nil || isRule(line) || isQuote(line) { return true }
        if let marker = listMarker(line), !marker.ordered || marker.number == 1 { return true }
        if i + 1 < lines.count, tableStart(lines, i) != nil { return true }
        return false
    }
}
