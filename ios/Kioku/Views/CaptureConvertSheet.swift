import SwiftUI
import UIKit

/// Estado de la acción «Convertir» de una captura. La comprobación y la petición viven aquí para probarlas sin la vista.
@MainActor
final class CaptureConvertModel: ObservableObject {
    @Published var title: String
    @Published var kind: CaptureConvertKind
    @Published private(set) var sending = false
    @Published private(set) var error: String?

    init(initialTitle: String, kind: CaptureConvertKind = .task) {
        self.title = initialTitle
        self.kind = kind
    }

    var trimmedTitle: String { title.trimmingCharacters(in: .whitespacesAndNewlines) }

    var lengthProblem: String? {
        let clean = trimmedTitle
        if clean.isEmpty { return "Escribe un título para la conversión." }
        if clean.utf16.count > CreationClient.maxCaptureTitleLength {
            return "El título admite hasta \(CreationClient.maxCaptureTitleLength) caracteres."
        }
        if KiokuEndpoint.hasControlCharacters(clean) { return "El título no puede llevar caracteres de control." }
        return nil
    }

    var canConfirm: Bool { !sending && lengthProblem == nil }

    func clearError() { error = nil }

    /// Ejecuta la conversión solo si el título es válido. Si falla, deja el error mostrable y la captura intacta.
    func confirm(convert: () async throws -> String) async -> String? {
        guard !sending else { return nil }
        if let problem = lengthProblem {
            error = problem
            return nil
        }
        sending = true
        error = nil
        defer { sending = false }
        do {
            return try await convert()
        } catch is CancellationError {
            return nil
        } catch let failure as CreationClient.Failure {
            self.error = Self.message(for: failure)
        } catch {
            self.error = "No se pudo convertir la captura. Inténtalo de nuevo."
        }
        return nil
    }

    private static func message(for failure: CreationClient.Failure) -> String {
        switch failure {
        case .invalid: return "Revisa el título de la conversión."
        case .rejected(let text): return text
        case .unavailable: return "No se pudo conectar con el Mac. La captura sigue en Bandeja; inténtalo de nuevo."
        case .outcomeUnknown: return "No se pudo confirmar la conversión. Comprueba si la captura ya aparece en Tareas o Notas antes de volver a intentarlo."
        case .unauthorized: return "Se ha retirado el acceso de este dispositivo."
        }
    }
}

private struct CaptureConverterKey: EnvironmentKey {
    static let defaultValue: CreationClient? = nil
}

extension EnvironmentValues {
    /// Cliente online para convertir capturas; lo pone `MainTabView` con la vinculación actual.
    var captureConverter: CreationClient? {
        get { self[CaptureConverterKey.self] }
        set { self[CaptureConverterKey.self] = newValue }
    }
}

struct CaptureConvertSheet: View {
    let path: String
    let converter: CreationClient
    let onConverted: (String) -> Void

    @StateObject private var model: CaptureConvertModel
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var outbox: OutboxModel
    @State private var confirm = false

    init(path: String, currentTitle: String, converter: CreationClient, onConverted: @escaping (String) -> Void) {
        self.path = path
        self.converter = converter
        self.onConverted = onConverted
        _model = StateObject(wrappedValue: CaptureConvertModel(initialTitle: currentTitle))
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Título") {
                    TextField("Título de la tarea o nota", text: $model.title)
                        .disabled(model.sending)
                    if let problem = model.lengthProblem {
                        Text(problem)
                            .font(.footnote)
                            .foregroundStyle(.red)
                    }
                }
                Section("Tipo") {
                    Picker("Convertir en", selection: $model.kind) {
                        ForEach(CaptureConvertKind.allCases) { kind in
                            Text(kind.label).tag(kind)
                        }
                    }
                    .pickerStyle(.segmented)
                    .disabled(model.sending)
                    Text(model.kind.explanation)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                Section {
                    if !outbox.isOnline {
                        Label("Sin conexión: para convertir la captura hace falta el Mac. La captura sigue en Bandeja y la cola no se toca.", systemImage: "icloud.slash")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    if let error = model.error {
                        Text(error)
                            .font(.footnote)
                            .foregroundStyle(.red)
                    }
                    Text("Se mueve de Bandeja a \(model.kind.destinationFolder). La captura original no se duplica; si falla, sigue en Bandeja. Necesitas conexión con el Mac.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            .navigationTitle("Convertir captura")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancelar") {
                        model.clearError()
                        dismiss()
                    }
                    .disabled(model.sending)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(model.sending ? "Convirtiendo…" : "Convertir") { confirm = true }
                        .fontWeight(.semibold)
                        .disabled(!model.canConfirm || !outbox.isOnline)
                }
            }
            .alert("¿\(model.kind.actionTitle)?", isPresented: $confirm) {
                Button(model.kind.actionTitle) { Task { await convert() } }
                Button("Cancelar", role: .cancel) {}
            } message: {
                Text("Se moverá «\(model.trimmedTitle)» de Bandeja a \(model.kind.destinationFolder) con ese título. La captura original no se queda en Bandeja.")
            }
        }
    }

    @MainActor
    private func convert() async {
        let kind = model.kind
        let title = model.trimmedTitle
        let capturePath = path
        let newPath = await model.confirm {
            try await converter.convertCapture(path: capturePath, kind: kind, title: title)
        }
        guard let newPath else { return }
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        outbox.showNotice("Captura convertida en \(kind.label.lowercased())")
        onConverted(newPath)
        dismiss()
    }
}
