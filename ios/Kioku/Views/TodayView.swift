import SwiftUI

struct TodayView: View {
    @ObservedObject var model: TodayModel
    @EnvironmentObject private var outbox: OutboxModel
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            if let today = model.output {
                content(today)
            } else if let error = model.error {
                FullScreenFailure(error: error) { await model.load() }
            } else {
                LoadingView()
            }
        }
        .navigationTitle("Hoy")
        .toolbar { ToolbarItem(placement: .topBarTrailing) { CaptureButton() } }
        .task { if model.output == nil { await model.load() } }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, model.output != nil { Task { await model.load() } }
        }
    }

    private func content(_ today: TodayData) -> some View {
        List {
            if let cachedAt = model.cachedAt {
                Section { OfflineBanner(cachedAt: cachedAt) }
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
            }
            if let error = model.error {
                Section { LoadFailureView(error: error) { Task { await model.load() } } }
            }
            queued
            if let date = today.date, ISODay.number(date) != nil {
                Section { Text(ISODay.human(date).capitalizedFirst).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader) }
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
            }
            if let focus = today.focus, focus.active { focusSection(focus) }
            nextStep(today)
            pending(today)
            inbox(today.inbox)
            resume(today.resume)
        }
        .refreshable { await model.load() }
    }

    // MARK: secciones

    private func focusSection(_ focus: TodayData.Focus) -> some View {
        Section("Foco en marcha") {
            if let path = focus.taskPath, let title = focus.taskTitle {
                NavigationLink(value: NoteRoute(path: path)) { Label(title, systemImage: "scope") }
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
                    NavigationLink(value: NoteRoute(path: suggestion.task.path)) {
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
                                NavigationLink(value: NoteRoute(path: alternative.task.path)) {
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
                    Text("No tienes tareas pendientes. Cuando crees alguna en el Mac, la próxima aparecerá aquí.")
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
        if !captures.isEmpty {
            Section {
                ForEach(captures) { capture in
                    VStack(alignment: .leading, spacing: 2) {
                        Label(capture.title, systemImage: "tray.and.arrow.up").lineLimit(2)
                        Text(capture.state == .failed ? "No se pudo enviar · mira Ajustes" : "Guardada en el iPhone · se enviará sola")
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
                    Label(plural(today.overdue, "tarea vencida", "tareas vencidas"), systemImage: "exclamationmark.circle.fill")
                        .foregroundStyle(.red)
                }
                if today.proposals > 0 {
                    Label(plural(today.proposals, "propuesta por revisar en el Mac", "propuestas por revisar en el Mac"), systemImage: "sparkles")
                }
            }
        }
    }

    @ViewBuilder
    private func inbox(_ inbox: TodayData.Inbox) -> some View {
        if inbox.count > 0 {
            Section {
                ForEach(inbox.items) { item in
                    NavigationLink(value: NoteRoute(path: item.path)) { Label(item.title, systemImage: "tray") }
                }
                if inbox.count > inbox.items.count {
                    Text("y \(inbox.count - inbox.items.count) más en el Mac").font(.footnote).foregroundStyle(.secondary)
                }
            } header: {
                Text(plural(inbox.count, "cosa sin organizar", "cosas sin organizar"))
            }
        }
    }

    @ViewBuilder
    private func resume(_ cards: [TodayData.ResumeCard]) -> some View {
        if !cards.isEmpty {
            Section("Retomar") {
                ForEach(cards) { card in
                    NavigationLink(value: NoteRoute(path: card.project.path)) {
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
        case let days?: idle = "parado hace \(days) d"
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
