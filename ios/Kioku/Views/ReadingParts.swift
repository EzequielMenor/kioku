import SwiftUI

/// Error de lectura con su siguiente paso y un botón para reintentar.
struct LoadFailureView: View {
    let error: KiokuError
    let retry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ProblemView(message: error.message, advice: error.advice)
            if error != .macOnly {
                Button(action: retry) { Label("Reintentar", systemImage: "arrow.clockwise") }
                    .buttonStyle(.bordered)
            }
        }
    }
}

/// Pantalla completa de carga inicial.
struct LoadingView: View {
    var text = "Cargando…"

    var body: some View {
        VStack(spacing: 12) {
            ProgressView()
            Text(text).font(.subheadline).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .combine)
    }
}

/// Fallo sin nada que enseñar todavía: ocupa la pantalla y se puede tirar para reintentar.
struct FullScreenFailure: View {
    let error: KiokuError
    let retry: () async -> Void

    var body: some View {
        ScrollView {
            LoadFailureView(error: error) { Task { await retry() } }
                .padding()
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .refreshable { await retry() }
    }
}

/// Etiqueta pequeña (prioridad, fecha, proyecto…). El color no es lo único que dice algo: siempre lleva texto.
struct Chip: View {
    let text: String
    var systemImage: String?
    var tint: Color = .secondary

    var body: some View {
        HStack(spacing: 4) {
            if let systemImage { Image(systemName: systemImage).accessibilityHidden(true) }
            Text(text)
        }
        .font(.caption.weight(.medium))
        .foregroundStyle(tint)
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(tint.opacity(0.14), in: Capsule())
    }
}

/// Fila de tarea: título, prioridad, vencimiento y proyecto.
struct TaskRowView: View {
    let task: TaskItem
    let today: String?
    /// Su cambio de estado aún no ha llegado al Mac.
    var unsent = false

    private var closed: Bool { task.status == .done || task.status == .dropped }
    private var overdue: Bool { !closed && today.map { ISODay.isOverdue(task.due, today: $0) } ?? false }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(task.title)
                .font(.body)
                .strikethrough(closed)
                .foregroundStyle(closed ? .secondary : .primary)
            FlowLayout(spacing: 6) {
                if unsent { Chip(text: "Sin enviar", systemImage: "clock", tint: .orange) }
                if task.status == .doing { Chip(text: "En curso", systemImage: "play.circle", tint: .blue) }
                if let priority = PriorityLabel.text(task.priority) {
                    Chip(text: priority, systemImage: task.priority == 1 ? "flag.fill" : "flag", tint: task.priority == 1 ? .orange : .secondary)
                }
                if let due = task.due, !due.isEmpty {
                    Chip(text: ISODay.relative(due, today: today), systemImage: overdue ? "exclamationmark.circle.fill" : "calendar", tint: overdue ? .red : .secondary)
                }
                if let project = task.projectTitle, !project.isEmpty { Chip(text: project, systemImage: "folder") }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityText)
    }

    private var accessibilityText: String {
        var parts = [task.title]
        if unsent { parts.append("pendiente de enviar al Mac") }
        if closed { parts.append(task.status == .done ? "hecha" : "descartada") }
        if task.status == .doing { parts.append("en curso") }
        if let priority = PriorityLabel.text(task.priority) { parts.append("prioridad \(priority.lowercased())") }
        if let due = task.due, !due.isEmpty { parts.append((overdue ? "vencida, " : "vence ") + ISODay.relative(due, today: today)) }
        if let project = task.projectTitle, !project.isEmpty { parts.append("proyecto \(project)") }
        return parts.joined(separator: ", ")
    }
}

/// Reparte sus hijos en líneas y baja a la siguiente cuando no caben (con textos grandes no se recorta nada).
struct FlowLayout: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, rowHeight: CGFloat = 0, widest: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(ProposedViewSize(width: maxWidth, height: nil))
            if x > 0, x + size.width > maxWidth { x = 0; y += rowHeight + spacing; rowHeight = 0 }
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
            widest = max(widest, x - spacing)
        }
        return CGSize(width: widest, height: y + rowHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, rowHeight: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(ProposedViewSize(width: bounds.width, height: nil))
            if x > bounds.minX, x + size.width > bounds.maxX { x = bounds.minX; y += rowHeight + spacing; rowHeight = 0 }
            subview.place(at: CGPoint(x: x, y: y), anchor: .topLeading, proposal: ProposedViewSize(size))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
    }
}
