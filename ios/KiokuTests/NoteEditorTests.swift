import XCTest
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
}
