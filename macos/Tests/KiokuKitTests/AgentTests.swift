import XCTest
@testable import KiokuKit

/// Transparencia, adjuntos, modelo y formato del chat.
@MainActor
final class AgentTests: XCTestCase {
    func make() -> (CompanionStore, FakeAPI) {
        let api = FakeAPI()
        let s = CompanionStore(api: api)
        s.onStatus(true)
        return (s, api)
    }
    func step(_ id: String, _ status: String, url: String? = nil) -> JSON {
        JSON(any: ["kind": "assistant.step", "conversation": "c1", "step": ["id": id, "label": "Leyó x", "activity": "web", "status": status, "url": url as Any? ?? NSNull()] as [String: Any]])
    }

    func testStepsUpdateInPlaceAndGoAwayWithTheAnswer() {
        let (s, _) = make()
        s.onEvent(JSON(any: ["kind": "assistant.state", "agent": ["state": "thinking", "busy": true, "activity": "web"]]))
        XCTAssertEqual(s.agent.activity, "web")
        XCTAssertNotNil(s.startedAt)
        s.onEvent(step("a", "running"))
        s.onEvent(step("a", "done"))
        s.onEvent(step("b", "running"))
        XCTAssertEqual(s.steps.map(\.status), ["done", "running"])
        s.onEvent(JSON(any: ["kind": "assistant.thinking", "conversation": "c1", "text": "hm"]))
        s.onEvent(JSON(any: ["kind": "assistant.thinking", "conversation": "otra", "text": "no"]))
        XCTAssertEqual(s.thinking, "hm")
        s.onEvent(JSON(any: ["kind": "assistant.usage", "conversation": "c1", "usage": ["input": 100, "output": 5, "context": 50, "window": 200]]))
        XCTAssertEqual(s.currentUsage?.fill, 0.25)
        s.onEvent(JSON(any: ["kind": "assistant.message", "conversation": "c1", "message": ["id": "m", "role": "assistant", "text": "ya", "usage": ["input": 1, "output": 2]]]))
        XCTAssertTrue(s.steps.isEmpty && s.thinking.isEmpty)
        XCTAssertEqual(s.currentUsage?.output, 2)
        XCTAssertNil(s.currentUsage?.fill, "sin ventana conocida no hay porcentaje")
    }

    func testOpeningMidJobAdoptsItsProgress() {
        let api = FakeAPI()
        api.state["live"] = ["conversation": "c1", "startedAt": "2026-12-16T10:00:00.000Z", "thinking": "", "usage": NSNull(), "steps": [["id": "a", "label": "Buscó", "status": "done"]]] as [String: Any]
        let s = CompanionStore(api: api)
        s.onStatus(true)
        XCTAssertEqual(s.steps.map(\.label), ["Buscó"])
        XCTAssertNotNil(s.startedAt)
    }

    func testSummaryAndSources() {
        XCTAssertEqual(Trace.summary(steps: 3, ms: 12_300, usage: Usage(JSON(any: ["input": 8000, "output": 200]))), "3 pasos · 12 s · 8,2k tokens")
        XCTAssertEqual(Trace.summary(steps: 1, ms: 125_000, usage: nil), "1 paso · 2 min 5 s")
        XCTAssertEqual([950, 8000, 99_960, 120_400].map(Trace.tokens), ["950", "8k", "100k", "120k"])
        XCTAssertEqual([1_000_000, 1_048_576, 2_500_000].map(Trace.tokens), ["1M", "1M", "2,5M"])
        XCTAssertEqual([8_250, 8_249, 1_250_000].map(Trace.tokens), ["8,3k", "8,2k", "1,3M"], "mismo redondeo que la web")
        let steps = [("a", "done", "https://www.uno.es/x"), ("b", "done", "https://www.uno.es/x"), ("c", "error", "https://dos.es/"), ("d", "done", "javascript:x")]
            .compactMap { Step(JSON(any: ["id": $0.0, "label": "l", "status": $0.1, "url": $0.2])) }
        XCTAssertEqual(Trace.sources(steps).map(\.host), ["uno.es"])
    }

    /// Mismas cifras y textos que `contextLabel`/`contextTip` de la web (test/kio-chat-web.test.ts).
    func testContextIndicatorShowsTokensAndCache() {
        let real = Usage(JSON(any: ["input": 24_600, "output": 140, "cached": 21_900, "context": 8_250, "window": 1_000_000]))!
        XCTAssertEqual(real.cached, 21_900)
        XCTAssertEqual(Trace.contextLabel(real), "8,3k · <1 %")
        XCTAssertEqual(Trace.contextLabel(Usage(JSON(any: ["input": 1, "output": 1, "context": 250_000, "window": 1_000_000]))!), "250k · 25 %")
        XCTAssertEqual(Trace.contextLabel(Usage(JSON(any: ["input": 1, "output": 1, "context": 8_250]))!), "8,3k tokens")
        let tip = Trace.contextTip(real)
        XCTAssertTrue(tip.hasPrefix("Contexto: la última respuesta de Kio ocupó 8,3k de 1M tokens (menos del 1 %) de la ventana del modelo."), tip)
        XCTAssertTrue(tip.contains("En este encargo el modelo leyó 24,6k tokens: 21,9k (89 %) venían de la caché del proveedor"), tip)
        XCTAssertTrue(tip.contains("Si se llena"))
        XCTAssertFalse(Trace.contextTip(Usage(JSON(any: ["input": 100, "output": 1, "context": 101, "window": 1000]))!).contains("caché"))
        XCTAssertTrue(Trace.contextTip(Usage(JSON(any: ["input": 100, "output": 1, "cached": 0, "context": 101, "window": 1000]))!).contains("ninguno venía de la caché"))
        XCTAssertTrue(Trace.contextTip(Usage(JSON(any: ["input": 100, "output": 1, "context": 101]))!).contains("El proveedor no dice cuántos caben"))
    }

    func testAttachmentsTravelByIdAndAreNotLostIfTheMessageFails() {
        let (s, api) = make()
        s.attach(Data("x".utf8), name: "Año 1.txt")
        XCTAssertEqual(api.uploads[0].1["x-file-name"], "A%C3%B1o%201%2Etxt")
        s.send("hola")
        XCTAssertTrue(api.posted("/api/assistant/ask").isEmpty, "espera a que termine de leerse")
        api.uploads[0].2(.success(JSON(any: ["id": "f1", "name": "Año 1.txt", "kind": "text"])))
        api.fail = "El asistente no está disponible"
        s.send("")
        XCTAssertEqual(s.pending.map(\.ref?.id), ["f1"])
        api.fail = nil
        s.send("")
        XCTAssertEqual(api.posted("/api/assistant/ask").last??["attachments"] as? [String], ["f1"])
        XCTAssertTrue(s.pending.isEmpty)
    }

    func testANewSelectionReplacesTheOldOneAndRemovedFilesAreDiscarded() {
        let (s, api) = make()
        s.attach(Data("uno".utf8), name: "Selección de Safari", selection: true)
        api.uploads[0].2(.success(JSON(any: ["id": "s1", "name": "x", "kind": "selection"])))
        s.attach(Data("dos".utf8), name: "Selección de Notas", selection: true)
        XCTAssertEqual(s.pending.map(\.name), ["Selección de Notas"])
        XCTAssertEqual(api.posted("/api/assistant/attachments/discard").last??["id"] as? String, "s1")
        s.dropSelection()
        api.uploads[1].2(.success(JSON(any: ["id": "s2", "name": "x", "kind": "selection"])))
        XCTAssertTrue(s.pending.isEmpty)
        XCTAssertEqual(api.posted("/api/assistant/attachments/discard").last??["id"] as? String, "s2", "quitado mientras se leía: tampoco se queda")
        s.attach(Data("x".utf8), name: "malo.zip")
        api.uploads[2].2(.failure(KiokuError("no se lee")))
        XCTAssertEqual(s.problem, "«malo.zip»: no se lee")
    }

    func testGoingRemoteAsksFirst() {
        let (s, api) = make()
        let c = ModelOptions.Choice(provider: "deepseek", model: "v4", local: false)
        s.selectModel(c)
        XCTAssertEqual(s.confirmRemote, c)
        XCTAssertEqual(s.engine?.model, "qwen3.5:9b")
        s.selectModel(c, confirmed: true)
        XCTAssertNil(s.confirmRemote)
        XCTAssertEqual(s.engine?.model, "v4")
        XCTAssertEqual(api.posted("/api/assistant/model/select").count, 2)
        let o = ModelOptions(JSON(any: ["current": NSNull(), "recents": [], "groups": [["provider": "openrouter", "label": "OpenRouter", "models": ["a/uno", "b/dos"]]]]))
        XCTAssertEqual(o.filtered("open dos").first?.models, ["b/dos"])
        XCTAssertTrue(o.filtered("nada").isEmpty)
    }

    func testMarkdown() {
        XCTAssertEqual(ChatMarkdown.parse("## T\nhola **b** `c`\notra\n- uno\n- [x](https://a.es)\n1. n\n```\na\n\nb\n```"), [
            .heading([.text("T")]), .paragraph([.text("hola "), .strong("b"), .text(" "), .code("c"), .text("\notra")]),
            .bullets([[.text("uno")], [.link(text: "x", url: "https://a.es")]]), .numbered([[.text("n")]]), .code("a\n\nb"),
        ])
        XCTAssertEqual(ChatMarkdown.inline("[x](javascript:alert) [[Nota|n]] snake_case_name"), [.text("x "), .wiki(target: "Nota", text: "n"), .text(" snake_case_name")])
    }

    func testGestures() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../companion/character.json")
        let f = Face(spec: try CharacterSpec(contentsOf: url), random: { 0.5 })
        XCTAssertTrue(f.set("thinking", activity: "web", t: 1))
        XCTAssertEqual(f.gesture, "web")
        XCTAssertTrue(f.set("thinking", activity: "read", t: 2), "cambiar de actividad cambia el gesto")
        XCTAssertTrue(f.set("success", activity: "read", t: 3))
        XCTAssertNil(f.gesture)
        XCTAssertTrue(f.set("idle", activity: "doze", t: 4))
        for i in 0..<200 { _ = f.frame(size: 64, t: 4 + Double(i) * 0.033) }
        XCTAssertEqual(f.interval, 0.25, "dormido repinta muy poco")
        f.set("idle", t: 20)
        f.gaze = (1, 0)
        var last = f.frame(size: 64, t: 20)
        for i in 0..<60 { last = f.frame(size: 64, t: 20 + Double(i) * 0.033) }
        XCTAssertGreaterThan(last.eyes[0].cx + last.eyes[1].cx, 64 + 2, "mira hacia el cursor")
        f.held = true
        for i in 0..<60 { last = f.frame(size: 64, t: 23 + Double(i) * 0.033) }
        XCTAssertGreaterThan(last.sy, 1.05)
        f.reducedMotion = true
        last = f.frame(size: 64, t: 30)
        XCTAssertEqual(last.sy, 1)
        XCTAssertFalse(f.animated)
    }
}
