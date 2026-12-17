import Foundation

/// Analizador de texto en línea: énfasis, código, enlaces, wikilinks, imágenes (solo marcador) y saltos de línea.
struct InlineParser {
    private let chars: [Character]

    static let maxDepth = 8
    private static let imageExtensions: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "svg", "heic", "heif", "bmp", "tiff", "pdf", "mp3", "m4a", "wav", "mp4", "mov", "webm"]

    static func parse(_ text: String) -> [MarkdownInline] {
        let parser = InlineParser(chars: Array(text))
        return parser.parse(0, parser.chars.count, depth: 0)
    }

    /// Texto sin marcas, para el alt de una imagen o la etiqueta de un wikilink.
    static func plain(_ inlines: [MarkdownInline]) -> String {
        inlines.map { inline -> String in
            switch inline {
            case .text(let s), .code(let s): return s
            case .strong(let c), .emphasis(let c), .strike(let c): return plain(c)
            case .link(let label, _): return plain(label)
            case .wikilink(_, let label): return label
            case .image(let alt): return alt
            case .lineBreak: return " "
            }
        }.joined()
    }

    private init(chars: [Character]) { self.chars = chars }

    // MARK: recorrido

    private func parse(_ start: Int, _ end: Int, depth: Int) -> [MarkdownInline] {
        var out: [MarkdownInline] = []
        var buffer = ""
        var i = start

        func flush() {
            if !buffer.isEmpty { out.append(.text(buffer)); buffer = "" }
        }
        func literal(_ count: Int) {
            buffer.append(String(chars[i..<min(i + count, end)]))
            i += count
        }

        while i < end {
            let c = chars[i]
            switch c {
            case "\\":
                if i + 1 < end, chars[i + 1] == "\n" {
                    flush(); out.append(.lineBreak); i += 2
                } else if i + 1 < end, chars[i + 1].isASCII, chars[i + 1].isPunctuation || chars[i + 1].isSymbol {
                    buffer.append(chars[i + 1]); i += 2
                } else {
                    literal(1)
                }
            case "\n":
                while buffer.last == " " { buffer.removeLast() }
                flush(); out.append(.lineBreak); i += 1
                while i < end, chars[i] == " " { i += 1 }
            case "`":
                var run = 0
                while i + run < end, chars[i + run] == "`" { run += 1 }
                if let close = closingBackticks(from: i + run, run: run, end: end) {
                    flush()
                    var code = String(chars[(i + run)..<close]).replacingOccurrences(of: "\n", with: " ")
                    if code.count > 2, code.hasPrefix(" "), code.hasSuffix(" "), code.contains(where: { $0 != " " }) { code = String(code.dropFirst().dropLast()) }
                    out.append(.code(code))
                    i = close + run
                } else {
                    literal(run)
                }
            case "!":
                if i + 1 < end, chars[i + 1] == "[", let (inline, next) = embedOrImage(at: i, end: end, depth: depth) {
                    flush(); out.append(inline); i = next
                } else { literal(1) }
            case "[":
                if let (inline, next) = linkOrWiki(at: i, end: end, depth: depth) {
                    flush(); out.append(contentsOf: inline); i = next
                } else { literal(1) }
            case "<":
                if let close = indexOf(">", from: i + 1, end: end), close > i + 1 {
                    let inner = String(chars[(i + 1)..<close])
                    if !inner.contains(where: { $0.isWhitespace }), inner.lowercased().hasPrefix("http"), case .external(let url) = LinkPolicy.classify(inner) {
                        flush(); out.append(.link(label: [.text(inner)], url: url)); i = close + 1
                        continue
                    }
                }
                literal(1)
            case "*", "_", "~":
                if let (inline, next) = emphasis(at: i, end: end, depth: depth) {
                    flush(); out.append(inline); i = next
                } else {
                    var run = 0
                    while i + run < end, chars[i + run] == c { run += 1 }
                    literal(run)
                }
            case "h", "H":
                if (i == start || chars[i - 1].isWhitespace || chars[i - 1] == "("), let (url, next) = bareURL(at: i, end: end) {
                    flush(); out.append(.link(label: [.text(String(chars[i..<next]))], url: url)); i = next
                } else { literal(1) }
            default:
                buffer.append(c); i += 1
            }
        }
        flush()
        return out
    }

    // MARK: piezas

    private func indexOf(_ char: Character, from: Int, end: Int) -> Int? {
        var j = from
        while j < end { if chars[j] == char { return j }; j += 1 }
        return nil
    }

    private func closingBackticks(from: Int, run: Int, end: Int) -> Int? {
        var j = from
        while j < end {
            if chars[j] == "`" {
                var n = 0
                while j + n < end, chars[j + n] == "`" { n += 1 }
                if n == run { return j }
                j += n
            } else { j += 1 }
        }
        return nil
    }

    private func bareURL(at i: Int, end: Int) -> (URL, Int)? {
        let rest = String(chars[i..<min(end, i + 8)]).lowercased()
        guard rest.hasPrefix("http://") || rest.hasPrefix("https://") else { return nil }
        var j = i
        while j < end, !chars[j].isWhitespace, chars[j] != "<", chars[j] != ">" { j += 1 }
        while j > i, ".,;:!?)]}'\"".contains(chars[j - 1]) { j -= 1 }
        let text = String(chars[i..<j])
        guard case .external(let url) = LinkPolicy.classify(text) else { return nil }
        return (url, j)
    }

    /// `*x*`, `**x**`, `***x***`, `_x_`, `__x__`, `~~x~~`.
    private func emphasis(at i: Int, end: Int, depth: Int) -> (MarkdownInline, Int)? {
        guard depth < Self.maxDepth else { return nil }
        let marker = chars[i]
        var run = 0
        while i + run < end, chars[i + run] == marker { run += 1 }
        let n: Int
        if marker == "~" { guard run == 2 else { return nil }; n = 2 } else { n = min(run, 3) }
        if n < run && marker != "~" { return nil } // cuatro o más: literal
        let after = i + n
        guard after < end, !chars[after].isWhitespace else { return nil }
        if marker == "_", i > 0, chars[i - 1].isLetter || chars[i - 1].isNumber { return nil } // snake_case no es énfasis

        var j = after
        while j < end {
            let d = chars[j]
            if d == "\\" { j += 2; continue }
            if d == "`" {
                var ticks = 0
                while j + ticks < end, chars[j + ticks] == "`" { ticks += 1 }
                j = closingBackticks(from: j + ticks, run: ticks, end: end).map { $0 + ticks } ?? (j + ticks)
                continue
            }
            if d == marker {
                var len = 0
                while j + len < end, chars[j + len] == marker { len += 1 }
                let canClose = j > after && !chars[j - 1].isWhitespace && (marker != "_" || j + len >= end || !(chars[j + len].isLetter || chars[j + len].isNumber))
                if len == n, canClose {
                    let inner = parse(after, j, depth: depth + 1)
                    guard !inner.isEmpty else { return nil }
                    let node: MarkdownInline
                    switch (marker, n) {
                    case ("~", _): node = .strike(inner)
                    case (_, 1): node = .emphasis(inner)
                    case (_, 2): node = .strong(inner)
                    default: node = .strong([.emphasis(inner)])
                    }
                    return (node, j + len)
                }
                j += len
                continue
            }
            j += 1
        }
        return nil
    }

    /// `![alt](url)` o `![[archivo]]`.
    private func embedOrImage(at i: Int, end: Int, depth: Int) -> (MarkdownInline, Int)? {
        if i + 2 < end, chars[i + 2] == "[" {
            guard let (target, label, next) = wikilinkParts(at: i + 1, end: end) else { return nil }
            let ext = (target as NSString).pathExtension.lowercased()
            if Self.imageExtensions.contains(ext) { return (.image(alt: target), next) }
            return target.isEmpty ? (.text(label), next) : (.wikilink(target: target, label: label), next)
        }
        guard let (labelRange, _, next) = markdownLink(at: i + 1, end: end) else { return nil }
        let alt = Self.plain(parse(labelRange.lowerBound, labelRange.upperBound, depth: depth + 1))
        return (.image(alt: alt), next) // el destino se ignora: nunca se descarga nada
    }

    private func linkOrWiki(at i: Int, end: Int, depth: Int) -> ([MarkdownInline], Int)? {
        if i + 1 < end, chars[i + 1] == "[" {
            guard let (target, label, next) = wikilinkParts(at: i, end: end) else { return nil }
            return ([target.isEmpty ? .text(label) : .wikilink(target: target, label: label)], next)
        }
        guard depth < Self.maxDepth, let (labelRange, destination, next) = markdownLink(at: i, end: end) else { return nil }
        let label = parse(labelRange.lowerBound, labelRange.upperBound, depth: depth + 1)
        switch LinkPolicy.classify(destination) {
        case .external(let url): return ([.link(label: label.isEmpty ? [.text(destination)] : label, url: url)], next)
        case .note(let name): return ([.wikilink(target: name, label: Self.plain(label).isEmpty ? name : Self.plain(label))], next)
        case .rejected: return (label, next) // esquema no permitido: se deja solo el texto
        }
    }

    /// `[[destino|alias]]` desde el primer `[`. Devuelve (destino, etiqueta, índice siguiente).
    private func wikilinkParts(at i: Int, end: Int) -> (String, String, Int)? {
        var j = i + 2
        while j + 1 < end {
            if chars[j] == "]", chars[j + 1] == "]" {
                let inner = String(chars[(i + 2)..<j])
                guard !inner.isEmpty, inner.count <= 300, !inner.contains("["), !inner.contains("\n") else { return nil }
                var targetPart = inner
                var alias: String?
                if let pipe = inner.firstIndex(of: "|") {
                    alias = String(inner[inner.index(after: pipe)...]).trimmingCharacters(in: .whitespaces)
                    targetPart = String(inner[..<pipe])
                }
                var anchor: String?
                if let hash = targetPart.firstIndex(of: "#") {
                    anchor = String(targetPart[targetPart.index(after: hash)...]).trimmingCharacters(in: .whitespaces)
                    targetPart = String(targetPart[..<hash])
                }
                let target = targetPart.trimmingCharacters(in: .whitespaces)
                let shown: String
                if let alias, !alias.isEmpty { shown = alias }
                else if let anchor, !anchor.isEmpty { shown = target.isEmpty ? anchor : "\(target) › \(anchor)" }
                else { shown = target }
                guard !(target.isEmpty && shown.isEmpty) else { return nil }
                return (target, shown, j + 2)
            }
            if chars[j] == "\n" { return nil }
            j += 1
        }
        return nil
    }

    /// `[etiqueta](destino "título")` desde el `[`. Devuelve (rango de la etiqueta, destino, índice siguiente).
    private func markdownLink(at i: Int, end: Int) -> (Range<Int>, String, Int)? {
        var depth = 0
        var j = i
        var close: Int?
        while j < end {
            let c = chars[j]
            if c == "\\" { j += 2; continue }
            if c == "`" {
                var ticks = 0
                while j + ticks < end, chars[j + ticks] == "`" { ticks += 1 }
                j = closingBackticks(from: j + ticks, run: ticks, end: end).map { $0 + ticks } ?? (j + ticks)
                continue
            }
            if c == "[" { depth += 1 }
            if c == "]" { depth -= 1; if depth == 0 { close = j; break } }
            j += 1
        }
        guard let close, close + 1 < end, chars[close + 1] == "(" else { return nil }
        var k = close + 2
        while k < end, chars[k] == " " { k += 1 }
        var destination = ""
        if k < end, chars[k] == "<" {
            guard let gt = indexOf(">", from: k + 1, end: end) else { return nil }
            destination = String(chars[(k + 1)..<gt]); k = gt + 1
        } else {
            var parens = 0
            while k < end {
                let c = chars[k]
                if c == "\\" , k + 1 < end { destination.append(chars[k + 1]); k += 2; continue }
                if c == "(" { parens += 1 }
                if c == ")" { if parens == 0 { break }; parens -= 1 }
                if c.isWhitespace { break }
                destination.append(c); k += 1
            }
        }
        while k < end, chars[k] == " " { k += 1 }
        if k < end, chars[k] == "\"" || chars[k] == "'" { // título opcional
            let quote = chars[k]
            guard let endQuote = indexOf(quote, from: k + 1, end: end) else { return nil }
            k = endQuote + 1
            while k < end, chars[k] == " " { k += 1 }
        }
        guard k < end, chars[k] == ")" else { return nil }
        return ((i + 1)..<close, destination, k + 1)
    }
}

/// Un tramo con formato en línea, con sus marcas y su contenido (rangos en UTF-16 sobre el texto completo).
struct InlineFormatSpan: Equatable {
    enum Kind: Equatable { case strong, emphasis, code, wikilink }
    let kind: Kind
    let fullRange: NSRange
    let openRange: NSRange
    let closeRange: NSRange
    let contentRange: NSRange
}

/// Busca las marcas en línea de un texto (negrita, cursiva, código y enlaces [[…]]) con sus rangos,
/// para que el editor pueda ocultarlas fuera de la línea del cursor sin cambiar el texto guardado.
enum InlineSpanScanner {
    static func spans(in text: String) -> [InlineFormatSpan] {
        let chars = Array(text)
        var offsets = [Int](repeating: 0, count: chars.count + 1)
        var total = 0
        for (index, char) in chars.enumerated() {
            total += String(char).utf16.count
            offsets[index + 1] = total
        }
        var result: [InlineFormatSpan] = []
        scan(chars, offsets, 0, chars.count, depth: 0, out: &result)
        return result
    }

    private static func scan(_ chars: [Character], _ offsets: [Int], _ start: Int, _ end: Int, depth: Int, out: inout [InlineFormatSpan]) {
        guard depth < InlineParser.maxDepth else { return }
        var i = start
        while i < end {
            let c = chars[i]
            switch c {
            case "\\":
                i += i + 1 < end ? 2 : 1
            case "`":
                var run = 0
                while i + run < end, chars[i + run] == "`" { run += 1 }
                if let close = closingBackticks(chars, from: i + run, run: run, end: end) {
                    out.append(span(.code, offsets, openStart: i, openEnd: i + run,
                                    contentStart: i + run, contentEnd: close, closeStart: close, closeEnd: close + run))
                    // También se miran formatos puestos dentro del código: el botón debe poder quitarlos.
                    scan(chars, offsets, i + run, close, depth: depth + 1, out: &out)
                    i = close + run
                } else {
                    i += run
                }
            case "[":
                if i + 1 < end, chars[i + 1] == "[" {
                    if let wiki = wikilink(chars, from: i, end: end) {
                        out.append(span(.wikilink, offsets, openStart: i, openEnd: wiki.contentStart,
                                        contentStart: wiki.contentStart, contentEnd: wiki.contentEnd,
                                        closeStart: wiki.closeStart, closeEnd: wiki.closeEnd))
                        // Un formato aplicado dentro del texto visible del enlace también se debe poder quitar.
                        scan(chars, offsets, wiki.contentStart, wiki.contentEnd, depth: depth + 1, out: &out)
                        i = wiki.next
                    } else {
                        i += 1
                    }
                } else {
                    i += 1
                }
            case "*", "_":
                var run = 0
                while i + run < end, chars[i + run] == c { run += 1 }
                let n = min(run, 3)
                if n < run {
                    i += run
                    continue
                }
                let after = i + n
                guard after < end, !chars[after].isWhitespace else { i += run; continue }
                if c == "_", i > 0, chars[i - 1].isLetter || chars[i - 1].isNumber { i += run; continue }
                guard let close = closingEmphasis(chars, marker: c, from: after, run: n, end: end, depth: depth) else {
                    i += run
                    continue
                }
                switch n {
                case 1:
                    out.append(span(.emphasis, offsets, openStart: i, openEnd: i + 1,
                                    contentStart: i + 1, contentEnd: close, closeStart: close, closeEnd: close + 1))
                case 2:
                    out.append(span(.strong, offsets, openStart: i, openEnd: i + 2,
                                    contentStart: i + 2, contentEnd: close, closeStart: close, closeEnd: close + 2))
                default:
                    // ***x***: negrita por fuera y cursiva por dentro, como en InlineParser.
                    out.append(span(.strong, offsets, openStart: i, openEnd: i + 2,
                                    contentStart: i + 2, contentEnd: close + 1, closeStart: close + 1, closeEnd: close + 3))
                    out.append(span(.emphasis, offsets, openStart: i + 2, openEnd: i + 3,
                                    contentStart: i + 3, contentEnd: close, closeStart: close, closeEnd: close + 1))
                }
                scan(chars, offsets, after, close, depth: depth + 1, out: &out)
                i = close + n
            default:
                i += 1
            }
        }
    }

    private static func span(_ kind: InlineFormatSpan.Kind, _ offsets: [Int],
                             openStart: Int, openEnd: Int, contentStart: Int, contentEnd: Int,
                             closeStart: Int, closeEnd: Int) -> InlineFormatSpan {
        let open = NSRange(location: offsets[openStart], length: offsets[openEnd] - offsets[openStart])
        let content = NSRange(location: offsets[contentStart], length: offsets[contentEnd] - offsets[contentStart])
        let close = NSRange(location: offsets[closeStart], length: offsets[closeEnd] - offsets[closeStart])
        return InlineFormatSpan(kind: kind, fullRange: NSRange(location: open.location, length: NSMaxRange(close) - open.location),
                                openRange: open, closeRange: close, contentRange: content)
    }

    private static func closingBackticks(_ chars: [Character], from: Int, run: Int, end: Int) -> Int? {
        var j = from
        while j < end {
            if chars[j] == "`" {
                var n = 0
                while j + n < end, chars[j + n] == "`" { n += 1 }
                if n == run { return j }
                j += n
            } else {
                j += 1
            }
        }
        return nil
    }

    private static func closingEmphasis(_ chars: [Character], marker: Character, from: Int, run: Int, end: Int, depth: Int) -> Int? {
        var j = from
        while j < end {
            let d = chars[j]
            if d == "\\" { j += 2; continue }
            if d == "`" {
                var ticks = 0
                while j + ticks < end, chars[j + ticks] == "`" { ticks += 1 }
                j = closingBackticks(chars, from: j + ticks, run: ticks, end: end).map { $0 + ticks } ?? (j + ticks)
                continue
            }
            if d == marker {
                var len = 0
                while j + len < end, chars[j + len] == marker { len += 1 }
                let canClose = j > from && !chars[j - 1].isWhitespace
                    && (marker != "_" || j + len >= end || !(chars[j + len].isLetter || chars[j + len].isNumber))
                if len == run, canClose { return j }
                j += len
                continue
            }
            j += 1
        }
        return nil
    }

    private static func wikilink(_ chars: [Character], from i: Int, end: Int) -> (contentStart: Int, contentEnd: Int, closeStart: Int, closeEnd: Int, next: Int)? {
        var j = i + 2
        while j + 1 < end {
            if chars[j] == "\n" { return nil }
            if chars[j] == "[" { return nil }
            if chars[j] == "]", chars[j + 1] == "]" {
                let inner = chars[(i + 2)..<j]
                guard !inner.isEmpty, inner.count <= 300 else { return nil }
                return (i + 2, j, j, j + 2, j + 2)
            }
            j += 1
        }
        return nil
    }
}
