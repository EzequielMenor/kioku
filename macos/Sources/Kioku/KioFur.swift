import AppKit
import KiokuKit
import WebKit

/// El bot 3D de pelo (el Clásico) en el Kio flotante: un WKWebView transparente, del tamaño del personaje, que carga
/// `kio-float.html` del daemon local y pinta con el mismo código que la web (`web/src/kio-float.ts`). Swift sigue
/// mandando: decide el estado, la mirada y el sueño, y aquí solo se los pasa a la página. Los clics, el arrastre y los
/// archivos soltados los sigue recibiendo la `KioView`; esta vista nunca se queda con ellos.
///
/// Hasta que la página avisa de que pinta en 3D (`render: "fur"`), y siempre que no pueda (sin GPU), la vista nativa
/// dibuja el PNG de respaldo, y esta vista queda oculta.
@MainActor
final class FurFace: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    struct Config: Equatable {
        var appearance = "classic"
        var animation = true
        var shape = "sphere"
        var color = "#1183FF"
        var theme = "dark"
    }

    let web: FurWebView
    private let paths: KiokuPaths
    private var port: Int? = nil
    private var ready = false
    private var config: Config? = nil
    private var state = ("idle", nil as String?)
    private var gaze: (x: Double, y: Double)? = nil
    private var interest = 0.0
    private var paused = false
    private var sentState: String? = nil
    private var sentGaze: String? = nil
    /// Si la página está pintando el bot 3D en vivo. Cambia el diseño (nativo o 3D) que se ve.
    private(set) var live = false
    /// Cargando: hasta que el bot 3D está (o pasan unos segundos sin conseguirlo) no se dibuja el PNG de respaldo, que es
    /// la esfera azul y no el Kio elegido.
    private(set) var pending = false
    private var attachedAt = Date.distantPast
    var onLive: (Bool) -> Void = { _ in }

    init(paths: KiokuPaths) {
        self.paths = paths
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let web = FurWebView(frame: .zero, configuration: configuration)
        self.web = web
        super.init()
        configuration.userContentController.add(WeakHandler(self), name: "kioFloat")
        web.navigationDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        web.underPageBackgroundColor = .clear
        web.isHidden = true
    }

    /// La coloca dentro de `view`, con ese marco, y arranca la página si hace falta.
    func attach(to view: NSView, frame: NSRect) {
        if web.superview !== view {
            view.addSubview(web)
            pending = true
            attachedAt = Date()
            DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in
                guard let self, self.pending else { return }
                self.pending = false
                self.onLive(self.live)
            }
        }
        web.frame = frame
        loadIfNeeded()
    }

    private var releaseTimer: Timer?

    /// Al ocultarse Kio (Kioku en primer plano, otra pantalla…) la página se queda cargada y en pausa, para que al volver
    /// esté al instante; solo se libera si pasa un rato largo oculto.
    func releaseLater(after seconds: TimeInterval = 600) {
        releaseTimer?.invalidate()
        releaseTimer = Timer.scheduledTimer(withTimeInterval: seconds, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated { self?.detach() }
        }
    }

    func cancelRelease() { releaseTimer?.invalidate(); releaseTimer = nil }

    /// La quita y libera la página (cuando el diseño ya no es el Clásico o Kio se oculta).
    func detach() {
        cancelRelease()
        guard web.superview != nil || port != nil else { return }
        web.removeFromSuperview()
        web.stopLoading()
        web.loadHTMLString("", baseURL: nil)
        port = nil
        ready = false
        config = nil
        sentState = nil
        sentGaze = nil
        pending = false
        setLive(false)
    }

    func configure(_ c: Config) {
        guard c != config else { return }
        config = c
        pushConfig()
    }

    func set(_ s: String, activity: String?) {
        state = (s, activity)
        pushState()
    }

    func look(_ g: (x: Double, y: Double)?, interest keen: Double) {
        gaze = g
        interest = keen
        pushGaze()
    }

    func pause(_ on: Bool) {
        guard on != paused else { return }
        paused = on
        if ready { run("window.kioFloat.pause(\(on))") }
    }

    // MARK: página

    private func loadIfNeeded() {
        guard let rt = paths.runtime() else { return }
        guard rt.port != port || web.url == nil else { return }
        port = rt.port
        ready = false
        sentState = nil
        sentGaze = nil
        if let url = URL(string: "http://127.0.0.1:\(rt.port)/kio-float.html") { web.load(URLRequest(url: url)) }
    }

    private func run(_ js: String) { web.evaluateJavaScript(js, completionHandler: nil) }

    private func json(_ object: Any) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.fragmentsAllowed]), let s = String(data: data, encoding: .utf8) else { return "null" }
        return s
    }

    private func pushConfig() {
        guard ready, let c = config else { return }
        let payload: [String: Any] = ["appearance": c.appearance, "animation": c.animation, "shape": c.shape, "color": c.color, "theme": c.theme]
        run("window.kioFloat.configure(\(json(payload)))")
        pushState(force: true)
        pushGaze(force: true)
        if paused { run("window.kioFloat.pause(true)") }
    }

    private func pushState(force: Bool = false) {
        guard ready else { return }
        let key = "\(state.0)|\(state.1 ?? "")"
        guard force || key != sentState else { return }
        sentState = key
        run("window.kioFloat.set(\(json(state.0)), \(state.1.map { json($0) } ?? "null"))")
    }

    private func pushGaze(force: Bool = false) {
        guard ready else { return }
        // Cuantizada: la página ya ignora cambios de menos de 0,04, así que no se le manda lo que no verá.
        let q = { (v: Double) in (v * 25).rounded() / 25 }
        let key = gaze.map { "\(q($0.x)),\(q($0.y)),\(q(interest))" } ?? "none,\(q(interest))"
        guard force || key != sentGaze else { return }
        sentGaze = key
        if let g = gaze { run("window.kioFloat.look(\(q(g.x)), \(q(g.y)), \(q(interest)))") }
        else { run("window.kioFloat.look(null, 0, \(q(interest)))") }
    }

    private func setLive(_ on: Bool) {
        if on { pending = false }
        guard on != live else { return }
        live = on
        web.isHidden = !on
        onLive(on)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any] else { return }
        if body["ready"] as? Bool == true {
            ready = true
            pushConfig()
        }
        if let render = body["render"] as? String { setLive(render == "fur") }
    }

    // Esta página es la única que se carga: nada más se abre aquí (ni un archivo soltado encima).
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        decisionHandler(url?.host == "127.0.0.1" && url?.path == "/kio-float.html" || url?.absoluteString == "about:blank" ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { setLive(false) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { setLive(false) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // El proceso de la página murió (memoria, GPU): vuelve el PNG y se intenta cargar de nuevo.
        setLive(false)
        ready = false
        port = nil
        loadIfNeeded()
    }
}

/// El WKWebView que nunca recibe el ratón y reenvía a la `KioView` lo que se arrastre encima, para que soltar un archivo
/// sobre Kio siga abriendo el chat con él en vez de dejar que la página lo navegue.
final class FurWebView: WKWebView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    private var host: NSDraggingDestination? { superview }
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation { host?.draggingEntered?(sender) ?? [] }
    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation { host?.draggingUpdated?(sender) ?? [] }
    override func draggingExited(_ sender: NSDraggingInfo?) { host?.draggingExited?(sender) }
    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool { host?.prepareForDragOperation?(sender) ?? true }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool { host?.performDragOperation?(sender) ?? false }
}

/// `WKUserContentController` retiene a su gestor: con uno débil no hay ciclo y la página se libera con su dueño.
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) { target?.userContentController(c, didReceive: message) }
}
