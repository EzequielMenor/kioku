import XCTest
@testable import KiokuKit

@MainActor
private final class SearchAPI: KiokuAPI {
    var bodies: [[String: Any]] = []
    var replies: [Result<JSON, KiokuError>]
    init(_ replies: [Result<JSON, KiokuError>]) { self.replies = replies }
    func request(_ method: String, _ path: String, body: [String: Any]?, timeout: TimeInterval, completion: @escaping (Result<JSON, KiokuError>) -> Void) {
        XCTAssertEqual(path, "/api/desktop/search")
        bodies.append(body ?? [:])
        if !replies.isEmpty { completion(replies.removeFirst()) } // sin más respuestas: se queda esperando
    }
    func upload(_ path: String, data: Data, headers: [String: String], completion: @escaping (Result<JSON, KiokuError>) -> Void) {}
}

final class SearchWorkerTests: XCTestCase {
    private func job(_ id: String) -> Result<JSON, KiokuError> { .success(JSON(any: ["job": ["id": id, "query": "hola"]])) }

    @MainActor
    func testDeliversResultsWithTheNextRequest() {
        let api = SearchAPI([job("a"), job("b")])
        var first = true
        let worker = SearchWorker(api: api, search: { q, done in
            XCTAssertEqual(q, "hola")
            let found = first ? SearchResult(engine: "DuckDuckGo", hits: [SearchHit(title: "T", url: "https://t.example/", snippet: "s")]) : nil
            first = false
            done(found)
        }, later: { _, _ in XCTFail("no hay nada que esperar") })
        worker.start()
        worker.start() // dos arranques no abren dos bucles
        XCTAssertEqual(api.bodies.count, 3)
        XCTAssertNil(api.bodies[0]["done"])
        let done = api.bodies[1]["done"] as? [String: Any]
        XCTAssertEqual(done?["id"] as? String, "a")
        XCTAssertEqual(done?["engine"] as? String, "DuckDuckGo")
        XCTAssertEqual((done?["hits"] as? [[String: String]])?.first?["url"], "https://t.example/")
        XCTAssertNil((api.bodies[2]["done"] as? [String: Any])?["hits"], "sin resultados se avisa igual, para que el daemon no espere")
    }

    @MainActor
    func testBacksOffOnFailureAndStops() {
        let api = SearchAPI([.failure(KiokuError("x")), .failure(KiokuError("x")), .failure(KiokuError("no", status: 404)), .success(JSON(any: ["job": NSNull()]))])
        var waits: [TimeInterval] = []
        var worker: SearchWorker!
        worker = SearchWorker(api: api, search: { _, _ in XCTFail("no hay trabajo") }, later: { wait, work in
            waits.append(wait)
            if waits.count == 4 { worker.stop() }
            work()
        })
        worker.start()
        XCTAssertEqual(waits, [1, 2, 60, 0.1])
        XCTAssertEqual(api.bodies.count, 4)
    }
}
