import SwiftUI

/// Inicio: tu día y cómo está lo demás. En el iPhone, una columna que no repite lo que ya está en las pestañas; junto a la
/// barra lateral y con sitio, dos columnas como en el Mac.
struct TodayView: View {
    @ObservedObject var model: TodayModel
    @EnvironmentObject private var outbox: OutboxModel
    @EnvironmentObject private var workspace: WorkspaceRouter
    @EnvironmentObject private var navigator: NoteNavigator
    @Environment(\.dynamicTypeSize) private var typeSize
    /// Con barra lateral, captura, Kio y Ajustes ya están ahí: no se repiten aquí.
    @Environment(\.hasSidebar) private var hasSidebar
    @State private var width: CGFloat = 0

    private var twoColumns: Bool { hasSidebar && width >= 640 && !typeSize.isAccessibilitySize }

    var body: some View {
        // Cada minuto, para que «ahora» y lo que ya pasó sigan siendo verdad con la pantalla abierta.
        TimelineView(.everyMinute) { timeline in
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    entry(today: ISODay.today(now: timeline.date))
                    queued
                    if let today = model.output {
                        content(today, now: timeline.date)
                    } else if let error = model.error {
                        HomeCard { LoadFailureView(error: error) { Task { await model.load() } }.padding(16) }
                    } else {
                        ProgressView().frame(maxWidth: .infinity)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                // En un iPad, las filas no se estiran de lado a lado.
                .frame(maxWidth: twoColumns ? 1000 : 680)
                .frame(maxWidth: .infinity)
            }
        }
        .background(GeometryReader { space in
            Color.clear.onChange(of: space.size.width, initial: true) { _, value in width = value }
        })
        .background(Color.kiokuPaper.ignoresSafeArea())
        .refreshable { await model.load() }
        .navigationTitle("Inicio")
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

    private func entry(today: String) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(ISODay.human(today).capitalizedFirst)
                .font(.system(.title, design: .serif, weight: .semibold))
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 8)
                .accessibilityAddTraits(.isHeader)
            if !hasSidebar { shortcuts }
        }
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
    private func content(_ today: TodayData, now: Date) -> some View {
        let day = ISODay.today(now: now)
        if let cachedAt = model.cachedAt { OfflineBanner(cachedAt: cachedAt).padding(.horizontal, 8) }
        if let error = model.error {
            HomeCard { LoadFailureView(error: error) { Task { await model.load() } }.padding(16) }
        }
        if let home = today.home {
            pins(home.pins.filter { !hidden.contains($0.path) })
            if let focus = today.focus, focus.active { focusCard(focus) }
            let columns = twoColumns ? AnyLayout(HStackLayout(alignment: .top, spacing: 26)) : AnyLayout(VStackLayout(spacing: 22))
            columns {
                agenda(home, from: today.date, day: day, minute: ISODay.minute(now: now))
                VStack(spacing: 22) {
                    if !hasSidebar { attention(today, home: home, day: day) }
                    doors(today, home: home, day: day)
                }
            }
        } else {
            if let focus = today.focus, focus.active { focusCard(focus) }
            attention(today, home: nil, day: day)
            HomeCard {
                Text(model.cachedAt == nil
                     ? "Actualiza Kioku en el Mac a la versión 0.15.0 o posterior para ver aquí tu agenda y lo que tengas fijado."
                     : "Tu agenda y lo que tengas fijado aparecerán cuando vuelva la conexión con el Mac.")
                    .font(.subheadline).foregroundStyle(.secondary).padding(16)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    // MARK: secciones

    private var hidden: Set<String> { outbox.pendingDeletePaths }

    /// Lo que aquí ya no está pendiente, aunque el Mac aún no lo sepa.
    private var closed: Set<String> {
        hidden.union(outbox.statusOverrides().filter { $0.value == .done || $0.value == .dropped }.keys)
    }

    @ViewBuilder
    private func pins(_ pins: [HomeSummary.Pin]) -> some View {
        if !pins.isEmpty {
            Group {
                if hasSidebar {
                    FlowLayout(spacing: 8) { ForEach(pins) { pinButton($0) } }
                } else {
                    ScrollView(.horizontal) {
                        HStack(spacing: 8) { ForEach(pins) { pinButton($0) } }.padding(.horizontal, 16)
                    }
                    .scrollIndicators(.hidden)
                    .padding(.horizontal, -16)
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Fijadas")
        }
    }

    private func pinButton(_ pin: HomeSummary.Pin) -> some View {
        Button {
            if pin.type == "database" { workspace.openDatabases(at: pin.path) } else { navigator.open(pin.path) }
        } label: {
            Text([pin.icon, pin.title].compactMap { $0 }.joined(separator: " "))
                .font(.subheadline)
                .lineLimit(1)
                .frame(maxWidth: 240)
                .fixedSize()
                .padding(.horizontal, 14)
                .frame(minHeight: 44)
                .background(Color.kiokuPage, in: RoundedRectangle(cornerRadius: 11))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(pin.title)
        .accessibilityHint(pin.type == "database" ? "Abre la base" : "Abre la nota")
    }

    private func focusCard(_ focus: TodayData.Focus) -> some View {
        HomeCard("Foco en marcha") {
            Group {
                if let path = focus.taskPath, let title = focus.taskTitle {
                    ItemRow(item: ItemRef(path: path, title: title, kind: .task)) { Label(title, systemImage: "scope") }
                } else {
                    Label(focus.taskTitle ?? "Estás en foco en el Mac", systemImage: "scope")
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .homeRow()
        }
    }

    private func agenda(_ home: HomeSummary, from date: String?, day: String, minute: String) -> some View {
        let entries = home.entries(on: day).filter { !hidden.contains($0.path) }
        return HomeCard("Tu día") {
            if !HomeSummary.covers(day, from: date) {
                Text("Esta copia es antigua y no tiene tu agenda de hoy.").foregroundStyle(.secondary).homeRow()
            } else {
                if entries.isEmpty { Text("Nada en el calendario.").foregroundStyle(.secondary).homeRow() }
                ForEach(Array(entries.enumerated()), id: \.offset) { index, entry in
                    if index > 0 { Divider().padding(.leading, 16) }
                    agendaRow(entry, day: day, minute: minute)
                }
                if let next = ISODay.shift(day, by: 1), HomeSummary.covers(next, from: date) {
                    Divider().padding(.leading, 16)
                    Button { workspace.selection = .agenda } label: {
                        Text("Mañana: \(home.tomorrow(after: day))").font(.subheadline).foregroundStyle(.secondary).homeRow()
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Abre Agenda")
                }
            }
        }
    }

    private func agendaRow(_ entry: CalendarEntry, day: String, minute: String) -> some View {
        let moment = entry.moment(at: minute)
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 12))
        return ItemRow(item: ItemRef(path: entry.path, title: entry.title, kind: entry.kind == "event" ? .event : .block,
                                     detail: AgendaModel.detail(for: entry, on: day)), chevron: false) {
            layout {
                Text(entry.homeTime(on: day))
                    .font(.body.weight(.semibold)).monospacedDigit()
                    .foregroundStyle(moment == .past ? Color.secondary : Color.kiokuInk)
                    .frame(minWidth: 50, alignment: .leading)
                Text(entry.title)
                    .foregroundStyle(moment == .past ? .secondary : .primary)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text(entry.homeNote(at: minute)).font(.subheadline).foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
        }
        .homeRow()
        .background(moment == .now && !entry.isAllDay ? Color.kiokuInk.opacity(0.12) : .clear)
    }

    /// Lo que pide algo de ti. Si no hay nada, no ocupa sitio.
    @ViewBuilder
    private func attention(_ today: TodayData, home: HomeSummary?, day: String) -> some View {
        let tasks = home.map { $0.tasksAttention(today: day, closed: closed) }
            ?? (today.overdue > 0 ? .init(text: plural(today.overdue, "tarea vencida", "tareas vencidas"), urgent: true) : nil)
        let inbox = inboxCount(today.inbox)
        if tasks != nil || inbox > 0 || today.proposals > 0 {
            HomeCard("Por atender") {
                if let tasks {
                    door("checklist", tasks.text, urgent: tasks.urgent) { workspace.selection = .tasks }
                }
                if inbox > 0 {
                    if tasks != nil { Divider().padding(.leading, 54) }
                    door("tray", plural(inbox, "cosa sin organizar", "cosas sin organizar")) { workspace.openInbox() }
                }
                if today.proposals > 0 {
                    if tasks != nil || inbox > 0 { Divider().padding(.leading, 54) }
                    door("sparkles", plural(today.proposals, "propuesta por revisar", "propuestas por revisar")) { workspace.panel = .proposals }
                }
            }
        }
    }

    private func doors(_ today: TodayData, home: HomeSummary, day: String) -> some View {
        let projects = door("folder", "Proyectos", home.projectsLine) { navigator.path.append(.projects) }
        let habits = today.date == day ? home.habits?.path : nil
        let bases = door("tablecells", "Bases", home.basesLine(sameDay: today.date == day)) { workspace.openDatabases(at: habits) }
        return HomeCard("Ir a") {
            if hasSidebar {
                let tasks = home.tasksLine(today: day, closed: closed)
                let inbox = inboxCount(today.inbox)
                if HomeSummary.covers(day, from: today.date) {
                    door("calendar", "Agenda", HomeSummary.agendaLine(home.entries(on: day).filter { !hidden.contains($0.path) }.count)) { workspace.selection = .agenda }
                    Divider().padding(.leading, 54)
                }
                door("checklist", "Tareas", tasks.text, urgent: tasks.urgent) { workspace.selection = .tasks }
                Divider().padding(.leading, 54)
                projects
                Divider().padding(.leading, 54)
                door("book.closed", "Notas", home.notesLine(hidden: hidden)) { workspace.selection = .notes }
                Divider().padding(.leading, 54)
                bases
                Divider().padding(.leading, 54)
                if inbox > 0 {
                    door("tray", "Sin organizar", plural(inbox, "cosa", "cosas")) { workspace.openInbox() }
                    Divider().padding(.leading, 54)
                }
                door("bubble.left.and.bubble.right", "Kio", today.proposals > 0 ? plural(today.proposals, "propuesta por revisar", "propuestas por revisar") : "Nada pendiente") {
                    if today.proposals > 0 { workspace.panel = .proposals } else { workspace.selection = .kio }
                }
            } else {
                projects
                Divider().padding(.leading, 54)
                bases
            }
        }
    }

    private func door(_ symbol: String, _ title: String, _ status: String? = nil, urgent: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 14) {
                Image(systemName: symbol).foregroundStyle(Color.kiokuInk).frame(width: 24).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).foregroundStyle(urgent && status == nil ? .red : .primary)
                    if let status { Text(status).font(.subheadline).foregroundStyle(urgent ? .red : .secondary) }
                }
                .multilineTextAlignment(.leading)
            }
            .homeRow()
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
    }

    /// Las capturas que se están borrando ya no cuentan.
    private func inboxCount(_ inbox: TodayData.Inbox) -> Int {
        max(0, inbox.count - inbox.items.filter { hidden.contains($0.path) }.count)
    }

    /// Capturas y cambios que esperan a enviarse al Mac.
    @ViewBuilder
    private var queued: some View {
        let captures = outbox.pendingCaptures
        if outbox.attentionCount > 0 {
            HomeCard { door("exclamationmark.icloud", "Revisar cambios sin enviar") { workspace.panel = .settings } }
        }
        if !captures.isEmpty {
            HomeCard("Pendientes de enviar") {
                ForEach(captures) { capture in
                    VStack(alignment: .leading, spacing: 2) {
                        Label(capture.title, systemImage: "tray.and.arrow.up").lineLimit(2)
                        Text(capture.state == .failed ? "No se pudo enviar · mira Ajustes" : "Guardada en este dispositivo · se enviará sola")
                            .font(.footnote).foregroundStyle(capture.state == .failed ? Color.red : Color.secondary)
                    }
                    .accessibilityElement(children: .combine)
                    .homeRow()
                }
            }
        }
    }
}

/// Un grupo de filas sobre papel, con su título fuera. Una `List` no puede repartirse en dos columnas.
private struct HomeCard<Content: View>: View {
    let title: String?
    let content: Content

    init(_ title: String? = nil, @ViewBuilder content: () -> Content) {
        self.title = title
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            if let title {
                Text(title).font(.subheadline).foregroundStyle(.secondary).padding(.horizontal, 16).accessibilityAddTraits(.isHeader)
            }
            VStack(spacing: 0) { content }
                .frame(maxWidth: .infinity)
                .background(Color.kiokuPage)
                .clipShape(RoundedRectangle(cornerRadius: 14))
        }
    }
}

private extension View {
    func homeRow() -> some View {
        padding(.horizontal, 16)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading)
            .contentShape(Rectangle())
    }
}

extension String {
    /// Primera letra en mayúscula, sin tocar el resto («vence hoy · ya la empezaste» → «Vence hoy · ya la empezaste»).
    var capitalizedFirst: String {
        guard let first else { return self }
        return first.uppercased() + dropFirst()
    }
}
