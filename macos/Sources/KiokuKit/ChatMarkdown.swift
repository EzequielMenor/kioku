import Foundation

/// Markdown mínimo de las respuestas de Kio: port de `web/src/chat-markdown.ts` (si cambias uno, cambia el otro).
public enum ChatMarkdown {
    public enum Inline: Equatable {
        case text(String), strong(String), em(String), code(String)
        case link(text: String, url: String)
        case wiki(target: String, text: String)
    }
    public enum Block: Equatable {
        case paragraph([Inline])
        case heading([Inline])
        case bullets([[Inline]])
        case numbered([[Inline]])
        case code(String)
    }

    private static let inlineRE = try! NSRegularExpression(pattern: #"\*\*([^*]+)\*\*|`([^`]+)`|\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|\[([^\]]+)\]\(([^)\s]+)\)|(?<![\w*])[*_]([^*_\s][^*_]*?)[*_](?![\w*])"#)

    public static func inline(_ src: String) -> [Inline] {
        var out: [Inline] = []
        let ns = src as NSString
        func text(_ s: String) {
            guard !s.isEmpty else { return }
            if case .text(let t)? = out.last { out[out.count - 1] = .text(t + s) } else { out.append(.text(s)) }
        }
        var at = 0
        for m in inlineRE.matches(in: src, range: NSRange(location: 0, length: ns.length)) {
            text(ns.substring(with: NSRange(location: at, length: m.range.location - at)))
            at = m.range.location + m.range.length
            func g(_ i: Int) -> String? { m.range(at: i).location == NSNotFound ? nil : ns.substring(with: m.range(at: i)) }
            if let s = g(1) { out.append(.strong(s)) }
            else if let s = g(2) { out.append(.code(s)) }
            else if let t = g(3) { out.append(.wiki(target: t.trimmingCharacters(in: .whitespaces), text: (g(4) ?? t).trimmingCharacters(in: .whitespaces))) }
            else if let t = g(5), let u = g(6) {
                // Solo http(s): nada de otros esquemas que pueda colar una página o una nota.
                if u.range(of: "^https?://", options: [.regularExpression, .caseInsensitive]) != nil { out.append(.link(text: t, url: u)) } else { text(t) }
            } else if let s = g(7) { out.append(.em(s)) }
        }
        text(ns.substring(from: at))
        return out
    }

    private static func strip(_ line: String, _ pattern: String) -> String? {
        guard let r = line.range(of: pattern, options: .regularExpression) else { return nil }
        return String(line[r.upperBound...])
    }
    private static let bullet = #"^\s*[-*•]\s+"#, number = #"^\s*\d+[.)]\s+"#, head = #"^#{1,4}\s+"#

    public static func parse(_ src: String) -> [Block] {
        var blocks: [Block] = []
        let lines = src.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n").components(separatedBy: "\n")
        func fence(_ l: String) -> Bool { l.trimmingCharacters(in: .whitespaces).hasPrefix("```") }
        var i = 0
        while i < lines.count {
            let line = lines[i]
            if line.trimmingCharacters(in: .whitespaces).isEmpty { i += 1; continue }
            if fence(line) {
                var body: [String] = []
                i += 1
                while i < lines.count && !fence(lines[i]) { body.append(lines[i]); i += 1 }
                blocks.append(.code(body.joined(separator: "\n")))
                i += 1
                continue
            }
            if let h = strip(line, head) { blocks.append(.heading(inline(h))); i += 1; continue }
            if let pattern = [bullet, number].first(where: { strip(line, $0) != nil }) {
                var items: [[Inline]] = []
                while i < lines.count, let t = strip(lines[i], pattern) { items.append(inline(t)); i += 1 }
                blocks.append(pattern == bullet ? .bullets(items) : .numbered(items))
                continue
            }
            var para: [String] = []
            while i < lines.count, !lines[i].trimmingCharacters(in: .whitespaces).isEmpty, !fence(lines[i]),
                  strip(lines[i], head) == nil, strip(lines[i], bullet) == nil, strip(lines[i], number) == nil { para.append(lines[i]); i += 1 }
            blocks.append(.paragraph(inline(para.joined(separator: "\n"))))
        }
        return blocks
    }
}
