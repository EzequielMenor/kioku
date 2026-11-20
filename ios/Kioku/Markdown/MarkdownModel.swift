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
