import SwiftUI

struct ProposalsView: View {
    @StateObject private var model: ProposalsModel
    @EnvironmentObject private var workspace: WorkspaceRouter
    @EnvironmentObject private var outbox: OutboxModel
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var confirmation: Confirmation?

    private struct Confirmation: Identifiable {
        let id = UUID()
        let proposal: Proposal
        let action: ProposalAction

        var title: String { action == .apply ? "¿Aplicar esta propuesta?" : "¿Descartar esta propuesta?" }
        var message: String {
            let changes = plural(proposal.ops.count, "cambio", "cambios")
            return action == .apply
                ? "\(proposal.title) · \(changes). Revisa lo que se tocará antes de confirmar."
                : "\(proposal.title) · \(changes). No se aplicará nada."
        }
        var confirmTitle: String { action == .apply ? "Aplicar" : "Descartar" }
        var destructive: Bool {
            action == .reject || proposal.ops.contains { ["trash", "move", "update"].contains($0.op) }
        }
    }

    init(model: ConnectionModel) {
        _model = StateObject(wrappedValue: ProposalsModel(connection: model))
    }

    var body: some View {
        List {
            if let notice = model.notice {
                Section {
                    Label {
                        Text(notice.message)
                    } icon: {
                        Image(systemName: notice.isError ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                    }
                    .font(.subheadline)
                    .foregroundStyle(notice.isError ? Color.orange : Color.green)
                    .accessibilityElement(children: .combine)
                } header: {
                    Text(notice.title)
                }
            }
            if let error = model.error {
                Section { LoadFailureView(error: error) { Task { await model.load() } } }
            }
            if !outbox.isOnline {
                Section {
                    Label("Sin conexión: las propuestas se resuelven con el Mac encendido y con red. Nada se guarda para después.", systemImage: "icloud.slash")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
            }
            if model.isLoading && model.proposals.isEmpty && model.error == nil {
                Section {
                    ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear)
                }
            } else if model.proposals.isEmpty && model.error == nil && !model.isLoading {
                Section {
                    ContentUnavailableView {
                        Label("No hay propuestas pendientes", systemImage: "checkmark.circle")
                            .lineLimit(2)
                            .multilineTextAlignment(.center)
                    } description: {
                        Text("Cuando Kio te proponga un cambio, aparecerá aquí para que lo revises antes de aplicarlo.")
                    }
                    .listRowBackground(Color.clear)
                }
            }
            ForEach(model.proposals) { proposal in
                proposalSection(proposal)
            }
        }
        .scrollContentBackground(.hidden)
        .background(Color.kiokuPaper.ignoresSafeArea())
        .refreshable { await model.load() }
        .navigationTitle("Propuestas")
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.load() }
        .onChange(of: model.revision) { _, _ in workspace.refreshSignal += 1 }
        .alert(confirmation?.title ?? "", isPresented: Binding(get: { confirmation != nil }, set: { if !$0 { confirmation = nil } })) {
            if let current = confirmation {
                Button(current.confirmTitle, role: current.destructive ? .destructive : nil) {
                    let proposal = current.proposal
                    let action = current.action
                    confirmation = nil
                    Task { await model.resolve(proposal, action: action) }
                }
            }
            Button("Cancelar", role: .cancel) { confirmation = nil }
        } message: {
            Text(confirmation?.message ?? "")
        }
    }

    private func proposalSection(_ proposal: Proposal) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 10) {
                Text(proposal.title)
                    .font(.headline)
                    .accessibilityAddTraits(.isHeader)
                if !proposal.rationale.isEmpty {
                    Text(proposal.rationale)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                ForEach(Array(proposal.ops.enumerated()), id: \.offset) { _, op in
                    opRow(op)
                }
                let layout = typeSize > .large
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
                    : AnyLayout(HStackLayout(spacing: 12))
                layout {
                    Button { confirmation = Confirmation(proposal: proposal, action: .apply) } label: {
                        HStack(spacing: 6) {
                            if model.busyID == proposal.id { ProgressView().controlSize(.small) }
                            Text("Aplicar estos cambios")
                        }
                        .frame(maxWidth: .infinity, minHeight: 44)
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(model.busyID != nil || !outbox.isOnline)
                    Button("Descartar") { confirmation = Confirmation(proposal: proposal, action: .reject) }
                        .buttonStyle(.bordered)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .disabled(model.busyID != nil || !outbox.isOnline)
                }
                .padding(.top, 2)
            }
        }
        .listRowBackground(Color.kiokuPage)
    }

    private func opRow(_ op: ProposalOp) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Label(op.actionLabel, systemImage: op.symbol)
                .font(.subheadline.weight(.medium))
            if let route = op.routeSummary, !route.isEmpty {
                Text(route)
                    .font(.footnote.monospaced())
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
            if op.op == "setProp" {
                ForEach(Array(op.propertyChanges.enumerated()), id: \.offset) { _, change in
                    Text("\(change.name): \(change.before) → \(change.after)")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            } else if let text = op.text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                ProposalText(text: text)
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .contain)
    }
}

/// El texto que escribiría la propuesta: resumido al principio, pero siempre se puede leer entero antes de aplicarla.
private struct ProposalText: View {
    let text: String
    @State private var expanded = false

    private var isLong: Bool { text.count > 300 || text.split(separator: "\n", omittingEmptySubsequences: false).count > 6 }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(text)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .lineLimit(expanded || !isLong ? nil : 6)
                .fixedSize(horizontal: false, vertical: true)
            if isLong {
                Button(expanded ? "Ver menos" : "Ver texto completo") { expanded.toggle() }
                    .font(.footnote.weight(.medium))
                    .buttonStyle(.borderless)
                    .frame(minHeight: 44)
            }
        }
    }
}
