import Foundation

/// En qué se convierte una captura de Bandeja desde su ficha.
enum CaptureConvertKind: String, CaseIterable, Identifiable, Sendable {
    case task, note

    var id: String { rawValue }

    var label: String { self == .task ? "Tarea" : "Nota" }
    var actionTitle: String { self == .task ? "Convertir en tarea" : "Convertir en nota" }
    var destinationFolder: String { self == .task ? "Tareas" : "Notas" }

    var explanation: String {
        self == .task
            ? "Se moverá a Tareas como una tarea por hacer."
            : "Se moverá a Notas como una nota."
    }
}
