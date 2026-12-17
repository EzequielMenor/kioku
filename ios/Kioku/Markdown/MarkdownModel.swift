import Foundation

/// Texto en línea de una nota. Nada aquí carga recursos: las imágenes son solo un marcador con su texto alternativo.
indirect enum MarkdownInline: Equatable {
    case text(String)
    case strong([MarkdownInline])
    case emphasis([MarkdownInline])
    case strike([MarkdownInline])
    case code(String)
    /// Enlace externo ya validado: solo `http` o `https`.
    case link(label: [MarkdownInline], url: URL)
    /// `[[Nota]]`, `[[Nota|alias]]`, `[[Nota#Sección]]` o un enlace relativo a un `.md`.
    case wikilink(target: String, label: String)
    /// `![alt](url)` o `![[imagen.png]]`: no se carga nunca.
    case image(alt: String)
    case lineBreak
}

struct MarkdownListItem: Equatable {
    /// `nil` = elemento normal; `false`/`true` = casilla sin marcar o marcada.
    var task: Bool?
    var content: [MarkdownInline]
    var children: [MarkdownBlock]
    /// Posición de esta casilla entre todas las casillas de la nota (0, 1, …); `nil` si no es casilla.
    var taskIndex: Int? = nil
}

indirect enum MarkdownBlock: Equatable {
    case heading(level: Int, text: [MarkdownInline])
    case paragraph([MarkdownInline])
    case list(ordered: Bool, start: Int, items: [MarkdownListItem])
    case quote([MarkdownBlock])
    case callout(kind: String, title: [MarkdownInline], body: [MarkdownBlock])
    case code(language: String?, text: String)
    case table(header: [[MarkdownInline]], rows: [[[MarkdownInline]]])
    case rule
}

/// Qué hacer con un enlace de una nota. Solo `http`/`https` salen de la app; los demás esquemas
/// (`javascript:`, `file:`, `data:`, `tel:`, esquemas de otras apps…) se descartan y se deja el texto.
enum LinkPolicy {
    enum Target: Equatable {
        case external(URL)
        case note(String)
        case rejected
    }

    static let maxLength = 2048

    static func classify(_ raw: String) -> Target {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.count <= maxLength, !KiokuEndpoint.hasControlCharacters(text) else { return .rejected }
        if text.range(of: #"\A[A-Za-z][A-Za-z0-9+.\-]*:"#, options: .regularExpression) != nil {
            guard let url = URL(string: text), isSafeExternal(url) else { return .rejected }
            return .external(url)
        }
        // Sin esquema: solo un enlace relativo a otra nota («Carpeta/Nota.md#sección»).
        guard !text.hasPrefix("/"), !text.hasPrefix("#") else { return .rejected }
        let withoutFragment = text.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? text
        let withoutQuery = withoutFragment.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? withoutFragment
        let decoded = withoutQuery.removingPercentEncoding ?? withoutQuery
        guard decoded.lowercased().hasSuffix(".md"), !decoded.contains(":"), !KiokuEndpoint.hasControlCharacters(decoded) else { return .rejected }
        let name = NoteName.title(fromPath: decoded)
        return name.isEmpty ? .rejected : .note(name)
    }

    enum Route: Equatable {
        case note(String)
        case system
        case discard
    }

    /// Qué hacer cuando el usuario toca un enlace dentro de una nota: abrir otra nota, entregarlo al sistema (solo `http(s)`) o ignorarlo.
    static func route(for url: URL) -> Route {
        if let target = WikiLinkURL.target(from: url) { return .note(target) }
        return isSafeExternal(url) ? .system : .discard
    }

    /// Lo único que se entrega al sistema: `http(s)` con host y sin usuario ni contraseña en la URL.
    static func isSafeExternal(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = url.host, !host.isEmpty, url.user == nil, url.password == nil else { return false }
        return true
    }
}

/// Análisis de una nota para la edición con estilo en vivo (opción A): qué pinta tiene cada línea,
/// qué marcas se ocultan fuera de la línea del cursor y qué tramos llevan negrita, cursiva o código.
enum LiveMarkdown {
    enum LineKind: Equatable {
        case paragraph
        case heading(Int)
        case bullet
        case todo(checked: Bool)
        case ordered(Int)
        case quote
        case blank
    }

    struct StyleSpan: Equatable {
        let range: NSRange
        let kind: InlineFormatSpan.Kind
    }

    struct Line: Equatable {
        /// Toda la línea, sin el salto final.
        let range: NSRange
        /// Marcas de bloque (`# `, `- `, `- [ ] `, `> `, `1. `) que se ocultan.
        let prefixRange: NSRange?
        /// Texto de la línea después de las marcas de bloque.
        let contentRange: NSRange
        let kind: LineKind
        /// Marcas en línea (`**`, `*`, `` ` ``, `[[`, `]]`) que se ocultan.
        let markers: [NSRange]
        let spans: [StyleSpan]
    }

    static func parse(_ text: String) -> [Line] {
        let ns = text as NSString
        guard ns.length > 0 else { return [parseLine("", at: 0)] }
        var lines: [Line] = []
        var start = 0
        while start <= ns.length {
            let search = NSRange(location: start, length: ns.length - start)
            let newline = ns.range(of: "\n", options: [], range: search)
            let end = newline.location == NSNotFound ? ns.length : newline.location
            let lineText = ns.substring(with: NSRange(location: start, length: end - start))
            lines.append(parseLine(lineText, at: start))
            if newline.location == NSNotFound { break }
            start = end + 1
        }
        return lines
    }

    private static func parseLine(_ line: String, at start: Int) -> Line {
        let lineLength = line.utf16.count
        let fullRange = NSRange(location: start, length: lineLength)
        let leading = line.prefix { $0 == " " || $0 == "\t" }
        let leadingLength = leading.utf16.count
        let after = String(line.dropFirst(leading.count))
        var kind: LineKind = .paragraph
        var prefixLength = 0

        if after.isEmpty {
            kind = .blank
        } else if let heading = headingLevel(after) {
            kind = .heading(heading.level)
            prefixLength = heading.length
        } else if let todo = todoPrefix(after) {
            kind = .todo(checked: todo.checked)
            prefixLength = todo.length
        } else if let bullet = bulletPrefixLength(after) {
            kind = .bullet
            prefixLength = bullet
        } else if let ordered = orderedPrefix(after) {
            kind = .ordered(ordered.number)
            prefixLength = ordered.length
        } else if after.hasPrefix(">") {
            kind = .quote
            prefixLength = after.hasPrefix("> ") ? 2 : 1
        }

        let contentStart = start + leadingLength + prefixLength
        let contentLength = max(0, lineLength - leadingLength - prefixLength)
        let contentRange = NSRange(location: contentStart, length: contentLength)
        let prefixRange: NSRange? = prefixLength > 0
            ? NSRange(location: start + leadingLength, length: prefixLength) : nil
        var markers: [NSRange] = []
        var spans: [StyleSpan] = []
        if contentLength > 0 {
            let content = String(after.dropFirst(prefixLength))
            for span in InlineSpanScanner.spans(in: content) {
                let open = shift(span.openRange, by: contentStart)
                let close = shift(span.closeRange, by: contentStart)
                if open.length > 0 { markers.append(open) }
                if close.length > 0 { markers.append(close) }
                spans.append(StyleSpan(range: shift(span.contentRange, by: contentStart), kind: span.kind))
            }
        }
        markers.sort { $0.location < $1.location }
        return Line(range: fullRange, prefixRange: prefixRange, contentRange: contentRange,
                    kind: kind, markers: markers, spans: spans)
    }

    private static func shift(_ range: NSRange, by offset: Int) -> NSRange {
        NSRange(location: range.location + offset, length: range.length)
    }

    private static func headingLevel(_ after: String) -> (level: Int, length: Int)? {
        let hashes = after.prefix { $0 == "#" }.count
        guard (1...6).contains(hashes) else { return nil }
        let rest = after.dropFirst(hashes)
        guard rest.isEmpty || rest.first == " " || rest.first == "\t" else { return nil }
        return (hashes, hashes + (rest.isEmpty ? 0 : 1))
    }

    private static func todoPrefix(_ after: String) -> (checked: Bool, length: Int)? {
        let patterns: [(String, Bool)] = [("- [ ] ", false), ("- [x] ", true), ("- [X] ", true)]
        for (pattern, checked) in patterns where after.hasPrefix(pattern) {
            return (checked, pattern.count)
        }
        for (pattern, checked) in [("- [ ]", false), ("- [x]", true), ("- [X]", true)] where after == pattern {
            return (checked, pattern.count)
        }
        return nil
    }

    private static func bulletPrefixLength(_ after: String) -> Int? {
        guard let first = after.first, "-*+".contains(first) else { return nil }
        if after.count == 1 { return 1 }
        let second = after[after.index(after: after.startIndex)]
        return second == " " || second == "\t" ? 2 : nil
    }

    private static func orderedPrefix(_ after: String) -> (number: Int, length: Int)? {
        let digits = after.prefix { $0.isASCII && $0.isNumber }
        guard (1...9).contains(digits.count), let number = Int(digits) else { return nil }
        let afterDigits = after.index(after.startIndex, offsetBy: digits.count)
        guard afterDigits < after.endIndex else { return nil }
        let delimiter = after[afterDigits]
        guard delimiter == "." || delimiter == ")" else { return nil }
        let tail = after.index(after: afterDigits)
        if tail == after.endIndex { return (number, digits.count + 1) }
        let space = after[tail]
        guard space == " " || space == "\t" else { return nil }
        return (number, digits.count + 2)
    }

    // MARK: marcas ocultas

    /// Rangos de marcas que no se ven: todas las de las líneas fuera de la selección o del cursor.
    static func hiddenRanges(in text: String, revealRange: NSRange) -> [NSRange] {
        hiddenRanges(lines: parse(text), selection: revealRange)
    }

    static func hiddenRanges(lines: [Line], selection: NSRange) -> [NSRange] {
        let revealed = revealedLineIndices(lines: lines, selection: selection)
        var ranges: [NSRange] = []
        for (index, line) in lines.enumerated() where !revealed.contains(index) {
            if let prefix = line.prefixRange, prefix.length > 0 { ranges.append(prefix) }
            ranges.append(contentsOf: line.markers.filter { $0.length > 0 })
        }
        return ranges.sorted { $0.location < $1.location }
    }

    static func revealedLineIndices(lines: [Line], selection: NSRange) -> Set<Int> {
        var result: Set<Int> = []
        let start = selection.location
        if selection.length == 0 {
            if let index = lineIndex(at: start, in: lines) { result.insert(index) }
            return result
        }
        let end = NSMaxRange(selection)
        for (index, line) in lines.enumerated() {
            let range = line.range
            if range.length == 0 {
                if start <= range.location, range.location < end { result.insert(index) }
            } else if range.location < end, NSMaxRange(range) > start {
                result.insert(index)
            }
        }
        if result.isEmpty, let index = lineIndex(at: start, in: lines) { result.insert(index) }
        return result
    }

    static func lineIndex(at location: Int, in lines: [Line]) -> Int? {
        lines.firstIndex { location >= $0.range.location && location <= NSMaxRange($0.range) }
    }

    // MARK: casillas

    /// Cambia `- [ ]` por `- [x]` o al revés en la línea indicada, sin cambiar el largo del texto.
    static func toggleCheckbox(in text: String, lineIndex: Int, selection: NSRange) -> MarkdownEdit? {
        let lines = parse(text)
        guard lineIndex >= 0, lineIndex < lines.count else { return nil }
        let line = lines[lineIndex]
        guard case .todo(let checked) = line.kind, let prefix = line.prefixRange else { return nil }
        let ns = text as NSString
        let pattern = checked ? "[x]" : "[ ]"
        let bracket = ns.range(of: pattern, options: [.caseInsensitive], range: prefix)
        guard bracket.location != NSNotFound else { return nil }
        let updated = ns.replacingCharacters(in: bracket, with: checked ? "[ ]" : "[x]")
        return MarkdownEdit(text: updated, selection: selection)
    }
}

/// Los enlaces internos de la nota viajan dentro del texto como una URL propia de la app (`kioku-nota://nota?t=…`).
/// Solo este renderizador las crea; cualquier otro esquema distinto de `http(s)` ya se descartó antes.
enum WikiLinkURL {
    static let scheme = "kioku-nota"

    static func make(target: String) -> URL? {
        var components = URLComponents()
        components.scheme = scheme
        components.host = "nota"
        components.percentEncodedQuery = "t=" + KiokuEndpoint.encode(target)
        return components.url
    }

    static func target(from url: URL) -> String? {
        guard url.scheme == scheme, let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        return components.queryItems?.first(where: { $0.name == "t" })?.value
    }
}
