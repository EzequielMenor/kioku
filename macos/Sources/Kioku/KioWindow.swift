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
    static var iconsDirectory: URL? = nil
    private static var iconCache: [String: CGImage?] = [:]

    static func iconImage(_ appearance: String) -> CGImage? {
        if let cached = iconCache[appearance] { return cached }
        guard let dir = iconsDirectory else { return nil }
        let url = dir.appendingPathComponent("\(appearance).png")
        let img = NSImage(contentsOf: url)?.cgImage(forProposedRect: nil, context: nil, hints: nil)
        iconCache[appearance] = img
        return img
    }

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
        if let img = iconImage(f.appearance) {
            drawIllustrated(f, img: img, in: ctx)
            return
        }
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

    static func sparkle(_ ctx: CGContext, _ cx: Double, _ cy: Double, _ r: Double, _ color: RGB, _ alpha: Double) {
        guard alpha > 0.02, r > 0.4 else { return }
        ctx.saveGState()
        ctx.setFillColor(cg(color, alpha))
        ctx.beginPath()
        ctx.move(to: CGPoint(x: cx, y: cy - r))
        ctx.addQuadCurve(to: CGPoint(x: cx + r, y: cy), control: CGPoint(x: cx, y: cy))
        ctx.addQuadCurve(to: CGPoint(x: cx, y: cy + r), control: CGPoint(x: cx, y: cy))
        ctx.addQuadCurve(to: CGPoint(x: cx - r, y: cy), control: CGPoint(x: cx, y: cy))
        ctx.addQuadCurve(to: CGPoint(x: cx, y: cy - r), control: CGPoint(x: cx, y: cy))
        ctx.closePath()
        ctx.fillPath()
        ctx.restoreGState()
    }

    static func drawAura(_ ctx: CGContext, _ cx: Double, _ cy: Double, _ radius: Double, _ color: RGB, _ alpha: Double) {
        guard alpha > 0.01,
              let g = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(),
                                 colors: [cg(color, alpha), cg(color, alpha * 0.42), cg(color, 0)] as CFArray,
                                 locations: [0, 0.55, 1]) else { return }
        ctx.saveGState()
        ctx.drawRadialGradient(g, startCenter: CGPoint(x: cx, y: cy), startRadius: radius * 0.12,
                               endCenter: CGPoint(x: cx, y: cy), endRadius: radius, options: [])
        ctx.restoreGState()
    }

    static func drawZzz(_ ctx: CGContext, _ S: Double, _ t: Double, _ ink: RGB, _ paper: RGB) {
        let letters = ["z", "z", "Z"]
        for i in 0..<3 {
            let p = (t * 0.34 + Double(i) * 0.333).truncatingRemainder(dividingBy: 1)
            let alpha = sin(p * .pi) * 0.92
            guard alpha > 0.03 else { continue }
            let x = S * (0.71 + 0.17 * p + 0.035 * sin(p * .pi * 2 + Double(i)))
            let y = S * (0.31 - 0.25 * p)
            let fontSize = max(8, S * (0.11 + 0.06 * p))
            let attrs: [NSAttributedString.Key: Any] = [
                .font: NSFont.systemFont(ofSize: fontSize, weight: .bold),
                .foregroundColor: NSColor(srgbRed: paper.r, green: paper.g, blue: paper.b, alpha: alpha),
                .strokeColor: NSColor(srgbRed: ink.r, green: ink.g, blue: ink.b, alpha: alpha),
                .strokeWidth: -2.5,
            ]
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
            let str = NSAttributedString(string: letters[i], attributes: attrs)
            let sz = str.size()
            str.draw(at: NSPoint(x: x - sz.width / 2, y: y - sz.height / 2))
            NSGraphicsContext.restoreGraphicsState()
        }
    }

    static func drawHeart(_ ctx: CGContext, _ cx: Double, _ cy: Double, _ r: Double, _ color: RGB, _ alpha: Double) {
        guard alpha > 0.02, r > 0.5 else { return }
        ctx.saveGState()
        ctx.setFillColor(cg(color, alpha))
        ctx.translateBy(x: cx, y: cy)
        ctx.beginPath()
        ctx.move(to: CGPoint(x: 0, y: r * 0.42))
        ctx.addCurve(to: CGPoint(x: 0, y: -r * 0.35), control1: CGPoint(x: -r * 1.15, y: -r * 0.28), control2: CGPoint(x: -r * 0.65, y: -r * 1.1))
        ctx.addCurve(to: CGPoint(x: 0, y: r * 0.42), control1: CGPoint(x: r * 0.65, y: -r * 1.1), control2: CGPoint(x: r * 1.15, y: -r * 0.28))
        ctx.closePath()
        ctx.fillPath()
        ctx.restoreGState()
    }

    static func drawCharacterEffect(_ effect: String?, layer: String, _ ctx: CGContext, _ S: Double, _ cx: Double, _ cy: Double, _ t: Double, _ fx: Double, _ glow: RGB, _ paper: RGB, _ ink: RGB) {
        guard let effect, fx > 0.02 else { return }
        ctx.saveGState()
        defer { ctx.restoreGState() }
        switch effect {
        case "rain":
            guard layer == "front" else { return }
            for i in 0..<5 {
                let p = (t * 1.35 + Double(i) * 0.21).truncatingRemainder(dividingBy: 1)
                let x = cx + Double(i - 2) * S * 0.11 + S * 0.015 * sin(t * 3 + Double(i))
                let y = cy + S * (0.16 + 0.27 * p)
                ctx.setFillColor(cg(i % 2 == 0 ? RGB(hex: "#8EE4FF") : glow, sin(p * .pi) * fx * 0.92))
                ctx.beginPath()
                ctx.move(to: CGPoint(x: x, y: y - S * 0.045))
                ctx.addQuadCurve(to: CGPoint(x: x, y: y + S * 0.045), control: CGPoint(x: x + S * 0.028, y: y + S * 0.01))
                ctx.addQuadCurve(to: CGPoint(x: x, y: y - S * 0.045), control: CGPoint(x: x - S * 0.028, y: y + S * 0.01))
                ctx.fillPath()
            }
        case "mic":
            guard layer == "front" else { return }
            let pop = min(1, fx * 1.15)
            ctx.translateBy(x: cx + S * (0.24 + 0.1 * pop), y: cy + S * (0.12 - 0.08 * pop))
            ctx.rotate(by: -0.42 + 0.12 * sin(t * 5))
            ctx.setStrokeColor(cg(RGB(hex: "#2A343E"), pop))
            ctx.setLineWidth(max(2, S * 0.036))
            ctx.setLineCap(.round)
            ctx.move(to: CGPoint(x: 0, y: S * 0.12))
            ctx.addLine(to: CGPoint(x: 0, y: -S * 0.04))
            ctx.strokePath()
            ctx.setFillColor(cg(RGB(hex: "#5C6B78"), pop))
            circle(ctx, 0, -S * 0.065, S * 0.045); ctx.fillPath()
            ctx.setFillColor(cg(RGB(hex: "#5CE67A"), pop))
            circle(ctx, 0, -S * 0.065, S * 0.02); ctx.fillPath()
            for i in 0..<2 {
                let wp = (t * 2.1 + Double(i) * 0.5).truncatingRemainder(dividingBy: 1)
                ctx.setStrokeColor(cg(RGB(hex: "#5CE67A"), (1 - wp) * pop * 0.85))
                ctx.setLineWidth(max(1.2, S * 0.022))
                ctx.addArc(center: CGPoint(x: 0, y: -S * 0.065), radius: S * (0.065 + 0.075 * wp), startAngle: -1.2, endAngle: 0.2, clockwise: false)
                ctx.strokePath()
            }
        case "pulse_rings":
            guard layer == "behind" else { return }
            let expand = 1 + 0.18 * sin(t * 3.1) * fx
            for i in 0..<2 {
                let r = S * (0.31 + Double(i) * 0.08) * expand
                ctx.saveGState()
                ctx.translateBy(x: cx, y: cy)
                ctx.rotate(by: i == 0 ? -0.35 + t * 0.5 : 0.4 - t * 0.35)
                ctx.setStrokeColor(cg(i == 0 ? glow : RGB(hex: "#9CF6FF"), (0.48 - Double(i) * 0.15) * fx))
                ctx.setLineWidth(max(1.2, S * 0.022))
                ctx.addEllipse(in: CGRect(x: -r, y: -r * (i == 0 ? 0.52 : 0.78), width: r * 2, height: r * 2 * (i == 0 ? 0.52 : 0.78)))
                ctx.strokePath()
                ctx.restoreGState()
            }
        case "network":
            guard layer == "behind" else { return }
            let r = S * (0.35 + 0.06 * sin(t * 3.2) * fx)
            ctx.setStrokeColor(cg(glow, 0.36 * fx))
            ctx.setLineWidth(max(1, S * 0.018))
            circle(ctx, cx, cy, r); ctx.strokePath()
            for i in 0..<4 {
                let ang = t * 1.4 + Double(i) * (.pi / 2)
                ctx.setFillColor(cg(i % 2 == 0 ? glow : RGB(hex: "#A8FFF0"), (0.55 + 0.4 * sin(t * 4 + Double(i))) * fx))
                circle(ctx, cx + cos(ang) * r, cy + sin(ang) * r, S * 0.028); ctx.fillPath()
            }
        case "runes":
            guard layer == "behind" else { return }
            let r = S * (0.39 + 0.05 * sin(t * 2.8) * fx)
            for i in 0..<4 {
                let ang = t * 1.1 + Double(i) * (.pi / 2)
                ctx.saveGState()
                ctx.translateBy(x: cx + cos(ang) * r, y: cy + sin(ang) * r)
                ctx.rotate(by: ang + .pi / 4)
                ctx.setFillColor(cg(i % 2 == 0 ? RGB(hex: "#FFE28A") : glow, (0.55 + 0.35 * sin(t * 4 + Double(i))) * fx))
                let d = S * 0.036
                ctx.move(to: CGPoint(x: 0, y: -d)); ctx.addLine(to: CGPoint(x: d, y: 0)); ctx.addLine(to: CGPoint(x: 0, y: d)); ctx.addLine(to: CGPoint(x: -d, y: 0))
                ctx.closePath(); ctx.fillPath()
                ctx.restoreGState()
            }
        case "rays":
            guard layer == "behind" else { return }
            let pulse = 0.88 + 0.22 * sin(t * 3.4)
            ctx.setLineCap(.round)
            for i in 0..<8 {
                let ang = t * 0.45 + Double(i) * (.pi * 2 / 8)
                let r1 = S * 0.33, r2 = S * (0.43 + 0.04 * sin(t * 5 + Double(i))) * pulse
                ctx.setStrokeColor(cg(glow, (0.35 + 0.35 * max(0, sin(t * 4 + Double(i)))) * fx))
                ctx.setLineWidth(max(1.2, S * 0.024))
                ctx.move(to: CGPoint(x: cx + cos(ang) * r1, y: cy + sin(ang) * r1))
                ctx.addLine(to: CGPoint(x: cx + cos(ang) * r2, y: cy + sin(ang) * r2))
                ctx.strokePath()
            }
        case "radar":
            guard layer == "front" else { return }
            ctx.setLineCap(.round)
            for i in 0..<2 {
                let p = (t * 1.9 + Double(i) * 0.5).truncatingRemainder(dividingBy: 1)
                ctx.setStrokeColor(cg(glow, (1 - p) * fx * 0.85))
                ctx.setLineWidth(max(1.2, S * 0.024))
                ctx.addArc(center: CGPoint(x: cx, y: cy - S * 0.38), radius: S * (0.06 + 0.12 * p), startAngle: -.pi * 0.82, endAngle: -.pi * 0.18, clockwise: false)
                ctx.strokePath()
            }
        case "satellite":
            let ang = t * 2.4
            let front = sin(ang) >= 0
            guard (layer == "front") == front else { return }
            ctx.setFillColor(cg(RGB(hex: "#FF8B7B"), fx * (front ? 0.95 : 0.6)))
            circle(ctx, cx + cos(ang) * S * 0.42, cy - S * 0.08 + sin(ang) * S * 0.16, S * (front ? 0.038 : 0.026)); ctx.fillPath()
        case "anime":
            guard layer == "front" else { return }
            let p = (t * 1.2).truncatingRemainder(dividingBy: 1)
            drawHeart(ctx, cx + S * 0.35, cy - S * (0.18 + 0.16 * p), S * 0.048, RGB(hex: "#FF7EB6"), sin(p * .pi) * fx)
            sparkle(ctx, cx - S * 0.36, cy - S * 0.25, S * 0.055 * (0.6 + 0.4 * sin(t * 6)), RGB(hex: "#FFE680"), fx)
        case "spring", "wink":
            guard layer == "front" else { return }
            sparkle(ctx, cx + S * 0.33, cy - S * 0.27, S * 0.054 * (0.65 + 0.35 * sin(t * 5)), RGB(hex: "#FFF2A6"), fx * 0.9)
        case "feathers", "leaves":
            guard layer == "front" else { return }
            for i in 0..<3 {
                let p = (t * 0.65 + Double(i) * 0.33).truncatingRemainder(dividingBy: 1)
                let lx = cx + Double(i - 1) * S * 0.26 + S * 0.05 * sin(p * .pi * 2 + Double(i))
                let ly = cy - S * 0.2 + S * 0.42 * p
                ctx.saveGState()
                ctx.translateBy(x: lx, y: ly)
                ctx.rotate(by: p * 3 + Double(i))
                ctx.setFillColor(cg(glow, sin(p * .pi) * fx * 0.9))
                ctx.addEllipse(in: CGRect(x: -S * 0.036, y: -S * 0.017, width: S * 0.072, height: S * 0.034))
                ctx.fillPath()
                ctx.restoreGState()
            }
        case "stars":
            guard layer == "behind" else { return }
            for i in 0..<4 {
                let ang = Double(i) * 1.6 + 0.4, r = S * 0.41
                let pulse = 0.5 + 0.5 * sin(t * 4.5 + Double(i) * 1.4)
                sparkle(ctx, cx + cos(ang) * r, cy + sin(ang) * r, S * 0.045 * pulse, i % 2 == 0 ? RGB(hex: "#FFFFFF") : glow, pulse * fx)
            }
        case "heart":
            guard layer == "front" else { return }
            for i in 0..<2 {
                let p = (t * 0.78 + Double(i) * 0.5).truncatingRemainder(dividingBy: 1)
                let hx = cx + S * (0.31 + 0.04 * sin(p * .pi * 2)) * (i == 0 ? 1 : -1)
                let hy = cy - S * (0.14 + 0.24 * p)
                drawHeart(ctx, hx, hy, S * 0.052, RGB(hex: "#FF7BA9"), sin(p * .pi) * fx * 0.92)
            }
        case "wisps":
            guard layer == "behind" else { return }
            for i in 0..<3 {
                let p = (t * 0.7 + Double(i) * 0.33).truncatingRemainder(dividingBy: 1)
                let wx = cx + Double(i - 1) * S * 0.25 + S * 0.04 * sin(p * .pi * 2 + Double(i))
                let wy = cy + S * (0.26 - 0.5 * p)
                ctx.setFillColor(cg(i % 2 == 0 ? glow : RGB(hex: "#E6D8FF"), sin(p * .pi) * fx * 0.78))
                circle(ctx, wx, wy, S * (0.04 * (1 - p * 0.4))); ctx.fillPath()
            }
        case "pixels":
            guard layer == "front" else { return }
            let colors = [RGB(hex: "#8EF59D"), RGB(hex: "#FF6B7B"), RGB(hex: "#6BB8FF"), RGB(hex: "#FFE26A")]
            for i in 0..<4 {
                let p = (t * 1.15 + Double(i) * 0.25).truncatingRemainder(dividingBy: 1)
                let px = cx + (Double(i) - 1.5) * S * 0.21
                let py = cy - S * (0.25 + 0.2 * p)
                let sz = max(2.5, S * 0.048 * (1 - 0.35 * p))
                ctx.setFillColor(cg(colors[i], sin(p * .pi) * fx * 0.95))
                ctx.fill(CGRect(x: px - sz / 2, y: py - sz / 2, width: sz, height: sz))
            }
        case "beam":
            guard layer == "behind" else { return }
            let pulse = 0.72 + 0.28 * sin(t * 5)
            let topY = cy + S * 0.14, botY = cy + S * 0.48
            if let g = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(),
                                  colors: [cg(RGB(hex: "#6BF5A8"), 0.52 * fx * pulse), cg(RGB(hex: "#6BF5A8"), 0)] as CFArray,
                                  locations: [0, 1]) {
                ctx.beginPath()
                ctx.move(to: CGPoint(x: cx - S * 0.14, y: topY))
                ctx.addLine(to: CGPoint(x: cx + S * 0.14, y: topY))
                ctx.addLine(to: CGPoint(x: cx + S * 0.3, y: botY))
                ctx.addLine(to: CGPoint(x: cx - S * 0.3, y: botY))
                ctx.closePath(); ctx.clip()
                ctx.drawLinearGradient(g, start: CGPoint(x: 0, y: topY), end: CGPoint(x: 0, y: botY), options: [])
            }
        case "fire":
            guard layer == "front" else { return }
            for i in 0..<4 {
                let p = (t * 2.2 + Double(i) * 0.25).truncatingRemainder(dividingBy: 1)
                let fx0 = cx - S * (0.14 + 0.26 * p)
                let fy0 = cy + S * (0.04 + 0.05 * sin(t * 9 + Double(i)) - 0.06 * p)
                let col = p < 0.35 ? RGB(hex: "#FFF18A") : p < 0.7 ? RGB(hex: "#FF9B3D") : RGB(hex: "#FF5A36")
                ctx.setFillColor(cg(col, (1 - p) * fx * 0.95))
                circle(ctx, fx0, fy0, S * (0.052 * (1 - p * 0.55))); ctx.fillPath()
            }
        case "bubbles":
            guard layer == "front" else { return }
            for i in 0..<4 {
                let p = (t * 0.8 + Double(i) * 0.26).truncatingRemainder(dividingBy: 1)
                let bx = cx + (i % 2 == 0 ? -1 : 1) * S * (0.28 + 0.05 * Double(i)) + S * 0.03 * sin(p * .pi * 2 + Double(i))
                let by = cy + S * (0.24 - 0.54 * p)
                let br = S * (0.028 + 0.012 * Double(i % 2))
                ctx.setStrokeColor(cg(glow, sin(p * .pi) * fx * 0.88))
                ctx.setLineWidth(max(1, S * 0.018))
                circle(ctx, bx, by, br); ctx.strokePath()
                ctx.setFillColor(cg(RGB(hex: "#FFFFFF"), sin(p * .pi) * fx * 0.88))
                circle(ctx, bx - br * 0.32, by - br * 0.32, br * 0.26); ctx.fillPath()
            }
        case "music":
            guard layer == "front" else { return }
            let notes = ["♪", "♫"]
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
            for i in 0..<2 {
                let p = (t * 0.85 + Double(i) * 0.5).truncatingRemainder(dividingBy: 1)
                let nx = cx + (i == 0 ? -1 : 1) * S * (0.31 + 0.05 * p)
                let ny = cy - S * (0.14 + 0.26 * p)
                let a = sin(p * .pi) * fx * 0.95
                let attrs: [NSAttributedString.Key: Any] = [
                    .font: NSFont.systemFont(ofSize: max(9, S * 0.14), weight: .bold),
                    .foregroundColor: NSColor(srgbRed: glow.r, green: glow.g, blue: glow.b, alpha: a),
                    .strokeColor: NSColor(srgbRed: ink.r, green: ink.g, blue: ink.b, alpha: a),
                    .strokeWidth: -2.0,
                ]
                let str = NSAttributedString(string: notes[i], attributes: attrs)
                let sz = str.size()
                str.draw(at: NSPoint(x: nx - sz.width / 2, y: ny - sz.height / 2))
            }
            NSGraphicsContext.restoreGraphicsState()
        case "toast":
            guard layer == "front" else { return }
            ctx.setLineCap(.round)
            ctx.setLineWidth(max(1.2, S * 0.022))
            for i in 0..<2 {
                let p = (t * 0.95 + Double(i) * 0.5).truncatingRemainder(dividingBy: 1)
                let sx = cx + (i == 0 ? -0.1 : 0.1) * S, sy = cy - S * (0.28 + 0.16 * p)
                ctx.setStrokeColor(cg(RGB(hex: "#FFF7DC"), sin(p * .pi) * fx * 0.82))
                ctx.move(to: CGPoint(x: sx, y: sy))
                ctx.addQuadCurve(to: CGPoint(x: sx, y: sy - S * 0.11), control: CGPoint(x: sx + S * 0.04 * sin(t * 5 + Double(i)), y: sy - S * 0.06))
                ctx.strokePath()
            }
        case "spores":
            guard layer == "front" else { return }
            drawAura(ctx, cx - S * 0.23, cy + S * 0.09, S * 0.17, RGB(hex: "#FFD86B"), (0.45 + 0.35 * sin(t * 5)) * fx)
            for i in 0..<4 {
                let p = (t * 0.65 + Double(i) * 0.25).truncatingRemainder(dividingBy: 1)
                let x = cx + (Double(i) - 1.5) * S * 0.2 + S * 0.04 * sin(p * .pi * 2 + Double(i))
                let y = cy + S * (0.22 - 0.48 * p)
                ctx.setFillColor(cg(i % 2 == 0 ? RGB(hex: "#FFE27A") : RGB(hex: "#B8FF9E"), sin(p * .pi) * fx * 0.92))
                circle(ctx, x, y, S * 0.024); ctx.fillPath()
            }
        case "visor":
            guard layer == "front" else { return }
            let p = (t * 0.9).truncatingRemainder(dividingBy: 1)
            if p < 0.55 {
                let u = p / 0.55
                sparkle(ctx, cx + S * (-0.28 + 0.56 * u), cy - S * 0.08, S * 0.055 * sin(u * .pi), RGB(hex: "#FFFFFF"), sin(u * .pi) * fx)
            }
        case "slime":
            guard layer == "front" else { return }
            let colors = [RGB(hex: "#7CF5C8"), RGB(hex: "#A7B8FF"), RGB(hex: "#FFE09E")]
            for i in 0..<3 {
                let p = (t * 0.95 + Double(i) * 0.33).truncatingRemainder(dividingBy: 1)
                ctx.setFillColor(cg(colors[i], sin(p * .pi) * fx * 0.9))
                circle(ctx, cx + Double(i - 1) * S * 0.26, cy + S * (0.2 - 0.46 * p), S * 0.032); ctx.fillPath()
            }
        case "thruster":
            guard layer == "behind" else { return }
            for i in 0..<4 {
                let p = (t * 2.6 + Double(i) * 0.25).truncatingRemainder(dividingBy: 1)
                let tx = cx - S * (0.22 + 0.2 * p) + S * 0.025 * sin(t * 14 + Double(i))
                let ty = cy + S * (0.22 + 0.2 * p) + S * 0.025 * cos(t * 14 + Double(i))
                let col = p < 0.35 ? RGB(hex: "#FFF4A3") : p < 0.7 ? RGB(hex: "#FF9A3D") : RGB(hex: "#FF5533")
                ctx.setFillColor(cg(col, (1 - p) * fx * 0.95))
                circle(ctx, tx, ty, S * (0.068 * (1 - p * 0.65))); ctx.fillPath()
            }
        default: break
        }
    }

    static func drawIllustrated(_ f: FaceFrame, img: CGImage, in ctx: CGContext) {
        let S = f.size, t = f.time
        let glowRgb = f.glow ?? f.accent
        let reduced = f.reducedMotion
        let fx: Double = (reduced || f.state == "quiet" || f.gesture == "doze") ? 0
            : (f.state == "thinking" || f.state == "responding") ? 1
            : f.state == "listening" ? 0.8
            : f.state == "idle" ? f.idleBurst
            : 0.4
        var expandScale = 1.0
        if !reduced && f.expand && f.state != "quiet" && f.gesture != "doze" {
            expandScale = f.state == "idle" ? 1 + 0.05 * f.idleBurst : 1 + 0.055 * sin(t * 3.1)
        }
        let slimeWobble = (!reduced && f.effect == "slime" && f.state != "quiet" && f.gesture != "doze") ? 0.035 * sin(t * 5.2) : 0
        let free = !reduced && f.gesture == nil && ["idle", "listening", "awaiting_confirmation"].contains(f.state)
        let gazeDx = free ? f.lookX * 0.034 : 0
        let gazeDy = free ? f.lookY * 0.024 : 0
        let gazeRot = free ? f.lookX * 0.075 : 0
        let perk = free && f.state == "idle" ? 1 + 0.04 * f.interest : 1

        let cx = S / 2 + (f.iconDx + gazeDx) * S
        let cy = S / 2 + (f.iconDy + gazeDy) * S
        let iconBox = S * 0.94

        ctx.saveGState()
        if f.state == "quiet" { ctx.setAlpha(0.55) }

        if !reduced && f.state != "quiet" {
            if f.state == "thinking" {
                drawAura(ctx, cx, cy, S * 0.48, glowRgb, 0.24 + 0.14 * sin(t * 3.6))
            } else if f.state == "listening" {
                drawAura(ctx, cx, cy, S * 0.46, glowRgb, 0.18 + 0.1 * sin(t * 4.2))
            } else if f.state == "responding" {
                let ringP = (t * 1.9).truncatingRemainder(dividingBy: 1)
                drawAura(ctx, cx, cy, S * (0.42 + 0.08 * f.cadence), glowRgb, 0.2 + 0.16 * f.cadence)
                ctx.saveGState()
                ctx.setStrokeColor(cg(glowRgb, (1 - ringP) * (0.28 + 0.25 * f.cadence)))
                ctx.setLineWidth(max(1.2, S * 0.024))
                circle(ctx, cx, cy, S * (0.28 + 0.19 * ringP))
                ctx.strokePath()
                ctx.restoreGState()
            } else if f.state == "awaiting_confirmation" {
                drawAura(ctx, cx, cy, S * 0.45, f.badgeTone, 0.16 + 0.1 * sin(t * 3.5))
            } else if f.state == "error" || f.state == "success" {
                drawAura(ctx, cx, cy, S * 0.46, f.badgeTone, 0.2)
            } else if f.gesture != "doze" && f.idleBurst > 0 {
                let strength = f.idleStyle == "glow" ? 0.34 : 0.18
                drawAura(ctx, cx, cy, S * 0.46, glowRgb, strength * f.idleBurst)
            }
        }

        drawCharacterEffect(f.effect, layer: "behind", ctx, S, cx, cy, t, fx, glowRgb, f.paper, f.badgeInk)

        let motes: [(x: Double, y: Double, r: Double, front: Bool, alpha: Double)] = (!reduced && f.state == "thinking") ? (0..<3).map { i in
            let ang = t * 2.5 + Double(i) * ((Double.pi * 2) / 3)
            return (cx + cos(ang) * S * 0.38, cy + sin(ang) * S * 0.15 - S * 0.04 * cos(ang * 0.5),
                    S * (0.032 + 0.012 * sin(ang)), sin(ang) >= 0, 0.48 + 0.45 * (0.5 + 0.5 * sin(ang)))
        } : []
        for m in motes where !m.front { sparkle(ctx, m.x, m.y, m.r * 1.5, glowRgb, m.alpha * 0.75) }

        ctx.saveGState()
        ctx.translateBy(x: cx, y: cy)
        ctx.rotate(by: f.iconRot + gazeRot)
        ctx.scaleBy(x: (f.iconSx + slimeWobble) * perk * expandScale, y: -(f.iconSy - slimeWobble) * perk * expandScale)
        ctx.draw(img, in: CGRect(x: -iconBox / 2, y: -iconBox / 2, width: iconBox, height: iconBox))
        ctx.restoreGState()

        drawCharacterEffect(f.effect, layer: "front", ctx, S, cx, cy, t, fx, glowRgb, f.paper, f.badgeInk)

        for m in motes where m.front { sparkle(ctx, m.x, m.y, m.r * 1.7, glowRgb, m.alpha) }

        if !reduced && f.state == "responding" {
            sparkle(ctx, cx + S * 0.34, cy - S * 0.24 - S * 0.04 * f.cadence, S * (0.04 + 0.03 * f.cadence), glowRgb, 0.45 + 0.5 * f.cadence)
            sparkle(ctx, cx - S * 0.33, cy - S * 0.18 + S * 0.03 * f.cadence, S * (0.03 + 0.02 * f.cadence), f.paper, 0.35 + 0.4 * f.cadence)
        } else if !reduced && f.gesture == nil && (f.state == "idle" || f.state == "listening") && hypot(f.lookX, f.lookY) > 0.12 {
            sparkle(ctx, cx + f.lookX * S * 0.28, cy + f.lookY * S * 0.22, S * 0.026, glowRgb, 0.55)
        }

        if !reduced && f.gesture == "doze" && f.state == "idle" {
            drawZzz(ctx, S, t, f.badgeInk, f.paper)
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
    var charSize: Double = Geometry.char { didSet { if charSize != oldValue { layoutFur() } } }
    /// El bot 3D del Clásico (solo el Kio flotante lo usa; las caras pequeñas de la cabecera siguen con el PNG).
    var fur: FurFace? {
        didSet { fur?.onLive = { [weak self] _ in self?.needsDisplay = true } }
    }
    private var furConfig = FurFace.Config()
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
    static let dozeAfter = 45.0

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

    func setAppearance(_ appearance: String, animation: Bool, furShape: String = "sphere", furColor: String = "#1183FF") {
        let reduced = !animation || Appearance.reduceMotion
        furConfig = FurFace.Config(appearance: appearance, animation: animation, shape: furShape, color: furColor, theme: face.theme)
        if face.appearance != appearance || face.reducedMotion != reduced {
            face.appearance = appearance
            face.reducedMotion = reduced
            needsDisplay = true
            wake()
        }
        syncFur()
    }

    /// El bot 3D se crea al ver el Clásico y se libera si el diseño cambia o pasa un rato largo oculto.
    private func syncFur() {
        guard let fur else { return }
        if face.usesFur, seen {
            fur.attach(to: self, frame: furFrame)
            fur.configure(furConfig)
            fur.set(base.state, activity: asleep ? "doze" : base.activity)
        } else if !face.usesFur {
            fur.detach()
            needsDisplay = true
        }
        // Oculto pero aún Clásico: la página sigue cargada en pausa (ver `releaseLater`) para volver al instante.
    }

    /// Cambió el tema del sistema: la página pinta con la paleta del tema.
    func refreshFur() {
        furConfig.theme = face.theme
        if face.usesFur { fur?.configure(furConfig) }
    }

    private var furFrame: NSRect { let p = Geometry.pad(charSize); return NSRect(x: p, y: p, width: charSize, height: charSize) }
    private func layoutFur() { if let fur, fur.web.superview === self { fur.web.frame = furFrame } }
    private var furLive: Bool { face.usesFur && (fur?.live ?? false) }
    private var asleep: Bool { watches && base.state == "idle" && KioView.now - lastUse > Self.dozeAfter }

    private func apply() {
        let sleeping = asleep
        if face.set(base.state, activity: sleeping ? "doze" : base.activity, t: KioView.now) { wake() }
        if furLive || fur?.web.superview === self { fur?.set(base.state, activity: sleeping ? "doze" : base.activity) }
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
        guard let t = target, face.gesture != "doze" else { face.gaze = nil; fur?.look(nil, interest: face.interest); return }
        let dx = t.x - c.x, dy = t.y - c.y, n = max(charSize * 1.2, hypot(dx, dy))
        face.gaze = (dx / n, -dy / n)
        fur?.look(face.gaze, interest: face.interest)
    }

    /// Repinta con la cadencia del estado; tras un cambio sigue un momento aunque esté quieto (para la transición).
    func wake() {
        awakeUntil = KioView.now + 1.2
        if seen { schedule(); fur?.pause(false) }
    }

    /// Con la ventana cerrada, oculta o tapada del todo no se pinta nada; al volver a verse, sigue.
    private var seen: Bool { window?.occlusionState.contains(.visible) ?? false }
    private var watching: NSObjectProtocol?
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let w = watching { NotificationCenter.default.removeObserver(w); watching = nil }
        guard let window else { stop(); return }
        watching = NotificationCenter.default.addObserver(forName: NSWindow.didChangeOcclusionStateNotification, object: window, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                if self.seen { self.fur?.cancelRelease(); self.wake(); self.syncFur() } else { self.stop(); self.fur?.releaseLater() }
            }
        }
        wake()
        syncFur()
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
        if !furLive { needsDisplay = true }
        if !face.animated && KioView.now > awakeUntil { timer?.invalidate(); timer = nil; return }
        if let t = timer, abs(t.timeInterval - face.interval) > 0.001 { schedule() }
    }

    func stop() { timer?.invalidate(); timer = nil; fur?.pause(true) }

    override func draw(_ dirtyRect: NSRect) {
        guard !furLive, !(face.usesFur && fur?.pending == true), let ctx = NSGraphicsContext.current?.cgContext else { return }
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
    private var dragStartArea: NSRect? = nil
    /// Posición recién soltada, hasta que el daemon la devuelva guardada.
    private var pendingMargins: (x: Double, y: Double)? = nil
    private var pendingSince: (x: Int, y: Int)? = nil
    var onClick: () -> Void = {}
    var onMoved: () -> Void = {}
    private(set) var peekText: String? = nil

    init(model: AppModel, spec: CharacterSpec) {
        self.model = model
        let kioView = KioView(face: Face(spec: spec, theme: Appearance.theme, reducedMotion: Appearance.reduceMotion))
        kioView.fur = FurFace(paths: model.paths)
        let b = Geometry.box(Geometry.charSize(model.store.companion.size))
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
            self.dragStartArea = self.area
        }
        view.onDrag = { [weak self] dx, dy in self?.drag(dx, dy) }
        view.onDragEnd = { [weak self] in
            guard let self, let m = self.dragMargins else { return }
            self.dragStart = nil
            self.dragStartArea = nil
            if let id = self.screenID { UserDefaults.standard.set(NSNumber(value: id), forKey: KioController.screenKey) }
            // Hasta que el daemon confirme, la posición soltada manda (si no, Kio volvería un instante a la anterior).
            self.pendingMargins = m
            self.pendingSince = self.model.store.companion.overlay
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
                self.view.refreshFur()
                self.view.wake()
            }
        }
    }

    /// Pantalla de Kio. No es `NSScreen.main` (la del foco del teclado, que cambia sola con varios monitores y hacía
    /// saltar a Kio o lo dejaba atrapado en una pantalla): es la última a la que lo arrastraste, recordada en este Mac.
    /// Si esa pantalla ya no está, la de la barra de menús.
    private static let screenKey = "kioScreen"
    private var screenID: CGDirectDisplayID? = (UserDefaults.standard.object(forKey: KioController.screenKey) as? NSNumber)?.uint32Value
    var screen: NSScreen {
        if let id = screenID, let s = NSScreen.screens.first(where: { $0.displayID == id }) { return s }
        return NSScreen.screens.first ?? NSScreen.main!
    }
    var area: NSRect { screen.visibleFrame }
    var size: Double { Geometry.charSize(model.store.companion.size, quiet: model.store.companion.quiet && !model.panelOpen) }

    var margins: (x: Double, y: Double) {
        if let m = dragMargins { return m }
        let o = model.store.companion.overlay
        if let m = pendingMargins {
            // El daemon ya respondió (la posición guardada cambió): manda la suya, aunque la haya ajustado.
            if o?.x != pendingSince?.x || o?.y != pendingSince?.y || (o.map { Double($0.x) == m.x && Double($0.y) == m.y } ?? false) {
                pendingMargins = nil
                pendingSince = nil
            } else { return m }
        }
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
        guard let s = dragStart, let startArea = dragStartArea else { return }
        // Posición deseada en coordenadas globales; Kio pasa a la pantalla que tenga el cursor debajo.
        let left = startArea.minX + s.x + dx, top = startArea.maxY - s.y - dy
        let cursor = NSEvent.mouseLocation
        if let target = NSScreen.screens.first(where: { NSMouseInRect(cursor, $0.frame, false) }), let id = target.displayID {
            screenID = id
        }
        let a = area
        let o = Geometry.dragOrigin(startX: left - a.minX, startY: a.maxY - top, dx: 0, dy: 0, w: a.width, h: a.height, size: size)
        dragMargins = Geometry.marginsFromOrigin(ox: o.x, oy: o.y, w: a.width, h: a.height, size: size)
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
        view.setAppearance(s.companion.appearance, animation: s.companion.animation, furShape: s.companion.furShape, furColor: s.companion.furColor)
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

extension NSScreen {
    /// Identificador estable de la pantalla mientras siga conectada.
    var displayID: CGDirectDisplayID? { (deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value }
}
