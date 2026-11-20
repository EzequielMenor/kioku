import Foundation

/// Convierte el texto en línea en `AttributedString`. Los enlaces externos llevan su URL `http(s)` y los wikilinks una URL interna
/// (`WikiLinkURL`); nada se carga: las imágenes son un texto «[Imagen: alt]».
enum InlineText {
    static func attributed(_ inlines: [MarkdownInline]) -> AttributedString {
        render(inlines, intent: [])
    }

    private static func render(_ inlines: [MarkdownInline], intent: InlinePresentationIntent) -> AttributedString {
        var result = AttributedString()
        for inline in inlines {
            switch inline {
            case .text(let text):
                result.append(styled(text, intent))
            case .strong(let children):
                result.append(render(children, intent: intent.union(.stronglyEmphasized)))
            case .emphasis(let children):
                result.append(render(children, intent: intent.union(.emphasized)))
            case .strike(let children):
                result.append(render(children, intent: intent.union(.strikethrough)))
            case .code(let text):
                result.append(styled(text, intent.union(.code)))
            case .link(let label, let url):
                var part = render(label, intent: intent)
                if LinkPolicy.isSafeExternal(url) { part.link = url }
                result.append(part)
            case .wikilink(let target, let label):
                var part = styled(label, intent)
                if let url = WikiLinkURL.make(target: target) { part.link = url }
                result.append(part)
            case .image(let alt):
                result.append(styled(alt.isEmpty ? "[Imagen]" : "[Imagen: \(alt)]", intent.union(.emphasized)))
            case .lineBreak:
                result.append(AttributedString("\n"))
            }
        }
        return result
    }

    private static func styled(_ text: String, _ intent: InlinePresentationIntent) -> AttributedString {
        var part = AttributedString(text)
        if !intent.isEmpty { part.inlinePresentationIntent = intent }
        return part
    }

    /// Los fragmentos de búsqueda llegan con `«` y `»` alrededor de lo encontrado: se muestran en negrita.
    static func searchSnippet(_ text: String) -> AttributedString {
        var result = AttributedString()
        var bold = false
        var buffer = ""
        func flush() {
            if !buffer.isEmpty { result.append(styled(buffer, bold ? .stronglyEmphasized : [])); buffer = "" }
        }
        for c in text.replacingOccurrences(of: "\n", with: " ") {
            if c == "«" { flush(); bold = true } else if c == "»" { flush(); bold = false } else { buffer.append(c) }
        }
        flush()
        return result
    }
}
