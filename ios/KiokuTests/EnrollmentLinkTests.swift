import XCTest
@testable import Kioku

final class EnrollmentLinkTests: XCTestCase {
    private let token = String(repeating: "ab", count: 32)
    private func link(_ host: String = "mac.tail1234.ts.net", token: String? = nil) -> String {
        "https://\(host)/#/vincular/\(token ?? self.token)"
    }

    func testValidLink() throws {
        let parsed = try EnrollmentLink.parse(link()).get()
        XCTAssertEqual(parsed.origin.host, "mac.tail1234.ts.net")
        XCTAssertEqual(parsed.token, token)
    }

    func testValidLinkWithSurroundingWhitespace() throws {
        let parsed = try EnrollmentLink.parse("  \n" + link() + "\n ").get()
        XCTAssertEqual(parsed.token, token)
    }

    func testOriginURL() throws {
        let parsed = try EnrollmentLink.parse(link()).get()
        XCTAssertEqual(parsed.origin.url(path: "/api/session").absoluteString, "https://mac.tail1234.ts.net/api/session")
    }

    func testInvalidLinks() {
        let cases: [(String, EnrollmentLink.ParseError)] = [
            ("", .empty),
            ("   ", .empty),
            ("hola", .notALink),
            ("http://mac.tail1234.ts.net/#/vincular/\(token)", .notSecure),
            ("https://mac.tail1234.ts.net:8443/#/vincular/\(token)", .hasPort),
            ("https://usuario@mac.tail1234.ts.net/#/vincular/\(token)", .hasCredentials),
            ("https://usuario:clave@mac.tail1234.ts.net/#/vincular/\(token)", .hasCredentials),
            (link("evil.example.com"), .notTailscaleHost),
            (link("mac.ts.net.evil.com"), .notTailscaleHost),
            (link("ts.net"), .notTailscaleHost),
            (link("Mac.tail1234.ts.net"), .notTailscaleHost),
            (link("mac.tail1234.ts.net."), .notTailscaleHost),
            ("https://mac.tail1234.ts.net/?k=1#/vincular/\(token)", .hasQuery),
            ("https://mac.tail1234.ts.net/?#/vincular/\(token)", .hasQuery),
            ("https://mac.tail1234.ts.net/otra#/vincular/\(token)", .wrongPath),
            ("https://mac.tail1234.ts.net/#/otra/\(token)", .wrongPath),
            ("https://mac.tail1234.ts.net/", .wrongPath),
            (link(token: String(token.prefix(63))), .wrongToken),
            (link(token: token + "a"), .wrongToken),
            (link(token: token.uppercased()), .wrongToken),
            (link(token: String(repeating: "g", count: 64)), .wrongToken),
            (link(token: token + "/"), .wrongToken),
        ]
        for (text, expected) in cases {
            switch EnrollmentLink.parse(text) {
            case .success: XCTFail("Debería rechazar: \(text)")
            case .failure(let error): XCTAssertEqual(error, expected, text)
            }
        }
    }

    func testDescriptionNeverShowsToken() throws {
        let parsed = try EnrollmentLink.parse(link()).get()
        XCTAssertFalse("\(parsed)".contains(token))
        XCTAssertFalse(String(reflecting: parsed).contains(token))
    }

    func testDeviceName() {
        XCTAssertEqual(DeviceName.validated("  Mi iPhone "), "Mi iPhone")
        XCTAssertNil(DeviceName.validated(""))
        XCTAssertNil(DeviceName.validated("   "))
        XCTAssertNil(DeviceName.validated("a\nb"))
        XCTAssertNil(DeviceName.validated(String(repeating: "a", count: 81)))
        XCTAssertNotNil(DeviceName.validated(String(repeating: "a", count: 80)))
    }

    func testNonCanonicalVariantsAreRejected() {
        let variants = [
            "https://mac.tail1234.ts.net%0A/#/vincular/\(token)",       // salto de línea codificado en el host
            "https://mac.tail1234.ts.net:/#/vincular/\(token)",          // puerto vacío
            "https://mac.tail1234.ts.net/#%2Fvincular%2F\(token)",       // fragmento con escapes
            "https://mac.tail1234.ts.net#/vincular/\(token)",            // sin la barra que emite la web
            "https://xn--mc-1ia.tail1234.ts.net/#/vincular/\(token)",    // IDN en punycode
            "https://m%61c.tail1234.ts.net/#/vincular/\(token)",         // host con escapes
            "https://" + String(repeating: "a.", count: 250) + "ts.net/#/vincular/\(token)", // demasiado largo
        ]
        for text in variants {
            if case .success = EnrollmentLink.parse(text) { XCTFail("Debería rechazar: \(text)") }
        }
    }

    func testServerOriginRejectsControlCharactersAndNonASCII() {
        XCTAssertNil(ServerOrigin(host: "mac.tail1234.ts.net\n"))
        XCTAssertNil(ServerOrigin(host: "mác.tail1234.ts.net"))
        XCTAssertNil(ServerOrigin(host: "mac.tail1234.ts.net "))
        XCTAssertNotNil(ServerOrigin(host: "mac.tail1234.ts.net"))
    }

    func testServerOriginRejectsInvalidHostWhenDecoding() {
        let bad = Data(#""evil.example.com""#.utf8)
        XCTAssertThrowsError(try JSONDecoder().decode(ServerOrigin.self, from: bad))
    }

    func testAnIPadWithoutItsOwnNameIsSuggestedAsMiIPad() {
        XCTAssertEqual(DeviceName.suggested(systemName: "iPad", model: "iPad"), "Mi iPad")
        XCTAssertEqual(DeviceName.suggested(systemName: "  ", model: "iPad"), "Mi iPad")
        XCTAssertEqual(DeviceName.suggested(systemName: "iPad de Ana", model: "iPad"), "iPad de Ana")
        // En el iPhone la sugerencia no cambia.
        XCTAssertEqual(DeviceName.suggested(systemName: "iPhone", model: "iPhone"), "iPhone")
        XCTAssertEqual(DeviceName.suggested(systemName: "", model: "iPhone"), "Mi iPhone")
    }
}
