import SwiftUI
import WebKit

/// Tinta y papel: los colores de Kioku en el Mac, adaptados al contraste de iOS.
extension Color {
    static let kiokuInk = adaptive(0x2F4B8A, 0x7F9BD6)
    static let kiokuPaper = adaptive(0xF6F1E7, 0x0F0E0C)
    static let kiokuPage = adaptive(0xFBF8F1, 0x181714)
    static let kiokuOnInk = adaptive(0xFFFFFF, 0x0C1220)

    private static func adaptive(_ light: Int, _ dark: Int) -> Color {
        Color(uiColor: UIColor { traits in
            let rgb = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat(rgb >> 16) / 255, green: CGFloat(rgb >> 8 & 255) / 255,
                           blue: CGFloat(rgb & 255) / 255, alpha: 1)
        })
    }
}

/// El Kio de Mac que hay que dibujar, si se conoce (lo pone `MainTabView`; sin él, antes de emparejar, se ve el sello).
private struct KioLookKey: EnvironmentKey { static let defaultValue: KioLookModel? = nil }
extension EnvironmentValues {
    var kioLook: KioLookModel? {
        get { self[KioLookKey.self] }
        set { self[KioLookKey.self] = newValue }
    }
}

/// Kio. Con el Mac emparejado se ve como se eligió en el escritorio (mismo diseño, forma y color, en 3D si es el
/// Clásico) y algo animado; si aún no se sabe, no hay conexión o la página no carga, el sello en reposo de
/// companion/character.json. Solo se anima mientras está visible. `state`: «idle», «thinking»…
/// `interactive`: se le puede tocar (la cabeza sigue al dedo y reacciona al soltar). Solo donde no hay un botón debajo:
/// un Kio tocable se queda con los toques.
struct KioMark: View {
    @Environment(\.kioLook) private var looks
    var state = "idle"
    var interactive = false

    var body: some View {
        if let looks {
            LiveKioMark(looks: looks, state: state, interactive: interactive)
        } else {
            SealMark().accessibilityHidden(true)
        }
    }
}

/// Aparte de `KioMark` para que observe al modelo: el diseño llega después de que se pinte la pantalla, y sin observarlo
/// los Kio que ya estaban a la vista (Hoy, la captura rápida) se quedaban con el sello.
private struct LiveKioMark: View {
    @ObservedObject var looks: KioLookModel
    let state: String
    let interactive: Bool
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var webReady = false
    @State private var gaveUp = false

    var body: some View {
        ZStack {
            // El sello solo si aún no se sabe qué Kio es; si se sabe, nada hasta que el bueno esté pintado (sin parpadeos).
            // Si pasado un rato la página no ha cargado, el sello, para no dejar el hueco vacío.
            SealMark().opacity(!webReady && (looks.look == nil || gaveUp) ? 1 : 0)
            if phase == .active, let look = looks.look, let url = looks.pageURL {
                KioWebFace(url: url, look: look, state: state, animated: !reduceMotion && look.animation, interactive: interactive, ready: $webReady)
                    .opacity(webReady ? 1 : 0)
            }
        }
        .animation(.easeOut(duration: 0.25), value: webReady)
        .animation(.easeOut(duration: 0.25), value: gaveUp)
        .task(id: webReady) {
            gaveUp = false
            guard !webReady else { return }
            // Más que el tope de 4 s con el que la página espera al Kio en 3D.
            try? await Task.sleep(for: .seconds(6))
            if !Task.isCancelled { gaveUp = true }
        }
        .accessibilityHidden(true)
        .onChange(of: phase) { _, now in if now != .active { webReady = false } }
        .onChange(of: looks.look) { _, _ in webReady = false }
    }
}

/// La página de Kio dentro de un WKWebView transparente: solo ve esa página del Mac emparejado, no recibe toques salvo
/// que sea `interactive`, y no guarda nada. Hasta que está pintada, `ready` sigue en falso y se ve el sello.
private struct KioWebFace: UIViewRepresentable {
    let url: URL
    let look: KioLook
    let state: String
    let animated: Bool
    let interactive: Bool
    @Binding var ready: Bool
    @Environment(\.colorScheme) private var scheme

    func makeCoordinator() -> Coordinator { Coordinator(url: url) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.add(WeakHandler(context.coordinator), name: "kioFloat")
        let web = WKWebView(frame: .zero, configuration: configuration)
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.scrollView.isScrollEnabled = false
        web.isUserInteractionEnabled = interactive
        web.isMultipleTouchEnabled = false
        web.navigationDelegate = context.coordinator
        context.coordinator.web = web
        web.load(URLRequest(url: url))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        web.isUserInteractionEnabled = interactive
        context.coordinator.onReady = { ready = true }
        context.coordinator.apply(look: look, state: state, animated: animated, theme: scheme == .dark ? "dark" : "light")
    }

    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        web.stopLoading()
        web.configuration.userContentController.removeScriptMessageHandler(forName: "kioFloat")
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        let url: URL
        weak var web: WKWebView?
        var onReady: () -> Void = {}
        private var pageReady = false
        private var look: KioLook?
        private var state = "idle"
        private var animated = true
        private var theme = "dark"
        private var sent: String?
        private var announced = false
        /// El diseño tiene bot 3D (la página avisa «png» al empezar y «fur» al estar en 3D): se espera al 3D, con un tope.
        private var waitingForFur = false

        init(url: URL) { self.url = url }

        func apply(look: KioLook, state: String, animated: Bool, theme: String) {
            self.look = look; self.state = state; self.animated = animated; self.theme = theme
            push()
        }

        private func js(_ object: Any) -> String {
            guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.fragmentsAllowed]), let text = String(data: data, encoding: .utf8) else { return "null" }
            return text
        }

        private func push() {
            guard pageReady, let look, let web else { return }
            let key = "\(look.appearance)|\(look.furShape)|\(look.furColor)|\(animated)|\(theme)|\(state)"
            guard key != sent else { return }
            sent = key
            let config: [String: Any] = ["appearance": look.appearance, "animation": animated, "shape": look.furShape, "color": look.furColor, "theme": theme]
            web.evaluateJavaScript("window.kioFloat.configure(\(js(config))); window.kioFloat.set(\(js(state)), null)", completionHandler: nil)
            if !announced {
                announced = true
                // Sin bot 3D basta un momento para que cargue su imagen; con él se espera a que esté en 3D (tope de 4 s, y
                // entonces se ve la imagen: sin GPU no habrá otra cosa).
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) { [weak self] in
                    guard let self, !self.waitingForFur else { return }
                    self.onReady()
                }
                DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in self?.onReady() }
            }
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let body = message.body as? [String: Any] else { return }
            if let render = body["render"] as? String {
                if render == "png" { waitingForFur = true }
                if render == "fur" { waitingForFur = false; DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in self?.onReady() } }
                return
            }
            // Le han tocado: un golpecito de vibración suave.
            if body["tap"] as? Bool == true { UIImpactFeedbackGenerator(style: .light).impactOccurred(); return }
            guard body["ready"] as? Bool == true else { return }
            pageReady = true
            push()
        }

        // Solo esa página: nada más se abre aquí.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
            let target = action.request.url
            decisionHandler(target?.scheme == "https" && target?.host == url.host && target?.path == url.path ? .allow : .cancel)
        }
    }
}

/// `WKUserContentController` retiene a su gestor: con uno débil no hay ciclo y la página se libera con su dueño.
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) { target?.userContentController(c, didReceive: message) }
}

/// Sello en reposo de companion/character.json. Solo parpadea mientras está visible.
private struct SealMark: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var phase
    @State private var blinking = false

    var body: some View {
        GeometryReader { proxy in
            let size = min(proxy.size.width, proxy.size.height)
            ZStack {
                RoundedRectangle(cornerRadius: size * 0.86 * 0.26, style: .circular)
                    .fill(Color.kiokuInk)
                    .frame(width: size * 0.86, height: size * 0.86)
                HStack(spacing: size * 0.19) {
                    ForEach(0..<2, id: \.self) { _ in
                        Capsule().fill(Color.kiokuOnInk)
                            .frame(width: size * 0.15, height: size * (blinking ? 0.03 : 0.25))
                    }
                }
                .offset(y: -size * 0.03)
            }
            .frame(width: proxy.size.width, height: proxy.size.height)
        }
        .accessibilityHidden(true)
        .task(id: !reduceMotion && phase == .active) {
            blinking = false
            guard !reduceMotion, phase == .active else { return }
            do {
                while !Task.isCancelled {
                    try await Task.sleep(for: .seconds(4.2))
                    withAnimation(.easeIn(duration: 0.07)) { blinking = true }
                    try await Task.sleep(for: .milliseconds(70))
                    withAnimation(.easeOut(duration: 0.07)) { blinking = false }
                }
            } catch { blinking = false }
        }
    }
}

extension View {
    /// Columna centrada de ancho legible: en un iPad, los textos y botones no se estiran de borde a borde.
    func readableColumn() -> some View {
        frame(maxWidth: 560).frame(maxWidth: .infinity)
    }
}
