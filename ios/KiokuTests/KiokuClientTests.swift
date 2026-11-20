import XCTest
@testable import Kioku

final class KiokuClientTests: XCTestCase {
    private let token = String(repeating: "ab", count: 32)
    private let credential = String(repeating: "c0", count: 32)
    private var origin: ServerOrigin { ServerOrigin(host: "mac.tail1234.ts.net")! }
    private var link: EnrollmentLink { EnrollmentLink(origin: origin, token: token) }

    private func makeClient() -> KiokuClient {
        KiokuClient(transport: URLSessionTransport(protocolClasses: [StubURLProtocol.self]))
    }

    override func setUp() { StubURLProtocol.reset() }
    override func tearDown() { StubURLProtocol.reset() }

    private func json(_ text: String) -> Data { Data(text.utf8) }
    private var enrolledBody: Data { json(#"{"id":"0123456789abcdef0123456789abcdef","name":"Mi iPhone","createdAt":"2026-11-20T10:00:00.000Z"}"#) }
    private var cookie: String { "kioku_key=\(credential); HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000; Secure" }

    // MARK: canje

    func testRedeemExtractsCredentialAndSendsJSON() async throws {
        StubURLProtocol.handler = { [self] _ in .response(status: 201, headers: ["Set-Cookie": cookie, "Content-Type": "application/json"], body: enrolledBody) }
        let enrollment = try await makeClient().redeem(link: link, name: "Mi iPhone")
        XCTAssertEqual(enrollment.credential, credential)
        XCTAssertEqual(enrollment.deviceID, "0123456789abcdef0123456789abcdef")
        XCTAssertEqual(enrollment.deviceName, "Mi iPhone")

        let request = try XCTUnwrap(StubURLProtocol.requests.first)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.absoluteString, "https://mac.tail1234.ts.net/api/devices/redeem")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: StubURLProtocol.bodies[0]) as? [String: String])
        XCTAssertEqual(body, ["token": token, "name": "Mi iPhone"])
        XCTAssertNil(request.value(forHTTPHeaderField: "x-kioku-key"))
        XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
    }

    func testCredentialNeverAppearsInURLOrQuery() async throws {
        StubURLProtocol.handler = { [self] _ in .response(status: 201, headers: ["Set-Cookie": cookie], body: enrolledBody) }
        let client = makeClient()
        _ = try await client.redeem(link: link, name: "Mi iPhone")
        StubURLProtocol.handler = { _ in .response(status: 200, headers: [:], body: Data(#"{"role":"mobile"}"#.utf8)) }
        try await client.verifySession(origin: origin, credential: credential)
        for request in StubURLProtocol.requests {
            let url = request.url!.absoluteString
            XCTAssertFalse(url.contains(credential), url)
            XCTAssertFalse(url.contains(token), url)
            XCTAssertNil(request.url?.query)
            XCTAssertNil(request.url?.fragment)
        }
    }

    func testRedeemStatusMapping() async {
        let cases: [(Int, KiokuError)] = [(401, .linkExpired), (400, .invalidName), (409, .deviceLimit), (403, .notAllowed), (500, .badResponse)]
        for (status, expected) in cases {
            StubURLProtocol.handler = { _ in .response(status: status, headers: [:], body: Data(#"{"error":"x"}"#.utf8)) }
            do {
                _ = try await makeClient().redeem(link: link, name: "Mi iPhone")
                XCTFail("Debería fallar con \(status)")
            } catch {
                XCTAssertEqual(error as? KiokuError, expected, "estado \(status)")
            }
        }
    }

    func testRedeemWithoutCookieFails() async {
        StubURLProtocol.handler = { [self] _ in .response(status: 201, headers: [:], body: enrolledBody) }
        do {
            _ = try await makeClient().redeem(link: link, name: "Mi iPhone")
            XCTFail("Debería fallar")
        } catch { XCTAssertEqual(error as? KiokuError, .badResponse) }
    }

    func testRedeemWithMalformedCookieFails() async {
        for bad in ["kioku_key=corta; HttpOnly", "otra=\(credential)", "kioku_key=\(String(repeating: "z", count: 64))"] {
            StubURLProtocol.handler = { [self] _ in .response(status: 201, headers: ["Set-Cookie": bad], body: enrolledBody) }
            do {
                _ = try await makeClient().redeem(link: link, name: "Mi iPhone")
                XCTFail("Debería fallar: \(bad)")
            } catch { XCTAssertEqual(error as? KiokuError, .badResponse) }
        }
    }

    func testNetworkFailureIsUnreachableAndDoesNotLeakDetails() async {
        StubURLProtocol.handler = { _ in .failure(URLError(.cannotConnectToHost)) }
        do {
            _ = try await makeClient().redeem(link: link, name: "Mi iPhone")
            XCTFail("Debería fallar")
        } catch {
            XCTAssertEqual(error as? KiokuError, .unreachable)
            XCTAssertFalse("\(error)\((error as? KiokuError)?.message ?? "")".contains(token))
        }
    }

    func testTLSFailureIsMapped() async {
        StubURLProtocol.handler = { _ in .failure(URLError(.serverCertificateUntrusted)) }
        do {
            try await makeClient().verifySession(origin: origin, credential: credential)
            XCTFail("Debería fallar")
        } catch { XCTAssertEqual(error as? KiokuError, .secureConnection) }
    }

    // MARK: sesión

    func testSessionSendsHeaderAndAcceptsMobile() async throws {
        StubURLProtocol.handler = { _ in .response(status: 200, headers: [:], body: Data(#"{"role":"mobile"}"#.utf8)) }
        try await makeClient().verifySession(origin: origin, credential: credential)
        let request = try XCTUnwrap(StubURLProtocol.requests.first)
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.url?.absoluteString, "https://mac.tail1234.ts.net/api/session")
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-kioku-key"), credential)
        XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
    }

    func testSessionRejectsOtherRoles() async {
        for role in ["full", "companion", "readonly", ""] {
            StubURLProtocol.handler = { _ in .response(status: 200, headers: [:], body: Data(#"{"role":"\#(role)"}"#.utf8)) }
            do {
                try await makeClient().verifySession(origin: origin, credential: credential)
                XCTFail("Debería rechazar el rol \(role)")
            } catch { XCTAssertEqual(error as? KiokuError, .wrongRole, role) }
        }
    }

    func testSession401IsRevoked() async {
        StubURLProtocol.handler = { _ in .response(status: 401, headers: [:], body: Data(#"{"error":"x"}"#.utf8)) }
        do {
            try await makeClient().verifySession(origin: origin, credential: credential)
            XCTFail("Debería fallar")
        } catch { XCTAssertEqual(error as? KiokuError, .revoked) }
    }

    func testSessionGarbageBodyIsBadResponse() async {
        StubURLProtocol.handler = { _ in .response(status: 200, headers: [:], body: Data("no es json".utf8)) }
        do {
            try await makeClient().verifySession(origin: origin, credential: credential)
            XCTFail("Debería fallar")
        } catch { XCTAssertEqual(error as? KiokuError, .badResponse) }
    }

    // MARK: redirecciones

    func testRedirectIsBlockedAndNeverFollowed() async {
        let other = URL(string: "https://otro.tail1234.ts.net/api/session")!
        StubURLProtocol.handler = { request in
            request.url?.host == "otro.tail1234.ts.net"
                ? .response(status: 200, headers: [:], body: Data(#"{"role":"mobile"}"#.utf8))
                : .redirect(to: other)
        }
        do {
            try await makeClient().verifySession(origin: origin, credential: credential)
            XCTFail("Debería bloquear la redirección")
        } catch { XCTAssertEqual(error as? KiokuError, .redirected) }
        XCTAssertFalse(StubURLProtocol.requests.contains { $0.url?.host == "otro.tail1234.ts.net" }, "no debe seguirse la redirección")
    }

    func testRedeemRedirectNeverSendsTokenElsewhere() async {
        let other = URL(string: "https://otro.tail1234.ts.net/api/devices/redeem")!
        StubURLProtocol.handler = { [self] request in
            request.url?.host == "otro.tail1234.ts.net"
                ? .response(status: 201, headers: ["Set-Cookie": cookie], body: enrolledBody)
                : .redirect(to: other)
        }
        do {
            _ = try await makeClient().redeem(link: link, name: "Mi iPhone")
            XCTFail("Debería bloquear la redirección")
        } catch { XCTAssertEqual(error as? KiokuError, .redirected) }
        XCTAssertFalse(StubURLProtocol.requests.contains { $0.url?.host == "otro.tail1234.ts.net" }, "el token no debe viajar a otro host")
    }

    /// Prueba directa de la decisión del delegado: si devolviera la petición, URLSession la seguiría.
    func testRedirectDelegateAlwaysRefuses() {
        let transport = URLSessionTransport(protocolClasses: [StubURLProtocol.self])
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let original = URL(string: "https://mac.tail1234.ts.net/api/session")!
        var next = URLRequest(url: URL(string: "https://mac.tail1234.ts.net/otra")!)
        next.setValue(credential, forHTTPHeaderField: KiokuClient.credentialHeader)
        let response = HTTPURLResponse(url: original, statusCode: 302, httpVersion: nil, headerFields: ["Location": "/otra"])!
        let decided = expectation(description: "decisión")
        transport.urlSession(session, task: session.dataTask(with: original), willPerformHTTPRedirection: response, newRequest: next) {
            XCTAssertNil($0, "ninguna redirección, ni siquiera al mismo host")
            decided.fulfill()
        }
        wait(for: [decided], timeout: 1)
    }

    func testTransportConfigurationHasNoCookiesOrCache() {
        let transport = URLSessionTransport(protocolClasses: [StubURLProtocol.self])
        let configuration = Mirror(reflecting: transport).children.compactMap { $0.value as? URLSession }.first?.configuration
        XCTAssertNil(configuration?.httpCookieStorage)
        XCTAssertNil(configuration?.urlCache)
        XCTAssertEqual(configuration?.httpShouldSetCookies, false)
    }

    // MARK: cookie

    func testCredentialParsing() {
        XCTAssertEqual(KiokuClient.credential(fromSetCookie: "kioku_key=\(credential)"), credential)
        XCTAssertEqual(KiokuClient.credential(fromSetCookie: "a=b, kioku_key=\(credential); HttpOnly"), credential)
        XCTAssertNil(KiokuClient.credential(fromSetCookie: nil))
        XCTAssertNil(KiokuClient.credential(fromSetCookie: "kioku_key=\(credential)00"))
        XCTAssertNil(KiokuClient.credential(fromSetCookie: "kioku_key=\(credential.uppercased())"))
    }
}
