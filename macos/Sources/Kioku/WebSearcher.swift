import AppKit
import KiokuKit
import WebKit

/// Busca en la web con una vista oculta, como lo haría una persona en Safari: sin cuenta ni clave. Cada búsqueda usa una
/// vista nueva y sin datos guardados. Si un buscador pide comprobar que no es un robot, no se intenta saltar: se deja
/// descansar un rato y se prueba el otro.
@MainActor
final class WebSearcher {
    private struct Engine {
        let name, host, url, read: String
    }

    private static let engines = [
        Engine(name: "DuckDuckGo", host: "duckduckgo.com", url: "https://duckduckgo.com/?q=", read: """
        [...document.querySelectorAll('article[data-testid="result"]')].map(a => ({
          title: a.querySelector('h2')?.innerText ?? '', url: a.querySelector('h2 a')?.href ?? '',
          snippet: a.querySelector('[data-result="snippet"]')?.innerText ?? '' }))
        """),
        Engine(name: "Bing", host: "bing.com", url: "https://www.bing.com/search?q=", read: """
        [...document.querySelectorAll('li.b_algo')].map(a => {
          let url = a.querySelector('h2 a')?.href ?? '';
          try {
            const u = new URL(url).searchParams.get('u');
            if (u?.startsWith('a1')) url = new TextDecoder().decode(Uint8Array.from(atob(u.slice(2).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)));
          } catch {}
          return { title: a.querySelector('h2')?.innerText ?? '', url, snippet: a.querySelector('.b_caption p, p')?.innerText ?? '' };
        })
        """),
    ]
    private static let perEngine: TimeInterval = 7
    private static let rest: TimeInterval = 600
    private var restingUntil: [String: Date] = [:]

    func search(_ query: String) async -> SearchResult? {
        for engine in Self.engines where (restingUntil[engine.name] ?? .distantPast) < Date() {
            let hits = await run(engine, query)
            if !hits.isEmpty { return SearchResult(engine: engine.name, hits: hits) }
        }
        return nil
    }

    private func run(_ engine: Engine, _ query: String) async -> [SearchHit] {
        guard let q = query.addingPercentEncoding(withAllowedCharacters: .alphanumerics), let url = URL(string: engine.url + q) else { return [] }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.mediaTypesRequiringUserActionForPlayback = .all
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        let guardian = StayOn(host: engine.host)
        let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 1200, height: 900), configuration: config)
        web.navigationDelegate = guardian
        defer { web.stopLoading(); web.navigationDelegate = nil }
        web.load(URLRequest(url: url, timeoutInterval: Self.perEngine))
        let deadline = Date().addingTimeInterval(Self.perEngine)
        var last = 0
        while Date() < deadline {
            try? await Task.sleep(nanoseconds: 200_000_000)
            if guardian.failed { return [] }
            guard let rows = try? await web.evaluateJavaScript("document.readyState === 'loading' ? [] : \(engine.read)") as? [[String: Any]] else { continue }
            let hits = rows.compactMap { r -> SearchHit? in
                guard let url = r["url"] as? String, url.hasPrefix("http"), let title = r["title"] as? String, !title.isEmpty else { return nil }
                return SearchHit(title: title, url: url, snippet: r["snippet"] as? String ?? "")
            }
            // Dos lecturas iguales: la lista ya no está creciendo.
            if !hits.isEmpty && hits.count == last { return hits }
            last = hits.count
            if hits.isEmpty, await asksForHuman(web) { restingUntil[engine.name] = Date().addingTimeInterval(Self.rest); return [] }
        }
        return []
    }

    private func asksForHuman(_ web: WKWebView) async -> Bool {
        let js = "!!document.querySelector('.anomaly-modal__modal, #b_captcha, .b_captcha, iframe[src*=\"captcha\"], iframe[src*=\"challenges.cloudflare.com\"]')"
        return (try? await web.evaluateJavaScript(js)) as? Bool ?? false
    }
}

/// La vista oculta no sale del buscador.
private final class StayOn: NSObject, WKNavigationDelegate {
    private let host: String
    private(set) var failed = false
    init(host: String) { self.host = host }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let frame = action.targetFrame else { return decisionHandler(.cancel) }
        guard frame.isMainFrame else { return decisionHandler(.allow) }
        let h = action.request.url?.host ?? ""
        decisionHandler(action.request.url?.scheme == "https" && (h == host || h.hasSuffix("." + host)) ? .allow : .cancel)
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed = true }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { failed = true }
}
