import Foundation
import SwiftUI

/// Recorrido de ejemplo en memoria: no guarda nada, no usa la conexión ni toca archivos.
@MainActor
final class QuickTutorialModel: ObservableObject {
    enum Step: Equatable {
        case capture, inbox, task, kio, done

        var number: Int? {
            switch self {
            case .capture: return 1
            case .inbox: return 2
            case .task: return 3
            case .kio: return 4
            case .done: return nil
            }
        }
    }

    enum Proposal: Equatable {
        case pending, applied, discarded
    }

    @Published var captureText = "Mandar el presupuesto el viernes"
    @Published private(set) var step: Step = .capture
    @Published private(set) var taskDone = false
    @Published private(set) var proposal: Proposal = .pending

    var trimmedCapture: String {
        captureText.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var canSave: Bool {
        let clean = trimmedCapture
        return !clean.isEmpty && clean.count <= OutboxModel.maxCaptureLength
    }

    func saveCapture() {
        guard step == .capture, canSave else { return }
        step = .inbox
    }

    func convertToTask() {
        guard step == .inbox else { return }
        step = .task
    }

    func toggleTask() {
        guard step == .task else { return }
        taskDone.toggle()
    }

    func continueToKio() {
        guard step == .task else { return }
        step = .kio
    }

    func applyProposal() {
        guard step == .kio, proposal == .pending else { return }
        proposal = .applied
    }

    func discardProposal() {
        guard step == .kio, proposal == .pending else { return }
        proposal = .discarded
    }

    func undoProposal() {
        guard step == .kio, proposal != .pending else { return }
        proposal = .pending
    }

    func finish() {
        guard step == .kio else { return }
        step = .done
    }
}

/// Enlace público a la lista de espera. Vacío mientras no haya URL.
enum WaitlistLink {
    // Misma URL que WAITLIST_URL de web/src/landing-links.ts; vacío = no se ofrece.
    static let raw = ""
    static let url = valid(raw)

    static func valid(_ raw: String) -> URL? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let pattern = #"^https://[a-z0-9-]+\.sibforms\.com/serve/[A-Za-z0-9_-]+$"#
        guard trimmed.range(of: pattern, options: .regularExpression) != nil else { return nil }
        return URL(string: trimmed)
    }
}

/// Cuándo se ofrece la tarjeta del tutorial en la bienvenida.
enum TutorialOffer {
    static let decidedKey = "tutorial.decided"

    static func showsCard(decided: Bool, hasNotice: Bool) -> Bool {
        !decided && !hasNotice
    }
}

struct QuickTutorialView: View {
    enum Origin {
        case welcome, settings
    }

    let origin: Origin
    @StateObject private var model = QuickTutorialModel()
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @AccessibilityFocusState private var titleFocused: Bool

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let number = model.step.number {
                        Text("Paso \(number) de 4")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(.secondary)
                    }
                    Text("Son ejemplos: no se guardan ni se envían, y se borran al salir.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    stepTitle
                    stepContent
                    if typeSize.isAccessibilitySize { actionButtons }
                }
                .padding(24)
                .readableColumn()
            }
            .id(model.step) // cada paso empieza arriba
            .scrollDismissesKeyboard(.interactively)
            // Con letra de accesibilidad, los botones van en el contenido para no tapar el paso.
            .safeAreaInset(edge: .bottom, spacing: 0) { if !typeSize.isAccessibilitySize { actions } }
            .background(Color.kiokuPaper.ignoresSafeArea())
            .navigationTitle("Tutorial rápido")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if model.step != .done {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Omitir") { dismiss() }
                    }
                }
            }
        }
        .environment(\.kioLook, nil)
        .onChange(of: model.step) { _, _ in
            titleFocused = false
            DispatchQueue.main.async { titleFocused = true }
        }
    }

    private var titleText: String {
        switch model.step {
        case .capture: return "Captura algo"
        case .inbox: return "Está en Bandeja"
        case .task: return "Ya es una tarea"
        case .kio: return "Prueba qué haría Kio"
        case .done: return "Ya lo tienes"
        }
    }

    private var stepTitle: some View {
        Text(titleText)
            .font(.system(.title2, design: .serif, weight: .semibold))
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
            .accessibilityFocused($titleFocused)
    }

    @ViewBuilder
    private var stepContent: some View {
        switch model.step {
        case .capture: captureStep
        case .inbox: inboxStep
        case .task: taskStep
        case .kio: kioStep
        case .done: doneStep
        }
    }

    private var captureStep: some View {
        VStack(alignment: .leading, spacing: 12) {
            TextField("Una idea, una tarea, una cita…", text: $model.captureText, axis: .vertical)
                .lineLimit(4...9)
                .font(.body)
                .padding(12)
                .background(Color.kiokuInk.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
                .accessibilityLabel("Texto de la captura rápida")
            if model.trimmedCapture.count > OutboxModel.maxCaptureLength {
                Text("La captura admite hasta \(OutboxModel.maxCaptureLength) caracteres.")
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var inboxStep: some View {
        VStack(alignment: .leading, spacing: 12) {
            row {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: "tray")
                        .foregroundStyle(.secondary)
                        .accessibilityHidden(true)
                    Text(model.trimmedCapture)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
            }
            Text("Lo que capturas espera aquí hasta que decidas qué es.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var taskStep: some View {
        VStack(alignment: .leading, spacing: 12) {
            row {
                HStack(alignment: .top, spacing: 6) {
                    Button { model.toggleTask() } label: {
                        Image(systemName: model.taskDone ? "checkmark.circle.fill" : "circle")
                            .font(.title2)
                            .foregroundStyle(model.taskDone ? Color.green : Color.secondary)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(model.trimmedCapture)
                    .accessibilityValue(model.taskDone ? "hecha" : "por hacer")
                    .accessibilityHint(model.taskDone ? "Marca la tarea como por hacer" : "Marca la tarea como hecha")
                    Text(model.trimmedCapture)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.vertical, 10)
                }
            }
            Text("Está en Tareas. Si le pones fecha, también sale en Inicio cuando toca.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var kioStep: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Propuesta simulada")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .background(Color.kiokuInk.opacity(0.12), in: Capsule())
            row {
                Text("«El viernes tengo dentista y tengo que mandar el presupuesto»")
                    .fixedSize(horizontal: false, vertical: true)
            }
            proposalCard
            Text("Kio propone y tú decides.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var proposalCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 8) {
                Label("Crear tarea: Mandar el presupuesto", systemImage: "plus.circle")
                    .font(.subheadline.weight(.medium))
                    .fixedSize(horizontal: false, vertical: true)
                Label("Crear nota: Dentista el viernes", systemImage: "plus.circle")
                    .font(.subheadline.weight(.medium))
                    .fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
            proposalActions
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.kiokuPage, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.primary.opacity(0.08)))
    }

    @ViewBuilder
    private var proposalActions: some View {
        switch model.proposal {
        case .pending:
            if typeSize > .large {
                VStack(alignment: .leading, spacing: 8) { proposalDecisionButtons }
            } else {
                HStack(spacing: 12) { proposalDecisionButtons }
            }
        case .applied, .discarded:
            VStack(alignment: .leading, spacing: 8) {
                Text(model.proposal == .applied
                     ? "En el ejemplo, Kio habría creado la tarea «Mandar el presupuesto» y la nota «Dentista el viernes»."
                     : "En el ejemplo, Kio no habría creado nada.")
                    .font(.subheadline)
                    .fixedSize(horizontal: false, vertical: true)
                Button("Deshacer") { model.undoProposal() }
                    .buttonStyle(.bordered)
                    .frame(minHeight: 44)
            }
        }
    }

    @ViewBuilder
    private var proposalDecisionButtons: some View {
        Button { model.applyProposal() } label: {
            Text("Aplicar estos cambios")
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, minHeight: 44)
        }
        .buttonStyle(.borderedProminent)
        Button { model.discardProposal() } label: {
            Text("Descartar")
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, minHeight: 44)
        }
        .buttonStyle(.bordered)
    }

    private var doneStep: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Los ejemplos se borran al salir.")
                .fixedSize(horizontal: false, vertical: true)
            Text(origin == .welcome ? "Para guardar los tuyos, vincula tu Mac." : "Puedes repetirlo desde Ajustes.")
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var primaryTitle: String {
        switch model.step {
        case .capture: return "Guardar"
        case .inbox: return "Convertir en tarea"
        case .task: return "Continuar"
        case .kio: return "Continuar"
        case .done: return origin == .welcome ? "Volver al inicio" : "Volver a Ajustes"
        }
    }

    private var actions: some View {
        actionButtons
            .padding(.horizontal, 24)
            .padding(.vertical, 12)
            .readableColumn()
            .background(Color.kiokuPaper)
            .overlay(alignment: .top) { Divider() }
    }

    private var actionButtons: some View {
        VStack(spacing: 12) {
            Button {
                switch model.step {
                case .capture: model.saveCapture()
                case .inbox: model.convertToTask()
                case .task: model.continueToKio()
                case .kio: model.finish()
                case .done: dismiss()
                }
            } label: {
                Text(primaryTitle)
                    .fontWeight(.semibold)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .disabled(model.step == .capture && !model.canSave)

            if model.step == .done, let url = WaitlistLink.url {
                Link("Avisarme cuando salga", destination: url)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(minHeight: 44)
                    .buttonStyle(.bordered)
            }
        }
    }

    private func row<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        content()
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.kiokuPage, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.primary.opacity(0.08)))
    }
}
