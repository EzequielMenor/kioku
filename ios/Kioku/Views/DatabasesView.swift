import SwiftUI

struct DatabasesView: View {
    @StateObject private var model: DatabasesModel

    init(reader: any KiokuReader, selecting path: String? = nil) {
        _model = StateObject(wrappedValue: DatabasesModel(reader: reader, selecting: path))
    }

    var body: some View {
        Group {
            if let error = model.error, model.databases == nil {
                FullScreenFailure(error: error) { await model.load() }
            } else if model.databases == nil {
                LoadingView()
            } else {
                List {
                    if let error = model.error {
                        Section { LoadFailureView(error: error) { Task { await model.load() } } }
                    }
                    if let databases = model.databases, databases.isEmpty {
                        ContentUnavailableView("Sin bases", systemImage: "tablecells", description: Text("Las bases que tienes en Kioku aparecerán aquí."))
                            .listRowBackground(Color.clear)
                    } else {
                        Section {
                            ForEach(model.databases ?? []) { database in
                                Button {
                                    Task { await model.selectDatabase(database.path) }
                                } label: {
                                    HStack(spacing: 12) {
                                        Text(database.icon ?? "▦").font(.title3).foregroundStyle(.primary)
                                            .frame(minWidth: 28)
                                        VStack(alignment: .leading, spacing: 3) {
                                            Text(database.title).font(.headline).foregroundStyle(.primary)
                                            Text("\(plural(database.rows, "fila", "filas")) · \(plural(database.views.count, "vista", "vistas"))")
                                                .font(.subheadline).foregroundStyle(.secondary)
                                        }
                                        Spacer()
                                         if database.path == model.selectedPath {
                                             Image(systemName: "checkmark").foregroundStyle(.tint)
                                         } else {
                                             Image(systemName: "chevron.right").font(.footnote.weight(.semibold))
                                                 .foregroundStyle(.tertiary)
                                         }
                                    }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .accessibilityHint("Abre esta base")
                            }
                        } footer: {
                            if model.selectedPath == nil {
                                Text("Elige una base para ver sus entradas.")
                            }
                        }
                        .listRowBackground(Color.kiokuPage)
                    }
                    if let database = model.selectedDatabase, !database.views.isEmpty {
                        Section("Vista") {
                            Picker("Vista", selection: Binding(
                                get: { model.selectedView ?? database.views.first?.name ?? "" },
                                set: { name in Task { await model.selectView(name) } }
                            )) {
                                ForEach(database.views) { view in Text(view.name).tag(view.name) }
                            }
                        }
                    }
                    if let result = model.result, let database = model.selectedDatabase {
                        if result.groups.isEmpty {
                            Section("\(database.title) · \(plural(result.total, "entrada", "entradas"))") {
                                if result.rows.isEmpty {
                                    ContentUnavailableView("Sin entradas", systemImage: "tray", description: Text("Esta vista no contiene entradas."))
                                        .listRowBackground(Color.clear)
                                }
                                ForEach(result.rows) { row in
                                    databaseRow(row, in: result, database: database)
                                }
                            }
                        } else {
                            ForEach(result.groups) { group in
                                Section("\(group.title) · \(plural(group.rows.count, "entrada", "entradas"))") {
                                    ForEach(group.rows) { row in
                                        databaseRow(row, in: result, database: database)
                                    }
                                }
                                .listRowBackground(Color.kiokuPage)
                            }
                        }
                    } else if model.isLoading {
                        Section { ProgressView("Cargando vista…").frame(maxWidth: .infinity) }
                    }
                }
                .scrollContentBackground(.hidden)
                .background(Color.kiokuPaper.ignoresSafeArea())
                .refreshable { await model.load() }
            }
        }
        .navigationTitle("Bases")
        .task { if model.databases == nil { await model.load() } }
    }

    /// Fila de una base: al abrirla se muestra como entrada de esa base, con su nombre en lugar de «Sin clasificar».
    private func databaseRow(_ row: DatabaseRow, in result: DatabaseResult, database: DatabaseListItem) -> some View {
        let details = result.columns
            .filter { $0.key != "title" && $0.key != "path" }
            .compactMap { column in
                row.displayValue(for: column.key).map { "\(column.key): \($0)" }
            }
            .prefix(2)
        return ItemRow(item: ItemRef(path: row.path, title: row.title,
                                     kind: .database,
                                     detail: details.isEmpty ? nil : details.joined(separator: " · "),
                                     label: database.title)) {
            VStack(alignment: .leading, spacing: 4) {
                Text(row.title).font(.body)
                if !details.isEmpty {
                    Text(details.joined(separator: " · "))
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }
            }
            .accessibilityElement(children: .combine)
        }
    }
}
