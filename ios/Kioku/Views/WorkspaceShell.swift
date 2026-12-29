import SwiftUI

/// Qué contenedor toca según el ancho: barra lateral en regular; pestañas en compacto (o si aún no se sabe).
enum ShellLayout: Equatable {
    case tabs, sidebar

    init(_ width: UserInterfaceSizeClass?) { self = width == .regular ? .sidebar : .tabs }
}

extension WorkspaceRouter.Tab {
    var title: String {
        switch self {
        case .today: "Inicio"
        case .notes: "Notas"
        case .kio: "Kio"
        case .tasks: "Tareas"
        case .agenda: "Agenda"
        }
    }

    var symbol: String {
        switch self {
        case .today: "house"
        case .notes: "book.closed"
        case .kio: "bubble.left.and.bubble.right"
        case .tasks: "checklist"
        case .agenda: "calendar"
        }
    }
}

/// El estado de la cola en una línea. Manda lo que hay que mirar, luego lo que falta por enviar y luego la red.
struct QueueStatus: Equatable {
    let text: String
    let symbol: String

    init(attention: Int, unsent: Int, sending: Bool, online: Bool) {
        if attention > 0 {
            text = "\(plural(attention, "cambio", "cambios")) por revisar"
            symbol = "exclamationmark.icloud"
        } else if unsent > 0 {
            text = sending ? "Enviando \(plural(unsent, "cambio", "cambios"))…" : "\(plural(unsent, "cambio", "cambios")) sin enviar"
            symbol = sending ? "arrow.triangle.2.circlepath" : "clock"
        } else if !online {
            text = "Sin red"
            symbol = "wifi.slash"
        } else {
            text = "Nada pendiente"
            symbol = "checkmark.icloud"
        }
    }
}

/// Kio al lado de lo que estés viendo, en ancho regular. Usa la misma pila que la sección y la pestaña de Kio, así que la
/// conversación, el borrador y la fuente abierta son los mismos al ocultarlo o al estrechar la ventana.
enum KioPanelLayout {
    static func width(in window: CGFloat) -> CGFloat { window < 1000 ? 320 : 380 }
}

/// Dice qué nota se ve en la zona principal, para que el panel de Kio no la edite a la vez.
struct VisibleNote<Content: View>: View {
    @ObservedObject var navigator: NoteNavigator
    @ViewBuilder let content: (String?) -> Content

    var body: some View { content(navigator.visibleNotePath) }
}

private struct KioWantsFocusKey: EnvironmentKey { static let defaultValue: Binding<Bool> = .constant(false) }
private struct NoteOpenElsewhereKey: EnvironmentKey { static let defaultValue: String? = nil }
private struct HasSidebarKey: EnvironmentKey { static let defaultValue = false }
private struct NoteFocusActionKey: EnvironmentKey { static let defaultValue: NoteFocusAction? = nil }

struct NoteFocusAction {
    let active: Bool
    let narrow: Bool
    let toggle: () -> Void
}

struct NoteFocusButton: View {
    let action: NoteFocusAction

    var body: some View {
        let title = action.active ? "Mostrar columnas" : "Ampliar nota"
        let symbol = action.active ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right"
        Button(action.narrow ? "Volver a notas" : title,
               systemImage: action.narrow ? "chevron.left" : symbol, action: action.toggle)
            .labelStyle(.iconOnly)
    }
}

extension EnvironmentValues {
    /// «Preguntar a Kio» pide el cursor en su cuadro de texto; quien lo atiende baja la petición.
    var kioWantsFocus: Binding<Bool> {
        get { self[KioWantsFocusKey.self] }
        set { self[KioWantsFocusKey.self] = newValue }
    }
    /// Nota abierta en la zona principal: en el panel se lee, y su edición va allí.
    var noteOpenElsewhere: String? {
        get { self[NoteOpenElsewhereKey.self] }
        set { self[NoteOpenElsewhereKey.self] = newValue }
    }
    /// La sección se ve junto a la barra lateral.
    var hasSidebar: Bool {
        get { self[HasSidebarKey.self] }
        set { self[HasSidebarKey.self] = newValue }
    }
    var noteFocusAction: NoteFocusAction? {
        get { self[NoteFocusActionKey.self] }
        set { self[NoteFocusActionKey.self] = newValue }
    }
}

/// Barra lateral del ancho regular: las mismas secciones que las pestañas, más los accesos que en compacto viven en cada pantalla.
struct WorkspaceSidebar: View {
    @ObservedObject var workspace: WorkspaceRouter
    @ObservedObject var outbox: OutboxModel

    var body: some View {
        // Sin `List(selection:)` a propósito: al cambiar su selección, NavigationSplitView devuelve el detalle a la raíz
        // y se perdería la nota abierta en cada sección. La fila activa se marca a mano.
        List {
            Section {
                ForEach(Array(WorkspaceRouter.Tab.allCases.enumerated()), id: \.element) { index, tab in
                    let selected = workspace.selection == tab
                    Button { workspace.selection = tab } label: {
                        Label(tab.title, systemImage: tab.symbol)
                            .fontWeight(selected ? .semibold : .regular)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .badge(tab == .today ? outbox.attentionCount : 0)
                    .listRowBackground(selected ? RoundedRectangle(cornerRadius: 12).fill(Color.kiokuInk.opacity(0.14)) : nil)
                    .keyboardShortcut(KeyEquivalent(Character(String(index + 1))), modifiers: .command)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
            Section {
                Button("Captura rápida", systemImage: "square.and.pencil") { workspace.capture = .quickCapture }
                Button("Nueva nota", systemImage: "doc.badge.plus") { workspace.capture = .newNote }
                if workspace.usesKioPanel {
                    Button(workspace.showsKioPanel ? "Ocultar Kio al lado" : "Kio al lado", systemImage: "sidebar.trailing") {
                        workspace.kioPanel.toggle()
                    }
                    .keyboardShortcut("k", modifiers: [.command, .shift])
                    .disabled(workspace.selection == .kio)
                }
            }
            Section {
                Button("Ajustes y conexión", systemImage: "gearshape") { workspace.panel = .settings }
                Button { workspace.panel = .settings } label: {
                    Label(status.text, systemImage: status.symbol).foregroundStyle(.secondary)
                }
                .accessibilityHint("Abre Ajustes y conexión para ver la cola")
            }
        }
        .navigationTitle("Kioku")
    }

    private var status: QueueStatus {
        QueueStatus(attention: outbox.attentionCount, unsent: outbox.unsentCount,
                    sending: outbox.isSending, online: outbox.isOnline)
    }
}

/// Una edición en marcha. Se guarda en el `WorkspaceRouter`, por encima de la nota, para que no se cierre al cambiar de
/// ancho ni al mirar otra nota.
@MainActor
final class NoteEditSession: Identifiable {
    nonisolated let id = UUID()
    let writerID: String
    let path: String
    let title: String
    let text: String
    let baseHash: String
    let pendingID: String?
    var legacyDraftKey: String?
    var unsavedLocally = false
    /// Lo escrito y el cursor: pasan de la columna a la hoja (y al revés) sin tener que recuperar el borrador.
    var body: String?
    var selection = NSRange(location: 0, length: 0)
    var scrollOffset: CGFloat?
    var beforeLastEdit: EditorSnapshot?

    init(path: String, title: String, text: String, baseHash: String, pendingID: String?,
         writerID: String = UUID().uuidString.lowercased()) {
        self.path = path
        self.title = title
        self.text = text
        self.baseHash = baseHash
        self.pendingID = pendingID
        self.writerID = writerID
    }
}

/// Dónde presenta su editor una nota: en la ventana o, si la nota está dentro de una hoja, en esa hoja.
private struct NoteEditorSlotKey: EnvironmentKey {
    static let defaultValue: ReferenceWritableKeyPath<WorkspaceRouter, NoteEditSession?> = \.editing
}

extension EnvironmentValues {
    var noteEditorSlot: ReferenceWritableKeyPath<WorkspaceRouter, NoteEditSession?> {
        get { self[NoteEditorSlotKey.self] }
        set { self[NoteEditorSlotKey.self] = newValue }
    }
}

extension View {
    /// El editor se presenta desde una vista que no cambia con el ancho.
    func noteEditorSheet(_ session: Binding<NoteEditSession?>) -> some View {
        sheet(item: session) { edit in
            NoteEditor(session: edit, dismiss: { session.wrappedValue = nil })
        }
    }
}

/// La hoja del editor de la ventana, para la nota que se está viendo. Observa su pila para saber cuál es.
struct WindowNoteEditor: ViewModifier {
    @ObservedObject var workspace: WorkspaceRouter
    @ObservedObject var navigator: NoteNavigator
    /// Si esa nota se está editando en su columna, no hay hoja.
    let inline: Bool

    func body(content: Content) -> some View {
        workspace.editsInColumn = inline
        // Al ensanchar, la hoja se cierra y SwiftUI escribe `nil` con los valores de antes del cambio: hay que leerlo
        // en vivo para no dar por terminada una edición que solo se ha mudado a la columna.
        return content.sheet(item: Binding(get: { inline ? nil : workspace.editing },
                                           set: { if $0 == nil, !workspace.editsInColumn { workspace.editing = nil } })) { edit in
            NoteEditor(session: edit, dismiss: { workspace.closeEditor(edit.path) })
        }
    }
}
