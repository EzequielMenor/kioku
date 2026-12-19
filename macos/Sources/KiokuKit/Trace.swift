import Foundation

/// Lo que Kio hizo de verdad para responder: un paso por herramienta (mismo contrato que `src/assistant/steps.ts`).
public struct Step: Equatable, Identifiable {
    public let id: String
    public let activity: String
    public let label: String
    public let status: String   // running | done | error
    public let error: String?
    public let path: String?
    public let url: String?
    public init?(_ j: JSON) {
        guard let id = j["id"].string, let label = j["label"].string else { return nil }
        self.id = id
        self.label = label
        activity = j["activity"].string ?? ""
        status = j["status"].string ?? "done"
        error = j["error"].string
        path = j["path"].string
        url = j["url"].string
    }
}

/// Tokens que dice el proveedor. Lo que no dice, no está: nunca se estima.
public struct Usage: Equatable {
    public let input, output: Int
    /// De `input`, los que salieron de la caché del proveedor; solo si el proveedor lo dice.
    public let cached: Int?
    public let context, window: Int?
    public init?(_ j: JSON) {
        guard let i = j["input"].int, let o = j["output"].int else { return nil }
        input = i
        output = o
        cached = j["cached"].int
        context = j["context"].int
        window = j["window"].int
    }
    /// Parte de la ventana del modelo ocupada (0…1), solo si se conocen las dos cifras.
    public var fill: Double? {
        guard let context, let window, window > 0 else { return nil }
        return min(1, Double(context) / Double(window))
    }
}

public struct Attachment: Equatable, Identifiable {
    public let id: String
    public let name: String
    public let kind: String   // text | pdf | image | selection
    public init(id: String, name: String, kind: String) { self.id = id; self.name = name; self.kind = kind }
    public init?(_ j: JSON) {
        guard let id = j["id"].string else { return nil }
        self.init(id: id, name: j["name"].string ?? "Adjunto", kind: j["kind"].string ?? "text")
    }
}

public enum Trace {
    /// «812» · «8,2k» · «120k» · «1M»
    private static func pct(_ f: Double) -> String { f > 0 && f < 0.01 ? "<1 %" : "\(Int((f * 100).rounded())) %" }

    /// Texto junto al anillo: «8,3k · <1 %», o «8,3k tokens» sin ventana conocida. Igual que `contextLabel` de la web.
    public static func contextLabel(_ u: Usage) -> String {
        guard let c = u.context else { return "" }
        guard let f = u.fill else { return "\(tokens(c)) tokens" }
        return "\(tokens(c)) · \(pct(f))"
    }

    /// Qué mide el indicador, con las cifras del proveedor. Igual que `contextTip` de la web.
    public static func contextTip(_ u: Usage) -> String {
        guard let c = u.context else { return "" }
        let used: String
        if let f = u.fill, let w = u.window {
            used = "Contexto: la última respuesta de Kio ocupó \(tokens(c)) de \(tokens(w)) tokens (\(f < 0.01 ? "menos del 1 %" : pct(f))) de la ventana del modelo."
        } else {
            used = "Contexto: la última respuesta de Kio ocupó \(tokens(c)) tokens. El proveedor no dice cuántos caben en el modelo."
        }
        var cache = ""
        if let k = u.cached {
            cache = k == 0 ? " En este encargo el modelo leyó \(tokens(u.input)) tokens; ninguno venía de la caché del proveedor."
                : " En este encargo el modelo leyó \(tokens(u.input)) tokens: \(tokens(k)) (\(Int((Double(k) / Double(max(1, u.input)) * 100).rounded())) %) venían de la caché del proveedor, que responde antes."
        }
        return "\(used) Crece con la conversación.\(cache) Si se llena, el modelo olvida el principio o falla: empieza una conversación nueva."
    }

    public static func tokens(_ n: Int) -> String {
        if n < 1000 { return "\(n)" }
        // Redondeo a una décima explícito, igual que en la web: 8.250 → «8,3k» en las dos.
        func tenth(_ x: Double) -> String { String(format: "%.1f", (x * 10).rounded() / 10).replacingOccurrences(of: ".", with: ",").replacingOccurrences(of: ",0", with: "") }
        if n >= 999_500 {
            let m = Double(n) / 1_000_000
            return m < 99.95 ? tenth(m) + "M" : "\(Int(m.rounded()))M"
        }
        let k = Double(n) / 1000
        return k < 99.95 ? tenth(k) + "k" : "\(Int(k.rounded()))k"
    }

    /// «12 s» · «2 min 5 s»
    public static func duration(_ ms: Int) -> String {
        let s = max(0, Int((Double(ms) / 1000).rounded()))
        if s < 60 { return "\(s) s" }
        return s % 60 == 0 ? "\(s / 60) min" : "\(s / 60) min \(s % 60) s"
    }

    /// La línea en que se pliega un trabajo terminado: «3 pasos · 12 s · 8,2k tokens».
    public static func summary(steps: Int, ms: Int?, usage: Usage?) -> String {
        var parts: [String] = []
        if steps > 0 { parts.append("\(steps) \(steps == 1 ? "paso" : "pasos")") }
        if let ms { parts.append(duration(ms)) }
        if let usage { parts.append("\(tokens(usage.input + usage.output)) tokens") }
        return parts.joined(separator: " · ")
    }

    /// Páginas leídas con éxito, una por sitio y dirección: las fuentes de la respuesta.
    public static func sources(_ steps: [Step]) -> [(host: String, url: URL)] {
        var seen: Set<String> = []
        return steps.compactMap { s in
            guard s.status == "done", let raw = s.url, let u = URL(string: raw), ["http", "https"].contains(u.scheme ?? ""), let h = u.host, seen.insert(raw).inserted else { return nil }
            return (h.hasPrefix("www.") ? String(h.dropFirst(4)) : h, u)
        }
    }
}

/// Modelos entre los que se puede elegir desde el chat.
public struct ModelOptions: Equatable {
    public struct Choice: Equatable, Identifiable {
        public let provider, model: String
        public let local: Bool
        public var id: String { "\(provider)/\(model)" }
        public init(provider: String, model: String, local: Bool) { self.provider = provider; self.model = model; self.local = local }
        init?(_ j: JSON) {
            guard let p = j["provider"].string, let m = j["model"].string else { return nil }
            self.init(provider: p, model: m, local: j["local"].bool)
        }
    }
    public struct Group: Equatable, Identifiable {
        public let provider, label: String
        public let local: Bool
        public let note: String?
        public let models: [String]
        public var id: String { provider }
    }
    public let current: Choice?
    public let recents: [Choice]
    public let groups: [Group]

    public init(_ j: JSON) {
        current = Choice(j["current"])
        recents = j["recents"].array.compactMap(Choice.init)
        groups = j["groups"].array.compactMap { g in
            g["provider"].string.map { Group(provider: $0, label: g["label"].string ?? $0, local: g["local"].bool, note: g["note"].string, models: g["models"].array.compactMap { $0.string }) }
        }
    }

    /// Grupos con los modelos que contienen todas las palabras buscadas.
    public func filtered(_ query: String) -> [Group] {
        let words = query.lowercased().split(separator: " ").map(String.init)
        guard !words.isEmpty else { return groups }
        return groups.compactMap { g in
            let hits = g.models.filter { m in words.allSatisfy { "\(g.label) \(m)".lowercased().contains($0) } }
            return hits.isEmpty ? nil : Group(provider: g.provider, label: g.label, local: g.local, note: nil, models: hits)
        }
    }
}
