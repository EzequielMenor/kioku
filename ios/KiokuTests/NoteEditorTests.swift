import XCTest
import SwiftUI
@testable import Kioku

final class NoteEditorTests: XCTestCase {
    func testEditorSeparatesBodyAndPreservesFrontmatterBytes() {
        let frontmatter = "---\r\ntitle: Hola\r\ntags:\r\n  - x\r\n---\r\n"
        let note = frontmatter + "Texto\n"
        XCTAssertEqual(NoteEditor.frontmatter(in: note), frontmatter)
        XCTAssertEqual(NoteEditor.body(of: note), "Texto\n")
        XCTAssertEqual(NoteEditor.completeText(original: note, body: "Cambio"), frontmatter + "Cambio")
    }

    func testTextWithoutFrontmatterRemainsEntirelyEditable() {
        XCTAssertNil(NoteEditor.frontmatter(in: "Hola\n"))
        XCTAssertEqual(NoteEditor.body(of: "Hola\n"), "Hola\n")
    }

    func testClosingFrontmatterWithoutFinalNewlineGetsSeparatorBeforeNewBody() {
        let note = "---\ntitle: Hola\n---"
        XCTAssertEqual(NoteEditor.body(of: note), "")
        XCTAssertEqual(NoteEditor.completeText(original: note, body: "Texto nuevo"),
                       "---\ntitle: Hola\n---\nTexto nuevo")
    }

    func testBOMIsPreservedWithAndWithoutFrontmatter() {
        let bom = "\u{FEFF}"
        let withFrontmatter = bom + "---\ntitle: Hola\n---\nCuerpo"
        XCTAssertEqual(NoteEditor.frontmatter(in: withFrontmatter), bom + "---\ntitle: Hola\n---\n")
        XCTAssertEqual(NoteEditor.completeText(original: withFrontmatter, body: "Nuevo"),
                       bom + "---\ntitle: Hola\n---\nNuevo")
        XCTAssertEqual(NoteEditor.completeText(original: bom + "Cuerpo", body: "Nuevo"), bom + "Nuevo")
    }

    func testEditorChangeKeepsExactBaseHashAndPersistsForReopen() async throws {
        let store = Fixture.tempStore()
        defer { try? FileManager.default.removeItem(at: store.root) }
        let queue = ChangeQueue(files: store.makeFiles(), transport: FakeChangeTransport())
        let text = "---\ntitle: Original\n---\nTexto editado\n"
        let change = try await queue.enqueueEdit(path: Fixture.path, title: "Original", text: text, baseHash: Fixture.hashA)
        XCTAssertEqual(change.text, text)
        XCTAssertEqual(change.baseHash, Fixture.hashA)
        let reopened = await ChangeQueue(files: store.makeFiles(), transport: FakeChangeTransport()).snapshot()
        XCTAssertEqual(reopened.changes.first?.text, text)
    }

    func testEditCannotChainFromDifferentPendingBase() async throws {
        let store = Fixture.tempStore()
        defer { try? FileManager.default.removeItem(at: store.root) }
        let queue = ChangeQueue(files: store.makeFiles(), transport: FakeChangeTransport())
        let first = try await queue.enqueueEdit(path: Fixture.path, title: "Nota", text: "primera", baseHash: Fixture.hashA)
        do {
            _ = try await queue.enqueueEdit(path: Fixture.path, title: "Nota", text: "basada en copia vieja",
                                            baseHash: Fixture.hashB, expectedPendingID: first.opId)
            XCTFail("No debe encadenarse sobre una base diferente")
        } catch {
            XCTAssertEqual(error as? ChangeQueue.QueueError, .refused("La nota cambió desde que abriste el editor. Recárgala antes de guardar."))
        }
    }

    func testReconnectionWhileEditingUsesReceiptOfTheSameDraft() async throws {
        let store = Fixture.tempStore()
        defer { try? FileManager.default.removeItem(at: store.root) }
        let transport = FakeChangeTransport()
        transport.sendHandler = { body in
            .applied(ChangeReceipt(path: body.path, hash: Fixture.hashB, text: body.text))
        }
        let queue = ChangeQueue(files: store.makeFiles(), transport: transport)
        let first = try await queue.enqueueEdit(path: Fixture.path, title: "Nota", text: "uno", baseHash: Fixture.hashA)
        _ = await queue.flush()
        let second = try await queue.enqueueEdit(path: Fixture.path, title: "Nota", text: "dos",
                                                 baseHash: Fixture.hashA, expectedPendingID: first.opId)
        XCTAssertEqual(second.baseHash, Fixture.hashB)
        XCTAssertNil(second.predecessor)
        _ = await queue.flush()
        XCTAssertEqual(transport.operations.map(\.text), ["uno", "dos"])
        XCTAssertEqual(transport.operations.map(\.baseHash), [Fixture.hashA, Fixture.hashB])
    }

    func testSnapshotAwareEnqueueRejectsChangesQueuedAfterEditorOpened() async throws {
        let store = Fixture.tempStore()
        defer { try? FileManager.default.removeItem(at: store.root) }
        let queue = ChangeQueue(files: store.makeFiles(), transport: FakeChangeTransport())
        let queued = try await queue.enqueueEdit(path: Fixture.path, title: "Nota", text: "otro texto", baseHash: Fixture.hashA)
        do {
            _ = try await queue.enqueueEdit(path: Fixture.path, title: "Nota", text: "mi texto", baseHash: Fixture.hashA,
                                            expectedPendingID: nil)
            XCTFail("La edición abierta sin cambios pendientes no debe pisar otra edición")
        } catch {
            XCTAssertEqual(error as? ChangeQueue.QueueError,
                           .refused("La nota tiene cambios pendientes distintos de los que abriste. Vuelve a abrirla antes de guardar."))
        }
        let chained = try await queue.enqueueEdit(path: Fixture.path, title: "Nota", text: "edición más reciente",
                                                  baseHash: Fixture.hashA, expectedPendingID: queued.opId)
        XCTAssertEqual(chained.predecessor, queued.opId)
    }

    func testSnapshotAwareEnqueueRefusesPendingTask() async throws {
        let store = Fixture.tempStore()
        defer { try? FileManager.default.removeItem(at: store.root) }
        let queue = ChangeQueue(files: store.makeFiles(), transport: FakeChangeTransport())
        let task = try await queue.enqueueTask(path: Fixture.path, title: "Pagar", status: .done, base: Fixture.baseA)
        do {
            _ = try await queue.enqueueEdit(path: Fixture.path, title: "Pagar", text: "texto", baseHash: Fixture.hashA,
                                            expectedPendingID: task.opId)
            XCTFail("Una edición no debe pisar el cambio de estado pendiente")
        } catch {
            XCTAssertEqual(error as? ChangeQueue.QueueError,
                           .refused("Esta nota tiene un cambio pendiente en una tarea. Espera a que se envíe antes de editarla."))
        }
    }

    // MARK: atajos de formato

    func testBoldWrapsSelectionAndUnwrapsItAgain() {
        let wrapped = MarkdownFormatter.apply(.bold, to: "hola mundo", selection: NSRange(location: 0, length: 4))
        XCTAssertEqual(wrapped.text, "**hola** mundo")
        XCTAssertEqual(wrapped.selection, NSRange(location: 2, length: 4))
        let unwrapped = MarkdownFormatter.apply(.bold, to: wrapped.text, selection: wrapped.selection)
        XCTAssertEqual(unwrapped.text, "hola mundo")
        XCTAssertEqual(unwrapped.selection, NSRange(location: 0, length: 4))
    }

    func testFormatWithoutSelectionLeavesCaretBetweenMarkers() {
        let bold = MarkdownFormatter.apply(.bold, to: "hola", selection: NSRange(location: 4, length: 0))
        XCTAssertEqual(bold.text, "hola****")
        XCTAssertEqual(bold.selection, NSRange(location: 6, length: 0))
        let link = MarkdownFormatter.apply(.link, to: "hola", selection: NSRange(location: 4, length: 0))
        XCTAssertEqual(link.text, "hola[[]]")
        XCTAssertEqual(link.selection, NSRange(location: 6, length: 0))
    }

    func testItalicAddsEmphasisInsideBoldInsteadOfBreakingIt() {
        let edit = MarkdownFormatter.apply(.italic, to: "**hola**", selection: NSRange(location: 2, length: 4))
        XCTAssertEqual(edit.text, "***hola***")
    }

    func testItalicRemovesItsOwnMarker() {
        let edit = MarkdownFormatter.apply(.italic, to: "*hola*", selection: NSRange(location: 1, length: 4))
        XCTAssertEqual(edit.text, "hola")
        XCTAssertEqual(edit.selection, NSRange(location: 0, length: 4))
    }

    func testBoldRemovesMarkersWhenSelectionIncludesThem() {
        let edit = MarkdownFormatter.apply(.bold, to: "**hola**", selection: NSRange(location: 0, length: 8))
        XCTAssertEqual(edit.text, "hola")
        XCTAssertEqual(edit.selection, NSRange(location: 0, length: 4))
    }

    func testCodeAndWikilinkWrapSelection() {
        XCTAssertEqual(MarkdownFormatter.apply(.code, to: "npm test", selection: NSRange(location: 0, length: 8)).text,
                       "`npm test`")
        let link = MarkdownFormatter.apply(.link, to: "ver nota", selection: NSRange(location: 4, length: 4))
        XCTAssertEqual(link.text, "ver [[nota]]")
        XCTAssertEqual(link.selection, NSRange(location: 6, length: 4))
    }

    func testHeadingCyclesThreeLevelsAndBack() {
        var edit = MarkdownFormatter.apply(.heading, to: "Título", selection: NSRange(location: 0, length: 0))
        XCTAssertEqual(edit.text, "# Título")
        edit = MarkdownFormatter.apply(.heading, to: edit.text, selection: edit.selection)
        XCTAssertEqual(edit.text, "## Título")
        edit = MarkdownFormatter.apply(.heading, to: edit.text, selection: edit.selection)
        XCTAssertEqual(edit.text, "### Título")
        edit = MarkdownFormatter.apply(.heading, to: edit.text, selection: edit.selection)
        XCTAssertEqual(edit.text, "Título")
    }

    func testBulletTogglesEveryLineOfTheSelection() {
        let added = MarkdownFormatter.apply(.bullet, to: "uno\ndos", selection: NSRange(location: 0, length: 7))
        XCTAssertEqual(added.text, "- uno\n- dos")
        XCTAssertEqual(added.selection, NSRange(location: 0, length: 11))
        XCTAssertEqual(MarkdownFormatter.apply(.bullet, to: added.text, selection: added.selection).text, "uno\ndos")
    }

    func testSelectionEndingAtLineStartDoesNotTouchNextLine() {
        let edit = MarkdownFormatter.apply(.bullet, to: "uno\ndos", selection: NSRange(location: 0, length: 4))
        XCTAssertEqual(edit.text, "- uno\ndos")
    }

    func testTodoTurnsBulletIntoCheckboxAndBack() {
        let todo = MarkdownFormatter.apply(.todo, to: "- uno", selection: NSRange(location: 2, length: 3))
        XCTAssertEqual(todo.text, "- [ ] uno")
        XCTAssertEqual(MarkdownFormatter.apply(.todo, to: todo.text, selection: todo.selection).text, "uno")
    }

    func testQuoteTogglesPrefix() {
        let quoted = MarkdownFormatter.apply(.quote, to: "uno", selection: NSRange(location: 1, length: 0))
        XCTAssertEqual(quoted.text, "> uno")
        XCTAssertEqual(quoted.selection, NSRange(location: 3, length: 0))
        XCTAssertEqual(MarkdownFormatter.apply(.quote, to: quoted.text, selection: quoted.selection).text, "uno")
    }

    func testSelectionOutsideTextIsClamped() {
        let edit = MarkdownFormatter.apply(.bold, to: "hola", selection: NSRange(location: 99, length: 10))
        XCTAssertEqual(edit.text, "hola****")
        XCTAssertEqual(edit.selection, NSRange(location: 6, length: 0))
    }

    @MainActor
    func testLiveLayoutManagerMarksHiddenGlyphsAsNull() {
        let storage = NSTextStorage(string: "**hola**")
        storage.addAttributes([.font: UIFont.preferredFont(forTextStyle: .body)], range: NSRange(location: 0, length: storage.length))
        let layout = LiveLayoutManager()
        layout.store.hidden = [NSRange(location: 0, length: 2), NSRange(location: 6, length: 2)]
        storage.addLayoutManager(layout)
        let container = NSTextContainer(size: CGSize(width: 300, height: 100))
        layout.addTextContainer(container)
        layout.ensureLayout(for: container)
        let hidden = layout.glyphIndexForCharacter(at: 0)
        XCTAssertTrue(layout.propertyForGlyph(at: hidden).contains(.null))
        let visible = layout.glyphIndexForCharacter(at: 2)
        XCTAssertFalse(layout.propertyForGlyph(at: visible).contains(.null))

        // Sin marcas ocultas, los glifos se generan igual (el delegado deja los de siempre).
        let plainStorage = NSTextStorage(string: "hola")
        plainStorage.addAttributes([.font: UIFont.preferredFont(forTextStyle: .body)], range: NSRange(location: 0, length: 4))
        let plainLayout = LiveLayoutManager()
        plainStorage.addLayoutManager(plainLayout)
        let plainContainer = NSTextContainer(size: CGSize(width: 300, height: 100))
        plainLayout.addTextContainer(plainContainer)
        plainLayout.ensureLayout(for: plainContainer)
        let plainGlyph = plainLayout.glyphIndexForCharacter(at: 0)
        XCTAssertFalse(plainLayout.propertyForGlyph(at: plainGlyph).contains(.null))
        XCTAssertGreaterThan(plainLayout.boundingRect(forGlyphRange: NSRange(location: 0, length: 4), in: plainContainer).width, 0)
    }

    @MainActor
    func testUndoRedoControllerDrivesTextViewUndoManager() {
        var text = "hola mundo"
        var selection = NSRange(location: 0, length: 4)
        let bindText = Binding(get: { text }, set: { text = $0 })
        let bindSelection = Binding(get: { selection }, set: { selection = $0 })
        let controller = MarkdownEditorController()
        let model = MarkdownTextView(text: bindText, selection: bindSelection, isEditable: true, controller: controller)
        let coordinator = model.makeCoordinator()
        let view = UITextView(frame: CGRect(x: 0, y: 0, width: 300, height: 200))
        let window = UIWindow(frame: view.frame)
        window.addSubview(view)
        view.delegate = coordinator
        coordinator.assign(text, selection, true, to: view)
        controller.attach(view)
        let edit = MarkdownFormatter.apply(.bold, to: text, selection: selection)
        text = edit.text
        selection = edit.selection
        coordinator.assign(edit.text, edit.selection, true, to: view)
        XCTAssertEqual(text, "**hola** mundo")
        // El botón se actualiza en la siguiente vuelta del bucle principal, fuera del dibujado de SwiftUI.
        let refreshed = expectation(description: "botones actualizados")
        DispatchQueue.main.async { refreshed.fulfill() }
        wait(for: [refreshed], timeout: 2)
        XCTAssertTrue(controller.canUndo)
        controller.undo()
        XCTAssertEqual(text, "hola mundo")
        controller.redo()
        XCTAssertEqual(text, "**hola** mundo")
    }

    @MainActor
    func testLiveStylesApplyHeadingBoldItalicAndStrikethrough() {
        let text = "# Título\n**hola** y *cursiva*\n- [x] Hecha"
        let view = UITextView(frame: CGRect(x: 0, y: 0, width: 320, height: 300))
        let coordinator = MarkdownTextView(text: .constant(text), selection: .constant(NSRange(location: 2, length: 0)), isEditable: true).makeCoordinator()
        coordinator.assign(text, NSRange(location: 2, length: 0), true, to: view)
        let ns = text as NSString
        let headingFont = view.textStorage.attribute(.font, at: 0, effectiveRange: nil) as? UIFont
        XCTAssertEqual(headingFont?.fontDescriptor.symbolicTraits.contains(.traitBold), true)
        XCTAssertGreaterThan(headingFont?.pointSize ?? 0, UIFont.preferredFont(forTextStyle: .body).pointSize)
        let boldRange = ns.range(of: "hola")
        let boldFont = view.textStorage.attribute(.font, at: boldRange.location, effectiveRange: nil) as? UIFont
        XCTAssertEqual(boldFont?.fontDescriptor.symbolicTraits.contains(.traitBold), true)
        let italicRange = ns.range(of: "cursiva")
        let italicFont = view.textStorage.attribute(.font, at: italicRange.location, effectiveRange: nil) as? UIFont
        XCTAssertEqual(italicFont?.fontDescriptor.symbolicTraits.contains(.traitItalic), true)
        let doneRange = ns.range(of: "Hecha")
        XCTAssertEqual(view.textStorage.attribute(.strikethroughStyle, at: doneRange.location, effectiveRange: nil) as? Int,
                       NSUnderlineStyle.single.rawValue)
        // El texto guardado sigue siendo Markdown literal.
        XCTAssertEqual(view.text, text)
    }

    @MainActor
    func testEditorAppliesLiveStylesAndCheckboxHitFindsItsLine() {
        let text = "- [ ] Leche\nHola"
        let coordinator = MarkdownTextView(text: .constant(text), selection: .constant(NSRange(location: 0, length: 0)), isEditable: true).makeCoordinator()
        let storage = NSTextStorage()
        let layout = LiveLayoutManager()
        layout.store = coordinator.styleStore
        storage.addLayoutManager(layout)
        let container = NSTextContainer(size: CGSize(width: 320, height: 400))
        container.widthTracksTextView = true
        layout.addTextContainer(container)
        let view = UITextView(frame: CGRect(x: 0, y: 0, width: 320, height: 400), textContainer: container)
        let window = UIWindow(frame: view.frame)
        window.addSubview(view)
        view.delegate = coordinator
        coordinator.attach(view: view, layout: layout)
        coordinator.assign(text, NSRange(location: 13, length: 0), true, to: view)
        view.layoutIfNeeded()
        layout.ensureLayout(for: container)

        // El cursor está en la segunda línea: la casilla de la primera se dibuja y la marca queda oculta.
        XCTAssertFalse(coordinator.styleStore.hidden.isEmpty)
        let glyph = layout.glyphIndexForCharacter(at: 0)
        let fragment = layout.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
        let padding = container.lineFragmentPadding
        let point = CGPoint(x: fragment.minX + padding + 6 + view.textContainerInset.left,
                            y: fragment.midY + view.textContainerInset.top)
        XCTAssertEqual(coordinator.checkboxLineIndex(at: point, in: view), 0)
        let farRight = CGPoint(x: view.bounds.width, y: point.y)
        XCTAssertNil(coordinator.checkboxLineIndex(at: farRight, in: view))

        // Con el cursor en la casilla, sus marcas se ven (no se ocultan).
        coordinator.assign(text, NSRange(location: 3, length: 0), true, to: view)
        XCTAssertTrue(coordinator.styleStore.revealed.contains(0))
        XCTAssertTrue(coordinator.styleStore.hidden.allSatisfy { $0.location >= 12 })
    }

    // MARK: - aplicar un atajo sin perder el sitio

    @MainActor
    func testFormattingKeepsScrollCursorAndUndo() {
        let original = (1...400).map { "Línea \($0) con café ☕️ y texto" }.joined(separator: "\n")
        let view = UITextView(frame: CGRect(x: 0, y: 0, width: 350, height: 400))
        let window = UIWindow(frame: view.frame)
        window.addSubview(view)
        let coordinator = MarkdownTextView(text: .constant(original), selection: .constant(NSRange()), isEditable: true).makeCoordinator()
        coordinator.assign(original, NSRange(location: 0, length: 0), true, to: view)
        view.layoutIfNeeded()

        let word = (original as NSString).range(of: "Línea 30 ")
        coordinator.assign(original, word, true, to: view)
        view.setContentOffset(CGPoint(x: 0, y: 300), animated: false)
        for format in MarkdownFormat.allCases {
            let edit = MarkdownFormatter.apply(format, to: view.text, selection: view.selectedRange)
            coordinator.assign(edit.text, edit.selection, true, to: view)
            XCTAssertEqual(view.text, edit.text, format.label)
            XCTAssertEqual(view.selectedRange, edit.selection, format.label)
            XCTAssertEqual(view.contentOffset.y, 300, accuracy: 60, format.label)
        }
        XCTAssertEqual(view.undoManager?.canUndo, true)
    }

    func testLineFormatKeepsTheCursorNextToTheSameLetter() {
        let edit = MarkdownFormatter.apply(.heading, to: "uno\ndos tres\ncuatro", selection: NSRange(location: 8, length: 0))
        XCTAssertEqual(edit, MarkdownEdit(text: "uno\n# dos tres\ncuatro", selection: NSRange(location: 10, length: 0)))
        let off = MarkdownFormatter.apply(.quote, to: "> uno", selection: NSRange(location: 1, length: 0))
        XCTAssertEqual(off, MarkdownEdit(text: "uno", selection: NSRange(location: 0, length: 0)))
    }

    // MARK: - pulsar dos veces, formatos anidados y menú de título

    func testPressingAnInlineFormatTwiceWithoutSelectionLeavesTextAsItWas() {
        let original = "hola mundo"
        for caretPosition in [0, 4, (original as NSString).length] {
            let caret = NSRange(location: caretPosition, length: 0)
            for format in [MarkdownFormat.bold, .italic, .code, .link] {
                let once = MarkdownFormatter.apply(format, to: original, selection: caret)
                let twice = MarkdownFormatter.apply(format, to: once.text, selection: once.selection)
                XCTAssertEqual(twice.text, original, "\(format.label) en \(caretPosition)")
                XCTAssertEqual(twice.selection, caret, "\(format.label) en \(caretPosition)")
            }
        }
        for format in [MarkdownFormat.bold, .italic, .code, .link] {
            let once = MarkdownFormatter.apply(format, to: "", selection: NSRange(location: 0, length: 0))
            let twice = MarkdownFormatter.apply(format, to: once.text, selection: once.selection)
            XCTAssertEqual(twice.text, "", format.label)
            XCTAssertEqual(twice.selection, NSRange(location: 0, length: 0), format.label)
        }
        // Cursiva y negrita vacías se pueden encender y apagar sin acumular estrellas.
        var mixed = MarkdownFormatter.apply(.italic, to: "hola", selection: NSRange(location: 4, length: 0))
        mixed = MarkdownFormatter.apply(.bold, to: mixed.text, selection: mixed.selection)
        mixed = MarkdownFormatter.apply(.bold, to: mixed.text, selection: mixed.selection)
        XCTAssertEqual(mixed.text, "hola**")
        XCTAssertEqual(mixed.selection, NSRange(location: 5, length: 0))
        mixed = MarkdownFormatter.apply(.italic, to: mixed.text, selection: mixed.selection)
        XCTAssertEqual(mixed.text, "hola")
        XCTAssertEqual(mixed.selection, NSRange(location: 4, length: 0))
    }

    func testNestedInlineFormatsRemoveTheirOwnMarksInEitherOrder() {
        // Negrita por fuera y código por dentro.
        var edit = MarkdownFormatter.apply(.bold, to: "Hola Marta!", selection: NSRange(location: 5, length: 5))
        XCTAssertEqual(edit.text, "Hola **Marta**!")
        edit = MarkdownFormatter.apply(.code, to: edit.text, selection: edit.selection)
        XCTAssertEqual(edit.text, "Hola **`Marta`**!")
        edit = MarkdownFormatter.apply(.bold, to: edit.text, selection: edit.selection)
        XCTAssertEqual(edit.text, "Hola `Marta`!")
        edit = MarkdownFormatter.apply(.code, to: edit.text, selection: edit.selection)
        XCTAssertEqual(edit.text, "Hola Marta!")

        // Código por fuera y negrita por dentro.
        var other = MarkdownFormatter.apply(.code, to: "Marta", selection: NSRange(location: 0, length: 5))
        other = MarkdownFormatter.apply(.bold, to: other.text, selection: other.selection)
        XCTAssertEqual(other.text, "`**Marta**`")
        other = MarkdownFormatter.apply(.bold, to: other.text, selection: other.selection)
        XCTAssertEqual(other.text, "`Marta`")
        other = MarkdownFormatter.apply(.code, to: other.text, selection: other.selection)
        XCTAssertEqual(other.text, "Marta")
    }

    func testBoldInsideWikilinkRemovesCleanlyInBothOrders() {
        var inner = MarkdownFormatter.apply(.link, to: "Marta", selection: NSRange(location: 0, length: 5))
        XCTAssertEqual(inner.text, "[[Marta]]")
        inner = MarkdownFormatter.apply(.bold, to: inner.text, selection: inner.selection)
        XCTAssertEqual(inner.text, "[[**Marta**]]")
        inner = MarkdownFormatter.apply(.bold, to: inner.text, selection: inner.selection)
        XCTAssertEqual(inner.text, "[[Marta]]")
        inner = MarkdownFormatter.apply(.link, to: inner.text, selection: inner.selection)
        XCTAssertEqual(inner.text, "Marta")

        var outer = MarkdownFormatter.apply(.bold, to: "Marta", selection: NSRange(location: 0, length: 5))
        outer = MarkdownFormatter.apply(.link, to: outer.text, selection: outer.selection)
        XCTAssertEqual(outer.text, "**[[Marta]]**")
        outer = MarkdownFormatter.apply(.bold, to: outer.text, selection: outer.selection)
        XCTAssertEqual(outer.text, "[[Marta]]")
        outer = MarkdownFormatter.apply(.link, to: outer.text, selection: outer.selection)
        XCTAssertEqual(outer.text, "Marta")
    }

    func testBoldAndItalicInsideTripleStarsRemoveOnlyTheirOwnFormat() {
        let triple = MarkdownFormatter.apply(.italic, to: "**Marta**", selection: NSRange(location: 2, length: 5))
        XCTAssertEqual(triple.text, "***Marta***")
        let noBold = MarkdownFormatter.apply(.bold, to: triple.text, selection: triple.selection)
        XCTAssertEqual(noBold.text, "*Marta*")
        let noItalic = MarkdownFormatter.apply(.italic, to: triple.text, selection: triple.selection)
        XCTAssertEqual(noItalic.text, "**Marta**")
    }

    func testBulletOverCheckboxGivesACleanBullet() {
        let edit = MarkdownFormatter.apply(.bullet, to: "- [ ] Leche", selection: NSRange(location: 6, length: 5))
        XCTAssertEqual(edit.text, "- Leche")
        let back = MarkdownFormatter.apply(.bullet, to: edit.text, selection: edit.selection)
        XCTAssertEqual(back.text, "Leche")
        let checked = MarkdownFormatter.apply(.bullet, to: "- [x] Pan\n- Agua", selection: NSRange(location: 0, length: 16))
        XCTAssertEqual(checked.text, "- Pan\n- Agua")
    }

    func testTodoOverMixedLinesDoesNotDuplicateCheckboxes() {
        let edit = MarkdownFormatter.apply(.todo, to: "- Pan\nLeche\n- [ ] Sal", selection: NSRange(location: 0, length: 18))
        XCTAssertEqual(edit.text, "- [ ] Pan\n- [ ] Leche\n- [ ] Sal")
    }

    func testHeadingMenuSetsAnExplicitLevelAndNormalTextRemovesIt() {
        let caret = NSRange(location: 2, length: 0)
        let title = MarkdownFormatter.applyHeading(level: 1, to: "Hola", selection: caret)
        XCTAssertEqual(title.text, "# Hola")
        XCTAssertEqual(title.selection, NSRange(location: 4, length: 0))
        let subtitle = MarkdownFormatter.applyHeading(level: 2, to: title.text, selection: title.selection)
        XCTAssertEqual(subtitle.text, "## Hola")
        let section = MarkdownFormatter.applyHeading(level: 3, to: subtitle.text, selection: subtitle.selection)
        XCTAssertEqual(section.text, "### Hola")
        let normal = MarkdownFormatter.applyHeading(level: 0, to: section.text, selection: section.selection)
        XCTAssertEqual(normal.text, "Hola")
        XCTAssertEqual(normal.selection, NSRange(location: 2, length: 0))
        // El mismo nivel no cicla a otro: se queda como está.
        XCTAssertEqual(MarkdownFormatter.applyHeading(level: 1, to: "# Hola", selection: NSRange(location: 2, length: 0)).text, "# Hola")
    }

    // MARK: - Intro sigue la lista, casilla o cita

    func testReturnContinuesCheckboxAndExitsWhenEmpty() {
        let todo = MarkdownEnter.apply(to: "- [ ] Leche", selection: NSRange(location: 11, length: 0))
        XCTAssertEqual(todo.text, "- [ ] Leche\n- [ ] ")
        XCTAssertEqual(todo.selection, NSRange(location: 18, length: 0))
        let empty = MarkdownEnter.apply(to: todo.text, selection: todo.selection)
        XCTAssertEqual(empty.text, "- [ ] Leche\n")
        XCTAssertEqual(empty.selection, NSRange(location: 12, length: 0))
    }

    func testReturnContinuesBulletOrderedAndQuote() {
        let bullet = MarkdownEnter.apply(to: "- Pan", selection: NSRange(location: 5, length: 0))
        XCTAssertEqual(bullet.text, "- Pan\n- ")
        XCTAssertEqual(bullet.selection, NSRange(location: 8, length: 0))
        XCTAssertEqual(MarkdownEnter.apply(to: bullet.text, selection: bullet.selection).text, "- Pan\n")

        let ordered = MarkdownEnter.apply(to: "1. Pan", selection: NSRange(location: 6, length: 0))
        XCTAssertEqual(ordered.text, "1. Pan\n2. ")
        XCTAssertEqual(ordered.selection, NSRange(location: 10, length: 0))
        let typed = ordered.text + "Agua"
        let third = MarkdownEnter.apply(to: typed, selection: NSRange(location: 14, length: 0))
        XCTAssertEqual(third.text, "1. Pan\n2. Agua\n3. ")
        let emptyOrdered = MarkdownEnter.apply(to: "1. Pan\n2. ", selection: NSRange(location: 10, length: 0))
        XCTAssertEqual(emptyOrdered.text, "1. Pan\n")

        let quote = MarkdownEnter.apply(to: "> Hola", selection: NSRange(location: 6, length: 0))
        XCTAssertEqual(quote.text, "> Hola\n> ")
        XCTAssertEqual(MarkdownEnter.apply(to: quote.text, selection: quote.selection).text, "> Hola\n")
    }

    func testReturnInTheMiddleSplitsTheItemWithItsMarker() {
        let edit = MarkdownEnter.apply(to: "- Leche", selection: NSRange(location: 5, length: 0))
        XCTAssertEqual(edit.text, "- Lec\n- he")
        XCTAssertEqual(edit.selection, NSRange(location: 8, length: 0))
    }

    func testReturnOnPlainTextIsJustANewLine() {
        let edit = MarkdownEnter.apply(to: "Hola", selection: NSRange(location: 4, length: 0))
        XCTAssertEqual(edit.text, "Hola\n")
        XCTAssertEqual(edit.selection, NSRange(location: 5, length: 0))
    }

    // MARK: - borradores

    @MainActor
    func testAutosaveHandoffDoesNotClearTextWrittenSinceThePreviousRevision() throws {
        let store = Fixture.tempStore()
        defer { try? FileManager.default.removeItem(at: store.root) }
        let files = store.makeFiles()
        let id = UUID().uuidString.lowercased()
        let first = NoteWrite(id: id, path: nil, title: "Cruce", text: "Primero", baseHash: nil,
                              pendingID: nil, revision: UUID().uuidString.lowercased())
        let last = NoteWrite(id: id, path: nil, title: "Cruce", text: "Hasta la última frase", baseHash: nil,
                             pendingID: nil, revision: UUID().uuidString.lowercased())
        let drafts = DraftStore(files: files)
        try drafts.saveNote(first, replacing: nil)
        try drafts.saveNote(last, replacing: nil)
        try drafts.finishNote(first)
        let reopened = DraftStore(files: files)
        XCTAssertEqual(reopened.noteWrites, [last])
    }

    @MainActor
    func testEditorAndNewNoteDraftsSurviveRestartAndClearOnSaveOrDiscard() throws {
        let store = Fixture.tempStore()
        defer { try? FileManager.default.removeItem(at: store.root) }
        let key = DraftStore.Key.edit(Fixture.path)
        let first = DraftStore(files: store.makeFiles())
        first.save("texto a medias", for: key, context: ["hash": Fixture.hashA])
        first.save("cuerpo nuevo", for: DraftStore.Key.newNote, context: ["title": "Lista de la compra"])

        // Simula que iOS cerró la app y se vuelve a abrir con el mismo almacén.
        let reopened = DraftStore(files: store.makeFiles())
        XCTAssertEqual(reopened.draft(key)?.text, "texto a medias")
        XCTAssertEqual(reopened.draft(key)?.context["hash"], Fixture.hashA)
        XCTAssertEqual(reopened.draft(DraftStore.Key.newNote)?.text, "cuerpo nuevo")
        XCTAssertEqual(reopened.draft(DraftStore.Key.newNote)?.context["title"], "Lista de la compra")

        reopened.clear(key)
        reopened.clear(DraftStore.Key.newNote)
        let afterSave = DraftStore(files: store.makeFiles())
        XCTAssertNil(afterSave.draft(key))
        XCTAssertNil(afterSave.draft(DraftStore.Key.newNote))
    }

    @MainActor
    func testDraftSaveHelpersKeepEmptyTitledNoteAndRemoveEmptyUntitledNote() throws {
        let store = Fixture.tempStore()
        defer { try? FileManager.default.removeItem(at: store.root) }
        let files = store.makeFiles()
        let drafts = DraftStore(files: files)
        drafts.save("", for: DraftStore.Key.newNote, context: ["title": "Solo título"])
        XCTAssertEqual(drafts.text(DraftStore.Key.newNote), "")
        XCTAssertEqual(drafts.draft(DraftStore.Key.newNote)?.context["title"], "Solo título")
        drafts.save("", for: DraftStore.Key.newNote, context: [:])
        XCTAssertNil(drafts.draft(DraftStore.Key.newNote))
    }
}
