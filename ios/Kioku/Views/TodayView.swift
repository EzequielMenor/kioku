import SwiftUI

struct TodayView: View {
    @ObservedObject var model: TodayModel
    @EnvironmentObject private var outbox: OutboxModel
    @EnvironmentObject private var workspace: WorkspaceRouter
    @Environment(\.dynamicTypeSize) private var typeSize
    /// Con barra lateral, captura, Kio y Ajustes ya están ahí: no se repiten aquí.
    @Environment(\.hasSidebar) private var hasSidebar

    var body: some View {
        List {
            entry
            queued
            if let today = model.output {
                content(today)
            } else if let error = model.error {
                Section { LoadFailureView(error: error) { Task { await model.load() } } }
            } else {
                ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear)
            }
        }
        .scrollContentBackground(.hidden)
        // En un iPad, las filas no se estiran de lado a lado.
        .frame(maxWidth: 680)
        .frame(maxWidth: .infinity)
        .background(Color.kiokuPaper.ignoresSafeArea())
        .refreshable { await model.load() }
        .navigationTitle("Hoy")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Text("記  Kioku").font(.system(.headline, design: .serif)).foregroundStyle(Color.kiokuInk)
                    .accessibilityLabel("Kioku")
            }
            if !hasSidebar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { workspace.panel = .settings } label: {
                        Image(systemName: outbox.attentionCount > 0 ? "exclamationmark.icloud" : "gearshape")
                    }
                    .accessibilityLabel("Ajustes y sincronización")
                }
            }
        }
        .task { if model.output == nil { await model.load() } }
    }

    private var entry: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(ISODay.human(model.output?.date ?? ISODay.today()).capitalizedFirst)
                .font(.system(.title, design: .serif, weight: .semibold))
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            if !hasSidebar { shortcuts }
        }
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets(top: 4, leading: 8, bottom: 4, trailing: 8))
        .listRowSeparator(.hidden)
    }

    @ViewBuilder
    private var shortcuts: some View {
        let layout = typeSize > .large ? AnyLayout(VStackLayout()) : AnyLayout(HStackLayout(spacing: 12))
        layout {
            Button { workspace.capture = .quickCapture } label: {
                Label("Captura rápida", systemImage: "square.and.pencil")
                    .frame(maxWidth: .infinity, minHeight: 52)
                    .foregroundStyle(Color.kiokuOnInk)
                    .background(Color.kiokuInk, in: RoundedRectangle(cornerRadius: 16))
            }
            Button { workspace.ask() } label: {
                HStack(spacing: 6) {
                    KioMark().frame(width: 30, height: 30)
                    Text("Hablar con Kio")
                }
                .padding(.horizontal, 6)
                .frame(maxWidth: .infinity, minHeight: 52)
                .foregroundStyle(Color.kiokuInk)
                .background(Color.kiokuInk.opacity(0.10), in: RoundedRectangle(cornerRadius: 16))
            }
        }
        .font(.subheadline.weight(.semibold))
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private func content(_ today: TodayData) -> some View {
        Group {
            if let cachedAt = model.cachedAt {
                Section { OfflineBanner(cachedAt: cachedAt) }
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
            }
            if let error = model.error {
                Section { LoadFailureView(error: error) { Task { await model.load() } } }
            }
            if let focus = today.focus, focus.active { focusSection(focus) }
            nextStep(today)
            pending(today)
            inbox(today.inbox)
            resume(today.resume)
        }
        .listRowBackground(Color.kiokuPage)
    }

    // MARK: secciones

    private func focusSection(_ focus: TodayData.Focus) -> some View {
        Section("Foco en marcha") {
            if let path = focus.taskPath, let title = focus.taskTitle {
                ItemRow(item: ItemRef(path: path, title: title, kind: .task)) {
                    Label(title, systemImage: "scope")
                }
            } else {
                Label(focus.taskTitle ?? "Estás en foco en el Mac", systemImage: "scope")
            }
        }
    }

    @ViewBuilder
    private func nextStep(_ today: TodayData) -> some View {
        if let suggestion = today.suggestion {
            let task = shown(suggestion.task)
            Section("Siguiente paso") {
                HStack(alignment: .top, spacing: 4) {
                    TaskCheckbox(task: task)
                    ItemRow(item: ItemRef(path: suggestion.task.path, title: task.title, kind: .task, task: task)) {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(task.title).font(.headline).strikethrough(isClosed(task))
                            if let project = suggestion.task.projectTitle, !project.isEmpty {
                                Label(project, systemImage: "folder").font(.subheadline).foregroundStyle(.secondary)
                            }
                            if !suggestion.reasons.isEmpty {
                                Text(suggestion.reasons.joined(separator: " · ").capitalizedFirst).font(.subheadline).foregroundStyle(.secondary)
                            }
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
                if !today.alternatives.isEmpty {
                    DisclosureGroup("Otras opciones (\(today.alternatives.count))") {
                        ForEach(today.alternatives) { alternative in
                            let option = shown(alternative.task)
                            HStack(alignment: .top, spacing: 4) {
                                TaskCheckbox(task: option)
                                ItemRow(item: ItemRef(path: alternative.task.path, title: option.title, kind: .task, task: option)) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(option.title).strikethrough(isClosed(option))
                                        if !alternative.reasons.isEmpty {
                                            Text(alternative.reasons.joined(separator: " · ").capitalizedFirst).font(.footnote).foregroundStyle(.secondary)
                                        }
                                    }
                                    .accessibilityElement(children: .combine)
                                }
                            }
                        }
                    }
                }
            }
        } else {
            Section {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Tu próxima tarea").font(.headline)
                    Text("No hay una tarea sugerida. Cuéntale a Kio qué tienes pendiente y te ayuda a planificar el día.")
                        .font(.subheadline).foregroundStyle(.secondary)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    /// La tarea con el estado que ya pidió el usuario, aunque el cambio aún no haya llegado al Mac.
    private func shown(_ task: TaskItem) -> TaskItem {
        guard let status = outbox.statusOverrides()[task.path], status != task.status else { return task }
        return task.with(status: status, doneAt: task.doneAt)
    }

    private func isClosed(_ task: TaskItem) -> Bool { task.status == .done || task.status == .dropped }

    /// Capturas y cambios que esperan a enviarse al Mac.
    @ViewBuilder
    private var queued: some View {
        let captures = outbox.pendingCaptures
        if outbox.attentionCount > 0 {
            Button { workspace.panel = .settings } label: {
                Label("Revisar cambios sin enviar", systemImage: "exclamationmark.icloud")
            }
        }
        if !captures.isEmpty {
            Section {
                ForEach(captures) { capture in
                    VStack(alignment: .leading, spacing: 2) {
                        Label(capture.title, systemImage: "tray.and.arrow.up").lineLimit(2)
                        Text(capture.state == .failed ? "No se pudo enviar · mira Ajustes" : "Guardada en este dispositivo · se enviará sola")
                            .font(.footnote).foregroundStyle(capture.state == .failed ? Color.red : Color.secondary)
                    }
                    .accessibilityElement(children: .combine)
                }
            } header: {
                Text("Pendientes de enviar")
            }
        }
    }

    @ViewBuilder
    private func pending(_ today: TodayData) -> some View {
        if today.overdue > 0 || today.proposals > 0 {
            Section("Pendiente") {
                if today.overdue > 0 {
                    Button { workspace.selection = .tasks } label: {
                        Label(plural(today.overdue, "tarea vencida", "tareas vencidas"), systemImage: "exclamationmark.circle.fill")
                            .foregroundStyle(.red)
                    }
                }
                if today.proposals > 0 {
                    Button { workspace.panel = .proposals } label: {
                        Label(plural(today.proposals, "propuesta por revisar", "propuestas por revisar"), systemImage: "sparkles")
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func inbox(_ inbox: TodayData.Inbox) -> some View {
        let visible = inbox.items.filter { !outbox.pendingDeletePaths.contains($0.path) }
        let hidden = inbox.items.count - visible.count
        let count = max(0, inbox.count - hidden)
        if count > 0 || inbox.count > inbox.items.count {
            Section {
                ForEach(visible) { item in
                    ItemRow(item: ItemRef(path: item.path, title: item.title, kind: .capture)) {
                        Label(item.title, systemImage: "tray")
                    }
                }
                if inbox.count > inbox.items.count {
                    Button("Ver toda la bandeja") { workspace.openInbox() }
                }
            } header: {
                Text(plural(count, "cosa sin organizar", "cosas sin organizar"))
            }
        }
    }

    @ViewBuilder
    private func resume(_ cards: [TodayData.ResumeCard]) -> some View {
        if !cards.isEmpty {
            Section("Retomar") {
                ForEach(cards) { card in
                    ItemRow(item: ItemRef(path: card.project.path, title: card.project.title, kind: .project,
                                          detail: resumeSubtitle(card))) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(card.project.title).font(.headline)
                            Text(resumeSubtitle(card)).font(.subheadline).foregroundStyle(.secondary)
                            if let checkpoint = card.lastCheckpoint {
                                Text(checkpoint).font(.footnote).lineLimit(3)
                            }
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
            }
        }
    }

    private func resumeSubtitle(_ card: TodayData.ResumeCard) -> String {
        let idle: String
        switch card.idleDays {
        case nil: idle = "sin actividad registrada"
        case 0?: idle = "activo hoy"
        case 1?: idle = "ayer"
        case let days?: idle = "hace \(days) días"
        }
        return "\(idle) · \(plural(card.openTasks, "tarea abierta", "tareas abiertas"))"
    }
}

extension String {
    /// Primera letra en mayúscula, sin tocar el resto («vence hoy · ya la empezaste» → «Vence hoy · ya la empezaste»).
    var capitalizedFirst: String {
        guard let first else { return self }
        return first.uppercased() + dropFirst()
    }
}
