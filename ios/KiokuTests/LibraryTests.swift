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

    func testProjectSummaryShowsTheLatestCheckpointWithReadableDate() {
        let raw = "Objetivo Decisiones Bitácora 2026-12-17 17:34 — Cajas del salón empaquetadas"
        XCTAssertEqual(LibraryModel.projectSummary(from: raw, today: "2026-12-18"),
                       "Cajas del salón empaquetadas · ayer, 17:34")
        XCTAssertEqual(LibraryModel.projectSummary(from: raw, today: "2026-12-17"),
                       "Cajas del salón empaquetadas · hoy, 17:34")
        XCTAssertEqual(LibraryModel.projectSummary(from: "Bitácora 2026-12-05 09:05 — Primeras cajas", today: "2026-12-18"),
                       "Primeras cajas · 5 dic, 09:05")
        let several = "Objetivo Decisiones Bitácora 2026-12-16 10:00 — Primera idea 2026-12-17 17:34 — Cajas del salón"
        XCTAssertEqual(LibraryModel.projectSummary(from: several, today: "2026-12-18"),
                       "Cajas del salón · ayer, 17:34")
        XCTAssertEqual(LibraryModel.projectSummary(from: "Objetivo Decisiones Bitácora", today: "2026-12-18"),
                       "Sin entradas en la bitácora")
        XCTAssertNil(LibraryModel.projectSummary(from: nil, today: "2026-12-18"))
    }

    func testInboxNotesWithoutTypeAreTreatedAsCaptures() {
        let notes = [
            LibraryNote(path: "Bandeja/idea.md", title: "idea: huerto en el balcón", type: nil, excerpt: "idea: huerto en el balcón"),
            LibraryNote(path: "Bandeja/leer.md", title: "Leer", type: "note", excerpt: "Leer")
        ]
        let prepared = LibraryModel.prepared(notes, for: .inbox, today: "2026-12-18")
        XCTAssertEqual(prepared.map(\.type), ["capture", "note"])
        XCTAssertEqual(LibraryModel.prepared(notes, for: .recent, today: "2026-12-18").map(\.type), [nil, "note"])
    }

    func testProjectListReplacesRawExcerptWithReadableCheckpoint() {
        let notes = [
            LibraryNote(path: "Proyectos/Mudanza.md", title: "Mudanza", type: "project",
                        excerpt: "Objetivo Decisiones Bitácora 2026-12-17 17:34 — Cajas del salón empaquetadas")
        ]
        let prepared = LibraryModel.prepared(notes, for: .projects, today: "2026-12-18")
        XCTAssertEqual(prepared.first?.excerpt, "Cajas del salón empaquetadas · ayer, 17:34")
    }
}
