import XCTest
@testable import Kioku

final class CredentialStoreTests: XCTestCase {
    private let sample = StoredConnection(
        origin: ServerOrigin(host: "mac.tail1234.ts.net")!,
        deviceID: "0123456789abcdef0123456789abcdef",
        deviceName: "Mi iPhone",
        credential: String(repeating: "c0", count: 32)
    )

    func testInMemoryRoundTrip() throws {
        let store = InMemoryCredentialStore()
        XCTAssertNil(try store.load())
        try store.save(sample)
        XCTAssertEqual(try store.load(), sample)
        try store.delete()
        XCTAssertNil(try store.load())
    }

    func testStoredConnectionDescriptionHidesCredential() {
        XCTAssertFalse("\(sample)".contains(sample.credential))
    }

    func testStoredConnectionRoundTripsThroughJSON() throws {
        let data = try JSONEncoder().encode(sample)
        XCTAssertEqual(try JSONDecoder().decode(StoredConnection.self, from: data), sample)
    }

    func testStoredConnectionWithInvalidFieldsIsRejected() {
        func record(credential: String, deviceID: String = "abc", name: String = "Mi iPhone") -> Data {
            Data(#"{"origin":"mac.tail1234.ts.net","deviceID":"\#(deviceID)","deviceName":"\#(name)","credential":"\#(credential)"}"#.utf8)
        }
        let good = String(repeating: "c0", count: 32)
        XCTAssertNoThrow(try JSONDecoder().decode(StoredConnection.self, from: record(credential: good)))
        XCTAssertThrowsError(try JSONDecoder().decode(StoredConnection.self, from: record(credential: "")))
        XCTAssertThrowsError(try JSONDecoder().decode(StoredConnection.self, from: record(credential: good.uppercased())))
        XCTAssertThrowsError(try JSONDecoder().decode(StoredConnection.self, from: record(credential: good + "0")))
        XCTAssertThrowsError(try JSONDecoder().decode(StoredConnection.self, from: record(credential: good, deviceID: "")))
        XCTAssertThrowsError(try JSONDecoder().decode(StoredConnection.self, from: record(credential: good, name: "")))
    }

    func testKeychainAddQueryIsDeviceOnlyAndNotSynchronizable() throws {
        let store = KeychainCredentialStore(service: "pruebas.kioku")
        let query = store.addQuery(data: Data([1, 2, 3]))
        XCTAssertEqual(query[kSecClass as String] as? String, kSecClassGenericPassword as String)
        XCTAssertEqual(query[kSecAttrAccessible as String] as? String, kSecAttrAccessibleWhenUnlockedThisDeviceOnly as String)
        XCTAssertEqual(query[kSecAttrSynchronizable as String] as? Bool, false)
        XCTAssertEqual(query[kSecAttrService as String] as? String, "pruebas.kioku")
        XCTAssertEqual(query[kSecValueData as String] as? Data, Data([1, 2, 3]))
    }

    func testKeychainMatchQueryExcludesSynchronizedItems() {
        let query = KeychainCredentialStore(service: "pruebas.kioku").matchQuery()
        XCTAssertEqual(query[kSecAttrSynchronizable as String] as? Bool, false)
        XCTAssertNil(query[kSecValueData as String])
    }
}
