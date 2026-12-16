import AppKit
import KiokuKit
import SwiftUI

/// Panel transparente, sin marco y que nunca activa la app: Kio flota sobre las ventanas sin robar el foco.
final class FloatingPanel: NSPanel {
    var allowsKey = false
    override var canBecomeKey: Bool { allowsKey }
    override var canBecomeMain: Bool { false }

    init(size: NSSize, allowsKey: Bool = false) {
        self.allowsKey = allowsKey
        super.init(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        level = .floating
        // En todos los escritorios (Spaces) y fuera del ciclo de ventanas. Sin `.fullScreenAuxiliary`: con una app a
        // pantalla completa queda debajo (no tapa vídeos ni juegos) y reaparece al salir.
        collectionBehavior = [.canJoinAllSpaces, .ignoresCycle]
        hidesOnDeactivate = false
        isMovableByWindowBackground = false
        isReleasedWhenClosed = false
        animationBehavior = .none
    }
}

/// Pinta un fotograma de Kio con CoreGraphics (eje y hacia abajo, igual que el canvas y Cairo).
enum KioPainter {
    static func cg(_ c: RGB, _ a: Double = 1) -> CGColor { CGColor(srgbRed: c.r, green: c.g, blue: c.b, alpha: a) }

    static func roundRect(_ ctx: CGContext, _ x: Double, _ y: Double, _ w: Double, _ h: Double, _ r: Double) {
        let rr = min(r, w / 2, h / 2)
        ctx.addPath(CGPath(roundedRect: CGRect(x: x, y: y, width: w, height: h), cornerWidth: rr, cornerHeight: rr, transform: nil))
    }

    static func circle(_ ctx: CGContext, _ x: Double, _ y: Double, _ r: Double) {
        ctx.addArc(center: CGPoint(x: x, y: y), radius: r, startAngle: 0, endAngle: .pi * 2, clockwise: false)
    }

    static func decal(_ motif: KioDecal, in ctx: CGContext, size: Double, fill: RGB? = nil, shaded: Bool = true) {
        let p = motif.p.map { $0 * size }
        guard p.count >= 4 else { return }
        let color = cg(fill ?? RGB(hex: motif.color))
        ctx.beginPath()
        ctx.setFillColor(color)
        switch motif.kind {
        case .ellipse, .ring:
            ctx.addEllipse(in: CGRect(x: p[0], y: p[1], width: p[2], height: p[3]))
            if motif.kind == .ring, p.count == 5 {
                ctx.setStrokeColor(color)
                ctx.setLineWidth(p[4])
                ctx.strokePath()
                return
            }
        case .roundRect:
            roundRect(ctx, p[0], p[1], p[2], p[3], p.count == 5 ? p[4] : 0)
        case .polygon:
            ctx.move(to: CGPoint(x: p[0], y: p[1]))
            for i in stride(from: 2, to: p.count - 1, by: 2) {
                ctx.addLine(to: CGPoint(x: p[i], y: p[i + 1]))
            }
            ctx.closePath()
        case .curve:
            ctx.move(to: CGPoint(x: p[0], y: p[1]))
            for i in stride(from: 2, to: p.count - 5, by: 6) {
                ctx.addCurve(to: CGPoint(x: p[i + 4], y: p[i + 5]),
                             control1: CGPoint(x: p[i], y: p[i + 1]), control2: CGPoint(x: p[i + 2], y: p[i + 3]))
            }
            if let stroke = motif.stroke {
                ctx.setStrokeColor(color)
                ctx.setLineWidth(stroke * size)
                ctx.setLineCap(.round)
                ctx.setLineJoin(.round)
                ctx.strokePath()
                return
            }
            ctx.closePath()
        }
        if shaded, let shade = motif.shade, let bounds = ctx.path?.boundingBox, bounds.height > 0,
           let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: [color, cg(RGB(hex: shade))] as CFArray, locations: [0, 1]) {
            ctx.saveGState()
            ctx.clip()
            ctx.drawLinearGradient(gradient, start: CGPoint(x: 0, y: bounds.minY), end: CGPoint(x: 0, y: bounds.maxY),
                                   options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
            ctx.restoreGState()
        } else {
            ctx.fillPath()
        }
    }

    static func draw(_ f: FaceFrame, in ctx: CGContext) {
        let S = f.size
        ctx.saveGState()
        ctx.translateBy(x: S / 2 + f.dx * S, y: S - f.inset + f.dy * S)
        ctx.scaleBy(x: f.sx, y: f.sy)
        ctx.translateBy(x: -S / 2, y: -(S - f.inset))
        ctx.saveGState()
        ctx.translateBy(x: S / 2, y: S / 2)
        ctx.scaleBy(x: f.spread, y: f.spread)
        ctx.translateBy(x: -S / 2, y: -S / 2)
        ctx.setAlpha(f.decorationAlpha)
        for shape in f.behind { decal(shape, in: ctx, size: S) }
        ctx.restoreGState()
        if let shell = f.shell {
            decal(shell, in: ctx, size: S, fill: f.body, shaded: f.shadeShell)
        } else if !f.hideBody {
            ctx.setFillColor(cg(f.body))
            roundRect(ctx, f.inset, f.inset, f.side, f.side, f.cornerRadius)
            ctx.fillPath()
        }
        ctx.setAlpha(f.decorationAlpha)
        for shape in f.details { decal(shape, in: ctx, size: S) }
        for signal in f.signals {
            ctx.setAlpha(signal.alpha)
            decal(signal.decal, in: ctx, size: S)
        }
        ctx.setAlpha(1)
        for e in f.eyes {
            ctx.saveGState()
            ctx.translateBy(x: e.cx, y: e.cy)
            ctx.rotate(by: e.rotation)
            ctx.setFillColor(cg(f.ink))
            ctx.setStrokeColor(cg(f.ink))
            if let brow = f.brow {
                let y = -e.h / 2 - S * 0.046
                ctx.setStrokeColor(cg(brow))
                ctx.setLineCap(.round)
                ctx.setLineWidth(S * 0.024)
                ctx.move(to: CGPoint(x: -e.w * 0.56, y: y + S * 0.013))
                ctx.addQuadCurve(to: CGPoint(x: e.w * 0.56, y: y + S * 0.013), control: CGPoint(x: 0, y: y - S * 0.031))
                ctx.strokePath()
                ctx.setStrokeColor(cg(f.ink))
            }
            if e.arc {
                ctx.setLineWidth(f.eyeLineWidth)
                ctx.setLineCap(.round)
                ctx.addArc(center: CGPoint(x: 0, y: S * 0.045), radius: e.w * 0.62, startAngle: .pi * 1.12, endAngle: .pi * 1.88, clockwise: false)
                ctx.strokePath()
            } else if !f.eyeArt.isEmpty {
                ctx.translateBy(x: -e.w / 2, y: -e.h / 2)
                ctx.scaleBy(x: e.w, y: e.h)
                for shape in f.eyeArt { decal(shape, in: ctx, size: 1) }
                ctx.translateBy(x: f.lookX * 0.1, y: f.lookY * 0.08)
                for shape in f.iris { decal(shape, in: ctx, size: 1) }
            } else {
                roundRect(ctx, -e.w / 2, -e.h / 2, e.w, e.h, e.w / 2)
                ctx.fillPath()
            }
            ctx.restoreGState()
        }
        ctx.restoreGState()
        if let badge = f.badge { drawBadge(badge, ctx, S, f.badgeTime, f.badgeTone, f.badgeInk) }
    }

    static func drawBadge(_ kind: String, _ ctx: CGContext, _ S: Double, _ t: Double, _ tone: RGB, _ ink: RGB) {
        ctx.saveGState()
        defer { ctx.restoreGState() }
        ctx.setLineCap(.round)
        ctx.setLineJoin(.round)
        if kind == "wave" {
            for i in 0..<2 {
                let phase = (t * 1.6 + Double(i) * 0.5).truncatingRemainder(dividingBy: 1)
                ctx.setStrokeColor(cg(tone, 0.25 + 0.75 * (1 - phase)))
                ctx.setLineWidth(S * 0.035)
                ctx.addArc(center: CGPoint(x: S * 0.9, y: S * 0.5), radius: S * (0.08 + 0.07 * Double(i) + 0.03 * phase), startAngle: -0.7, endAngle: 0.7, clockwise: false)
                ctx.strokePath()
            }
            return
        }
        let cx = S * 0.83, cy = S * 0.17, r = S * 0.155
        let pulse = kind == "question" ? 1 + 0.07 * sin(t * 4) : 1
        ctx.setFillColor(cg(tone))
        circle(ctx, cx, cy, r * pulse)
        ctx.fillPath()
        ctx.setLineWidth(S * 0.04)
        if kind == "dots" {
            for i in 0..<3 {
                ctx.setFillColor(cg(ink, 0.35 + 0.65 * max(0, sin(t * 5 - Double(i) * 0.9))))
                circle(ctx, cx + Double(i - 1) * r * 0.5, cy, r * 0.15)
                ctx.fillPath()
            }
            return
        }
        ctx.setStrokeColor(cg(ink))
        ctx.setFillColor(cg(ink))
        switch kind {
        case "check":
            ctx.move(to: CGPoint(x: cx - r * 0.45, y: cy + r * 0.02))
            ctx.addLine(to: CGPoint(x: cx - r * 0.1, y: cy + r * 0.36))
            ctx.addLine(to: CGPoint(x: cx + r * 0.48, y: cy - r * 0.32))
            ctx.strokePath()
        case "alert":
            ctx.move(to: CGPoint(x: cx, y: cy - r * 0.5))
            ctx.addLine(to: CGPoint(x: cx, y: cy + r * 0.1))
            ctx.strokePath()
            circle(ctx, cx, cy + r * 0.46, r * 0.09)
            ctx.fillPath()
        case "question":
            ctx.addArc(center: CGPoint(x: cx, y: cy - r * 0.2), radius: r * 0.28, startAngle: .pi * 1.05, endAngle: .pi * 2.45, clockwise: false)
            ctx.addLine(to: CGPoint(x: cx, y: cy + r * 0.2))
            ctx.strokePath()
            circle(ctx, cx, cy + r * 0.5, r * 0.09)
            ctx.fillPath()
        default: break
        }
    }
}

/// La vista de Kio: dibuja, recibe solo los clics sobre su cuerpo y gestiona clic, arrastre y clic derecho.
final class KioView: NSView {
    let face: Face
    var charSize: Double = Geometry.char
    var onClick: () -> Void = {}
    var onRightClick: () -> Void = {}
    var onDragStart: () -> Void = {}
    var onDrag: (_ dx: Double, _ dy: Double) -> Void = { _, _ in }
    var onDragEnd: () -> Void = {}
    private var downAt: NSPoint? = nil
    private var dragging = false
    private var timer: Timer? = nil
    private var awakeUntil = 0.0
    /// Sigue el cursor cercano y se duerme. La cara de la cabecera, no.
    var watches = true
    /// Punto de la pantalla al que mirar antes que al cursor (el cuadro donde escribes).
    var focus: () -> NSPoint? = { nil }
    var onFiles: (NSPasteboard) -> Void = { _ in }
    private var base = (state: "idle", activity: nil as String?)
    private var lastUse = KioView.now
    private var offering = false
    static let dozeAfter = 600.0

    init(face: Face) {
        self.face = face
        super.init(frame: .zero)
        wantsLayer = true
        layer?.backgroundColor = .clear
        registerForDraggedTypes(Incoming.types)
    }
    required init?(coder: NSCoder) { fatalError() }

    override var isFlipped: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    static var now: Double { ProcessInfo.processInfo.systemUptime }

    func setState(_ s: String, activity: String? = nil) {
        if s != "idle" { lastUse = KioView.now }
        base = (s, activity)
        apply()
    }

    func setAppearance(_ appearance: String, animation: Bool) {
        let reduced = !animation || Appearance.reduceMotion
        guard face.appearance != appearance || face.reducedMotion != reduced else { return }
        face.appearance = appearance
        face.reducedMotion = reduced
        needsDisplay = true
        wake()
    }

    private func apply() {
        let asleep = watches && base.state == "idle" && KioView.now - lastUse > Self.dozeAfter
        if face.set(base.state, activity: asleep ? "doze" : base.activity, t: KioView.now) { wake() }
    }

    /// Alguien le hace caso: se despierta.
    private func stir() { lastUse = KioView.now; apply() }

    /// Mira el cuadro donde escribes o, si no, el cursor cuando anda cerca.
    private func look() {
        guard watches, let w = window, !face.reducedMotion else { return }
        let c = NSPoint(x: w.frame.midX, y: w.frame.midY), mouse = NSEvent.mouseLocation
        let reach = charSize * 4.5, d = hypot(mouse.x - c.x, mouse.y - c.y)
        if d < charSize * 0.6 { stir() }
        let target = focus() ?? (d < reach ? mouse : nil)
        face.interest = offering ? 1 : d < charSize * 0.55 && face.gesture == nil ? 0.6 : 0
        guard let t = target, face.gesture != "doze" else { face.gaze = nil; return }
        let dx = t.x - c.x, dy = t.y - c.y, n = max(charSize * 1.2, hypot(dx, dy))
        face.gaze = (dx / n, -dy / n)
    }

    /// Repinta con la cadencia del estado; tras un cambio sigue un momento aunque esté quieto (para la transición).
    func wake() {
        awakeUntil = KioView.now + 1.2
        if seen { schedule() }
    }

    /// Con la ventana cerrada, oculta o tapada del todo no se pinta nada; al volver a verse, sigue.
    private var seen: Bool { window?.occlusionState.contains(.visible) ?? false }
    private var watching: NSObjectProtocol?
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let w = watching { NotificationCenter.default.removeObserver(w); watching = nil }
        guard let window else { stop(); return }
        watching = NotificationCenter.default.addObserver(forName: NSWindow.didChangeOcclusionStateNotification, object: window, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { guard let self else { return }; if self.seen { self.wake() } else { self.stop() } }
        }
        wake()
    }

    private func schedule() {
        timer?.invalidate()
        let t = Timer(timeInterval: face.interval, target: self, selector: #selector(tick), userInfo: nil, repeats: true)
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    @objc private func tick() {
        look()
        apply()
        needsDisplay = true
        if !face.animated && KioView.now > awakeUntil { timer?.invalidate(); timer = nil; return }
        if let t = timer, abs(t.timeInterval - face.interval) > 0.001 { schedule() }
    }

    func stop() { timer?.invalidate(); timer = nil }

    override func draw(_ dirtyRect: NSRect) {
        guard let ctx = NSGraphicsContext.current?.cgContext else { return }
        let p = Geometry.pad(charSize)
        ctx.translateBy(x: p, y: p)
        KioPainter.draw(face.frame(size: charSize, t: KioView.now), in: ctx)
    }

    private func bodyContains(_ local: NSPoint) -> Bool {
        Geometry.hit(Geometry.bodyRects(size: charSize, inset: face.bodyInset, radius: face.bodyRadius), local.x, local.y)
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        let local = convert(point, from: superview)
        return bodyContains(local) ? self : nil
    }

    override func mouseDown(with event: NSEvent) {
        downAt = NSEvent.mouseLocation
        dragging = false
    }

    override func mouseDragged(with event: NSEvent) {
        guard let start = downAt else { return }
        let cur = NSEvent.mouseLocation
        let dx = cur.x - start.x, dy = -(cur.y - start.y)  // a coordenadas con y hacia abajo
        if !dragging && Geometry.isDrag(dx: dx, dy: dy) { dragging = true; stir(); face.held = true; wake(); onDragStart() }
        if dragging { onDrag(dx, dy) }
    }

    override func mouseUp(with event: NSEvent) {
        defer { downAt = nil; dragging = false }
        if dragging { face.land(t: KioView.now); wake(); onDragEnd() } else if downAt != nil { onClick() }
    }

    override func rightMouseDown(with event: NSEvent) { onRightClick() }

    // Un archivo encima de Kio: lo mira con interés y, si lo sueltas, abre el chat con él.
    private func offer(_ on: Bool) { offering = on; if on { stir() }; face.interest = on ? 1 : 0; wake() }
    override func draggingEntered(_ i: NSDraggingInfo) -> NSDragOperation {
        guard watches, Incoming.accepts(i.draggingPasteboard) else { return [] }
        offer(true)
        return .copy
    }
    override func draggingUpdated(_ i: NSDraggingInfo) -> NSDragOperation { offering ? .copy : [] }
    override func draggingExited(_ i: NSDraggingInfo?) { offer(false) }
    override func performDragOperation(_ i: NSDraggingInfo) -> Bool {
        offer(false)
        guard Incoming.accepts(i.draggingPasteboard) else { return false }
        onFiles(i.draggingPasteboard)
        return true
    }
}

/// El aviso corto que asoma junto a Kio con el panel cerrado (solo si hay algo que atender).
struct PeekView: View {
    let text: String
    let tone: String   // "", "warn", "bad"
    let action: () -> Void
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let pal = Palette.of(scheme)
        Button(action: action) {
            Text(text)
                .font(.system(size: 12.5))
                .lineLimit(1)
                .foregroundColor(tone == "bad" ? pal.bad : tone == "warn" ? pal.fg : pal.fg2)
                .padding(.horizontal, 12).padding(.vertical, 6)
                .background(BubbleShape(tl: 10, tr: 10, br: 2, bl: 10).fill(pal.raised))
                .overlay(BubbleShape(tl: 10, tr: 10, br: 2, bl: 10)
                    .stroke(tone == "bad" ? pal.bad : tone == "warn" ? pal.warnLine : pal.line2, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .fixedSize()
        .padding(2)
    }
}

/// Kio en el escritorio: su panel, el aviso y la posición (márgenes desde la esquina inferior derecha, en el daemon).
@MainActor
final class KioController {
    let model: AppModel
    let panel: FloatingPanel
    let view: KioView
    let peek: FloatingPanel
    private var peekHost: NSHostingView<PeekView>?
    private(set) var visible = false
    private var dragStart: (x: Double, y: Double)? = nil
    private var dragMargins: (x: Double, y: Double)? = nil
    var onClick: () -> Void = {}
    var onMoved: () -> Void = {}
    private(set) var peekText: String? = nil

    init(model: AppModel, spec: CharacterSpec) {
        self.model = model
        let kioView = KioView(face: Face(spec: spec, theme: Appearance.theme, reducedMotion: Appearance.reduceMotion))
        let b = Geometry.box(Geometry.char)
        let kioPanel = FloatingPanel(size: NSSize(width: b, height: b))
        kioPanel.contentView = kioView
        view = kioView
        panel = kioPanel
        peek = FloatingPanel(size: NSSize(width: 160, height: 32))
        view.onClick = { [weak self] in self?.onClick() }
        view.onRightClick = { [weak self] in
            guard let self else { return }
            self.model.store.setMode(self.model.store.companion.mode == "focus" ? "active" : "focus")
        }
        view.onDragStart = { [weak self] in
            guard let self else { return }
            let o = self.origin()
            self.dragStart = (o.x, o.y)
        }
        view.onDrag = { [weak self] dx, dy in self?.drag(dx, dy) }
        view.onDragEnd = { [weak self] in
            guard let self, let m = self.dragMargins else { return }
            self.dragStart = nil
            self.dragMargins = nil
            self.model.store.setOverlay(x: Int(m.x), y: Int(m.y))
        }
        NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.update() }
        }
        DistributedNotificationCenter.default().addObserver(forName: Notification.Name("AppleInterfaceThemeChangedNotification"), object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                self.view.face.theme = Appearance.theme
                self.view.wake()
            }
        }
    }

    var screen: NSScreen { NSScreen.main ?? NSScreen.screens.first! }
    var area: NSRect { screen.visibleFrame }
    var size: Double { model.store.companion.quiet && !model.panelOpen ? Geometry.charQuiet : Geometry.char }

    var margins: (x: Double, y: Double) {
        if let m = dragMargins { return m }
        let o = model.store.companion.overlay
        return Geometry.clampMargins(x: Double(o?.x ?? Int(Geometry.defaultMargin)), y: Double(o?.y ?? Int(Geometry.defaultMargin)),
                                     w: area.width, h: area.height, size: size)
    }

    /// Esquina superior izquierda de la zona de Kio, en coordenadas con y hacia abajo dentro del área útil.
    func origin() -> (x: Double, y: Double) {
        let m = margins
        return Geometry.boxOrigin(mx: m.x, my: m.y, w: area.width, h: area.height, size: size)
    }

    /// De coordenadas con y hacia abajo (área útil) a un marco de AppKit.
    func appKitRect(x: Double, y: Double, w: Double, h: Double) -> NSRect {
        NSRect(x: area.minX + x, y: area.maxY - y - h, width: w, height: h)
    }

    var charRect: NSRect { panel.frame }

    private func drag(_ dx: Double, _ dy: Double) {
        guard let s = dragStart else { return }
        let o = Geometry.dragOrigin(startX: s.x, startY: s.y, dx: dx, dy: dy, w: area.width, h: area.height, size: size)
        dragMargins = Geometry.marginsFromOrigin(ox: o.x, oy: o.y, w: area.width, h: area.height, size: size)
        place()
        onMoved()
    }

    private func place() {
        let b = Geometry.box(size)
        let o = origin()
        view.charSize = size
        panel.setFrame(appKitRect(x: o.x, y: o.y, w: b, h: b), display: true)
    }

    /// Lo que se ve, según el daemon: modo, concentración, Kioku en primer plano, conexión.
    func update() {
        let s = model.store
        let show = s.companion.mode != "hidden" && !s.companion.webForeground
        view.setAppearance(s.companion.appearance, animation: s.companion.animation)
        view.setState(s.faceState, activity: s.agent.activity)
        view.toolTip = s.connected ? "\(KioText.name) · \(model.statusText)" : "\(KioText.name) · sin conexión con Kioku (se reconecta solo)"
        place()
        if show != visible {
            visible = show
            if show { panel.orderFrontRegardless(); view.wake() } else { panel.orderOut(nil); view.stop() }
        }
        updatePeek()
    }

    private func updatePeek() {
        let s = model.store
        let state = s.faceState
        let wanted = visible && !model.panelOpen && s.connected && KioText.peekStates.contains(state) && !(s.companion.quiet && ["thinking", "responding"].contains(state))
        guard wanted else { peekText = nil; peek.orderOut(nil); return }
        let text = state == "awaiting_confirmation" ? "Una propuesta espera tu decisión" : (s.agent.label ?? KioText.state[state] ?? "")
        let tone = state == "error" ? "bad" : state == "awaiting_confirmation" ? "warn" : ""
        peekText = text
        let view = PeekView(text: text.count > 48 ? String(text.prefix(47)) + "…" : text, tone: tone) { [weak self] in self?.onClick() }
        if let host = peekHost { host.rootView = view } else { let h = NSHostingView(rootView: view); peekHost = h; peek.contentView = h }
        let fit = peekHost!.fittingSize
        let o = origin()
        let p = Geometry.peekOrigin(charX: o.x, charY: o.y, charSide: Geometry.box(size), w: area.width, pw: fit.width, ph: fit.height)
        peek.setFrame(appKitRect(x: p.x, y: p.y, w: fit.width, h: fit.height), display: true)
        peek.orderFrontRegardless()
    }
}
