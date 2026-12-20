import AppKit
import KiokuKit
import SwiftUI

/// Rectángulo con un radio por esquina (macOS 13 no tiene `UnevenRoundedRectangle`).
struct BubbleShape: Shape {
    var tl: CGFloat, tr: CGFloat, br: CGFloat, bl: CGFloat
    func path(in r: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: r.minX + tl, y: r.minY))
        p.addLine(to: CGPoint(x: r.maxX - tr, y: r.minY))
        p.addArc(center: CGPoint(x: r.maxX - tr, y: r.minY + tr), radius: tr, startAngle: .degrees(-90), endAngle: .degrees(0), clockwise: false)
        p.addLine(to: CGPoint(x: r.maxX, y: r.maxY - br))
        p.addArc(center: CGPoint(x: r.maxX - br, y: r.maxY - br), radius: br, startAngle: .degrees(0), endAngle: .degrees(90), clockwise: false)
        p.addLine(to: CGPoint(x: r.minX + bl, y: r.maxY))
        p.addArc(center: CGPoint(x: r.minX + bl, y: r.maxY - bl), radius: bl, startAngle: .degrees(90), endAngle: .degrees(180), clockwise: false)
        p.addLine(to: CGPoint(x: r.minX, y: r.minY + tl))
        p.addArc(center: CGPoint(x: r.minX + tl, y: r.minY + tl), radius: tl, startAngle: .degrees(180), endAngle: .degrees(270), clockwise: false)
        p.closeSubpath()
        return p
    }
}

enum KioButtonKind { case normal, primary, danger, icon, iconOn, mini }

struct KioButtonStyle: ButtonStyle {
    let kind: KioButtonKind
    let pal: Palette
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        let pressed = configuration.isPressed
        let label = configuration.label
            .font(.system(size: kind == .mini ? 12 : kind == .icon || kind == .iconOn ? 13 : 13, weight: kind == .primary || kind == .danger ? .semibold : .regular))
            .padding(.horizontal, kind == .icon || kind == .iconOn ? 6 : kind == .mini ? 8 : 11)
            .padding(.vertical, kind == .icon || kind == .iconOn ? 4 : kind == .mini ? 2 : 4)
        let fg: Color, bg: Color, border: Color
        switch kind {
        case .primary: (fg, bg, border) = (pal.accentFg, pal.accent, pal.accent)
        case .danger: (fg, bg, border) = (pal.accentFg, pal.bad, pal.bad)
        case .icon: (fg, bg, border) = (pal.fg2, pressed ? pal.hover : .clear, .clear)
        case .iconOn: (fg, bg, border) = (pal.accent, pal.accentSoft, .clear)
        default: (fg, bg, border) = (pal.fg, pressed ? pal.hover : pal.raised, pal.line2)
        }
        return label.foregroundColor(fg)
            .background(RoundedRectangle(cornerRadius: 6).fill(bg))
            .overlay(RoundedRectangle(cornerRadius: 6).stroke(border, lineWidth: 1))
            .opacity(enabled ? (pressed ? 0.85 : 1) : 0.5)
            .contentShape(Rectangle())
    }
}

/// Acciones de la cabecera del panel que dependen de la app (ventanas), no del daemon.
struct PanelActions {
    var close: () -> Void
    var hideKio: () -> Void
    var openKioku: () -> Void
    var openMemory: () -> Void
    var openNote: (String) -> Void
}

struct ConversationView: View {
    @ObservedObject var model: AppModel
    let actions: PanelActions
    @Environment(\.colorScheme) private var scheme
    @State private var text = ""
    @State private var lastListening: TimeInterval = 0
    @State private var focusToken = 0
    @State private var picking = false
    /// Respuesta con «Deshacer todo» armado (pide una segunda pulsación).
    @State private var undoing: String? = nil
    /// Respuestas con sus cambios desplegados (por defecto van plegados en una línea).
    @State private var expanded: Set<String> = []
    let spec: CharacterSpec

    private var pal: Palette { Palette.of(scheme) }
    private var s: CompanionStore { model.store }

    var body: some View {
        VStack(spacing: 0) {
            header
            Rectangle().fill(pal.line).frame(height: 1)
            messages.overlay(alignment: .bottom) {
                if picking { ModelPickerView(model: model, pal: pal, open: $picking).padding(8) }
            }
            Rectangle().fill(pal.line).frame(height: 1)
            Composer(model: model, pal: pal, focusToken: focusToken, picking: $picking,
                     onEscape: { if picking { picking = false } else { actions.close() } }, text: $text, onSend: send, onTyping: listening)
        }
        .environment(\.openURL, OpenURLAction { url in
            if url.scheme == RichText.noteScheme { actions.openNote(url.path.isEmpty ? String(url.absoluteString.dropFirst(RichText.noteScheme.count + 1)).removingPercentEncoding ?? "" : url.path); return .handled }
            return ["http", "https"].contains(url.scheme ?? "") ? .systemAction : .discarded
        })
        .foregroundColor(pal.fg)
        .font(.system(size: 13.5))
        .background(RoundedRectangle(cornerRadius: 12).fill(pal.surface))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(pal.line2, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .onChange(of: model.panelOpen) { open in if open { focusToken += 1; s.listConversations() } else { listening(false); picking = false; s.cancelRemote() } }
        .onChange(of: picking) { open in if !open { focusToken += 1 } }
    }

    // ───────── cabecera ─────────

    private var header: some View {
        HStack(spacing: 7) {
            MiniFace(spec: spec, state: s.faceState, activity: s.agent.activity, theme: scheme == .dark ? "dark" : "light",
                     appearance: s.companion.appearance, animation: s.companion.animation,
                     paths: model.paths, furShape: s.companion.furShape, furColor: s.companion.furColor)
                .frame(width: Geometry.box(24), height: Geometry.box(24)).allowsHitTesting(false).accessibilityHidden(true)
            Text(KioText.name).font(.system(size: 14, weight: .bold))
            Text(model.statusText).font(.system(size: 12)).foregroundColor(pal.muted).lineLimit(1).truncationMode(.middle)
            Spacer(minLength: 4)
            conversationsMenu
            iconButton("square.and.pencil", "Nueva conversación", enabled: s.connected && !s.busy) { s.newConversation(); focusToken += 1 }
            Menu {
                Toggle("Modo concentración", isOn: Binding(get: { s.companion.mode == "focus" }, set: { s.setMode($0 ? "focus" : "active") }))
                Button("Abrir en Kioku") { actions.openKioku() }
                Button("Lo que sabe de ti") { actions.openMemory() }
                Divider()
                Button("Ocultar a Kio") { actions.hideKio() }
            } label: { Image(systemName: "ellipsis").frame(width: 16, height: 16) }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).foregroundColor(pal.fg2).frame(width: 28)
                .help("Más opciones").accessibilityLabel("Más opciones")
            iconButton("xmark", "Cerrar (Esc)") { actions.close() }
        }
        .padding(.leading, 8).padding(.trailing, 8).padding(.vertical, 5)
        .background(pal.raised)
    }

    /// Conversaciones guardadas en el daemon: la activa no se puede volver a elegir.
    private var conversationsMenu: some View {
        Menu {
            if s.conversations.isEmpty {
                Text("No hay conversaciones guardadas")
            } else {
                ForEach(s.conversations) { c in
                    Button { s.selectConversation(c.id); focusToken += 1 } label: {
                        Text(c.id == s.conversation ? "\(c.title) · actual" : c.title)
                    }
                    .disabled(c.id == s.conversation)
                }
            }
            Divider()
            Button("Actualizar lista") { s.listConversations() }
        } label: { Image(systemName: "clock.arrow.circlepath").frame(width: 16, height: 16) }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).foregroundColor(pal.fg2).frame(width: 28)
            .disabled(!s.connected || s.busy)
            .help("Conversaciones anteriores").accessibilityLabel("Conversaciones anteriores")
    }

    private func iconButton(_ symbol: String, _ tip: String, on: Bool = false, enabled: Bool = true, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Image(systemName: symbol).frame(width: 16, height: 16) }
            .buttonStyle(KioButtonStyle(kind: on ? .iconOn : .icon, pal: pal))
            .disabled(!enabled)
            .help(tip)
            .accessibilityLabel(tip)
    }

    // ───────── conversación ─────────

    private var messages: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    notices
                    if model.acknowledged && s.messages.isEmpty && !s.busy {
                        suggestions
                    }
                    ForEach(s.messages) { m in bubble(m) }
                    if s.busy { live }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(.horizontal, 12).padding(.top, 12).padding(.bottom, 6)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .onChange(of: model.tick) { _ in withAnimation(.easeOut(duration: 0.12)) { proxy.scrollTo("end", anchor: .bottom) } }
            .onAppear { proxy.scrollTo("end", anchor: .bottom) }
        }
    }

    private var suggestions: some View {
        VStack(alignment: .leading, spacing: 7) {
            ForEach(["¿Qué hago hoy?", "Ordena lo que tengo sin organizar", "Busca en internet y guárdame una nota sobre…"], id: \.self) { t in
                Button {
                    // La que queda abierta se termina de escribir; las demás se envían tal cual.
                    if t.hasSuffix("…") { text = String(t.dropLast()) + " "; focusToken += 1 } else { s.send(t) }
                } label: {
                    Text(t).font(.system(size: 13)).foregroundColor(pal.fg2)
                        .padding(.horizontal, 11).padding(.vertical, 6)
                        .overlay(RoundedRectangle(cornerRadius: 8).stroke(pal.line2, lineWidth: 1)).contentShape(Rectangle())
                }.buttonStyle(.plain).disabled(!model.canSend)
            }
            Text("También puedes pegarme o arrastrarme archivos e imágenes.").font(.system(size: 11.5)).foregroundColor(pal.muted)
        }
    }

    @ViewBuilder private var notices: some View {
        if !s.connected {
            notice(s.problem ?? "Sin conexión con Kioku. Se reconectará solo cuando el daemon vuelva.", bad: true)
        } else {
            if let st = s.status, !st.ok { notice("El asistente no está disponible: \(st.reason ?? "sin motivo")", bad: true) }
            if let p = s.problem { notice(p, bad: true, action: ("Vale", { s.dismissProblem() })) }
        }
        if !model.acknowledged {
            notice("Para responder, \(KioText.name) lee las notas que necesita y envía ese texto a tu modelo\(s.engine.flatMap { e in e.model.map { " (\($0), \(e.local ? "en tus equipos" : "remoto"))" } } ?? ""). Puede buscar en internet: siempre ves qué busca. Lo que cambia se puede deshacer, y borrar te lo pregunta antes.",
                   action: ("Entendido", { model.acknowledge(); focusToken += 1 }))
        }
    }

    private func notice(_ text: String, bad: Bool = false, action: (String, () -> Void)? = nil) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Text(text).font(.system(size: 13)).foregroundColor(bad ? pal.bad : pal.fg2).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if let action { Button(action.0, action: action.1).buttonStyle(KioButtonStyle(kind: .mini, pal: pal)) }
        }
        .padding(.horizontal, 11).padding(.vertical, 9)
        .background(RoundedRectangle(cornerRadius: 8).fill(bad ? Color.clear : pal.warnBg))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(bad ? pal.bad : pal.warnLine, lineWidth: 1))
    }

    private func bubble(_ m: Message) -> some View {
        let user = m.role == "user"
        let content = VStack(alignment: .leading, spacing: 5) {
            if !user, !m.steps.isEmpty || m.thinking != nil || m.usage != nil {
                StepsView(steps: m.steps, thinking: m.thinking ?? "", pal: pal, title: Trace.summary(steps: m.steps.count, ms: m.ms, usage: m.usage), live: false, model: m.model)
            }
            if user || m.error {
                Text(m.text).textSelection(.enabled).fixedSize(horizontal: false, vertical: true).foregroundColor(m.error ? pal.bad : pal.fg)
            } else {
                RichText(text: m.text, pal: pal, paths: m.reads + m.steps.compactMap(\.path))
            }
            if !user && !m.choices.isEmpty { choiceButtons(m) }
            ForEach(m.attachments) { a in
                Label(a.name, systemImage: AttachmentIcon.name(a.kind)).font(.system(size: 11.5)).foregroundColor(pal.fg2).lineLimit(1)
            }
            SourcesView(steps: m.steps, pal: pal)
            // Las respuestas antiguas no guardan pasos: al menos, qué notas leyó.
            if m.steps.isEmpty, let reads = m.readsText { Text(reads).font(.system(size: 11.5)).foregroundColor(pal.muted) }
            if let summary = m.changesSummary { changes(m, summary: summary) }
            ForEach(m.proposals) { p in proposal(p) }
        }
        .padding(.horizontal, 11).padding(.vertical, 8)
        .background(BubbleShape(tl: 10, tr: 10, br: user ? 2 : 10, bl: user ? 10 : 2).fill(user ? pal.accentSoft : pal.raised))
        .overlay(BubbleShape(tl: 10, tr: 10, br: user ? 2 : 10, bl: user ? 10 : 2).stroke(user ? Color.clear : (m.error ? pal.bad : pal.line), lineWidth: 1))
        return HStack(spacing: 0) {
            if user { Spacer(minLength: 28) }
            content
            if !user { Spacer(minLength: 8) }
        }
    }

    /// Opciones tocables: eligen una idea o siguen preparando el plan; no aplican cambios por sí solas.
    private func choiceButtons(_ m: Message) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            ForEach(m.choices, id: \.number) { c in
                Button {
                    s.send("Opción \(c.number): \(c.label)")
                } label: {
                    HStack(alignment: .top, spacing: 6) {
                        Text("\(c.number).").fontWeight(.semibold)
                        Text(c.label).multilineTextAlignment(.leading)
                        Spacer(minLength: 0)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(KioButtonStyle(kind: .normal, pal: pal))
                .disabled(s.busy)
                .accessibilityLabel("Opción \(c.number): \(c.label)")
            }
        }
        .padding(.top, 2)
    }

    /// Los cambios con Deshacer, plegados bajo una línea; al desplegar, cada uno con su Deshacer y «Deshacer todo».
    private func changes(_ m: Message, summary: String) -> some View {
        let open = expanded.contains(m.id)
        return VStack(alignment: .leading, spacing: 0) {
            Rectangle().fill(pal.line).frame(height: 1).padding(.bottom, 5)
            Button {
                if open { expanded.remove(m.id); if undoing == m.id { undoing = nil } } else { expanded.insert(m.id) }
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: open ? "chevron.down" : "chevron.right").font(.system(size: 9, weight: .semibold))
                    Text(open ? summary.replacingOccurrences(of: " · Ver detalle y deshacer", with: "").replacingOccurrences(of: " · Ver detalle", with: "") : summary)
                        .font(.system(size: 12))
                }
                .foregroundColor(pal.fg2).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(open ? "Ocultar los cambios" : "Ver los cambios y deshacerlos")
            .accessibilityLabel(summary)
            if open {
                ForEach(m.actions) { a in
                    HStack(alignment: .top, spacing: 8) {
                        Text(a.summary).font(.system(size: 12)).foregroundColor(pal.fg2).fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                        Button(a.undone ? "Deshecho" : "Deshacer") { s.undo(a.id) }
                            .buttonStyle(KioButtonStyle(kind: .mini, pal: pal)).disabled(a.undone)
                    }.padding(.top, 6)
                }
                if let job = m.undoableJob {
                    Button(undoing == m.id ? "Confirmar: deshacer \(job.count) cambios" : "Deshacer todo (\(job.count))") {
                        if undoing == m.id { undoing = nil; s.undoJob(job.session) } else { undoing = m.id }
                    }.buttonStyle(KioButtonStyle(kind: .mini, pal: pal)).disabled(s.busy).padding(.top, 6)
                }
            }
        }.padding(.top, 3)
    }

    private func proposal(_ p: Proposal) -> some View {
        let armed = model.confirming.contains(p.id)
        return VStack(alignment: .leading, spacing: 3) {
            Text(Proposals.statusText(p.status).uppercased()).font(.system(size: 10.5)).kerning(0.8).foregroundColor(pal.muted)
            Text(p.title).font(.system(size: 13, weight: .bold)).fixedSize(horizontal: false, vertical: true)
            if !p.rationale.isEmpty { Text(p.rationale).font(.system(size: 12)).foregroundColor(pal.muted).fixedSize(horizontal: false, vertical: true) }
            if p.pending {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(Array(p.ops.enumerated()), id: \.offset) { _, op in
                        Text("· \(op.text)").font(.system(size: 12)).fixedSize(horizontal: false, vertical: true)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
            } else {
                DisclosureGroup("\(p.ops.count) \(p.ops.count == 1 ? "cambio" : "cambios")") {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(Array(p.ops.enumerated()), id: \.offset) { _, op in
                            Text("· \(op.text)").font(.system(size: 12)).fixedSize(horizontal: false, vertical: true)
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }
                .font(.system(size: 12))
            }
            if p.pending {
                HStack(spacing: 8) {
                    Button(armed ? "Confirmar: aplicar" : "Aplicar estos cambios") { model.decide(p, "apply") }
                        .buttonStyle(KioButtonStyle(kind: armed ? .danger : .primary, pal: pal))
                    Button("Descartar") { model.decide(p, "reject") }
                        .buttonStyle(KioButtonStyle(kind: .normal, pal: pal))
                }
                .disabled(s.busy)
                .padding(.top, 4)
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 9)
        .background(RoundedRectangle(cornerRadius: 8).fill(p.pending ? pal.warnBg : Color.clear))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(p.pending ? pal.warnLine : pal.line, lineWidth: 1))
        .opacity(p.pending ? 1 : 0.75)
        .padding(.top, 5)
    }

    private var live: some View {
        VStack(alignment: .leading, spacing: 8) {
            TimelineView(.periodic(from: .now, by: 1)) { t in
                let secs = s.startedAt.map { max(0, t.date.timeIntervalSince($0)) } ?? 0
                StepsView(steps: s.steps, thinking: s.thinking, pal: pal, title: "Trabajando · \(Trace.duration(Int(secs * 1000)))", live: true)
            }
            if !s.streaming.isEmpty { RichText(text: s.streaming + " ▍", pal: pal) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 2)
    }

    // ───────── escribir ─────────

    private func send() {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty || !s.pending.isEmpty, model.canSend, !s.reading else { return }
        text = ""
        listening(false)
        s.send(t)
    }

    /// El agente «escucha» mientras escribes. Se limita para no mandar una petición por tecla.
    private func listening(_ active: Bool) {
        if model.typing != active { model.typing = active }
        let now = ProcessInfo.processInfo.systemUptime
        if active && now - lastListening < 2.5 { return }
        if !active && lastListening == 0 { return }
        lastListening = active ? now : 0
        s.listening(active)
    }
}

/// Panel que acepta archivos soltados en cualquier parte.
final class DropHostingView<V: View>: NSHostingView<V> {
    var onDrop: (NSPasteboard) -> Void = { _ in }
    override func draggingEntered(_ i: NSDraggingInfo) -> NSDragOperation { Incoming.accepts(i.draggingPasteboard) ? .copy : [] }
    override func draggingUpdated(_ i: NSDraggingInfo) -> NSDragOperation { Incoming.accepts(i.draggingPasteboard) ? .copy : [] }
    override func performDragOperation(_ i: NSDraggingInfo) -> Bool {
        guard Incoming.accepts(i.draggingPasteboard) else { return false }
        onDrop(i.draggingPasteboard)
        return true
    }
}

/// El panel de conversación: flota junto a Kio y pide el teclado solo al abrirlo.
@MainActor
final class ConversationController {
    let model: AppModel
    let panel: FloatingPanel
    private let host: DropHostingView<ConversationView>

    init(model: AppModel, spec: CharacterSpec, actions: PanelActions) {
        self.model = model
        let p = FloatingPanel(size: NSSize(width: Geometry.panelW, height: Geometry.panelH), allowsKey: true)
        p.hasShadow = true
        p.becomesKeyOnlyIfNeeded = false
        let h = DropHostingView(rootView: ConversationView(model: model, actions: actions, spec: spec))
        h.onDrop = { [weak model] pb in if let model, model.acknowledged { Incoming.take(pb, into: model.store) } }
        h.registerForDraggedTypes(Incoming.types)
        p.contentView = h
        panel = p
        host = h
    }

    var isOpen: Bool { panel.isVisible }

    func open(near kio: KioController) {
        let area = kio.area
        let size = Geometry.panelSize(w: area.width, h: area.height)
        let o = kio.origin()
        let p = Geometry.panelOrigin(charX: o.x, charY: o.y, charSide: Geometry.box(kio.size), w: area.width, h: area.height, pw: size.w, ph: size.h)
        panel.setFrame(kio.appKitRect(x: p.x, y: p.y, w: size.w, h: size.h), display: true)
        model.panelOpen = true
        panel.orderFrontRegardless()
        // En una prueba a mano (`KIOKU_MAC_SMOKE_QUIET`) no se le quita el teclado a quien usa el Mac.
        if ProcessInfo.processInfo.environment["KIOKU_MAC_SMOKE_QUIET"] == nil { panel.makeKey() }
    }

    func reposition(near kio: KioController) { if isOpen { open(near: kio) } }

    func close() {
        model.panelOpen = false
        model.store.dropSelection()
        panel.orderOut(nil)
    }
}
