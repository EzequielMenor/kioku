import Foundation

/// Kio en números: port línea a línea de `companion/overlay/face.py` (y de `web/src/companion-face.ts`), leído de
/// `companion/character.json`. Calcula cada fotograma; la app solo lo pinta con CoreGraphics. Si cambias uno, cambia el otro.
public struct RGB: Equatable {
    public var r, g, b: Double
    public init(_ r: Double, _ g: Double, _ b: Double) { self.r = r; self.g = g; self.b = b }
    public init(hex: String) {
        var h = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        if h.count == 3 { h = h.map { "\($0)\($0)" }.joined() }
        let v = UInt32(h, radix: 16) ?? 0
        self.init(Double((v >> 16) & 0xff) / 255, Double((v >> 8) & 0xff) / 255, Double(v & 0xff) / 255)
    }
}

public struct KioDecal: Decodable {
    public enum Kind: String, Decodable { case ellipse, ring, roundRect, polygon, curve }
    public let kind: Kind
    public let color: String
    public let shade: String?
    public let stroke: Double?
    public let p: [Double]
}

public struct KioDesign: Decodable {
    struct Eyes: Decodable {
        let w, h, y, gap: Double?
        let brow: String?
        let art, iris: [KioDecal]?
    }
    /// Solo web y Mac: el Clásico se pinta con el bot 3D de pelo (forma y color por defecto aquí; el usuario elige los suyos).
    struct Fur: Decodable { let shape, color: String? }
    let accent, ink, glow, idleStyle, effect: String?
    let fur: Fur?
    let inset, radius: Double?
    let expand: Bool?
    let shell: KioDecal?
    let hideBody: Bool?
    let eyes: Eyes?
    let behind, details, signals: [KioDecal]?
}

public struct CharacterSpec {
    public struct State {
        public let open, arc, tilt, raise: Double
        public let look: (Double, Double)
        public let motion: String
        public let badge: String?
        public let tone: String
        public let body: String
        public let blink: Bool
    }
    public let inset, radius: Double
    public let eyeGap, eyeY, eyeW, eyeH, travel: Double
    public let blinkEvery, blinkJitter, blinkDuration: Double
    public let ease: Double
    public let palettes: [String: [String: String]]
    public let states: [String: State]
    /// Variantes de «pensando» según la actividad, y «doze» (dormido).
    public let gestures: [String: State]
    let designs: [String: KioDesign]

    public init(json j: JSON, designs: [String: KioDesign] = [:]) throws {
        guard let states = j["states"].object, !states.isEmpty else { throw KiokuError("character.json sin estados") }
        inset = j["body"]["inset"].double ?? 0.07
        radius = j["body"]["radius"].double ?? 0.26
        eyeGap = j["eyes"]["gap"].double ?? 0.34
        eyeY = j["eyes"]["y"].double ?? 0.47
        eyeW = j["eyes"]["w"].double ?? 0.15
        eyeH = j["eyes"]["h"].double ?? 0.25
        travel = j["eyes"]["travel"].double ?? 0.07
        blinkEvery = j["blink"]["every"].double ?? 4.2
        blinkJitter = j["blink"]["jitter"].double ?? 2.6
        blinkDuration = j["blink"]["duration"].double ?? 0.14
        ease = j["ease"].double ?? 9
        palettes = (j["palette"].object ?? [:]).mapValues { ($0.object ?? [:]).compactMapValues { $0.string } }
        func read(_ s: JSON) -> State {
            State(open: s["open"].double ?? 1, arc: s["arc"].double ?? 0, tilt: s["tilt"].double ?? 0, raise: s["raise"].double ?? 0,
                              look: (s["look"][0].double ?? 0, s["look"][1].double ?? 0), motion: s["motion"].string ?? "none",
                              badge: s["badge"].string, tone: s["tone"].string ?? "accent", body: s["body"].string ?? "accent", blink: s["blink"].bool)
        }
        self.states = states.mapValues(read)
        gestures = (j["gestures"].object ?? [:]).mapValues(read)
        self.designs = designs
    }

    public init(contentsOf url: URL, designsAt: URL? = nil) throws {
        guard let j = JSON.parse(try Data(contentsOf: url)) else { throw KiokuError("character.json no es JSON") }
        let designs = designsAt.flatMap { try? JSONDecoder().decode([String: KioDesign].self, from: Data(contentsOf: $0)) } ?? [:]
        try self.init(json: j, designs: designs)
    }

    public func color(_ name: String, theme: String) -> RGB {
        RGB(hex: palettes[theme]?[name] ?? palettes["dark"]?[name] ?? "#7f9bd6")
    }
}

/// Transformación del cuerpo: (dx, dy, sx, sy) en fracciones del lado.
public func kioMotion(_ name: String, t: Double, since: Double) -> (dx: Double, dy: Double, sx: Double, sy: Double) {
    let tau = t - since
    switch name {
    case "breathe": return (0, 0, 1, 1 + 0.014 * sin(t * 1.7))
    case "lean": return (0, -0.02, 1.03, 1.03 + 0.008 * sin(t * 3))
    case "orbit": return (0, 0.006 * sin(t * 2.4), 1, 1)
    case "scribble": return (0.008 * sin(t * 11), 0.006 * sin(t * 5), 1, 1)
    case "doze": return (0, 0, 1 + 0.012 * sin(t * 0.9), 1 - 0.03 + 0.022 * sin(t * 0.9))
    case "talk": return (0, -0.012 * abs(sin(t * 7)), 1, 1)
    case "nudge":
        let p = tau.truncatingRemainder(dividingBy: 2.6) / 0.36
        return (0, p < 1 ? -0.06 * sin(p * .pi) : 0, 1, 1)
    case "bounce": return (0, -0.13 * abs(sin(tau * 8)) * exp(-tau * 2.6), 1, 1)
    case "shake": return (0.06 * sin(tau * 38) * exp(-tau * 4.5), 0, 1, 1)
    default: return (0, 0, 1, 1)
    }
}

/// Hacia dónde miran los ojos en los movimientos que los mueven (-1…1); nil si el movimiento no los mueve.
public func kioEyes(_ name: String, t: Double, look: (Double, Double)) -> (Double, Double)? {
    switch name {
    case "orbit": return (cos(t * 2.4) * 0.6, -0.55 + sin(t * 2.4) * 0.3)
    case "scan": return (0.85 * sin(t * 2.2), look.1)
    case "lines":
        // Recorre un renglón y vuelve rápido al principio del siguiente.
        let p = (t * 0.8).truncatingRemainder(dividingBy: 1)
        return (p < 0.82 ? -0.7 + 1.4 * p / 0.82 : 0.7 - 1.4 * (p - 0.82) / 0.18, look.1)
    case "scribble": return (look.0 + 0.25 * sin(t * 5), look.1)
    default: return nil
    }
}

/// Envolvente suave (0…1) de la animación periódica de reposo cada ~5,6 s (activa ~2,2 s).
public func kioIdleBurst(_ t: Double) -> (env: Double, phase: Double) {
    let period = 5.6, start = 3.2, duration = 2.2
    let rem = t.truncatingRemainder(dividingBy: period)
    let local = rem < 0 ? rem + period : rem
    if local < start || local > start + duration { return (0, 0) }
    let phase = (local - start) / duration
    return (sin(phase * .pi), phase)
}

/// Transformación viva para los iconos ilustrados según estado, movimiento y estilo de reposo.
public func kioIconMotion(state: String, motionName: String, idleStyle: String, t: Double, since: Double) -> (dx: Double, dy: Double, sx: Double, sy: Double, rot: Double, idleBurst: Double, idlePhase: Double, cadence: Double) {
    let tau = max(0, t - since)
    var dx = 0.0, dy = 0.0, sx = 1.0, sy = 1.0, rot = 0.0, idleBurst = 0.0, idlePhase = 0.0, cadence = 0.0
    if state == "quiet" || motionName == "none" { return (dx, dy, sx, sy, rot, idleBurst, idlePhase, cadence) }
    switch motionName {
    case "lean":
        let pulse = abs(sin(t * 3.8))
        dy = -0.028 - 0.015 * pulse
        sx = 1.03 - 0.018 * sin(t * 3.8)
        sy = 1.03 + 0.022 * sin(t * 3.8)
        rot = -0.05 + 0.032 * sin(t * 3.8)
    case "orbit":
        dx = 0.024 * sin(t * 2.2)
        dy = -0.035 + 0.028 * sin(t * 4.4)
        sx = 1 + 0.02 * sin(t * 2.2)
        sy = 1 + 0.02 * cos(t * 2.2)
        rot = 0.075 * sin(t * 2.2)
    case "scan":
        dx = 0.038 * sin(t * 2.6)
        dy = -0.022 + 0.01 * cos(t * 5.2)
        sx = 1.01; sy = 1.01
        rot = 0.09 * sin(t * 2.6)
    case "lines":
        let p = (t * 0.8).truncatingRemainder(dividingBy: 1)
        let sweep = p < 0.82 ? -1 + (2 * p) / 0.82 : 1 - (2 * (p - 0.82)) / 0.18
        dx = 0.026 * sweep
        dy = 0.01 * sin(t * 4.2)
        rot = 0.045 * sweep
    case "scribble":
        dx = 0.018 * sin(t * 12)
        dy = 0.012 * cos(t * 9)
        sx = 1.015; sy = 0.99
        rot = -0.06 + 0.045 * sin(t * 12)
    case "talk":
        cadence = 0.55 * abs(sin(t * 7.2)) + 0.45 * abs(sin(t * 11.4 + 0.8))
        dy = -0.045 * cadence
        sx = 1.02 - 0.035 * cadence
        sy = 0.985 + 0.055 * cadence
        rot = 0.055 * sin(t * 4.6)
    case "doze":
        let s = sin(t * 1.1)
        dy = 0.035 - 0.008 * s
        sx = 1.04 - 0.02 * s
        sy = 0.94 + 0.03 * s
        rot = 0.08 + 0.055 * s
    case "nudge":
        let p = tau.truncatingRemainder(dividingBy: 2.4) / 0.42
        let hop = p < 1 ? sin(p * .pi) : 0
        dy = -0.065 * hop
        sx = 1 - 0.03 * hop
        sy = 1 + 0.045 * hop
        rot = 0.07 * hop * sin(p * .pi * 2)
    case "bounce":
        let decay = exp(-tau * 2.5)
        let hop = abs(sin(tau * 8.2)) * decay
        dy = -0.11 * hop
        sx = 1 - 0.04 * hop
        sy = 1 + 0.07 * hop
        rot = 0.08 * sin(tau * 9) * decay
    case "shake":
        let decay = exp(-tau * 4.2)
        dx = 0.06 * sin(tau * 36) * decay
        rot = 0.1 * sin(tau * 36) * decay
    default:
        let b = sin(t * 1.8)
        dy = -0.012 * b
        sx = 1 - 0.008 * b
        sy = 1 + 0.014 * b
        let burst = kioIdleBurst(t)
        idleBurst = burst.env; idlePhase = burst.phase
        if idleBurst > 0 {
            let w = idleBurst
            switch idleStyle {
            case "bounce":
                let hop = abs(sin(idlePhase * .pi * 2)) * w
                dy -= 0.055 * hop
                sx += 0.035 * (1 - hop) * w - 0.025 * hop
                sy += 0.045 * hop - 0.02 * (1 - hop) * w
                rot += 0.06 * sin(idlePhase * .pi * 2) * w
            case "float":
                dy -= 0.045 * w
                dx += 0.022 * sin(idlePhase * .pi * 2) * w
                rot += 0.065 * sin(idlePhase * .pi * 2) * w
                sx += 0.02 * w; sy += 0.02 * w
            case "glint":
                rot += 0.11 * sin(idlePhase * .pi * 2) * w
                dy -= 0.018 * w; sx += 0.02 * w; sy += 0.02 * w
            case "twinkle":
                rot += 0.095 * sin(idlePhase * .pi * 3) * w
                dy -= 0.028 * abs(sin(idlePhase * .pi * 2)) * w
                sx += 0.025 * w; sy += 0.025 * w
            case "glow":
                dy -= 0.032 * w; sx += 0.045 * w; sy += 0.045 * w
                rot += 0.04 * sin(idlePhase * .pi * 2) * w
            case "wiggle":
                rot += 0.14 * sin(idlePhase * .pi * 4) * w
                dy -= 0.025 * abs(sin(idlePhase * .pi * 2)) * w
                sx += 0.02 * w; sy += 0.02 * w
            default: break
            }
        }
    }
    return (dx, dy, sx, sy, rot, idleBurst, idlePhase, cadence)
}

/// Lo que hay que pintar en un fotograma, en píxeles de un lienzo de lado `size` con el eje y hacia abajo.
public struct FaceFrame {
    public struct Eye { public let cx, cy, w, h, rotation: Double; public let arc: Bool }
    public struct Signal { public let decal: KioDecal; public let alpha: Double }
    public let size: Double
    public let appearance, state: String
    public let gesture: String?
    public let body: RGB
    public let ink: RGB
    public let paper, accent: RGB
    public let glow: RGB?
    public let idleStyle: String
    public let effect: String?
    public let expand: Bool
    /// Transformación del cuerpo alrededor de su base: traslación (dx, dy) y escala (sx, sy).
    public let dx, dy, sx, sy: Double
    public let iconDx, iconDy, iconSx, iconSy, iconRot, idleBurst, idlePhase, cadence: Double
    public let inset, side, cornerRadius: Double
    public let eyes: [Eye]
    public let eyeLineWidth: Double
    public let behind, details: [KioDecal]
    public let signals: [Signal]
    public let spread, decorationAlpha: Double
    public let shell: KioDecal?
    public let hideBody, shadeShell: Bool
    public let eyeArt, iris: [KioDecal]
    public let brow: RGB?
    public let lookX, lookY, interest: Double
    public let time: Double
    public let reducedMotion: Bool
    public let badge: String?
    public let badgeTone: RGB
    public let badgeInk: RGB
    public let badgeTime: Double
}

public final class Face {
    public let spec: CharacterSpec
    public var theme: String
    public var reducedMotion: Bool
    public var appearance = "classic" {
        didSet { if oldValue != appearance { pose = nil } }
    }
    public private(set) var state = "idle"
    private var since = 0.0
    private var pose: [String: Double]? = nil
    private var mix: RGB? = nil
    private var last = 0.0
    private var design: KioDesign? { spec.designs[appearance] }
    /// ¿Este diseño se pinta (en la web y en el Kio flotante del Mac) con el bot 3D de pelo? Aquí queda su PNG de respaldo.
    public var usesFur: Bool { design?.fur != nil }
    public var bodyInset: Double { design?.inset ?? spec.inset }
    public var bodyRadius: Double { design?.radius ?? spec.radius }
    private static let expansion = ["listening": 1.03, "thinking": 1.12, "responding": 1.06, "quiet": 0.79]
    private static let signalSpeed = ["listening": 4.0, "thinking": 7.0, "responding": 13.0]
    private var nextBlink: Double
    private var blinkAt = -1.0
    private let random: () -> Double
    private var sp: CharacterSpec.State { spec.gestures[gesture ?? ""] ?? spec.states[state] ?? spec.states["idle"]! }
    /// Variante en uso: la actividad mientras piensa, o dormido.
    public private(set) var gesture: String? = nil
    /// Punto al que mira (-1…1 en cada eje) cuando descansa o escucha: el cursor cercano o lo que escribes.
    public var gaze: (x: Double, y: Double)? = nil
    /// Interés: el ratón encima o un archivo acercándose. 0…1.
    public var interest = 0.0
    /// Lo llevas cogido: se estira.
    public var held = false
    private var landedAt = -10.0

    public init(spec: CharacterSpec, theme: String = "dark", reducedMotion: Bool = false, random: @escaping () -> Double = { Double.random(in: 0..<1) }) {
        self.spec = spec
        self.theme = theme
        self.reducedMotion = reducedMotion
        self.random = random
        nextBlink = 2 + random() * 2
    }

    /// Lo sueltas: aterriza con un pequeño rebote.
    public func land(t: Double) { held = false; landedAt = t }

    @discardableResult
    public func set(_ newState: String, activity: String? = nil, t: Double) -> Bool {
        guard spec.states[newState] != nil else { return false }
        let g = (newState == "thinking" && activity != "doze") || (newState == "idle" && activity == "doze") ? activity.flatMap { spec.gestures[$0] == nil ? nil : $0 } : nil
        guard newState != state || g != gesture else { return false }
        gesture = g
        state = newState
        since = t
        return true
    }

    /// ¿Necesita fotogramas continuos? En concentración se queda quieto.
    public var animated: Bool { !reducedMotion && sp.motion != "none" }
    /// Cadencia de repintado: dormido, casi nada; en reposo, despacio salvo que parpadee o se mueva; trabajando, fluido.
    public var interval: TimeInterval {
        if gesture == "doze" { return settled ? 0.25 : 0.033 }
        return state == "idle" && settled && blinkAt < 0 ? 0.1 : 0.033
    }
    /// La pose ya llegó a su sitio y no hay rebote en marcha.
    private var settled = true

    public func frame(size S: Double, t: Double) -> FaceFrame {
        let sp = self.sp
        // Solo mira a su alrededor cuando no está ocupado en otra cosa.
        let free = gesture == nil && ["idle", "listening", "awaiting_confirmation"].contains(state) && !reducedMotion
        let look = free ? gaze ?? sp.look : sp.look
        let keen = free ? interest : 0
        let design = self.design
        let spread = design?.expand == true ? Self.expansion[state] ?? 0.9 : 1
        let target: [String: Double] = ["open": sp.open + 0.16 * keen, "arc": sp.arc, "tilt": sp.tilt, "raise": sp.raise,
                                        "lookX": look.0, "lookY": look.1, "stretch": held && !reducedMotion ? 1 : 0, "spread": spread]
        let accent = sp.body == "accent" ? design?.accent : nil
        let targetMix = accent.map { RGB(hex: $0) } ?? spec.color(sp.body, theme: theme)
        let dt = last > 0 ? min(0.1, max(0, t - last)) : 0
        last = t
        if pose == nil || reducedMotion {
            pose = target
            mix = targetMix
        } else if var p = pose, let m = mix {
            let k = 1 - exp(-spec.ease * dt)
            for (key, v) in target { p[key] = (p[key] ?? v) + (v - (p[key] ?? v)) * k }
            pose = p
            mix = RGB(m.r + (targetMix.r - m.r) * k, m.g + (targetMix.g - m.g) * k, m.b + (targetMix.b - m.b) * k)
        }
        let p = pose!
        settled = t - landedAt > 1 && target.allSatisfy { abs((p[$0.key] ?? $0.value) - $0.value) < 0.01 }

        var lid = 1.0
        if sp.blink && !reducedMotion {
            if blinkAt < 0 && t > nextBlink { blinkAt = t }
            if blinkAt >= 0 {
                let q = (t - blinkAt) / spec.blinkDuration
                if q >= 1 {
                    blinkAt = -1
                    nextBlink = t + spec.blinkEvery + (random() - 0.5) * spec.blinkJitter
                } else {
                    lid = 0.12 + 0.88 * abs(cos(q * .pi))
                }
            }
        } else {
            blinkAt = -1
        }

        let mo = reducedMotion ? (dx: 0.0, dy: 0.0, sx: 1.0, sy: 1.0) : kioMotion(sp.motion, t: t, since: since)
        var lookX = p["lookX"]!, lookY = p["lookY"]!, open = p["open"]!
        if !reducedMotion {
            if let eyes = kioEyes(sp.motion, t: t, look: (lookX, lookY)) { (lookX, lookY) = eyes }
            if sp.motion == "talk" { open *= 1 + 0.1 * sin(t * 9) }
            if sp.motion == "breathe" && gaze == nil { lookX += 0.35 * sin(t * 0.37) * max(0, sin(t * 0.11)) }
        }

        // Cogido se estira; al soltarlo se aplasta y rebota una vez.
        let hold = p["stretch"] ?? 0
        let since = t - landedAt
        let squash = reducedMotion || since > 1 ? 0 : 0.12 * exp(-since * 6) * cos(since * 18)

        let inset = S * bodyInset
        let side = S - inset * 2
        let eyeSpec = design?.eyes
        let ew = S * (eyeSpec?.w ?? spec.eyeW)
        let eh = max(S * 0.03, S * (eyeSpec?.h ?? spec.eyeH) * open * lid)
        let cy = S * (eyeSpec?.y ?? spec.eyeY) + lookY * S * spec.travel
        let eyes = [-1.0, 1.0].map { s -> FaceFrame.Eye in
            let cx = S / 2 + s * (S * (eyeSpec?.gap ?? spec.eyeGap)) / 2 + lookX * S * spec.travel
            let ey = cy - (s == 1 ? p["raise"]! * S : 0)
            return FaceFrame.Eye(cx: cx, cy: ey, w: ew, h: eh, rotation: s * p["tilt"]!, arc: p["arc"]! > 0.5)
        }
        let badgeInk = spec.color("ink", theme: theme)
        let ink = design?.ink.map { RGB(hex: $0) } ?? badgeInk
        let signals = Self.signalSpeed[state].map { speed in
            (design?.signals ?? []).enumerated().map { i, decal in
                FaceFrame.Signal(decal: decal, alpha: reducedMotion ? 0.75 : 0.28 + 0.72 * max(0, sin(t * speed - Double(i) * 1.35)))
            }
        } ?? []
        let idleStyle = design?.idleStyle ?? "bounce"
        let im = reducedMotion ? (dx: 0.0, dy: 0.0, sx: 1.0, sy: 1.0, rot: 0.0, idleBurst: 0.0, idlePhase: 0.0, cadence: 0.0)
            : kioIconMotion(state: state, motionName: sp.motion, idleStyle: idleStyle, t: t, since: since)
        let holdFactorX = 1 - 0.07 * hold + squash
        let holdFactorY = 1 + 0.1 * hold - squash
        return FaceFrame(size: S, appearance: appearance, state: state, gesture: gesture, body: mix!, ink: ink,
                         paper: spec.color("paper", theme: theme), accent: spec.color("accent", theme: theme),
                         glow: (design?.glow ?? design?.accent).map { RGB(hex: $0) }, idleStyle: idleStyle,
                         effect: design?.effect, expand: design?.expand == true,
                         dx: mo.dx, dy: mo.dy, sx: mo.sx * holdFactorX, sy: mo.sy * holdFactorY,
                         iconDx: im.dx, iconDy: im.dy, iconSx: im.sx * holdFactorX, iconSy: im.sy * holdFactorY,
                         iconRot: im.rot, idleBurst: im.idleBurst, idlePhase: im.idlePhase, cadence: im.cadence,
                         inset: inset, side: side, cornerRadius: side * bodyRadius, eyes: eyes, eyeLineWidth: S * 0.055,
                         behind: design?.behind ?? [], details: design?.details ?? [], signals: signals,
                         spread: p["spread"]!, decorationAlpha: state == "quiet" ? 0.45 : 1,
                         shell: design?.shell, hideBody: design?.hideBody == true, shadeShell: sp.body == "accent",
                         eyeArt: eyeSpec?.art ?? [], iris: eyeSpec?.iris ?? [], brow: eyeSpec?.brow.map { RGB(hex: $0) },
                         lookX: lookX, lookY: lookY, interest: keen, time: t, reducedMotion: reducedMotion,
                         badge: sp.badge, badgeTone: spec.color(sp.tone, theme: theme), badgeInk: badgeInk, badgeTime: reducedMotion ? 0.3 : t)
    }
}
