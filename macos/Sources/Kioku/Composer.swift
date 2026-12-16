import AppKit
import KiokuKit
import SwiftUI
import UniformTypeIdentifiers

/// Archivos e imágenes que llegan por pegar, arrastrar o el selector.
enum Incoming {
    static let types: [NSPasteboard.PasteboardType] = [.fileURL, .png, .tiff]

    /// ¿Hay algo que Kio pueda recibir? (Un texto normal no cuenta: se pega en el cuadro.)
    static func accepts(_ pb: NSPasteboard) -> Bool {
        if pb.canReadObject(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) { return true }
        return pb.availableType(from: [.png, .tiff]) != nil && pb.availableType(from: [.string]) == nil
    }

    @MainActor static func take(_ pb: NSPasteboard, into store: CompanionStore) {
        if let urls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty { add(urls, into: store); return }
        guard let type = pb.availableType(from: [.png, .tiff]), let data = pb.data(forType: type) else { return }
        store.attach(data, name: "Imagen pegada")
    }

    @MainActor static func add(_ urls: [URL], into store: CompanionStore) {
        for u in urls.prefix(CompanionStore.maxAttachments) {
            let v = try? u.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
            guard v?.isRegularFile == true else { store.report("«\(u.lastPathComponent)» no es un archivo: pásame archivos sueltos"); continue }
            guard (v?.fileSize ?? 0) <= 20_000_000 else { store.report("«\(u.lastPathComponent)» es demasiado grande (máximo 20 MB)"); continue }
            guard let data = try? Data(contentsOf: u) else { store.report("No pude abrir «\(u.lastPathComponent)»"); continue }
            store.attach(data, name: u.lastPathComponent)
        }
    }
}

/// El pie del chat: adjuntos, cuadro de texto que crece, modelo, contexto y enviar.
struct Composer: View {
    @ObservedObject var model: AppModel
    let pal: Palette
    let focusToken: Int
    @Binding var picking: Bool
    let onEscape: () -> Void
    @Binding var text: String
    let onSend: () -> Void
    let onTyping: (Bool) -> Void
    @State private var height: CGFloat = 20

    private var s: CompanionStore { model.store }
    private var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var canSend: Bool { model.canSend && !s.reading && (!trimmed.isEmpty || !s.pending.isEmpty) }

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            if !s.pending.isEmpty { chips }
            ZStack(alignment: .topLeading) {
                ComposerField(text: $text, height: $height, enabled: model.acknowledged && s.connected, focusToken: focusToken,
                              textColor: NSColor(pal.fg), caretColor: NSColor(pal.accent),
                              onSubmit: { if canSend { onSend() } }, onEscape: onEscape,
                              onPaste: { Incoming.take($0, into: s) },
                              onChange: { onTyping(!$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) })
                    .frame(height: height)
                if text.isEmpty {
                    Text(model.acknowledged ? "Escribe a Kio…" : "Acepta el aviso para empezar")
                        .foregroundColor(pal.muted).padding(.leading, 5).padding(.top, 2).allowsHitTesting(false)
                }
            }
            HStack(spacing: 6) {
                Button(action: pick) { Image(systemName: "paperclip").frame(width: 16, height: 16) }
                    .buttonStyle(KioButtonStyle(kind: .icon, pal: pal))
                    .disabled(!model.acknowledged || !s.connected)
                    .help("Pasar un archivo: texto, PDF o imagen (también puedes pegarlo o arrastrarlo)")
                    .accessibilityLabel("Adjuntar un archivo")
                modelButton
                Spacer(minLength: 4)
                if let u = s.currentUsage { ContextRing(usage: u, pal: pal) }
                sendButton
            }
        }
        .padding(.horizontal, 10).padding(.top, 9).padding(.bottom, 8)
    }

    private var chips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(s.pending) { f in
                    HStack(spacing: 5) {
                        if f.ref == nil { ProgressView().controlSize(.mini) } else { Image(systemName: AttachmentIcon.name(f.ref!.kind)).font(.system(size: 10)) }
                        Text(f.name).lineLimit(1).truncationMode(.middle).frame(maxWidth: 170)
                        Button { s.detach(f.id) } label: { Image(systemName: "xmark").font(.system(size: 8, weight: .bold)).padding(3).contentShape(Rectangle()) }
                            .buttonStyle(.plain).accessibilityLabel("Quitar \(f.name)")
                    }
                    .font(.system(size: 11.5)).foregroundColor(pal.fg2)
                    .padding(.leading, 8).padding(.trailing, 4).padding(.vertical, 3)
                    .background(Capsule().fill(pal.accentSoft))
                    .help(f.selection ? "Texto que tenías seleccionado. No se envía hasta que envíes el mensaje." : f.name)
                }
            }
        }
    }

    private var modelButton: some View {
        Button { picking.toggle(); if picking { s.loadModels() } } label: {
            HStack(spacing: 4) {
                if let e = s.engine, !e.local { Image(systemName: "cloud").font(.system(size: 9)) }
                Text(s.engine?.model.map { ($0 as NSString).lastPathComponent } ?? "Elegir modelo").lineLimit(1).truncationMode(.middle)
                Image(systemName: picking ? "chevron.up" : "chevron.down").font(.system(size: 7, weight: .bold))
            }
            .font(.system(size: 11.5)).foregroundColor(pal.muted).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!s.connected)
        .help(s.engine.map { $0.local ? "El modelo corre en tus equipos: tus notas no salen de ellos" : "Modelo remoto: el texto de las notas que lea se envía a su proveedor" } ?? "")
        .accessibilityLabel("Modelo: \(s.engine?.model ?? "ninguno"). Cambiar")
    }

    private var sendButton: some View {
        let stop = s.agent.busy
        return Button { stop ? s.cancel() : onSend() } label: {
            Image(systemName: stop ? "stop.fill" : "arrow.up").font(.system(size: stop ? 10 : 13, weight: .bold)).frame(width: 26, height: 26)
                .foregroundColor(stop ? pal.fg : pal.accentFg)
                .background(Circle().fill(stop ? pal.hover : pal.accent))
        }
        .buttonStyle(.plain)
        .opacity(stop || canSend ? 1 : 0.35)
        .disabled(!(stop || canSend))
        .help(stop ? "Detener" : "Enviar (Enter)")
        .accessibilityLabel(stop ? "Detener" : "Enviar")
    }

    private func pick() {
        let p = NSOpenPanel()
        p.allowsMultipleSelection = true
        p.canChooseDirectories = false
        p.allowedContentTypes = [.text, .pdf, .image, .sourceCode, .json]
        p.message = "Elige lo que quieres pasarle a Kio"
        p.level = .modalPanel
        NSApp.activate(ignoringOtherApps: true)
        p.begin { r in if r == .OK { Incoming.add(p.urls, into: s) } }
    }
}

enum AttachmentIcon {
    static func name(_ kind: String) -> String { ["pdf": "doc.richtext", "image": "photo", "selection": "text.quote"][kind] ?? "doc.text" }
}

/// Cuánto de la memoria de trabajo del modelo ocupa la conversación. Sin ventana conocida, solo los tokens.
struct ContextRing: View {
    let usage: Usage
    let pal: Palette
    var body: some View {
        HStack(spacing: 4) {
            if let f = usage.fill {
                ZStack {
                    Circle().stroke(pal.line2, lineWidth: 2)
                    Circle().trim(from: 0, to: max(0.02, f)).stroke(f > 0.85 ? pal.bad : pal.accent, style: StrokeStyle(lineWidth: 2, lineCap: .round)).rotationEffect(.degrees(-90))
                }.frame(width: 11, height: 11)
                Text("\(Int((f * 100).rounded())) %")
            } else if let c = usage.context { Text("\(Trace.tokens(c)) tokens") }
        }
        .font(.system(size: 11)).monospacedDigit().foregroundColor(pal.muted)
        .help(tip)
        .accessibilityElement(children: .ignore).accessibilityLabel(tip)
    }
    private var tip: String {
        guard let c = usage.context else { return "" }
        guard let w = usage.window else { return "La conversación ocupa \(Trace.tokens(c)) tokens. El proveedor no dice cuántos caben." }
        return "Contexto: \(Trace.tokens(c)) de \(Trace.tokens(w)) tokens. Si se llena, empieza una conversación nueva."
    }
}

/// Lista de modelos sobre el pie del chat: recientes arriba, búsqueda y aviso al pasar a uno remoto.
struct ModelPickerView: View {
    @ObservedObject var model: AppModel
    let pal: Palette
    @Binding var open: Bool
    @State private var query = ""
    @FocusState private var focused: Bool
    private var s: CompanionStore { model.store }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let c = s.confirmRemote { confirm(c) } else { list }
        }
        .frame(maxWidth: .infinity, maxHeight: 330, alignment: .top)
        .fixedSize(horizontal: false, vertical: true)
        .background(RoundedRectangle(cornerRadius: 10).fill(pal.surface))
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(pal.line2, lineWidth: 1))
        .shadow(color: .black.opacity(0.25), radius: 12, y: 4)
        .onChange(of: s.engine) { _ in open = false }
        .onExitCommand { close() }
    }

    private func close() { s.cancelRemote(); open = false }

    private func confirm(_ c: ModelOptions.Choice) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("¿Usar \(c.model)?").font(.system(size: 13, weight: .bold))
            Text("Ahora tu modelo corre en tus equipos. Con este, el texto de las notas que Kio lea se enviará a su proveedor.")
                .font(.system(size: 12.5)).foregroundColor(pal.fg2).fixedSize(horizontal: false, vertical: true)
            HStack {
                Button("Usarlo") { s.selectModel(c, confirmed: true) }.buttonStyle(KioButtonStyle(kind: .primary, pal: pal))
                Button("Cancelar") { s.cancelRemote() }.buttonStyle(KioButtonStyle(kind: .normal, pal: pal))
            }
        }.padding(12).frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var list: some View {
        TextField("Buscar modelo…", text: $query).textFieldStyle(.plain).font(.system(size: 13)).focused($focused)
            .padding(.horizontal, 12).padding(.vertical, 9)
            .onAppear { focused = true }
        Rectangle().fill(pal.line).frame(height: 1)
        if let o = s.models {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 1) {
                    if query.isEmpty {
                        if let c = o.current { row(c, current: true) }
                        ForEach(o.recents) { row($0) }
                    }
                    ForEach(o.filtered(query)) { g in
                        Text(g.label).font(.system(size: 10.5, weight: .semibold)).foregroundColor(pal.muted).padding(.horizontal, 12).padding(.top, 8).padding(.bottom, 2)
                        ForEach(g.models.prefix(query.isEmpty ? 40 : 200), id: \.self) { m in
                            row(.init(provider: g.provider, model: m, local: g.local), current: o.current?.provider == g.provider && o.current?.model == m)
                        }
                        if let n = g.note { Text("\(n).").font(.system(size: 11.5)).foregroundColor(pal.muted).padding(.horizontal, 12) }
                    }
                }.padding(.vertical, 6)
            }.frame(height: 270)
        } else {
            HStack(spacing: 8) { if s.loadingModels { ProgressView().controlSize(.small) }; Text(s.loadingModels ? "Pidiendo la lista…" : "No pude pedir la lista de modelos") }
                .font(.system(size: 12.5)).foregroundColor(pal.muted).padding(12)
        }
    }

    private func row(_ c: ModelOptions.Choice, current: Bool = false) -> some View {
        Button { current ? close() : s.selectModel(c) } label: {
            HStack(spacing: 6) {
                Image(systemName: "checkmark").font(.system(size: 9, weight: .bold)).opacity(current ? 1 : 0).frame(width: 12)
                Text(c.model).lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 4)
                if c.local { Text("en tu equipo").font(.system(size: 10.5)).foregroundColor(pal.muted) }
            }
            .font(.system(size: 12.5)).padding(.horizontal, 8).padding(.vertical, 4).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
}

/// Cuadro de texto: Enter envía, Mayús+Enter salta de línea, Esc cierra el panel. Empieza en una línea y crece.
struct ComposerField: NSViewRepresentable {
    @Binding var text: String
    @Binding var height: CGFloat
    var enabled: Bool
    var focusToken: Int
    var textColor: NSColor
    var caretColor: NSColor
    var onSubmit: () -> Void
    var onEscape: () -> Void
    var onPaste: (NSPasteboard) -> Void
    var onChange: (String) -> Void
    static let maxHeight: CGFloat = 120

    final class SubmitTextView: NSTextView {
        var onSubmit: () -> Void = {}
        var onEscape: () -> Void = {}
        var onPasteFiles: (NSPasteboard) -> Void = { _ in }
        var onResize: () -> Void = {}
        override func keyDown(with event: NSEvent) {
            let enter = event.keyCode == 36 || event.keyCode == 76
            if enter && !event.modifierFlags.contains(.shift) && !hasMarkedText() { onSubmit(); return }
            if event.keyCode == 53 { onEscape(); return }
            super.keyDown(with: event)
        }
        override func paste(_ sender: Any?) {
            if Incoming.accepts(.general) { onPasteFiles(.general) } else { super.paste(sender) }
        }
        override func validateUserInterfaceItem(_ item: NSValidatedUserInterfaceItem) -> Bool {
            if item.action == #selector(paste(_:)) && Incoming.accepts(.general) { return isEditable }
            return super.validateUserInterfaceItem(item)
        }
        // Un archivo soltado aquí es un adjunto, no su ruta escrita.
        override func draggingEntered(_ i: NSDraggingInfo) -> NSDragOperation { Incoming.accepts(i.draggingPasteboard) ? .copy : super.draggingEntered(i) }
        override func draggingUpdated(_ i: NSDraggingInfo) -> NSDragOperation { Incoming.accepts(i.draggingPasteboard) ? .copy : super.draggingUpdated(i) }
        override func performDragOperation(_ i: NSDraggingInfo) -> Bool {
            guard Incoming.accepts(i.draggingPasteboard) else { return super.performDragOperation(i) }
            onPasteFiles(i.draggingPasteboard)
            return true
        }
        override func setFrameSize(_ s: NSSize) { super.setFrameSize(s); onResize() }
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: ComposerField
        var lastToken = -1
        init(_ p: ComposerField) { parent = p }
        func textDidChange(_ n: Notification) {
            guard let tv = n.object as? NSTextView else { return }
            parent.text = tv.string
            parent.onChange(tv.string)
            measure(tv)
        }
        func measure(_ tv: NSTextView) {
            guard let c = tv.textContainer, let l = tv.layoutManager else { return }
            l.ensureLayout(for: c)
            let h = min(ComposerField.maxHeight, max(20, ceil(l.usedRect(for: c).height + tv.textContainerInset.height * 2)))
            if abs(h - parent.height) > 0.5 { DispatchQueue.main.async { self.parent.height = h } }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSScrollView()
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.borderType = .noBorder
        let tv = SubmitTextView()
        tv.delegate = context.coordinator
        tv.isRichText = false
        tv.allowsUndo = true
        tv.drawsBackground = false
        tv.font = .systemFont(ofSize: 13.5)
        tv.textContainerInset = NSSize(width: 0, height: 2)
        tv.isVerticallyResizable = true
        tv.isHorizontallyResizable = false
        tv.autoresizingMask = [.width]
        tv.textContainer?.widthTracksTextView = true
        tv.isAutomaticQuoteSubstitutionEnabled = false
        tv.setAccessibilityLabel("Mensaje para Kio")
        let co = context.coordinator
        tv.onResize = { [weak tv, weak co] in if let tv { co?.measure(tv) } }
        scroll.documentView = tv
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        context.coordinator.parent = self
        guard let tv = scroll.documentView as? SubmitTextView else { return }
        if tv.string != text { tv.string = text; context.coordinator.measure(tv) }
        tv.isEditable = enabled
        tv.isSelectable = enabled
        tv.textColor = textColor
        tv.insertionPointColor = caretColor
        tv.onSubmit = onSubmit
        tv.onEscape = onEscape
        tv.onPasteFiles = onPaste
        if context.coordinator.lastToken != focusToken {
            context.coordinator.lastToken = focusToken
            DispatchQueue.main.async { tv.window?.makeFirstResponder(tv) }
        }
    }
}
