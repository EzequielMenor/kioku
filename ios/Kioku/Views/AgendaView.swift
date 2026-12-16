import SwiftUI

struct AgendaView: View {
    @StateObject private var model: AgendaModel

    init(reader: any KiokuReader) {
        _model = StateObject(wrappedValue: AgendaModel(reader: reader))
    }

    var body: some View {
        Group {
            if let error = model.error, model.data == nil {
                FullScreenFailure(error: error) { await model.load() }
            } else if model.data == nil {
                LoadingView()
            } else {
                List {
                    if let error = model.error {
                        Section { LoadFailureView(error: error) { Task { await model.load() } } }
                    }
                    Section {
                        HStack(spacing: 8) {
                            Button("Anterior", systemImage: "chevron.left") { model.moveDay(by: -1) }
                                .labelStyle(.iconOnly)
                                .accessibilityLabel("Día anterior")
                            DatePicker("Día", selection: $model.selectedDate, displayedComponents: .date)
                                .datePickerStyle(.compact)
                                .labelsHidden()
                                .frame(maxWidth: .infinity, alignment: .leading)
                            Button("Hoy") { model.selectToday() }
                                .disabled(model.dayKey == AgendaModel.key(Date()))
                            Button("Siguiente", systemImage: "chevron.right") { model.moveDay(by: 1) }
                                .labelStyle(.iconOnly)
                                .accessibilityLabel("Día siguiente")
                        }
                        .buttonStyle(.borderless)
                    }
                    Section {
                        if model.entries.isEmpty && model.tasks.isEmpty {
                            ContentUnavailableView("Día tranquilo", systemImage: "calendar", description: Text("No hay eventos ni tareas para esta fecha."))
                                .listRowBackground(Color.clear)
                        }
                        ForEach(model.entries) { entry in
                            ItemRow(item: ItemRef(path: entry.path, title: entry.title,
                                                  kind: entry.kind == "event" ? .event : .block,
                                                  detail: timeLabel(entry))) {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(entry.title).font(.headline)
                                    Label(timeLabel(entry), systemImage: entry.kind == "event" ? "calendar" : "clock")
                                        .font(.subheadline).foregroundStyle(.secondary)
                                }
                                .accessibilityElement(children: .combine)
                            }
                        }
                    } header: {
                        Text(ISODay.human(model.dayKey).capitalizedFirst)
                    }
                    if !model.tasks.isEmpty {
                        Section("Tareas") {
                            ForEach(model.tasks) { task in
                                ItemRow(item: ItemRef(path: task.path, title: task.title, kind: .task, task: task)) {
                                    Label(task.title, systemImage: "checklist")
                                }
                            }
                        }
                    }
                }
                .scrollContentBackground(.hidden)
                .background(Color.kiokuPaper.ignoresSafeArea())
                .refreshable { await model.load() }
            }
        }
        .navigationTitle("Agenda")
        .task(id: model.dayKey) { await model.load() }
    }

    private func timeLabel(_ entry: CalendarEntry) -> String {
        let startDay = String(entry.start.prefix(10))
        let endDay = String(entry.end.prefix(10))
        let period = startDay == endDay
            ? "\(time(entry.start))–\(time(entry.end))"
            : "\(time(entry.start))–\(time(entry.end)) · \(ISODay.human(endDay).capitalizedFirst)"
        return "\(period) · \(entry.kind == "event" ? "Evento" : "Bloque")"
    }

    private func time(_ value: String) -> String {
        let parts = value.split(separator: "T")
        return parts.count == 2 ? String(parts[1]) : value
    }
}
