import XCTest
@testable import Kioku

final class TaskMaterializerTests: XCTestCase {
    private func make(_ text: String, _ status: TaskState) throws -> String { try TaskMaterializer.materialize(text, status: status) }

    func testReplacesStatusAndKeepsEverythingElseByteForByte() throws {
        let note = "---\ntype: task\ntitle: Pagar\nstatus: todo\npriority: 1\nextra: [a, b]\n---\n# Pagar\n\nTexto\n"
        XCTAssertEqual(try make(note, .done), "---\ntype: task\ntitle: Pagar\nstatus: done\npriority: 1\nextra: [a, b]\n---\n# Pagar\n\nTexto\n")
    }

    func testKeepsQuoteStyleAndTrailingComment() throws {
        XCTAssertEqual(try make("---\ntype: \"task\"\nstatus: \"todo\"   # pendiente\n---\nx", .doing),
                       "---\ntype: \"task\"\nstatus: \"doing\"   # pendiente\n---\nx")
        XCTAssertEqual(try make("---\ntype: task\nstatus: 'todo'\n---\nx", .done), "---\ntype: task\nstatus: 'done'\n---\nx")
        XCTAssertEqual(try make("---\ntype: task\nstatus: todo # nota\n---\n", .dropped), "---\ntype: task\nstatus: dropped # nota\n---\n")
    }

    func testAddsStatusWhenMissing() throws {
        XCTAssertEqual(try make("---\ntype: task\ntitle: A\n---\nCuerpo", .done), "---\ntype: task\ntitle: A\nstatus: done\n---\nCuerpo")
    }

    func testStatusWithoutValueIsReplaced() throws {
        XCTAssertEqual(try make("---\ntype: task\nstatus:\ntitle: A\n---\n", .done), "---\ntype: task\nstatus: done\ntitle: A\n---\n")
    }

    func testDoneAtIsRemovedWhenReopenedAndKeptWhenDone() throws {
        let done = "---\ntype: task\nstatus: done\ndone_at: 2026-11-20T10:00:00.000Z\n---\nx"
        XCTAssertEqual(try make(done, .todo), "---\ntype: task\nstatus: todo\n---\nx")
        XCTAssertEqual(try make(done, .done), done)
        XCTAssertEqual(try make(done, .doing), "---\ntype: task\nstatus: doing\n---\nx")
        let quoted = "---\ntype: task\nstatus: done\n\"done_at\": \"2026-11-20\"\n---\nx"
        XCTAssertEqual(try make(quoted, .dropped), "---\ntype: task\nstatus: dropped\n---\nx")
    }

    func testPreservesCRLF() throws {
        XCTAssertEqual(try make("---\r\ntype: task\r\nstatus: todo\r\n---\r\nTexto\r\n", .done), "---\r\ntype: task\r\nstatus: done\r\n---\r\nTexto\r\n")
        XCTAssertEqual(try make("---\r\ntype: task\r\ntitle: A\r\n---\r\nT", .done), "---\r\ntype: task\r\ntitle: A\r\nstatus: done\r\n---\r\nT")
        XCTAssertEqual(try make("---\r\ntype: task\r\nstatus: done\r\ndone_at: x\r\n---\r\nT", .todo), "---\r\ntype: task\r\nstatus: todo\r\n---\r\nT")
    }

    func testPreservesByteOrderMark() throws {
        XCTAssertEqual(try make("\u{FEFF}---\ntype: task\nstatus: todo\n---\nx", .done), "\u{FEFF}---\ntype: task\nstatus: done\n---\nx")
    }

    func testKeepsCommentsAndUnknownPropertiesAndOtherStatusLikeKeys() throws {
        let note = "---\n# cabecera\ntype: task\nproject_status: bloqueado\nstatus: todo\nnested:\n  status: nope\n---\nstatus: en el cuerpo\n"
        XCTAssertEqual(try make(note, .done), "---\n# cabecera\ntype: task\nproject_status: bloqueado\nstatus: done\nnested:\n  status: nope\n---\nstatus: en el cuerpo\n")
    }

    func testRejectsNotesThatAreNotTasks() {
        XCTAssertThrowsError(try make("Sin frontmatter", .done)) { XCTAssertEqual($0 as? TaskMaterializer.Failure, .notATask) }
        XCTAssertThrowsError(try make("---\ntype: note\nstatus: todo\n---\nx", .done)) { XCTAssertEqual($0 as? TaskMaterializer.Failure, .notATask) }
        XCTAssertThrowsError(try make("---\ntitle: A\n---\nx", .done)) { XCTAssertEqual($0 as? TaskMaterializer.Failure, .notATask) }
    }

    func testRefusesFrontmatterItCannotEditSafely() {
        XCTAssertThrowsError(try make("---\ntype: task\nstatus: |\n  todo\n---\nx", .done)) { XCTAssertEqual($0 as? TaskMaterializer.Failure, .unsupportedFrontmatter) }
        XCTAssertThrowsError(try make("---\ntype: task\nstatus: todo\nstatus: done\n---\nx", .done)) { XCTAssertEqual($0 as? TaskMaterializer.Failure, .unsupportedFrontmatter) }
        XCTAssertThrowsError(try make("---\ntype: task\nstatus:\n  - a\n---\nx", .done)) { XCTAssertEqual($0 as? TaskMaterializer.Failure, .unsupportedFrontmatter) }
        XCTAssertThrowsError(try make("---\ntype: task\nstatus: [todo]\n---\nx", .done)) { XCTAssertEqual($0 as? TaskMaterializer.Failure, .unsupportedFrontmatter) }
        XCTAssertThrowsError(try make("---\ntype: task\nstatus: \"todo\n---\nx", .done)) { XCTAssertEqual($0 as? TaskMaterializer.Failure, .unsupportedFrontmatter) }
    }

    func testSameStatusKeepsTheTextIdentical() throws {
        let note = "---\ntype: task\nstatus: todo\n---\nx"
        XCTAssertEqual(try make(note, .todo), note)
    }

    // MARK: comentarios (como la web)

    func testAcceptsIndentedCommentsAfterTheTypeAndTheStatus() throws {
        let note = "---\ntype: task\n  # comentario indentado\nstatus: todo\n\t# otro, con tabulador\ntitle: A\n---\nx"
        XCTAssertEqual(try make(note, .done), "---\ntype: task\n  # comentario indentado\nstatus: done\n\t# otro, con tabulador\ntitle: A\n---\nx")
    }

    func testKeepsACommentPrecededByATab() throws {
        XCTAssertEqual(try make("---\ntype: task\nstatus: todo\t# pendiente\n---\nx", .done), "---\ntype: task\nstatus: done\t# pendiente\n---\nx")
        XCTAssertEqual(try make("---\ntype: task\t# tipo\nstatus: todo \t # pendiente\n---\nx", .doing), "---\ntype: task\t# tipo\nstatus: doing \t # pendiente\n---\nx")
    }

    func testAnIndentedCommentDoesNotHideARealNestedValue() {
        XCTAssertThrowsError(try make("---\ntype: task\nstatus:\n  # nota\n  - a\n---\nx", .done)) { XCTAssertEqual($0 as? TaskMaterializer.Failure, .unsupportedFrontmatter) }
    }

    func testBodyAndOrderSurviveEditsLikeTheWeb() throws {
        XCTAssertTrue(try make("---\ntype: task\nstatus: todo\n---\nEdited body", .done).hasSuffix("status: done\n---\nEdited body"))
        XCTAssertThrowsError(try make("---\na: [\n---\nbody", .done))
    }

    // MARK: reconcile (reconcileTaskAcknowledgement de la web)

    private let canonical = "---\ntype: task\nstatus: done\ndone_at: 2025-01-02T03:04:05.000Z\n---\nold"

    func testReconcileAdoptsTheTimestampWithoutReplacingTheNewestBody() throws {
        let typed = "---\ntype: task\nstatus: done\n---\nnewest body"
        let result = TaskMaterializer.reconcile(typed, acknowledgedBy: canonical, status: .done)
        XCTAssertEqual(result, "---\ntype: task\nstatus: done\ndone_at: 2025-01-02T03:04:05.000Z\n---\nnewest body")
    }

    func testReconcileNeverReplacesANewerStatus() throws {
        let newer = try make("---\ntype: task\nstatus: done\n---\nnewest body", .doing)
        let result = TaskMaterializer.reconcile(newer, acknowledgedBy: canonical, status: .done)
        XCTAssertTrue(result.contains("status: doing"))
        XCTAssertTrue(result.contains("newest body"))
        XCTAssertFalse(result.contains("done_at"))
        XCTAssertEqual(result, newer)
    }

    func testReconcileReplacesAnExistingTimestampAndIgnoresAMissingOne() {
        let typed = "---\ntype: task\nstatus: done\ndone_at: 2020-01-01T00:00:00.000Z\n---\nx"
        XCTAssertTrue(TaskMaterializer.reconcile(typed, acknowledgedBy: canonical, status: .done).contains("done_at: 2025-01-02T03:04:05.000Z"))
        let noStamp = "---\ntype: task\nstatus: done\n---\nold"
        XCTAssertEqual(TaskMaterializer.reconcile(typed, acknowledgedBy: noStamp, status: .done), typed)
        XCTAssertEqual(TaskMaterializer.reconcile(typed, acknowledgedBy: canonical, status: .todo), typed)
        XCTAssertEqual(TaskMaterializer.reconcile("sin frontmatter", acknowledgedBy: canonical, status: .done), "sin frontmatter")
    }
}
