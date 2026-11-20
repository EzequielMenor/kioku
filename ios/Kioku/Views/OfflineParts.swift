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

/// Botón «+» de la barra: abre la hoja de captura rápida desde cualquier pestaña.
struct CaptureButton: View {
    @EnvironmentObject private var outbox: OutboxModel

    var body: some View {
        Button {
            outbox.isCapturePresented = true
        } label: {
            Image(systemName: "plus.circle.fill")
        }
        .accessibilityLabel("Nueva captura")
        .accessibilityHint("Guarda una idea o tarea en tu bandeja, incluso sin conexión")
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

/// Confirmación breve en la parte baja de la pantalla.
struct ToastView: View {
    let toast: OutboxModel.Toast

    var body: some View {
        Label(toast.text, systemImage: toast.isProblem ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
            .font(.subheadline.weight(.medium))
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(toast.isProblem ? Color.orange.opacity(0.6) : Color.green.opacity(0.4)))
            .padding(.horizontal, 16)
            .accessibilityElement(children: .combine)
            .onAppear { UIAccessibility.post(notification: .announcement, argument: toast.text) }
    }
}
