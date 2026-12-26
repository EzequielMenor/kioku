import SwiftUI

/// Pinta bloques de Markdown con texto nativo. Los enlaces se resuelven en el `openURL` del entorno (ver `NoteView`).
/// Si `onToggleTask` no es nil, las casillas se pueden marcar y desmarcar con un toque (índice de la casilla en la nota).
struct MarkdownView: View {
    let blocks: [MarkdownBlock]
    var onToggleTask: ((Int) -> Void)? = nil
    var onEditBody: ((String) -> Void)? = nil

    var body: some View {
        LazyVStack(alignment: .leading, spacing: 12) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                MarkdownBlockView(block: block, onToggleTask: onToggleTask, onEditBody: onEditBody)
            }
        }
    }
}

private struct MarkdownBlockView: View {
    let block: MarkdownBlock
    let onToggleTask: ((Int) -> Void)?
    var onEditBody: ((String) -> Void)? = nil
    @ScaledMetric(relativeTo: .body) private var markerWidth: CGFloat = 22

    var body: some View {
        switch block {
        case .heading(let level, let text):
            Text(InlineText.attributed(text))
                .font(Self.font(level))
                .fontWeight(level <= 4 ? .bold : .semibold)
                .padding(.top, level <= 2 ? 6 : 2)
                .accessibilityAddTraits(.isHeader)
                .accessibilityHeading(level == 1 ? .h1 : level == 2 ? .h2 : level == 3 ? .h3 : level == 4 ? .h4 : level == 5 ? .h5 : .h6)
        case .paragraph(let text):
            let attributed = InlineText.attributed(text)
            let paragraph = Text(attributed).frame(maxWidth: .infinity, alignment: .leading)
            if let onEditBody, !attributed.runs.contains(where: { $0.link != nil }) {
                paragraph.contentShape(Rectangle()).onTapGesture { onEditBody(InlineParser.plain(text)) }
            } else {
                paragraph
            }
        case .list(let ordered, let start, let items):
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(items.enumerated()), id: \.offset) { index, item in
                    listItem(item, marker: ordered ? "\(start + index)." : "•")
                }
            }
        case .quote(let inner):
            HStack(alignment: .top, spacing: 10) {
                Rectangle().fill(Color.accentColor.opacity(0.6)).frame(width: 3).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(Array(inner.enumerated()), id: \.offset) { _, child in MarkdownBlockView(block: child, onToggleTask: onToggleTask) }
                }
                .foregroundStyle(.secondary)
            }
        case .callout(let kind, let title, let body):
            VStack(alignment: .leading, spacing: 8) {
                Label {
                    Text(InlineText.attributed(title)).fontWeight(.semibold)
                } icon: {
                    Image(systemName: Self.calloutIcon(kind))
                }
                .foregroundStyle(Color.accentColor)
                ForEach(Array(body.enumerated()), id: \.offset) { _, child in MarkdownBlockView(block: child, onToggleTask: onToggleTask) }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.accentColor.opacity(0.10), in: RoundedRectangle(cornerRadius: 10))
        case .code(_, let text):
            ScrollView(.horizontal) {
                Text(text.isEmpty ? " " : text)
                    .font(.system(.callout, design: .monospaced))
                    .textSelection(.enabled)
                    .padding(12)
            }
            .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 8))
            .accessibilityLabel("Bloque de código: \(text)")
        case .table(let header, let rows):
            ScrollView(.horizontal) {
                Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 8) {
                    GridRow { ForEach(Array(header.enumerated()), id: \.offset) { _, cell in Text(InlineText.attributed(cell)).fontWeight(.semibold) } }
                    Divider()
                    ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                        GridRow { ForEach(Array(row.enumerated()), id: \.offset) { _, cell in Text(InlineText.attributed(cell)) } }
                    }
                }
                .padding(10)
            }
            .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 8))
        case .rule:
            Divider().padding(.vertical, 4)
        }
    }

    @ViewBuilder
    private func listItem(_ item: MarkdownListItem, marker: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            if let checked = item.task {
                if let index = item.taskIndex, let toggle = onToggleTask {
                    Button { toggle(index) } label: {
                        Image(systemName: checked ? "checkmark.square.fill" : "square")
                            .font(.title3)
                            .foregroundStyle(checked ? Color.accentColor : .secondary)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(checked ? "Casilla marcada" : "Casilla sin marcar")
                    .accessibilityHint("Toca para marcarla o desmarcarla")
                } else {
                    Image(systemName: checked ? "checkmark.square.fill" : "square")
                        .foregroundStyle(checked ? Color.accentColor : .secondary)
                        .frame(width: markerWidth)
                        .accessibilityLabel(checked ? "Casilla marcada" : "Casilla sin marcar")
                }
            } else {
                Text(marker).monospacedDigit().frame(minWidth: markerWidth, alignment: .trailing).accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 6) {
                if !item.content.isEmpty {
                    Text(InlineText.attributed(item.content))
                        .strikethrough(item.task == true)
                        .foregroundStyle(item.task == true ? .secondary : .primary)
                }
                ForEach(Array(item.children.enumerated()), id: \.offset) { _, child in
                    MarkdownBlockView(block: child, onToggleTask: onToggleTask)
                }
            }
        }
    }

    private static func font(_ level: Int) -> Font {
        switch level {
        case 1: return .title
        case 2: return .title2
        case 3: return .title3
        case 4: return .headline
        default: return .subheadline
        }
    }

    private static func calloutIcon(_ kind: String) -> String {
        switch kind {
        case "note", "info": return "info.circle"
        case "tip", "hint", "important": return "lightbulb"
        case "warning", "caution", "attention": return "exclamationmark.triangle"
        case "danger", "error", "bug", "failure": return "xmark.octagon"
        case "success", "check", "done": return "checkmark.circle"
        case "question", "help", "faq": return "questionmark.circle"
        case "todo": return "checklist"
        default: return "quote.bubble"
        }
    }
}
