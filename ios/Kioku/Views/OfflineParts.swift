import SwiftUI
import UIKit

/// Aviso discreto cuando lo que se ve es la última copia guardada.
struct OfflineBanner: View {
    let cachedAt: Date

    var body: some View {
        Label(ReplicaTime.banner(for: cachedAt), systemImage: "icloud.slash")
            .font(.footnote)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
    }
}

/// Acción manual de creación de una nota real, junto al borde inferior de la lista.
struct CaptureButton: View {
    let title: String
    var systemImage = "plus"
    let action: () -> Void

    var body: some View {
        HStack {
            Spacer(minLength: 0)
            Button(action: action) {
                Label(title, systemImage: systemImage).fontWeight(.semibold)
            }
            .buttonStyle(.borderedProminent)
            .buttonBorderShape(.capsule)
            .controlSize(.large)
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 8)
        .background(Color.kiokuPaper)
    }
}

/// Casilla para marcar una tarea como hecha o por hacer. El cambio se ve al instante y se envía al Mac cuando se puede.
struct TaskCheckbox: View {
    let task: TaskItem
    @EnvironmentObject private var outbox: OutboxModel

    private var closed: Bool { task.status == .done || task.status == .dropped }

    var body: some View {
        Button {
            Task {
                let target = await outbox.toggle(task)
                if target != nil { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
            }
        } label: {
            Image(systemName: closed ? "checkmark.circle.fill" : "circle")
                .font(.title2)
                .foregroundStyle(closed ? Color.green : Color.secondary)
                .frame(width: 36, height: 36)
                .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(closed ? "Marcar «\(task.title)» como por hacer" : "Marcar «\(task.title)» como hecha")
        .task(id: "\(task.path)|\(task.status.rawValue)|\(task.title)|\(outbox.repaintGeneration)") { await outbox.rowAppeared(task) }
    }
}

/// Confirmación breve en la parte baja de la pantalla. Si trae acción (p. ej. «Deshacer»), se muestra como botón.
struct ToastView: View {
    let toast: OutboxModel.Toast
    var action: (() -> Void)?

    var body: some View {
        HStack(spacing: 12) {
            Label(toast.text, systemImage: toast.isProblem ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                .font(.subheadline.weight(.medium))
            if let title = toast.actionTitle, let action {
                Button(title, action: action)
                    .font(.subheadline.weight(.semibold))
                    .buttonStyle(.borderless)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(toast.isProblem ? Color.orange.opacity(0.6) : Color.green.opacity(0.4)))
        .padding(.horizontal, 16)
        .accessibilityElement(children: .contain)
        .onAppear { UIAccessibility.post(notification: .announcement, argument: toast.text + (toast.actionTitle.map { ", \($0)" } ?? "")) }
    }
}
