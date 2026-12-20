import AppKit
import KiokuKit
import SwiftUI

/// Respuesta de Kio con formato: párrafos, listas, código y enlaces. Las notas se abren en Kioku; las webs, en el navegador.
struct RichText: View {
    let text: String
    let pal: Palette
    /// Rutas que Kio leyó o tocó: con ellas una [[nota]] citada por su nombre se puede abrir.
    var paths: [String] = []
    static let noteScheme = "kioku-note"

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            ForEach(Array(ChatMarkdown.parse(text).enumerated()), id: \.offset) { _, b in block(b) }
        }
        .textSelection(.enabled)
        .tint(pal.accent)
    }

    private func block(_ b: ChatMarkdown.Block) -> AnyView {
        switch b {
        case .paragraph(let p): return AnyView(line(p))
        case .heading(let h): return AnyView(line(h).font(.system(size: 13.5, weight: .bold)).padding(.top, 2))
        case .bullets(let items): return AnyView(list(items) { _ in "•" })
        case .numbered(let items): return AnyView(list(items) { "\($0 + 1)." })
        case .code(let c):
            return AnyView(ScrollView(.horizontal, showsIndicators: false) {
                Text(c).font(.system(size: 12)).fixedSize().padding(8)
            }
            .background(RoundedRectangle(cornerRadius: 6).fill(pal.hover)))
        case .quote(let inner):
            return AnyView(HStack(alignment: .top, spacing: 8) {
                Rectangle().fill(pal.accent.opacity(0.55)).frame(width: 3)
                VStack(alignment: .leading, spacing: 5) {
                    ForEach(Array(inner.enumerated()), id: \.offset) { _, child in block(child) }
                }
                .foregroundColor(pal.fg2)
            })
        case .table(let header, let rows):
            return AnyView(ScrollView(.horizontal, showsIndicators: false) {
                Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
                    GridRow {
                        ForEach(Array(header.enumerated()), id: \.offset) { _, cell in
                            Text(attributed(cell)).fontWeight(.semibold)
                                .padding(.horizontal, 8).padding(.vertical, 5)
                                .background(pal.hover)
                        }
                    }
                    ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                        GridRow {
                            ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                                Text(attributed(cell)).padding(.horizontal, 8).padding(.vertical, 5)
                            }
                        }
                    }
                }
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(pal.line, lineWidth: 1))
            })
        }
    }

    private func line(_ parts: [ChatMarkdown.Inline]) -> some View {
        Text(attributed(parts)).lineSpacing(2).fixedSize(horizontal: false, vertical: true)
    }

    private func list(_ items: [[ChatMarkdown.Inline]], mark: @escaping (Int) -> String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(items.enumerated()), id: \.offset) { i, item in
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(mark(i)).foregroundColor(pal.muted)
                    line(item)
                }
            }
        }
    }

    private func notePath(_ target: String) -> String? {
        if target.hasSuffix(".md") { return target }
        return paths.first { (($0 as NSString).lastPathComponent as NSString).deletingPathExtension.lowercased() == target.lowercased() }
    }

    private func attributed(_ parts: [ChatMarkdown.Inline]) -> AttributedString {
        var out = AttributedString()
        func note(_ label: String, _ path: String) -> AttributedString {
            var a = AttributedString(label)
            var c = URLComponents()
            c.scheme = Self.noteScheme
            c.path = path
            a.link = c.url
            return a
        }
        for p in parts {
            switch p {
            case .text(let s): out += AttributedString(s)
            case .strong(let s): var a = AttributedString(s); a.inlinePresentationIntent = .stronglyEmphasized; out += a
            case .em(let s): var a = AttributedString(s); a.inlinePresentationIntent = .emphasized; out += a
            case .code(let s):
                if s.hasSuffix(".md"), !s.contains(" .") { out += note(((s as NSString).lastPathComponent as NSString).deletingPathExtension, s) }
                else { var a = AttributedString(s); a.font = .system(size: 12.5); a.backgroundColor = pal.hover; out += a }
            case .link(let t, let u): var a = AttributedString(t); a.link = URL(string: u); out += a
            case .wiki(let target, let t):
                if let path = notePath(target) { out += note(t, path) } else { var a = AttributedString(t); a.inlinePresentationIntent = .stronglyEmphasized; out += a }
            }
        }
        return out
    }
}

/// Lo que hizo para responder. En marcha, abierto; terminado, una línea que se despliega.
struct StepsView: View {
    let steps: [Step]
    let thinking: String
    let pal: Palette
    /// Título de la línea: «Trabajando · 6 s» o «3 pasos · 12 s · 8,2k tokens».
    let title: String
    let live: Bool
    var model: String? = nil
    @State private var open: Bool? = nil
    @State private var thoughts = false

    private var expanded: Bool { open ?? live }
    private var hasDetail: Bool { !steps.isEmpty || !thinking.isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button { if hasDetail { open = !expanded } } label: {
                HStack(spacing: 5) {
                    if hasDetail { Image(systemName: expanded ? "chevron.down" : "chevron.right").font(.system(size: 8, weight: .semibold)).frame(width: 9) }
                    Text(title).monospacedDigit()
                }.contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(model.map { "Respondió \($0)" } ?? "")
            .accessibilityLabel("\(title). \(hasDetail ? (expanded ? "Ocultar pasos" : "Ver pasos") : "")")
            if expanded && hasDetail {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(steps) { s in row(s) }
                    if !thinking.isEmpty {
                        Button { thoughts.toggle() } label: {
                            HStack(spacing: 5) {
                                Image(systemName: thoughts ? "chevron.down" : "chevron.right").font(.system(size: 8, weight: .semibold)).frame(width: 12)
                                Text("Razonamiento")
                            }.contentShape(Rectangle())
                        }.buttonStyle(.plain)
                        if thoughts {
                            ScrollView {
                                Text(thinking).font(.system(size: 11.5)).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .frame(maxHeight: 130).fixedSize(horizontal: false, vertical: true)
                            .padding(.leading, 17)
                        }
                    }
                }
                .padding(.leading, 4)
            }
        }
        .font(.system(size: 12))
        .foregroundColor(pal.muted)
    }

    private func row(_ s: Step) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            Group {
                switch s.status {
                case "running": Circle().fill(pal.accent).frame(width: 6, height: 6)
                case "error": Image(systemName: "xmark").font(.system(size: 8, weight: .bold)).foregroundColor(pal.bad)
                default: Image(systemName: "checkmark").font(.system(size: 8, weight: .bold)).foregroundColor(pal.good)
                }
            }.frame(width: 12)
            Text(s.label).foregroundColor(s.status == "running" ? pal.fg2 : pal.muted).fixedSize(horizontal: false, vertical: true)
        }
        .help(s.error ?? "")
        .accessibilityElement(children: .combine)
        .accessibilityValue(s.status == "error" ? "No salió: \(s.error ?? "")" : s.status == "running" ? "En curso" : "")
    }
}

/// Páginas en las que se apoya la respuesta.
struct SourcesView: View {
    let steps: [Step]
    let pal: Palette
    var body: some View {
        let list = Trace.sources(steps)
        if !list.isEmpty {
            Text(list.prefix(6).enumerated().reduce(AttributedString("Fuentes: ")) { acc, s in
                var a = AttributedString(s.element.host)
                a.link = s.element.url
                return acc + (s.offset > 0 ? AttributedString(" · ") : AttributedString()) + a
            })
            .font(.system(size: 11.5)).foregroundColor(pal.muted).tint(pal.accent)
            .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// La cara de Kio en pequeño, para la cabecera.
struct MiniFace: NSViewRepresentable {
    let spec: CharacterSpec
    let state: String
    let activity: String?
    let theme: String
    let appearance: String
    let animation: Bool
    /// Forma y color del bot de pelo y de dónde cargarlo: sin ellos, el Clásico se vería con su PNG (la esfera azul),
    /// que no encaja con el que el usuario eligió.
    var paths: KiokuPaths? = nil
    var furShape = "sphere"
    var furColor = "#1183FF"
    func makeNSView(context: Context) -> KioView {
        let v = KioView(face: Face(spec: spec, theme: theme, reducedMotion: Appearance.reduceMotion))
        v.charSize = 24
        v.watches = false
        if let paths { v.fur = FurFace(paths: paths) }
        return v
    }
    func updateNSView(_ v: KioView, context: Context) {
        v.face.theme = theme
        v.setAppearance(appearance, animation: animation, furShape: furShape, furColor: furColor)
        v.setState(state, activity: activity)
        v.wake()
    }
    static func dismantleNSView(_ v: KioView, coordinator: ()) { v.stop() }
}
