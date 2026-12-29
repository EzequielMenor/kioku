import AppKit
import KiokuKit
import WebKit

/// Busca en DuckDuckGo con una vista oculta, como lo haría una persona en Safari: sin cuenta ni clave. Solo trabaja si el
/// usuario lo enciende en Internet. Cada búsqueda usa una vista nueva y sin datos guardados. Si el buscador pide comprobar
/// que no es un robot, no se intenta saltar: se deja descansar un rato y el daemon usa otro servicio.
@MainActor
final class WebSearcher {
    private static let host = "duckduckgo.com"
    private static let read = """
    [...document.querySelectorAll('article[data-testid="result"]')].map(a => ({
      title: a.querySelector('h2')?.innerText ?? '', url: a.querySelector('h2 a')?.href ?? '',
      snippet: a.querySelector('[data-result="snippet"]')?.innerText ?? '' }))
    """
    private static let limit: TimeInterval = 10
    private static let rest: TimeInterval = 600
    private var restingUntil = Date.distantPast

    func search(_ query: String) async -> SearchResult? {
        guard restingUntil < Date() else { return nil }
        let hits = await run(query)
        return hits.isEmpty ? nil : SearchResult(engine: "DuckDuckGo", hits: hits)
    }

    private func run(_ query: String) async -> [SearchHit] {
        guard let q = query.addingPercentEncoding(withAllowedCharacters: .alphanumerics), let url = URL(string: "https://\(Self.host)/?q=\(q)") else { return [] }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.mediaTypesRequiringUserActionForPlayback = .all
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        let guardian = StayOn(host: Self.host)
        let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 1200, height: 900), configuration: config)
        web.navigationDelegate = guardian
        defer { web.stopLoading(); web.navigationDelegate = nil }
        web.load(URLRequest(url: url, timeoutInterval: Self.limit))
        let deadline = Date().addingTimeInterval(Self.limit)
        var last = 0
        while Date() < deadline {
            try? await Task.sleep(nanoseconds: 200_000_000)
            if guardian.failed { return [] }
            guard let rows = try? await web.evaluateJavaScript("document.readyState === 'loading' ? [] : \(Self.read)") as? [[String: Any]] else { continue }
            let hits = rows.compactMap { r -> SearchHit? in
                guard let url = r["url"] as? String, url.hasPrefix("http"), let title = r["title"] as? String, !title.isEmpty else { return nil }
                return SearchHit(title: title, url: url, snippet: r["snippet"] as? String ?? "")
            }
            // Dos lecturas iguales: la lista ya no está creciendo.
            if !hits.isEmpty && hits.count == last { return hits }
            last = hits.count
            if hits.isEmpty, await asksForHuman(web) { restingUntil = Date().addingTimeInterval(Self.rest); return [] }
        }
        return []
    }

    private func asksForHuman(_ web: WKWebView) async -> Bool {
        let js = "!!document.querySelector('.anomaly-modal__modal, iframe[src*=\"captcha\"], iframe[src*=\"challenges.cloudflare.com\"]')"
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
