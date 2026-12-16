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
    var id: String { path }

    private enum CodingKeys: String, CodingKey { case path, title, kind, start, end, taskPath }

    init(path: String, title: String, kind: String, start: String, end: String, taskPath: String? = nil) {
        self.path = path
        self.title = title
        self.kind = kind
        self.start = start
        self.end = end
        self.taskPath = taskPath
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        path = try container.decode(String.self, forKey: .path)
        title = try container.decode(String.self, forKey: .title)
        kind = try container.decode(String.self, forKey: .kind)
        start = try container.decode(String.self, forKey: .start)
        end = try container.decode(String.self, forKey: .end)
        taskPath = try? container.decodeIfPresent(String.self, forKey: .taskPath)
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
    let total: Int

    private enum CodingKeys: String, CodingKey { case database, columns, rows, total }

    init(database: DatabaseListItem, columns: [DatabaseColumn] = [], rows: [DatabaseRow] = [], total: Int = 0) {
        self.database = database
        self.columns = columns
        self.rows = rows
        self.total = total
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        database = try container.decode(DatabaseListItem.self, forKey: .database)
        columns = container.lenientList(.columns)
        rows = container.lenientList(.rows)
        total = (try? container.decode(Int.self, forKey: .total)) ?? rows.count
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
    @Published var selectedDate: Date {
        didSet {
            if Self.key(selectedDate, calendar: calendar) != Self.key(oldValue, calendar: calendar) {
                data = nil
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

    func load() async {
        generation += 1
        let request = generation
        let key = dayKey
        data = nil
        isLoading = true
        error = nil
        do {
            let result = try await reader.read(.calendar(from: key, to: key), as: CalendarDayData.self)
            guard request == generation, key == dayKey else { return }
            data = result
        } catch {
            guard request == generation else { return }
            self.error = KiokuError.displayable(error)
        }
        isLoading = false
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

    init(reader: any KiokuReader) { self.reader = reader }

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
