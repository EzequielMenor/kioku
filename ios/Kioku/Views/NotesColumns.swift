import SwiftUI

// Notas en ancho regular usa tres columnas (barra lateral, lista y nota). La columna de la nota lleva la pila de la
// sección, así que lo abierto es lo mismo que en compacto. Aquí va lo que la lista y la nota necesitan saber.

/// Lo que se ve a la derecha cuando no hay ninguna nota abierta.
struct NotePlaceholder: View {
    var body: some View {
        ContentUnavailableView("Elige una nota", systemImage: "doc.text",
                               description: Text("La verás aquí, sin perder la lista."))
            .background(Color.kiokuPage.ignoresSafeArea())
    }
}

private struct SelectsInDetailKey: EnvironmentKey { static let defaultValue = false }
private struct EditsInlineKey: EnvironmentKey { static let defaultValue = false }

extension EnvironmentValues {
    /// Esta lista está al lado del detalle: tocar una fila sustituye la nota abierta en vez de apilar otra.
    var selectsInDetail: Bool {
        get { self[SelectsInDetailKey.self] }
        set { self[SelectsInDetailKey.self] = newValue }
    }
    /// Las notas de esta pila se editan en su sitio, sin hoja.
    var editsInline: Bool {
        get { self[EditsInlineKey.self] }
        set { self[EditsInlineKey.self] = newValue }
    }
}
