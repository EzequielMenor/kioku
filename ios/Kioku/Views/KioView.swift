import Foundation
import SwiftUI
import UIKit

struct KioView: View {
    @ObservedObject var model: KioModel
    @EnvironmentObject private var navigator: NoteNavigator
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.drafts) private var drafts
    @Environment(\.kioWantsFocus) private var wantsFocus
    @State private var pendingUndo: KioAction?
    @State private var pendingJob: [KioAction] = []
    @State private var activityUndo: KioAction?
    @State private var showActivity = false
    @State private var showConversations = false
    @State private var confirmFullPermissions = false
    /// Si estaba abajo, la vista sigue la respuesta; si sube a leer, deja de arrastrar y ofrece «Ir al final».
    @State private var follow = true
    @State private var atBottom = true
    @State private var positioned = false
    @State private var legacyBottomY: CGFloat = 0
    @State private var viewportBottomY: CGFloat = 0
    @State private var legacyDragging = false

    @FocusState private var composing: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var suggestions: [String] {
        model.attachedPath == nil
            ? ["¿Qué hago hoy?", "Resume mis notas recientes", "Ayúdame a ordenar mis ideas"]
            : ["Resume lo esencial de esta nota", "¿Qué pasos me quedan por dar?", "Busca otras notas relacionadas"]
    }

    var body: some View {
        VStack(spacing: 0) {
            if model.shouldWarnAboutExternalData {
                VStack(alignment: .leading, spacing: 4) {
                    Label("Modelo externo\(model.modelName.map { " · \($0)" } ?? " (proveedor no identificado)")", systemImage: "network")
                        .foregroundStyle(.secondary)
                    if model.hasPermanentConsent {
                        Text("Permiso guardado · puedes retirarlo en Ajustes")
                    } else if model.hasRememberedConsent {
                        Button("Retirar permiso de esta sesión") { model.forgetConsent() }
                    }
                }
                .font(.footnote)
                .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal).padding(.vertical, 8)
            }
            if model.available == nil {
                ProgressView("Comprobando conexión con el Mac…")
                    .font(.footnote).padding(.vertical, 8)
            } else if model.available == false {
                Label(model.availabilityReason ?? "Kio no está disponible. Comprueba que el Mac esté encendido y conectado.", systemImage: "wifi.slash")
                    .font(.footnote).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading).padding()
                if !model.draft.isEmpty {
                    Text("Tu borrador sigue aquí. Envíalo cuando vuelva la conexión.")
                        .font(.footnote).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal)
                }
                Button("Comprobar conexión") { Task { await model.refresh() } }
                    .padding(.horizontal)
            }
            if let error = model.error {
                Text(error).font(.footnote).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal)
            }
            ScrollViewReader { proxy in
                ZStack(alignment: .bottomTrailing) {
                    scrollContent(proxy: proxy)
                        .onChange(of: model.messages.count) { _, _ in scrollToBottomAfterUpdate(proxy: proxy) }
                        .onChange(of: model.busy) { _, busy in if busy { scrollToBottomAfterUpdate(proxy: proxy) } }
                        .onChange(of: model.conversationID) { _, _ in
                            follow = true
                            positioned = false
                            DispatchQueue.main.async { proxy.scrollTo("kioBottom", anchor: .bottom) }
                        }
                    if !follow && !atBottom && !model.messages.isEmpty {
                        Button {
                            follow = true
                            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
                                proxy.scrollTo("kioBottom", anchor: .bottom)
                            }
                        } label: {
                            Label("Ir al final", systemImage: "arrow.down")
                        }
                        .font(.footnote.weight(.semibold))
                        .padding(.horizontal, 12).padding(.vertical, 8)
                        .background(.ultraThinMaterial, in: Capsule())
                        .overlay(Capsule().strokeBorder(Color.kiokuInk.opacity(0.15)))
                        .padding(.trailing, 16).padding(.bottom, 16)
                        .transition(.opacity)
                        .accessibilityHint("Baja hasta lo último que dijo Kio")
                    }
                }
            }
            composer
        }
        .background(Color.kiokuPaper.ignoresSafeArea())
        .onChange(of: wantsFocus.wrappedValue, initial: true) { _, wants in
            guard wants else { return }
            wantsFocus.wrappedValue = false
            Task { composing = true }
        }
        .navigationTitle("Kio").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarLeading) {
                Button("Conversaciones", systemImage: "bubble.left.and.bubble.right") { showConversations = true }
                    .labelStyle(.iconOnly)
                Button("Actividad", systemImage: "clock.arrow.circlepath") { showActivity = true }
                    .labelStyle(.iconOnly)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button("Nueva conversación", systemImage: "square.and.pencil") {
                    follow = true
                    positioned = false
                    model.newConversation()
                }
                .labelStyle(.iconOnly).disabled(model.busy)
            }
        }
        .sheet(isPresented: $showConversations) {
            NavigationStack {
                List(model.conversations) { conversation in
                    Button {
                        Task { await model.open(conversation.id); showConversations = false }
                    } label: {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(conversation.title).font(.body)
                                Text(conversation.displayLine).font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer(minLength: 0)
                            if conversation.id == model.conversationID {
                                Image(systemName: "checkmark").foregroundStyle(Color.kiokuInk).accessibilityLabel("Conversación abierta")
                            }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(model.busy || conversation.id == model.conversationID)
                }
                .navigationTitle("Conversaciones")
                .navigationBarTitleDisplayMode(.inline)
                .overlay {
                    if model.conversations.isEmpty {
                        ContentUnavailableView("Sin conversaciones", systemImage: "bubble.left.and.bubble.right",
                                               description: Text("Las que mantengas con Kio desde este dispositivo se guardan en el Mac y aparecerán aquí."))
                    }
                }
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cerrar") { showConversations = false } }
                    ToolbarItem(placement: .primaryAction) {
                        Button("Actualizar") { Task { await model.loadConversations() } }.disabled(model.busy)
                    }
                }
            }
            .privacyShield()
            .task { await model.loadConversations() }
        }
        .sheet(isPresented: $showActivity) {
            NavigationStack {
                List(model.actions) { action in
                    VStack(alignment: .leading, spacing: 8) {
                        Text(action.summary).font(.body)
                        Text(action.displayTime).font(.caption).foregroundStyle(.secondary)
                        if action.undone == nil {
                            Button("Deshacer") { activityUndo = action }
                                .font(.subheadline)
                        } else { Label("Deshecho", systemImage: "arrow.uturn.backward").font(.caption) }
                    }.padding(.vertical, 4)
                }
                .navigationTitle("Actividad reciente")
                .overlay {
                    if model.actions.isEmpty {
                        ContentUnavailableView("Sin actividad", systemImage: "clock",
                                               description: Text("Aquí verás los cambios que haga Kio desde el móvil."))
                    }
                }
                .safeAreaInset(edge: .bottom) {
                    if let error = model.error { Text(error).font(.footnote).padding().background(.bar) }
                }
                .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Listo") { showActivity = false } } }
                .alert("¿Deshacer esta acción?", isPresented: Binding(
                    get: { activityUndo != nil }, set: { if !$0 { activityUndo = nil } }
                )) {
                    Button("Deshacer", role: .destructive) {
                        if let action = activityUndo { performUndo(action) }
                        activityUndo = nil
                    }
                    Button("Cancelar", role: .cancel) { activityUndo = nil }
                } message: { Text(activityUndo?.summary ?? "") }
            }
            .privacyShield()
        }
        .alert("¿Deshacer esta acción?", isPresented: Binding(
            get: { pendingUndo != nil }, set: { if !$0 { pendingUndo = nil } }
        )) {
            Button("Deshacer", role: .destructive) {
                if let action = pendingUndo { performUndo(action) }
                pendingUndo = nil
            }
            Button("Cancelar", role: .cancel) { pendingUndo = nil }
        } message: { Text(pendingUndo?.summary ?? "") }
        .alert("¿Deshacer todo este turno?", isPresented: Binding(
            get: { !pendingJob.isEmpty }, set: { if !$0 { pendingJob = [] } }
        )) {
            Button("Deshacer todo", role: .destructive) {
                let job = pendingJob
                pendingJob = []
                performUndoJob(job)
            }
            Button("Cancelar", role: .cancel) { pendingJob = [] }
        } message: {
            Text("Se deshace todo lo que Kio cambió en esta respuesta. Si alguna nota se ha modificado después, no se deshace nada.")
        }
        .alert("Compartir datos con el proveedor externo", isPresented: $model.requiresExternalConsent) {
            Button("Enviar solo esta vez") { Task { await model.send(consent: .once) } }
            if model.canAllowAlways {
                Button("Permitir siempre a este modelo y enviar") { Task { await model.send(consent: .always) } }
            } else if model.canRememberConsent {
                Button("Permitir en esta sesión y enviar") { Task { await model.send(consent: .session) } }
            }
            Button("Cancelar", role: .cancel) {}
        } message: {
            if model.canAllowAlways, let origin = model.consentOrigin {
                Text("\(origin) recibirá el mensaje y las notas que Kio consulte. Si eliges «Permitir siempre», también podrá organizar tus capturas en segundo plano. Puedes retirar el permiso en Ajustes.")
            } else {
                Text("El proveedor recibirá tu mensaje, la ruta de referencia y el contenido de las notas que Kio consulte para responder.")
            }
        }
        .confirmationDialog("¿Dejar que Kio lo haga todo sin preguntar?", isPresented: $confirmFullPermissions, titleVisibility: .visible) {
            Button("Usar permisos completos") { Task { await model.setPermissions(.full) } }
            Button("Cancelar", role: .cancel) {}
        } message: {
            Text("También podrá mandar notas a la papelera. Podrás deshacer lo que haga. Los cambios que vengan de una web o un adjunto seguirán pidiendo permiso.")
        }
        .task {
            model.useDraftStore(drafts)
            await model.refresh()
        }
        .onChange(of: scenePhase) { _, phase in if phase == .active { Task { await model.refresh() } } }
    }

    // MARK: - Desplazamiento

    @ViewBuilder
    private func scrollContent(proxy: ScrollViewProxy) -> some View {
        if #available(iOS 18.0, *) {
            baseScroll
                .onScrollGeometryChange(for: KioScrollMetrics.self) { geometry in
                    KioScrollMetrics(offsetY: geometry.contentOffset.y, contentHeight: geometry.contentSize.height,
                                     containerHeight: geometry.containerSize.height)
                } action: { old, new in
                    handleMetrics(old: old, new: new, proxy: proxy)
                }
        } else {
            baseScroll
                .background(GeometryReader { geometry in
                    Color.clear.preference(key: KioViewportBottomKey.self, value: geometry.frame(in: .global).maxY)
                })
                .onPreferenceChange(KioViewportBottomKey.self) { viewportBottomY = $0 }
                .onPreferenceChange(KioBottomYKey.self) { y in handleLegacyBottom(y, proxy: proxy) }
                .simultaneousGesture(DragGesture(minimumDistance: 5).onChanged { _ in
                    legacyDragging = true
                }.onEnded { _ in
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { legacyDragging = false }
                })
        }
    }

    /// Los cambios de tamaño (texto nuevo, respuesta final) llegan ya medidos: aquí sí se baja sin saltos a ciegas.
    private func handleMetrics(old: KioScrollMetrics, new: KioScrollMetrics, proxy: ScrollViewProxy) {
        guard new.contentHeight > 0, new.containerHeight > 0 else { return }
        let atBottomNow = new.offsetY + new.containerHeight >= new.contentHeight - 60
        atBottom = atBottomNow
        if !positioned {
            positioned = true
            if follow { DispatchQueue.main.async { proxy.scrollTo("kioBottom", anchor: .bottom) } }
            return
        }
        let grew = new.contentHeight > old.contentHeight + 0.5
        let resized = abs(new.containerHeight - old.containerHeight) > 0.5
        if (grew || resized) && follow {
            DispatchQueue.main.async { proxy.scrollTo("kioBottom", anchor: .bottom) }
            return
        }
        let shrank = new.contentHeight < old.contentHeight - 0.5
        if abs(new.offsetY - old.offsetY) > 0.5 || shrank || resized {
            follow = atBottomNow
        }
    }

    private func handleLegacyBottom(_ y: CGFloat, proxy: ScrollViewProxy) {
        let previous = legacyBottomY
        legacyBottomY = y
        guard viewportBottomY > 0, y > 0 else { return }
        let nowAtBottom = y <= viewportBottomY + 60
        atBottom = nowAtBottom
        if legacyDragging {
            follow = nowAtBottom
        } else if follow && (previous == 0 || y > previous + 0.5) {
            DispatchQueue.main.async { proxy.scrollTo("kioBottom", anchor: .bottom) }
        }
    }

    private func scrollToBottomAfterUpdate(proxy: ScrollViewProxy) {
        guard follow else { return }
        DispatchQueue.main.async { proxy.scrollTo("kioBottom", anchor: .bottom) }
    }

    @ViewBuilder
    private var baseScroll: some View {
        ScrollView {
            if model.messages.isEmpty {
                VStack(spacing: 20) {
                    KioMark(state: model.busy ? "thinking" : "idle", interactive: true).frame(width: 76, height: 76).padding(.top, 40)
                    Text(model.attachedPath == nil ? "¿En qué te ayudo?" : "¿Qué quieres saber de esta nota?")
                        .font(.system(.title, design: .serif, weight: .semibold))
                        .multilineTextAlignment(.center)
                    if model.busy {
                        Text(progressLabel).font(.footnote).foregroundStyle(.secondary)
                    } else if model.draft.isEmpty && model.available == true {
                        VStack(spacing: 10) {
                            ForEach(suggestions, id: \.self) { phrase in
                                Button {
                                    model.draft = phrase
                                    composing = true
                                } label: {
                                    HStack(spacing: 12) {
                                        Text(phrase).multilineTextAlignment(.leading)
                                        Spacer()
                                        Image(systemName: "arrow.up.left").accessibilityHidden(true)
                                    }
                                    .padding(.horizontal, 16).padding(.vertical, 14)
                                    .background(Color.kiokuInk.opacity(0.10), in: RoundedRectangle(cornerRadius: 16))
                                }
                                .accessibilityHint("Prepara la pregunta para que puedas editarla antes de enviarla")
                            }
                        }
                        .padding(.horizontal, 4)
                        Text("Puedes darle contexto aquí. La memoria permanente de Kioku se gestiona en el Mac.")
                            .font(.footnote).foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                    }
                }.frame(maxWidth: .infinity).padding()
            } else {
                LazyVStack(alignment: .leading, spacing: 18) {
                    ForEach(model.messages) { message in
                        messageView(message).id(message.id)
                    }
                    if model.busy { liveReply.id("liveReply") }
                    Color.clear.frame(height: 1).id("kioBottom")
                        .background(GeometryReader { geometry in
                            Color.clear.preference(key: KioBottomYKey.self, value: geometry.frame(in: .global).maxY)
                        })
                }.padding()
            }
        }
        .scrollDismissesKeyboard(.interactively)
    }

    // MARK: - Respuesta en curso

    /// Lo que Kio está escribiendo, ya con formato, en el sitio donde quedará su respuesta.
    private var liveReply: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Kio").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            if !model.liveText.isEmpty {
                MarkdownView(blocks: Markdown.parse(KioText.wrapped(model.liveText)))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .selectable(KioText.allowsSelection(model.liveText))
                    .environment(\.openURL, OpenURLAction { url in
                        if case .system = LinkPolicy.route(for: url) { return .systemAction }
                        return .discarded
                    })
            }
            HStack(spacing: 8) {
                Image(systemName: "ellipsis")
                    .font(.title3.weight(.bold)).foregroundStyle(Color.kiokuInk)
                    .symbolEffect(.variableColor.iterative, options: .repeating, isActive: !reduceMotion)
                    .accessibilityHidden(true)
                Text(progressLabel).font(.subheadline).foregroundStyle(.secondary)
            }
            if let activity = model.liveActivity {
                Text("Último paso: \(activity)").font(.footnote).foregroundStyle(.secondary)
            }
            if let startedAt = model.replyStartedAt {
                Text("Tiempo transcurrido: \(startedAt, style: .timer)")
                    .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
            }
        }
        .padding(14).frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.kiokuPage, in: RoundedRectangle(cornerRadius: 16))
    }

    private var progressLabel: String {
        if !model.awaitingReply { return "Comprobando conexión…" }
        if !model.liveText.isEmpty { return "Kio está respondiendo…" }
        if model.liveStatus.isEmpty { return "Esperando respuesta del Mac…" }
        return model.liveStatus == model.liveActivity ? "Kio está trabajando…" : model.liveStatus
    }

    // MARK: - Escribir

    private var composer: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let path = model.attachedPath {
                HStack {
                    Label(NoteName.title(fromPath: path), systemImage: "doc.text").lineLimit(2)
                        .accessibilityLabel("Nota en el Mac: \(path)")
                    Spacer()
                    Button("Quitar referencia", systemImage: "xmark.circle.fill") { model.clearAttachment() }
                        .labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44)
                        .disabled(model.busy)
                }.font(.subheadline).foregroundStyle(Color.kiokuInk)
            }
            if let mode = model.permissions {
                permissionsMenu(mode)
            }
            HStack(alignment: .bottom, spacing: 10) {
                if composing {
                    Button {
                        composing = false
                    } label: {
                        Image(systemName: "keyboard.chevron.compact.down")
                            .font(.title3)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("Ocultar teclado")
                }
                TextField("Pregunta a Kio…", text: $model.draft, axis: .vertical)
                    .lineLimit(1...5).focused($composing)
                    .padding(.horizontal, 14).padding(.vertical, 12)
                    .background(Color.kiokuPage, in: RoundedRectangle(cornerRadius: 20))
                    .disabled(model.busy && !model.awaitingReply)
                if model.busy && model.awaitingReply {
                    if model.stopping {
                        ProgressView().frame(minWidth: 44, minHeight: 44)
                            .accessibilityLabel("Deteniendo la respuesta")
                    } else {
                        Button("Detener", systemImage: "stop.circle.fill") {
                            Task { await model.stopReply() }
                        }
                        .labelStyle(.iconOnly).font(.largeTitle).frame(minWidth: 44, minHeight: 44)
                        .accessibilityLabel("Detener respuesta")
                        .accessibilityHint("Cancela la respuesta de Kio y conserva lo que ya haya hecho")
                    }
                } else {
                    Button("Enviar", systemImage: "arrow.up.circle.fill") {
                        composing = false
                        follow = true
                        Task { await model.send() }
                    }
                    .labelStyle(.iconOnly).font(.largeTitle).frame(minWidth: 44, minHeight: 44)
                        // Con teclado físico: ⌘↩ envía; ↩ solo sigue añadiendo líneas.
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(model.busy || model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                                  || !model.metadataLoaded || model.available != true)
                }
            }
        }
        .padding(.horizontal).padding(.vertical, 10)
        .background(Color.kiokuPaper)
    }

    private func permissionsMenu(_ mode: KioPermissions) -> some View {
        Menu {
            // Toggle y no Picker: en un menú, sus dos textos se ven como título y detalle.
            ForEach(KioPermissions.allCases, id: \.self) { option in
                Toggle(isOn: Binding(get: { option == mode }, set: { _ in
                    guard option != mode else { return }
                    if option == .full {
                        confirmFullPermissions = true
                    } else {
                        Task { await model.setPermissions(option) }
                    }
                })) {
                    Text(option.title)
                    Text(option.detail)
                    Image(systemName: option.icon)
                }
            }
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Image(systemName: mode.icon)
                Text(mode.title).multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                Image(systemName: "chevron.up.chevron.down").font(.caption2)
            }
            .font(.footnote)
            .foregroundStyle(Color.secondary)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .accessibilityLabel(Text("Permisos de Kio: \(mode.title)"))
        .accessibilityHint(Text(mode.detail))
        .disabled(model.busy || model.savingPermissions)
    }

    private func performUndo(_ action: KioAction) {
        Task {
            if await model.undo(action) {
                UIAccessibility.post(notification: .announcement, argument: "Deshecho")
            }
        }
    }

    private func performUndoJob(_ job: [KioAction]) {
        Task {
            if await model.undoJob(job) {
                UIAccessibility.post(notification: .announcement, argument: "Deshecho")
            }
        }
    }

    @ViewBuilder private func messageView(_ message: KioModel.Message) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(message.stopped ? "Kio · detenida" : (message.recoverableDraft != nil ? "Sin respuesta" : (message.fromAssistant ? "Kio" : "Tú")))
                .font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            if message.fromAssistant && message.recoverableDraft == nil {
                KioMarkdownBubble(text: message.text, blocks: message.blocks)
            } else {
                if let path = message.notePath {
                    Label(NoteName.title(fromPath: path), systemImage: "doc.text")
                        .font(.caption.weight(.medium))
                        .padding(.horizontal, 8).padding(.vertical, 4)
                        .background(Color.kiokuInk.opacity(0.08), in: Capsule())
                        .accessibilityLabel("Nota: \(NoteName.title(fromPath: path))")
                }
                if !message.text.isEmpty {
                    CollapsiblePlainText(text: message.text)
                }
            }
            if let previous = message.recoverableDraft {
                Button("Recuperar texto", systemImage: "arrow.uturn.backward") {
                    model.restore(previous)
                    composing = true
                }
                .font(.footnote)
                .disabled(!model.canRestoreDraft)
            }
            if !message.sources.isEmpty {
                DisclosureGroup(message.sources.count == 1 ? "Ha leído 1 nota" : "Ha leído \(message.sources.count) notas") {
                    ForEach(message.sources, id: \.self) { path in
                        Button { navigator.open(path) } label: {
                            Label(KioText.sourceTitle(path), systemImage: "doc.text")
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                .contentShape(Rectangle())
                        }.buttonStyle(.plain)
                    }
                }
                .font(.footnote).foregroundStyle(.secondary)
            }
            let singles = model.singleUndos(in: message.actions)
            let undone = model.undone(in: message.actions)
            ForEach(message.actions) { action in
                if undone.contains(action.id) {
                    Label("Deshecho · \(action.summary)", systemImage: "arrow.uturn.backward")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                } else if singles.contains(action.id) {
                    Button("Deshacer · \(action.summary)") { pendingUndo = action }
                        .font(.footnote)
                } else {
                    Text(action.summary).font(.footnote).foregroundStyle(.secondary)
                }
            }
            let job = model.undoableJob(in: message.actions)
            if !job.isEmpty {
                Button("Deshacer todo", systemImage: "arrow.uturn.backward.circle") { pendingJob = job }
                    .font(.footnote.weight(.semibold))
            }
        }
        .padding(14).frame(maxWidth: .infinity, alignment: .leading)
        .background(message.fromAssistant ? Color.kiokuPage : Color.kiokuInk.opacity(0.10), in: RoundedRectangle(cornerRadius: 16))
        .accessibilityElement(children: .contain)
    }
}

// MARK: - Piezas del mensaje

private struct KioMarkdownBubble: View {
    let text: String
    let blocks: [MarkdownBlock]
    @State private var expanded = false

    var body: some View {
        let long = text.count > KioText.collapseLimit
        let shown = long && !expanded ? KioText.preview(text) : text
        let parsed = long ? Markdown.parse(KioText.wrapped(shown)) : blocks
        VStack(alignment: .leading, spacing: 8) {
            MarkdownView(blocks: parsed)
                .selectable(!long && KioText.allowsSelection(text))
                .environment(\.openURL, OpenURLAction { url in
                    if case .system = LinkPolicy.route(for: url) { return .systemAction }
                    return .discarded
                })
            if long {
                Button(expanded ? "Ver menos" : "Ver todo") { expanded.toggle() }
                    .font(.footnote)
            }
        }
    }
}

private struct CollapsiblePlainText: View {
    let text: String
    @State private var expanded = false

    var body: some View {
        let long = text.count > KioText.collapseLimit
        let shown = long && !expanded ? KioText.preview(text) : text
        VStack(alignment: .leading, spacing: 8) {
            Text(KioText.wrapped(shown))
                .frame(maxWidth: .infinity, alignment: .leading)
                .selectable(!long && KioText.allowsSelection(text))
            if long {
                Button(expanded ? "Ver menos" : "Ver todo") { expanded.toggle() }
                    .font(.footnote)
            }
        }
    }
}

private extension View {
    @ViewBuilder func selectable(_ enabled: Bool) -> some View {
        if enabled { textSelection(.enabled) } else { self }
    }
}

// MARK: - Métricas de desplazamiento

private struct KioScrollMetrics: Equatable {
    let offsetY: CGFloat
    let contentHeight: CGFloat
    let containerHeight: CGFloat
}

private struct KioBottomYKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

private struct KioViewportBottomKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

extension KioAction {
    var displayTime: String {
        let date = (try? Date(ts, strategy: .iso8601.time(includingFractionalSeconds: true)))
            ?? (try? Date(ts, strategy: .iso8601))
        return date?.formatted(date: .abbreviated, time: .shortened) ?? ts
    }
}

extension KioConversationSummary {
    var displayLine: String {
        let date = (try? Date(updatedAt, strategy: .iso8601.time(includingFractionalSeconds: true)))
            ?? (try? Date(updatedAt, strategy: .iso8601))
        let when = date?.formatted(date: .abbreviated, time: .shortened) ?? updatedAt
        return "\(when) · \(count == 1 ? "1 mensaje" : "\(count) mensajes")"
    }
}

private extension KioPermissions {
    var title: String {
        switch self {
        case .ask: return "Preguntar"
        case .auto: return "Auto"
        case .full: return "Permisos completos"
        }
    }

    var detail: String {
        switch self {
        case .ask: return "Te enseña los cambios antes de hacerlos"
        case .auto: return "Hace lo que le pides; pregunta si no está claro y antes de borrar"
        case .full: return "Hace todo, también borrar. Puedes deshacerlo"
        }
    }

    var icon: String {
        switch self {
        case .ask: return "hand.raised"
        case .auto: return "bolt"
        case .full: return "lock.open"
        }
    }
}
