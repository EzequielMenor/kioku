import XCTest
@testable import Kioku

final class MarkdownTests: XCTestCase {
    private func blocks(_ text: String) -> [MarkdownBlock] { Markdown.parse(text) }
    private func inlines(_ text: String) -> [MarkdownInline] { InlineParser.parse(text) }
    private func url(_ text: String) -> URL { URL(string: text)! }

    /// Todos los enlaces externos de un árbol de bloques.
    private func externalLinks(in blocks: [MarkdownBlock]) -> [URL] {
        func fromInlines(_ items: [MarkdownInline]) -> [URL] {
            items.flatMap { item -> [URL] in
                switch item {
                case .link(let label, let url): return [url] + fromInlines(label)
                case .strong(let c), .emphasis(let c), .strike(let c): return fromInlines(c)
                default: return []
                }
            }
        }
        return blocks.flatMap { block -> [URL] in
            switch block {
            case .heading(_, let t), .paragraph(let t): return fromInlines(t)
            case .list(_, _, let items): return items.flatMap { fromInlines($0.content) + externalLinks(in: $0.children) }
            case .quote(let inner): return externalLinks(in: inner)
            case .callout(_, let title, let body): return fromInlines(title) + externalLinks(in: body)
            case .table(let header, let rows): return (header + rows.flatMap { $0 }).flatMap(fromInlines)
            case .code, .rule: return []
            }
        }
    }

    // MARK: bloques

    func testHeadingsParagraphsAndRule() {
        let result = blocks("# Título\n\nPrimera línea\nsegunda línea\n\n### Tercero ###\n\n---\n\nFin")
        XCTAssertEqual(result, [
            .heading(level: 1, text: [.text("Título")]),
            .paragraph([.text("Primera línea"), .lineBreak, .text("segunda línea")]),
            .heading(level: 3, text: [.text("Tercero")]),
            .rule,
            .paragraph([.text("Fin")]),
        ])
        XCTAssertEqual(blocks("#sinespacio"), [.paragraph([.text("#sinespacio")])], "una etiqueta no es un encabezado")
        XCTAssertEqual(blocks("####### siete"), [.paragraph([.text("####### siete")])])
    }

    func testListsTasksAndNesting() {
        let result = blocks("- uno\n- [ ] pendiente\n- [x] hecha\n  - hijo\n    - nieto\n- cuatro\n\n3. tres\n4. cuatro")
        guard case .list(false, _, let items) = result[0] else { return XCTFail("\(result)") }
        XCTAssertEqual(items.count, 4)
        XCTAssertNil(items[0].task)
        XCTAssertEqual(items[1].task, false)
        XCTAssertEqual(items[1].content, [.text("pendiente")])
        XCTAssertEqual(items[2].task, true)
        guard case .list(false, _, let child) = items[2].children.first else { return XCTFail("falta el hijo") }
        XCTAssertEqual(child[0].content, [.text("hijo")])
        guard case .list(false, _, let grand) = child[0].children.first else { return XCTFail("falta el nieto") }
        XCTAssertEqual(grand[0].content, [.text("nieto")])
        XCTAssertEqual(items[3].content, [.text("cuatro")])
        guard case .list(true, 3, let ordered) = result[1] else { return XCTFail("\(result)") }
        XCTAssertEqual(ordered.count, 2)
    }

    func testTabIndentedNestedList() {
        guard case .list(_, _, let items) = blocks("- a\n\t- b\n- c")[0] else { return XCTFail() }
        XCTAssertEqual(items.count, 2)
        XCTAssertEqual(items[0].children.count, 1)
    }

    func testQuoteAndCallout() {
        XCTAssertEqual(blocks("> cita\n> más"), [.quote([.paragraph([.text("cita"), .lineBreak, .text("más")])])])
        let result = blocks("> [!warning] Ojo\n> cuidado con esto")
        XCTAssertEqual(result, [.callout(kind: "warning", title: [.text("Ojo")], body: [.paragraph([.text("cuidado con esto")])])])
        guard case .callout(_, let title, _) = blocks("> [!tip]\n> x")[0] else { return XCTFail() }
        XCTAssertEqual(title, [.text("Tip")])
    }

    func testCodeBlocksKeepTheirTextVerbatim() {
        XCTAssertEqual(blocks("```swift\nlet x = **no**\n  - [[Nota]]\n```\ndespués"), [
            .code(language: "swift", text: "let x = **no**\n  - [[Nota]]"),
            .paragraph([.text("después")]),
        ])
        XCTAssertEqual(blocks("~~~\nabierto sin cerrar\nmás"), [.code(language: nil, text: "abierto sin cerrar\nmás")])
        XCTAssertEqual(inlines("usa `**código** [[x]]` aquí"), [.text("usa "), .code("**código** [[x]]"), .text(" aquí")])
    }

    func testTable() {
        let result = blocks("| A | B |\n|---|:-:|\n| 1 | **dos** |\n| solo |")
        XCTAssertEqual(result, [.table(header: [[.text("A")], [.text("B")]],
                                       rows: [[[.text("1")], [.strong([.text("dos")])]], [[.text("solo")], []]])])
        XCTAssertEqual(blocks("a | b"), [.paragraph([.text("a | b")])], "sin fila separadora no es tabla")
    }

    func testFrontmatterIsHiddenOnlyWhenWellFormed() {
        XCTAssertEqual(blocks("---\nid: 1\ntags: [a]\n---\n# Hola"), [.heading(level: 1, text: [.text("Hola")])])
        XCTAssertEqual(blocks("\u{FEFF}---\r\nid: 1\r\n---\r\nTexto"), [.paragraph([.text("Texto")])])
        // Sin cierre no se descarta nada.
        XCTAssertEqual(blocks("---\nTexto sin cerrar"), [.rule, .paragraph([.text("Texto sin cerrar")])])
        // Un `---` en mitad del documento es una regla, no un frontmatter.
        XCTAssertEqual(blocks("Hola\n\n---\n\nid: 1\n---"), [.paragraph([.text("Hola")]), .rule, .paragraph([.text("id: 1")]), .rule])
        XCTAssertEqual(Markdown.stripFrontmatter("---\na: 1\n---\nx"), "x")
    }

    // MARK: en línea

    func testEmphasis() {
        XCTAssertEqual(inlines("a **fuerte** y *suave* y ~~tachado~~ y ***ambos***"), [
            .text("a "), .strong([.text("fuerte")]), .text(" y "), .emphasis([.text("suave")]), .text(" y "),
            .strike([.text("tachado")]), .text(" y "), .strong([.emphasis([.text("ambos")])]),
        ])
        XCTAssertEqual(inlines("_uno_ y __dos__"), [.emphasis([.text("uno")]), .text(" y "), .strong([.text("dos")])])
        XCTAssertEqual(inlines("**negrita con *cursiva* dentro**"), [.strong([.text("negrita con "), .emphasis([.text("cursiva")]), .text(" dentro")])])
        // Lo que no es énfasis queda como texto.
        XCTAssertEqual(inlines("snake_case_name"), [.text("snake_case_name")])
        XCTAssertEqual(inlines("2 * 3 * 4"), [.text("2 * 3 * 4")])
        XCTAssertEqual(inlines(#"\*literal\*"#), [.text("*literal*")])
        XCTAssertEqual(inlines("**sin cerrar"), [.text("**sin cerrar")])
    }

    func testWikilinks() {
        XCTAssertEqual(inlines("ver [[Casa]]"), [.text("ver "), .wikilink(target: "Casa", label: "Casa")])
        XCTAssertEqual(inlines("[[Casa|mi casa]]"), [.wikilink(target: "Casa", label: "mi casa")])
        XCTAssertEqual(inlines("[[Casa#Pintura]]"), [.wikilink(target: "Casa", label: "Casa › Pintura")])
        XCTAssertEqual(inlines("[[Casa#^abc|ahí]]"), [.wikilink(target: "Casa", label: "ahí")])
        XCTAssertEqual(inlines("[[#Local]]"), [.text("Local")], "un enlace a la propia nota no navega")
        XCTAssertEqual(inlines("[[sin cerrar"), [.text("[[sin cerrar")])
        XCTAssertEqual(inlines("![[Otra nota]]"), [.wikilink(target: "Otra nota", label: "Otra nota")])
    }

    func testWikilinkURLRoundTripsAnyTarget() {
        for target in ["Casa", "Ñandú & café #1 [x]", "a/b c", "100% seguro", "a+b"] {
            let link = WikiLinkURL.make(target: target)
            XCTAssertNotNil(link, target)
            XCTAssertEqual(link.flatMap(WikiLinkURL.target(from:)), target)
        }
        XCTAssertNil(WikiLinkURL.target(from: url("https://ejemplo.com/?t=x")))
        XCTAssertEqual(LinkPolicy.route(for: WikiLinkURL.make(target: "Casa")!), .note("Casa"))
    }

    // MARK: enlaces seguros

    func testExternalLinksAllowOnlyHTTPAndHTTPS() {
        XCTAssertEqual(inlines("[web](https://ejemplo.com/a?b=c#d)"), [.link(label: [.text("web")], url: url("https://ejemplo.com/a?b=c#d"))])
        XCTAssertEqual(inlines("[web](HTTP://ejemplo.com)").count, 1)
        XCTAssertEqual(inlines("<https://ejemplo.com>"), [.link(label: [.text("https://ejemplo.com")], url: url("https://ejemplo.com"))])
        XCTAssertEqual(inlines("mira https://ejemplo.com/x, y"), [.text("mira "), .link(label: [.text("https://ejemplo.com/x")], url: url("https://ejemplo.com/x")), .text(", y")])
    }

    func testDangerousSchemesAreDroppedAndLeaveOnlyText() {
        let hostile = [
            "javascript:alert(1)", "JavaScript:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)", "java\nscript:alert(1)",
            "file:///etc/passwd", "data:text/html;base64,PHNjcmlwdD4=", "tel:+34600000000", "mailto:a@b.c", "sms:600000000",
            "obsidian://open?vault=x", "shortcuts://run-shortcut?name=x", "x-apple-health://", "App-Prefs:root=WIFI", "ftp://ejemplo.com",
            "//evil.example/x", "https:///sin-host", "https://usuario:clave@ejemplo.com/", "https://usuario@ejemplo.com/", "http:",
            "vbscript:msgbox(1)", "kioku-nota://nota?t=Casa", "#ancla", "/ruta/absoluta", "relativo.html",
        ]
        for destination in hostile {
            let result = blocks("antes [clic aquí](\(destination)) después")
            XCTAssertTrue(externalLinks(in: result).isEmpty, "\(destination) no debe generar enlace")
            // Con espacios o saltos dentro del destino ni siquiera es un enlace Markdown: queda como texto literal, también sin enlace.
            if !destination.contains(where: { $0 == "\t" || $0 == "\n" }) {
                XCTAssertEqual(result, [.paragraph([.text("antes "), .text("clic aquí"), .text(" después")])], destination)
            }
        }
        for destination in ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "tel:1", "obsidian://x"] {
            XCTAssertEqual(LinkPolicy.classify(destination), .rejected, destination)
            XCTAssertTrue(externalLinks(in: blocks("<\(destination)>")).isEmpty)
            XCTAssertTrue(externalLinks(in: blocks(destination)).isEmpty)
        }
    }

    func testRouteForTappedURLsNeverHandsOverOtherSchemes() {
        XCTAssertEqual(LinkPolicy.route(for: url("https://ejemplo.com")), .system)
        XCTAssertEqual(LinkPolicy.route(for: url("http://ejemplo.com")), .system)
        for text in ["javascript:alert(1)", "file:///etc/hosts", "tel:1", "mailto:a@b.c", "obsidian://x", "https://u:p@ejemplo.com", "x-callback-url://x", "kioku-nota"] {
            XCTAssertEqual(LinkPolicy.route(for: url(text)), .discard, text)
        }
    }

    func testAttributedStringCarriesOnlySafeLinks() {
        let safe = InlineText.attributed(inlines("[ok](https://ejemplo.com) y [mal](javascript:alert(1)) y [[Casa]]"))
        let links = safe.runs.compactMap(\.link)
        XCTAssertEqual(links.count, 2)
        XCTAssertEqual(links[0], url("https://ejemplo.com"))
        XCTAssertEqual(WikiLinkURL.target(from: links[1]), "Casa")
        XCTAssertTrue(String(safe.characters).contains("mal"), "el texto de un enlace peligroso se conserva sin enlace")
        // Un `MarkdownInline.link` hostil construido a mano tampoco llega a ser enlace.
        let forged = InlineText.attributed([.link(label: [.text("x")], url: url("javascript:alert(1)"))])
        XCTAssertTrue(forged.runs.allSatisfy { $0.link == nil })
    }

    func testRelativeMarkdownLinksToNotesBecomeWikilinks() {
        XCTAssertEqual(inlines("[mi casa](Proyectos/Casa%20grande.md#obra)"), [.wikilink(target: "Casa grande", label: "mi casa")])
        XCTAssertEqual(LinkPolicy.classify("Notas/Pintura.md"), .note("Pintura"))
        XCTAssertEqual(LinkPolicy.classify("../fuera.txt"), .rejected)
    }

    // MARK: imágenes y recursos remotos

    func testImagesAreNeverLoadedOnlyShownAsPlaceholders() {
        let result = blocks("![logo](https://rastreo.example/pixel.png) ![[foto.PNG]] ![[audio.m4a]] ![sin alt]() ![x](file:///etc/passwd)")
        XCTAssertEqual(result, [.paragraph([
            .image(alt: "logo"), .text(" "), .image(alt: "foto.PNG"), .text(" "), .image(alt: "audio.m4a"), .text(" "),
            .image(alt: "sin alt"), .text(" "), .image(alt: "x"),
        ])])
        XCTAssertTrue(externalLinks(in: result).isEmpty, "una imagen no puede dejar un enlace ni una URL")
        let text = String(InlineText.attributed(inlines("![logo](https://rastreo.example/pixel.png)")).characters)
        XCTAssertEqual(text, "[Imagen: logo]")
        XCTAssertFalse(text.contains("rastreo"))
        XCTAssertTrue(InlineText.attributed(inlines("![logo](https://rastreo.example/pixel.png)")).runs.allSatisfy { $0.link == nil && $0.imageURL == nil })
    }

    func testRawHTMLIsJustText() {
        let result = blocks(#"<img src="https://rastreo.example/p.png"> <script>alert(1)</script>"#)
        XCTAssertTrue(externalLinks(in: result).isEmpty)
        guard case .paragraph(let parts) = result[0] else { return XCTFail() }
        XCTAssertTrue(InlineParser.plain(parts).contains("<img src="))
    }

    // MARK: estilo en vivo (opción A) y casillas

    func testLiveLinesClassifyAndHideMarksOutsideCursorLine() {
        let text = "# Título\n**Marta** y *Ana* y `código` y [[Casa]]\n- [ ] Leche\n- Pan\n> Cita\n1. Uno"
        let lines = LiveMarkdown.parse(text)
        XCTAssertEqual(lines.count, 6)
        XCTAssertEqual(lines[0].kind, .heading(1))
        XCTAssertEqual(lines[1].kind, .paragraph)
        XCTAssertEqual(lines[2].kind, .todo(checked: false))
        XCTAssertEqual(lines[3].kind, .bullet)
        XCTAssertEqual(lines[4].kind, .quote)
        XCTAssertEqual(lines[5].kind, .ordered(1))
        let ns = text as NSString
        let hiddenFirstLine = LiveMarkdown.hiddenRanges(in: text, revealRange: NSRange(location: 2, length: 0))
        XCTAssertEqual(hiddenFirstLine.map { ns.substring(with: $0) },
                       ["**", "**", "*", "*", "`", "`", "[[", "]]", "- [ ] ", "- ", "> ", "1. "])

        let line1Start = (lines[1].range.location)
        let hiddenSecondLine = LiveMarkdown.hiddenRanges(in: text, revealRange: NSRange(location: line1Start + 2, length: 0))
        XCTAssertEqual(hiddenSecondLine.map { ns.substring(with: $0) }, ["# ", "- [ ] ", "- ", "> ", "1. "])

        // La negrita se aplica solo a su contenido, no a las marcas.
        let styled = LiveMarkdown.parse("**Marta**")
        XCTAssertEqual(styled[0].spans, [LiveMarkdown.StyleSpan(range: NSRange(location: 2, length: 5), kind: .strong)])
        XCTAssertEqual(styled[0].markers.map { ("**Marta**" as NSString).substring(with: $0) }, ["**", "**"])
    }

    func testLiveCheckboxToggleInLine() {
        let text = "- [ ] Leche\n- [x] Pan"
        let checked = LiveMarkdown.toggleCheckbox(in: text, lineIndex: 0, selection: NSRange(location: 2, length: 0))
        XCTAssertEqual(checked?.text, "- [x] Leche\n- [x] Pan")
        let unchecked = LiveMarkdown.toggleCheckbox(in: text, lineIndex: 1, selection: NSRange(location: 0, length: 0))
        XCTAssertEqual(unchecked?.text, "- [ ] Leche\n- [ ] Pan")
        XCTAssertNil(LiveMarkdown.toggleCheckbox(in: "- Pan", lineIndex: 0, selection: NSRange(location: 0, length: 0)))
    }

    func testTaskIndicesAndReadingToggleFollowSourceOrder() {
        let text = "- [ ] Leche\n- [x] Pan\n  - [ ] Sal\n1. [ ] Aceite\n> - [ ] Cita"
        let blocks = Markdown.parse(text)
        func firstList(_ blocks: [MarkdownBlock]) -> [MarkdownListItem] {
            for block in blocks {
                if case .list(_, _, let items) = block { return items }
                if case .quote(let inner) = block { return firstList(inner) }
            }
            return []
        }
        let items = firstList(blocks)
        XCTAssertEqual(items.map(\.taskIndex), [0, 1])
        guard case .list(_, _, let children) = items[1].children.first else { return XCTFail("\(items[1].children)") }
        XCTAssertEqual(children.first?.taskIndex, 2)
        guard case .list(_, _, let ordered) = blocks.first(where: { if case .list(true, _, _) = $0 { return true }; return false }),
              let orderedItem = ordered.first else { return XCTFail("falta la lista numerada: \(blocks)") }
        XCTAssertEqual(orderedItem.taskIndex, 3)
        XCTAssertEqual(firstList(Array(blocks.suffix(1))).first?.taskIndex, 4)

        XCTAssertEqual(Markdown.toggleTask(in: text, ordinal: 0)?.text,
                       "- [x] Leche\n- [x] Pan\n  - [ ] Sal\n1. [ ] Aceite\n> - [ ] Cita")
        XCTAssertEqual(Markdown.toggleTask(in: text, ordinal: 1)?.text,
                       "- [ ] Leche\n- [ ] Pan\n  - [ ] Sal\n1. [ ] Aceite\n> - [ ] Cita")
        XCTAssertEqual(Markdown.toggleTask(in: text, ordinal: 2)?.text,
                       "- [ ] Leche\n- [x] Pan\n  - [x] Sal\n1. [ ] Aceite\n> - [ ] Cita")
        XCTAssertEqual(Markdown.toggleTask(in: text, ordinal: 3)?.text,
                       "- [ ] Leche\n- [x] Pan\n  - [ ] Sal\n1. [x] Aceite\n> - [ ] Cita")
        XCTAssertEqual(Markdown.toggleTask(in: text, ordinal: 4)?.text,
                       "- [ ] Leche\n- [x] Pan\n  - [ ] Sal\n1. [ ] Aceite\n> - [x] Cita")
        XCTAssertNil(Markdown.toggleTask(in: text, ordinal: 5))

        // Respeta el frontmatter de la nota al marcar una casilla desde la lectura.
        let withFrontmatter = "---\ntype: note\n---\n- [ ] Leche"
        XCTAssertEqual(Markdown.toggleTask(in: withFrontmatter, ordinal: 0)?.text,
                       "---\ntype: note\n---\n- [x] Leche")
    }

    // MARK: robustez

    func testHostileInputsTerminate() {
        let inputs = [
            String(repeating: "*", count: 3000), String(repeating: "[", count: 1500), String(repeating: "[[", count: 800),
            String(repeating: "`", count: 3000), String(repeating: "> ", count: 200) + "x", String(repeating: "- ", count: 500) + "x",
            String(repeating: "*a ", count: 1500), String(repeating: "![](", count: 1000), String(repeating: "_a_", count: 1000),
            (0..<80).map { String(repeating: "  ", count: $0) + "- nivel" }.joined(separator: "\n"),
            String(repeating: "|a", count: 2000) + "\n" + String(repeating: "|-", count: 2000),
        ]
        for input in inputs {
            let start = Date()
            _ = blocks(input)
            XCTAssertLessThan(Date().timeIntervalSince(start), 3, "demasiado lento con \(input.prefix(12))…")
        }
    }

    func testEmptyAndWhitespaceDocuments() {
        XCTAssertEqual(blocks(""), [])
        XCTAssertEqual(blocks("\n\n   \n"), [])
    }
}
