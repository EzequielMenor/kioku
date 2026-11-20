import Foundation

/// Aplica un estado de tarea sobre el texto completo de una nota, igual que `materializeTask` en la web móvil:
/// solo se toca `status` (y se quita `done_at` si la tarea deja de estar hecha); comentarios, orden, comillas,
/// propiedades desconocidas y cuerpo quedan tal cual en el texto que se envía. Esto es lo que manda el iPhone, no lo que queda
/// en disco: el servidor valida el cambio y vuelve a escribir el frontmatter (con su `done_at`), así que no se promete
/// que el Mac conserve BOM, saltos de línea CRLF ni el formato exacto del frontmatter.
///
/// No es un intérprete de YAML: si el frontmatter tiene algo que no se puede editar con seguridad línea a línea
/// (valores en bloque, listas anidadas…) se rechaza en vez de arriesgarse a estropear la nota.
enum TaskMaterializer {
    enum Failure: Error, Equatable {
        /// Sin frontmatter o su `type` no es `task`: el servidor tampoco lo aceptaría.
        case notATask
        /// Frontmatter que no se puede editar de forma segura.
        case unsupportedFrontmatter
    }

    private static let frontmatter = try! NSRegularExpression(pattern: #"^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)"#)

    static func materialize(_ text: String, status: TaskState) throws -> String {
        try edit(text) { doc in
            guard let type = try doc.find("type"), type.value == "task" else { throw Failure.notATask }
            if let current = try doc.find("status") {
                doc.lines[current.index] = current.replacing(value: status.rawValue)
            } else {
                doc.append("status: \(status.rawValue)")
            }
            if status != .done, let done = try doc.find("done_at") {
                doc.lines.remove(at: done.index)
            }
        }
    }

    /// Como `reconcileTaskAcknowledgement` de la web: del texto que devolvió el Mac al aplicar la tarea solo se adopta el `done_at`
    /// que él generó, y solo si lo que hay en local sigue siendo ese mismo estado «hecha». Nunca sustituye el cuerpo ni un estado más nuevo.
    static func reconcile(_ text: String, acknowledgedBy canonical: String, status: TaskState) -> String {
        guard status == .done,
              let local = try? read(text, "status"), local.value == "done",
              let remote = try? read(canonical, "status"), remote.value == "done",
              let done = try? read(canonical, "done_at"), !done.value.isEmpty,
              let updated = try? edit(text, { doc in
                  let quote = done.quote.map(String.init) ?? ""
                  if let current = try doc.find("done_at") {
                      doc.lines[current.index] = current.replacing(value: done.value)
                  } else {
                      doc.append("done_at: \(quote)\(done.value)\(quote)")
                  }
              }) else { return text }
        return updated
    }

    // MARK: edición

    private struct Doc {
        var lines: [String]
        let crlf: Bool

        mutating func append(_ line: String) {
            if crlf, !lines.isEmpty { lines[lines.count - 1] += "\r" }
            lines.append(line)
        }

        func find(_ key: String) throws -> Entry? { try TaskMaterializer.find(key, in: lines) }
    }

    /// Localiza el frontmatter, deja que `change` edite sus líneas y recompone el texto.
    private static func edit(_ text: String, _ change: (inout Doc) throws -> Void) throws -> String {
        let bom = text.hasPrefix("\u{FEFF}") ? "\u{FEFF}" : ""
        let source = bom.isEmpty ? text : String(text.dropFirst())
        let ns = source as NSString
        guard let match = frontmatter.firstMatch(in: source, range: NSRange(location: 0, length: ns.length)),
              match.numberOfRanges > 1 else { throw Failure.notATask }
        let block = match.range(at: 1)
        let after = block.location + block.length
        var doc = Doc(lines: ns.substring(with: block).components(separatedBy: "\n"),
                      crlf: after < ns.length && ns.character(at: after) == 13) // «\r» justo antes del cierre `---`
        try change(&doc)
        if doc.crlf, doc.lines.last?.hasSuffix("\r") == true { doc.lines[doc.lines.count - 1].removeLast() } // el «\r» del cierre ya está fuera del bloque
        return bom + ns.replacingCharacters(in: block, with: doc.lines.joined(separator: "\n"))
    }

    /// Estado de la tarea según el frontmatter de la nota. `nil` si no se puede leer o no es un estado conocido.
    static func status(of text: String) -> TaskState? {
        guard let found = try? read(text, "status") else { return nil }
        return TaskState(rawValue: found.value.trimmingCharacters(in: .whitespaces).lowercased())
    }

    /// Valor (sin comillas ni comentario) de una clave de primer nivel. `nil` dentro si no está.
    private static func read(_ text: String, _ key: String) throws -> (value: String, quote: Character?)? {
        var found: (String, Character?)?
        _ = try edit(text) { doc in
            if let entry = try doc.find(key) { found = (entry.value, entry.quote) }
        }
        return found.map { (value: $0.0, quote: $0.1) }
    }

    // MARK: líneas del frontmatter

    private struct Entry {
        let index: Int
        let prefix: String      // «status: »
        let value: String       // valor sin comillas ni comentario
        let quote: Character?
        let suffix: String      // «  # comentario» y, si hay, el «\r» final

        func replacing(value new: String) -> String {
            let q = quote.map(String.init) ?? ""
            return prefix + q + new + q + suffix
        }
    }

    /// La línea de una clave de primer nivel. `nil` si no está; error si aparece repetida o su valor no es de una línea.
    private static func find(_ key: String, in lines: [String]) throws -> Entry? {
        var found: Entry?
        for (index, raw) in lines.enumerated() {
            let line = raw.hasSuffix("\r") ? String(raw.dropLast()) : raw
            let tail = raw.hasSuffix("\r") ? "\r" : ""
            guard let colon = keyEnd(of: key, in: line) else { continue }
            if found != nil { throw Failure.unsupportedFrontmatter }
            let afterColon = line[colon...]
            let spaces = afterColon.prefix { $0 == " " }
            let rest = String(afterColon.dropFirst(spaces.count))
            let prefix = String(line[..<colon]) + (spaces.isEmpty ? " " : String(spaces))
            // Un valor vacío con líneas después (mapa o lista anidados) o un valor en bloque no se editan.
            // Los comentarios (también indentados) y las líneas en blanco no continúan el valor.
            let continues = continuesValue(after: index, in: lines)
            if rest.isEmpty || rest.hasPrefix("#") {
                if continues { throw Failure.unsupportedFrontmatter }
                found = Entry(index: index, prefix: prefix, value: "", quote: nil, suffix: (rest.isEmpty ? "" : "  " + rest) + tail)
                continue
            }
            if let first = rest.first, "|>[{&*!%@`".contains(first) { throw Failure.unsupportedFrontmatter }
            if continues { throw Failure.unsupportedFrontmatter }
            if let quote = rest.first, quote == "\"" || quote == "'" {
                guard let close = closingQuote(in: rest, quote: quote) else { throw Failure.unsupportedFrontmatter }
                let inner = String(rest[rest.index(after: rest.startIndex)..<close])
                found = Entry(index: index, prefix: prefix, value: inner, quote: quote, suffix: String(rest[rest.index(after: close)...]) + tail)
            } else if let hash = commentStart(in: rest) {
                let before = rest[..<hash]
                let gap = String(before.reversed().prefix { $0 == " " || $0 == "\t" }.reversed())
                found = Entry(index: index, prefix: prefix, value: before.trimmingCharacters(in: .whitespaces), quote: nil,
                              suffix: gap + String(rest[hash...]) + tail)
            } else {
                found = Entry(index: index, prefix: prefix, value: rest.trimmingCharacters(in: .whitespaces), quote: nil,
                              suffix: String(rest.reversed().prefix { $0 == " " || $0 == "\t" }.reversed()) + tail)
            }
        }
        return found
    }

    /// Dónde empieza el comentario de una línea sin comillas: un «#» precedido de espacio o tabulador.
    /// Devuelve el índice del «#»; el hueco anterior se conserva aparte.
    private static func commentStart(in rest: String) -> String.Index? {
        var previous: Character?
        for index in rest.indices {
            let char = rest[index]
            if char == "#", previous == " " || previous == "\t" { return index }
            previous = char
        }
        return nil
    }

    /// ¿La línea siguiente con contenido continúa el valor (más indentada o elemento de lista)? Los comentarios y las líneas en blanco se saltan.
    private static func continuesValue(after index: Int, in lines: [String]) -> Bool {
        var next = index + 1
        while next < lines.count {
            let line = lines[next].hasSuffix("\r") ? String(lines[next].dropLast()) : lines[next]
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty || trimmed.hasPrefix("#") { next += 1; continue }
            return line.hasPrefix(" ") || line.hasPrefix("\t") || line.hasPrefix("- ")
        }
        return false
    }

    /// Posición justo después de los dos puntos si la línea es la clave `key` (con o sin comillas) en la columna 0.
    private static func keyEnd(of key: String, in line: String) -> String.Index? {
        for candidate in [key, "\"\(key)\"", "'\(key)'"] where line.hasPrefix(candidate) {
            var index = line.index(line.startIndex, offsetBy: candidate.count)
            while index < line.endIndex, line[index] == " " { index = line.index(after: index) }
            if index < line.endIndex, line[index] == ":" { return line.index(after: index) }
        }
        return nil
    }

    private static func closingQuote(in text: String, quote: Character) -> String.Index? {
        var index = text.index(after: text.startIndex)
        while index < text.endIndex {
            let char = text[index]
            if quote == "\"", char == "\\" {
                index = text.index(after: index)
                if index < text.endIndex { index = text.index(after: index) }
                continue
            }
            if char == quote {
                let next = text.index(after: index)
                if quote == "'", next < text.endIndex, text[next] == "'" { index = text.index(after: next); continue } // '' escapa la comilla
                return index
            }
            index = text.index(after: index)
        }
        return nil
    }
}
