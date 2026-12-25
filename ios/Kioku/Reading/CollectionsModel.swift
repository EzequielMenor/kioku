import Foundation

struct CalendarDayData: Decodable, Equatable {
    let items: [CalendarEntry]
    let tasks: [TaskItem]

    private enum CodingKeys: String, CodingKey { case items, tasks }

    init(items: [CalendarEntry] = [], tasks: [TaskItem] = []) {
        self.items = items
        self.tasks = tasks
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        items = container.lenientList(.items)
        tasks = container.lenientList(.tasks)
    }
}

struct CalendarEntry: Decodable, Identifiable, Equatable {
    let path: String
    let title: String
    let kind: String
    let start: String
    let end: String
    let taskPath: String?
    /// «done» si se dio por terminada en el Mac.
    let state: String?
    var id: String { path }

    private enum CodingKeys: String, CodingKey { case path, title, kind, start, end, taskPath, state }

    init(path: String, title: String, kind: String, start: String, end: String, taskPath: String? = nil, state: String? = nil) {
        self.path = path
        self.title = title
        self.kind = kind
        self.start = start
        self.end = end
        self.taskPath = taskPath
        self.state = state
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        path = try container.decode(String.self, forKey: .path)
        title = try container.decode(String.self, forKey: .title)
        kind = try container.decode(String.self, forKey: .kind)
        start = try container.decode(String.self, forKey: .start)
        end = try container.decode(String.self, forKey: .end)
        taskPath = try? container.decodeIfPresent(String.self, forKey: .taskPath)
        state = container.lenient(.state)
    }
}

struct DatabaseListItem: Decodable, Identifiable, Equatable {
    let path: String
    let title: String
    let icon: String?
    let rows: Int
    let views: [DatabaseViewOption]
    var id: String { path }

    private enum CodingKeys: String, CodingKey { case path, title, icon, rows, views }

    init(path: String, title: String, icon: String? = nil, rows: Int = 0, views: [DatabaseViewOption] = []) {
        self.path = path
        self.title = title
        self.icon = icon
        self.rows = rows
        self.views = views
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        path = try container.decode(String.self, forKey: .path)
        title = try container.decode(String.self, forKey: .title)
        icon = try? container.decodeIfPresent(String.self, forKey: .icon)
        rows = (try? container.decode(Int.self, forKey: .rows)) ?? 0
        views = container.lenientList(.views)
    }
}

struct DatabaseViewOption: Decodable, Identifiable, Equatable {
    let name: String
    let kind: String
    var id: String { name }
}

struct DatabaseResult: Decodable, Equatable {
    let database: DatabaseListItem
    let columns: [DatabaseColumn]
    let rows: [DatabaseRow]
    /// En vistas agrupadas (p. ej. tablero), una lista por cada columna o valor.
    let groups: [DatabaseGroup]
    let total: Int

    private enum CodingKeys: String, CodingKey { case database, columns, rows, groups, total }

    init(database: DatabaseListItem, columns: [DatabaseColumn] = [], rows: [DatabaseRow] = [], groups: [DatabaseGroup] = [], total: Int = 0) {
        self.database = database
        self.columns = columns
        self.rows = rows
        self.groups = groups
        self.total = total
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        database = try container.decode(DatabaseListItem.self, forKey: .database)
        columns = container.lenientList(.columns)
        rows = container.lenientList(.rows)
        groups = container.lenientList(.groups)
        total = (try? container.decode(Int.self, forKey: .total)) ?? rows.count
    }
}

/// Un grupo de filas de una vista (por ejemplo «Leído» en un tablero por estado).
struct DatabaseGroup: Decodable, Equatable, Identifiable {
    let key: String
    let rows: [DatabaseRow]
    var id: String { key }

    private enum CodingKeys: String, CodingKey { case key, rows }

    init(key: String, rows: [DatabaseRow] = []) {
        self.key = key
        self.rows = rows
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        key = (try? container.decode(String.self, forKey: .key)) ?? ""
        rows = container.lenientList(.rows)
    }

    /// Nombre del grupo para leerlo: el valor tal cual o «Sin valor» si la columna estaba vacía.
    var title: String {
        let clean = key.trimmingCharacters(in: .whitespacesAndNewlines)
        return clean.isEmpty ? "Sin valor" : clean
    }
}

struct DatabaseColumn: Decodable, Identifiable, Equatable {
    let key: String
    let type: String
    var id: String { key }
}

struct DatabaseRow: Decodable, Identifiable, Equatable {
    let path: String
    let title: String
    let cells: [String: JSONValue]
    var id: String { path }

    private enum CodingKeys: String, CodingKey { case path, title, cells }

    init(path: String, title: String, cells: [String: JSONValue] = [:]) {
        self.path = path
        self.title = title
        self.cells = cells
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        path = try container.decode(String.self, forKey: .path)
        title = try container.decode(String.self, forKey: .title)
        cells = (try? container.decode([String: JSONValue].self, forKey: .cells)) ?? [:]
    }

    func displayValue(for key: String) -> String? {
        guard let value = cells[key] else { return nil }
        switch value {
        case .string(let value): return value.isEmpty ? nil : value
        case .number(let value): return value.formatted()
        case .bool(let value): return value ? "Sí" : "No"
        case .array(let values):
            let text = values.compactMap(\.displayText).joined(separator: ", ")
            return text.isEmpty ? nil : text
        case .object, .null: return nil
        }
    }
}

private extension JSONValue {
    var displayText: String? {
        switch self {
        case .string(let value): return value
        case .number(let value): return value.formatted()
        case .bool(let value): return value ? "Sí" : "No"
        case .array, .object, .null: return nil
        }
    }
}

@MainActor
final class AgendaModel: ObservableObject {
    @Published private(set) var data: CalendarDayData?
    @Published private(set) var isLoading = false
    @Published private(set) var error: KiokuError?
    /// Si lo que se ve es la última copia guardada de ese día (sin conexión), de cuándo es.
    @Published private(set) var cachedAt: Date?
    @Published var selectedDate: Date {
        didSet {
            if Self.key(selectedDate, calendar: calendar) != Self.key(oldValue, calendar: calendar) {
                data = nil
                cachedAt = nil
                error = nil
            }
        }
    }

    private let reader: any KiokuReader
    private let calendar: Calendar
    private var generation = 0
    var dayKey: String { Self.key(selectedDate, calendar: calendar) }
    var entries: [CalendarEntry] { data?.items ?? [] }
    var tasks: [TaskItem] {
        data?.tasks.filter { $0.due?.hasPrefix(dayKey) == true } ?? []
    }

    init(reader: any KiokuReader, date: Date = Date(), calendar: Calendar = .current) {
        self.reader = reader
        self.calendar = calendar
        self.selectedDate = calendar.startOfDay(for: date)
    }

    static func key(_ date: Date, calendar: Calendar = .current) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 1970, parts.month ?? 1, parts.day ?? 1)
    }

    func moveDay(by offset: Int) {
        guard let date = calendar.date(byAdding: .day, value: offset, to: selectedDate) else { return }
        selectedDate = calendar.startOfDay(for: date)
    }

    func selectToday(now: Date = Date()) {
        selectedDate = calendar.startOfDay(for: now)
    }

    /// Lee el día seleccionado. Con red se guarda la copia; sin red se enseña la del día con su hora. Si falla una recarga,
    /// se conserva el día que ya se estaba viendo para no quedarse sin nada.
    func load() async {
        generation += 1
        let request = generation
        let key = dayKey
        isLoading = true
        // El aviso de error sigue a la vista mientras se reintenta: así no parpadea entre «Cargando…» y el error.
        do {
            let snapshot = try await reader.readSnapshot(.calendar(from: key, to: key), as: CalendarDayData.self)
            guard request == generation, key == dayKey else { return }
            error = nil
            data = snapshot.value
            cachedAt = snapshot.cachedAt
        } catch {
            guard request == generation, key == dayKey else { return }
            self.error = KiokuError.displayable(error)
        }
        if request == generation { isLoading = false }
    }

    /// Cómo se describe la actividad en un día concreto: tramo horario de ese día y, si dura varios, «día N de T».
    func detail(for entry: CalendarEntry) -> String {
        Self.detail(for: entry, on: dayKey)
    }

    static func detail(for entry: CalendarEntry, on dayKey: String) -> String {
        "\(period(for: entry, on: dayKey)) · \(entry.kind == "event" ? "Evento" : "Bloque")"
    }

    static func period(for entry: CalendarEntry, on dayKey: String) -> String {
        let startDay = String(entry.start.prefix(10))
        let endDay = String(entry.end.prefix(10))
        let startTime = clock(entry.start)
        let endTime = clock(entry.end)
        let endAtMidnight = endTime == "00:00"
        let endsAtDayEnd = endAtMidnight || endTime == "23:59"
        let lastDay = endAtMidnight ? (ISODay.shift(endDay, by: -1) ?? endDay) : endDay
        guard let startNumber = ISODay.number(startDay), let lastNumber = ISODay.number(lastDay),
              let dayNumber = ISODay.number(dayKey), dayNumber >= startNumber, dayNumber <= lastNumber else {
            // Fechas raras: se conserva la descripción básica.
            return startDay == endDay ? "\(startTime)–\(endTime)" : "\(startTime)–\(endTime) · \(ISODay.human(endDay).capitalizedFirst)"
        }
        let total = lastNumber - startNumber + 1
        let index = dayNumber - startNumber + 1
        let first = index == 1
        let last = index == total
        let startsAtMidnight = first ? startTime == "00:00" : true
        let endsAtMidnight = last ? endsAtDayEnd : true
        let fullDay = startsAtMidnight && endsAtMidnight
        let progress = total > 1 ? " · día \(index) de \(total)" : ""

        if total == 1 {
            if fullDay { return "Todo el día" }
            if endAtMidnight && startTime != "00:00" { return "\(startTime)–24:00" }
            return "\(startTime)–\(endTime)"
        }
        var body: String
        if first && !last {
            if endAtMidnight {
                body = "\(startTime)–hasta el final del \(ISODay.weekday(endDay))"
            } else {
                body = "\(startTime)–hasta el \(ISODay.weekday(endDay)) \(endTime)"
            }
        } else if last && !first {
            let endPart = endAtMidnight ? "Hasta el final del día" : "Hasta las \(endTime)"
            body = "\(endPart) (desde el \(ISODay.weekday(startDay)) a las \(startTime))"
        } else if fullDay {
            body = "Todo el día"
        } else {
            body = "\(startTime)–\(endTime)"
        }
        return body + progress
    }

    private static func clock(_ value: String) -> String {
        let parts = value.split(separator: "T")
        return parts.count == 2 ? String(parts[1]) : value
    }
}

@MainActor
final class DatabasesModel: ObservableObject {
    @Published private(set) var databases: [DatabaseListItem]?
    @Published private(set) var result: DatabaseResult?
    @Published private(set) var isLoading = false
    @Published private(set) var error: KiokuError?
    @Published private(set) var selectedPath: String?
    @Published private(set) var selectedView: String?

    private let reader: any KiokuReader
    private var generation = 0
    var rows: [DatabaseRow] { result?.rows ?? [] }
    var selectedDatabase: DatabaseListItem? { databases?.first { $0.path == selectedPath } }

    /// `selecting`: la base que se enseña abierta al cargar.
    init(reader: any KiokuReader, selecting path: String? = nil) {
        self.reader = reader
        selectedPath = path
    }

    func load() async {
        generation += 1
        let request = generation
        result = nil
        isLoading = true
        error = nil
        do {
            let list = try await reader.read(.databases, as: LossyList<DatabaseListItem>.self).items
            guard request == generation else { return }
            databases = list
            if !list.contains(where: { $0.path == selectedPath }) {
                selectedPath = nil
                selectedView = nil
            }
            if let selectedPath { await loadDatabase(path: selectedPath, request: request) }
            else { result = nil; isLoading = false }
        } catch {
            guard request == generation else { return }
            self.error = KiokuError.displayable(error)
            isLoading = false
        }
    }

    func selectDatabase(_ path: String) async {
        guard databases?.contains(where: { $0.path == path }) == true else { return }
        selectedPath = path
        selectedView = nil
        result = nil
        error = nil
        generation += 1
        isLoading = true
        await loadDatabase(path: path, request: generation)
    }

    func selectView(_ name: String?) async {
        selectedView = name
        result = nil
        error = nil
        guard let selectedPath else { return }
        generation += 1
        isLoading = true
        await loadDatabase(path: selectedPath, request: generation)
    }

    private func loadDatabase(path: String, request: Int) async {
        do {
            let response = try await reader.read(.database(path: path, view: selectedView), as: DatabaseResult.self)
            guard request == generation else { return }
            result = response
        } catch {
            guard request == generation else { return }
            self.error = KiokuError.displayable(error)
        }
        isLoading = false
    }
}
