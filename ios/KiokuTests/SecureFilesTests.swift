import XCTest
@testable import Kioku

final class SecureFilesTests: XCTestCase {
    private var store: LocalDataStore!
    private var files: SecureFiles!

    override func setUp() {
        store = Fixture.tempStore()
        files = store.makeFiles()
    }

    override func tearDown() { try? FileManager.default.removeItem(at: store.root) }

    func testWritesAreAtomicProtectedAndExcludedFromBackup() throws {
        try files.write(Data("hola".utf8), as: "a.json")
        try files.write(Data("adiós".utf8), as: "a.json") // sobrescribir también es atómico
        XCTAssertEqual(try files.read("a.json"), Data("adiós".utf8))

        let file = files.directory.appendingPathComponent("a.json")
        for url in [store.root, files.directory, file] {
            let values = try url.resourceValues(forKeys: [.isExcludedFromBackupKey])
            XCTAssertEqual(values.isExcludedFromBackup, true, "\(url.lastPathComponent) debe quedar fuera de la copia de seguridad")
        }
        XCTAssertEqual(SecureFiles.protection, .complete)
        // El simulador no siempre informa de la protección; en un iPhone sí. Si informa, tiene que ser «complete».
        for url in [files.directory, file] {
            if let protection = try FileManager.default.attributesOfItem(atPath: url.path)[.protectionKey] as? FileProtectionType {
                XCTAssertEqual(protection, .complete, url.lastPathComponent)
            }
        }
        let leftovers = try FileManager.default.contentsOfDirectory(atPath: files.directory.path)
        XCTAssertEqual(leftovers, ["a.json"], "no quedan archivos temporales")
    }

    func testMissingFileReadsAsNil() throws {
        XCTAssertNil(try files.read("nada.json"))
        if case .missing = files.load([String].self, from: "nada.json") {} else { XCTFail("debía ser .missing") }
    }

    func testJSONRoundTrip() throws {
        try files.save(["a", "b"], as: "l.json")
        guard case .loaded(let value) = files.load([String].self, from: "l.json") else { return XCTFail("debía cargarse") }
        XCTAssertEqual(value, ["a", "b"])
    }

    func testCorruptFileIsSetAsideNotDeletedNorOverwritten() throws {
        try files.write(Data("no soy json".utf8), as: "q.json")
        guard case .recovered(let aside) = files.load([String].self, from: "q.json") else { return XCTFail("debía apartarse") }
        XCTAssertNil(try files.read("q.json"))
        XCTAssertEqual(try files.read(aside), Data("no soy json".utf8))
        XCTAssertTrue(aside.hasPrefix("q.json.corrupto-"))
    }

    func testOnlyTheLastQuarantinedFilesAreKept() throws {
        for n in 0..<6 {
            try files.write(Data("roto \(n)".utf8), as: "q.json")
            _ = files.load([String].self, from: "q.json")
            Thread.sleep(forTimeInterval: 0.003)
        }
        let aside = try FileManager.default.contentsOfDirectory(atPath: files.directory.path).filter { $0.hasPrefix("q.json.corrupto-") }
        XCTAssertEqual(aside.count, SecureFiles.keptQuarantined)
    }

    func testWipeRemovesEverythingAndCountsUnsentChangesFromTheQueuesOnDisk() throws {
        func change(_ id: String, _ state: String) -> String {
            #"{"opId":"\#(id)","kind":"capture","createdAt":"2026-11-20T10:00:00Z","title":"x","attempted":true,"state":"\#(state)","updatedAt":"2026-11-20T10:00:00Z"}"#
        }
        let queue = "{\"version\":1,\"changes\":[\(change("a", "pending")),\(change("b", "failed")),\(change("c", "conflict")),\(change("d", "applied")),\(change("e", "stale"))]}"
        try files.write(Data(queue.utf8), as: ChangeQueue.fileName)
        try files.write(Data("y".utf8), as: "queue.json.corrupto-1")
        let other = store.makeFiles(storageID: LocalDataStore.newStorageID())
        try other.write(Data(queue.utf8), as: ChangeQueue.fileName)

        let result = store.wipeAll()
        XCTAssertEqual(result.lostIDs.count, 6)
        XCTAssertEqual(LocalWipe(lostChanges: result.lostChanges, failed: result.failed), LocalWipe(lostChanges: 6, failed: false), "pendientes, rechazados y no enviados de todas las colas; el conflicto y lo enviado no cuentan")
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.root.path))
        XCTAssertEqual(store.wipeAll(), LocalWipe(lostChanges: 0, lostIDs: [], failed: false))
    }

    /// Punto 2: el borrado no silencia errores.
    func testWipeReportsFailureWhenSomethingCannotBeDeleted() throws {
        try files.write(Data("x".utf8), as: "queue.json")
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: files.directory.path)
        let failed = store.wipeAll()
        XCTAssertTrue(failed.failed, "no se puede borrar el contenido de una carpeta protegida")
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: files.directory.path)
        let retried = store.wipeAll()
        XCTAssertFalse(retried.failed)
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.root.path))
    }

    /// Un fallo al enumerar los archivos es un fallo, no una lista vacía.
    func testWipeTreatsAnEnumerationFailureAsAFailure() throws {
        try files.write(Data("x".utf8), as: "queue.json")
        try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: store.root.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: store.root.path) }
        let result = store.wipeAll()
        XCTAssertTrue(result.failed, "no se puede ni enumerar: no se sabe qué queda")
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: store.root.path)
        XCTAssertFalse(store.wipeAll().failed)
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.root.path))
    }

    func testRemoveFailsLoudlyButMissingFilesAreFine() throws {
        XCTAssertNoThrow(try files.remove("nada.json"))
        try files.write(Data("x".utf8), as: "a.json")
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: files.directory.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: files.directory.path) }
        XCTAssertThrowsError(try files.remove("a.json")) { XCTAssertEqual($0 as? SecureFilesError, .writeFailed) }
    }

    // MARK: un directorio por vinculación

    func testEachBindingUsesItsOwnDirectoryAndNeverReadsAnotherOnes() throws {
        let first = store.makeFiles(storageID: LocalDataStore.newStorageID())
        let second = store.makeFiles(storageID: LocalDataStore.newStorageID())
        XCTAssertNotEqual(first.directory, second.directory)
        try first.write(Data("secreto".utf8), as: "queue.json")
        XCTAssertNil(try second.read("queue.json"))
        XCTAssertEqual(store.makeFiles(storageID: "no-valido").directory.lastPathComponent, LocalDataStore.legacyID)
        XCTAssertEqual(store.makeFiles().directory.lastPathComponent, LocalDataStore.legacyID)
        XCTAssertTrue(LocalDataStore.isValidStorageID(LocalDataStore.newStorageID()))
        XCTAssertFalse(LocalDataStore.isValidStorageID("../x"))
    }

    func testPruneKeepsOnlyTheCurrentBindingsDirectory() throws {
        let keep = LocalDataStore.newStorageID()
        let kept = store.makeFiles(storageID: keep)
        let other = store.makeFiles(storageID: LocalDataStore.newStorageID())
        let legacy = store.makeFiles()
        for f in [kept, other, legacy] { try f.write(Data("x".utf8), as: "queue.json") }
        try Data("suelto".utf8).write(to: store.root.appendingPathComponent("queue.json")) // restos de una versión antigua
        store.prune(keeping: keep)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: store.root.path), [keep])
        store.prune(keeping: nil)
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.root.path))
    }

    func testRetiredAccessCannotWriteAnymore() throws {
        try files.write(Data("x".utf8), as: "a.json")
        _ = store.wipeAll()
        XCTAssertThrowsError(try files.write(Data("y".utf8), as: "a.json")) { XCTAssertEqual($0 as? SecureFilesError, .retired) }
        XCTAssertThrowsError(try files.read("a.json")) { XCTAssertEqual($0 as? SecureFilesError, .retired) }
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.root.path))
        // Una sesión nueva (otra conexión) sí puede usar el almacén.
        let fresh = store.makeFiles()
        XCTAssertTrue(fresh.isCurrent)
        XCTAssertFalse(files.isCurrent)
        try fresh.write(Data("z".utf8), as: "a.json")
        XCTAssertEqual(try fresh.read("a.json"), Data("z".utf8))
    }
}
