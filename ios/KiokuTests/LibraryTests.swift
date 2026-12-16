import XCTest
@testable import Kioku

@MainActor
final class LibraryTests: XCTestCase {
    func testLocalFilterMatchesTitlePathAndOfflineContent() {
        let notes = [
            NoteData(path: "Ideas/Brújula.md", text: "Una idea de producto"),
            NoteData(path: "Casa/Lista.md", text: "Comprar café")
        ]

        XCTAssertEqual(LibraryModel.filtered(notes, query: "brújula").map(\.path), ["Ideas/Brújula.md"])
        XCTAssertEqual(LibraryModel.filtered(notes, query: "PRODUCTO").map(\.path), ["Ideas/Brújula.md"])
        XCTAssertEqual(LibraryModel.filtered(notes, query: "  "), notes)
    }

    func testLocalFilterDoesNotReturnNonmatchingNotes() {
        let notes = [NoteData(path: "Casa/Lista.md", text: "Comprar café")]
        XCTAssertTrue(LibraryModel.filtered(notes, query: "proyecto").isEmpty)
    }

    func testDecodesRealNotesRowsWithoutNoteBody() throws {
        let json = """
        [
          {"path":"Proyectos/Kioku.md","title":"Kioku","type":"project","excerpt":"App de notas","mtime":1797424200000},
          {"path":"Ideas/Brújula.md","title":"Brújula","type":"note","excerpt":"Una idea","mtime":1797330600000},
          {"path":"../fuera.md","title":"No navegable"}
        ]
        """.data(using: .utf8)!

        let rows = try JSONDecoder().decode(LossyList<LibraryNote>.self, from: json).items
        XCTAssertEqual(rows.map(\.title), ["Kioku", "Brújula"])
        XCTAssertEqual(rows.first?.type, "project")
        XCTAssertEqual(rows.first?.excerpt, "App de notas")
    }

    func testInboxIsDecodedAsFlatArray() throws {
        let json = """
        [{"path":"Inbox/Comprar.md","title":"Comprar"},{"path":"Inbox/Leer.md","title":"Leer"}]
        """.data(using: .utf8)!

        let inbox = try JSONDecoder().decode(LossyList<LibraryNote>.self, from: json).items
        XCTAssertEqual(inbox.map(\.path), ["Inbox/Comprar.md", "Inbox/Leer.md"])
    }

    func testDeviceFilterIncludesInfoTitleAndOfflineText() {
        let notes = [
            NoteData(path: "Ideas/1.md", text: "texto sin título", info: .init(title: "Plan secreto")),
            NoteData(path: "Ideas/2.md", text: "café con leche")
        ]

        XCTAssertEqual(LibraryModel.filtered(notes, query: "plan").map(\.path), ["Ideas/1.md"])
        XCTAssertEqual(LibraryModel.filtered(notes, query: "LECHE").map(\.path), ["Ideas/2.md"])
    }
}
