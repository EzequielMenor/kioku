import Foundation

/// Fechas `AAAA-MM-DD` tal como las guarda Kioku, y cómo las diría una persona.
enum ISODay {
    private static let utc: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }()

    /// Número de días desde 1970 para un `AAAA-MM-DD` válido; `nil` si no lo es (también `2026-02-31`).
    static func number(_ iso: String) -> Int? {
        let parts = iso.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0].count == 4, parts[1].count == 2, parts[2].count == 2,
              parts.allSatisfy({ $0.utf8.allSatisfy { $0 >= 48 && $0 <= 57 } }),
              let y = Int(parts[0]), let m = Int(parts[1]), let d = Int(parts[2]),
              let date = utc.date(from: DateComponents(year: y, month: m, day: d)),
              utc.dateComponents([.year, .month, .day], from: date) == DateComponents(year: y, month: m, day: d)
        else { return nil }
        return Int((date.timeIntervalSince1970 / 86_400).rounded(.down))
    }

    /// El día de hoy en la zona horaria del iPhone, como `AAAA-MM-DD`.
    static func today(now: Date = Date(), calendar: Calendar = .current) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: now)
        return String(format: "%04d-%02d-%02d", c.year ?? 1970, c.month ?? 1, c.day ?? 1)
    }

    /// «hoy», «mañana», «ayer», «hace 3 d», «en 2 d» o la fecha corta («28 nov»). Sin `today`, o si no es una fecha, se devuelve tal cual.
    static func relative(_ iso: String, today: String?) -> String {
        guard let today, let due = number(iso), let now = number(today) else { return short(iso) ?? iso }
        switch due - now {
        case 0: return "hoy"
        case 1: return "mañana"
        case -1: return "ayer"
        case ..<0: return "hace \(now - due) d"
        case 2..<7: return "en \(due - now) d"
        default: return short(iso) ?? iso
        }
    }

    static func isOverdue(_ iso: String?, today: String) -> Bool {
        guard let iso, let due = number(iso), let now = number(today) else { return false }
        return due < now
    }

    /// «miércoles, 18 de noviembre»
    static func human(_ iso: String) -> String {
        format(iso, "EEEE, d 'de' MMMM") ?? iso
    }

    /// «domingo»: solo el nombre del día de la semana.
    static func weekday(_ iso: String) -> String {
        format(iso, "EEEE") ?? iso
    }

    /// «enero de 2027», a partir de un mes `AAAA-MM`.
    static func monthTitle(_ month: String) -> String {
        format("\(month)-01", "LLLL 'de' yyyy") ?? month
    }

    /// El día `AAAA-MM-DD` que está `days` días después (o antes, si es negativo).
    static func shift(_ iso: String, by days: Int) -> String? {
        guard let number = number(iso), let date = utc.date(byAdding: .day, value: days, to: Date(timeIntervalSince1970: TimeInterval(number) * 86_400)) else { return nil }
        let c = utc.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 1970, c.month ?? 1, c.day ?? 1)
    }

    private static func short(_ iso: String) -> String? {
        format(iso, "d MMM").map { $0.replacingOccurrences(of: ".", with: "") }
    }

    private static func format(_ iso: String, _ pattern: String) -> String? {
        guard let days = number(iso) else { return nil }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "es_ES")
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = pattern
        return formatter.string(from: Date(timeIntervalSince1970: TimeInterval(days) * 86_400))
    }
}

func plural(_ count: Int, _ one: String, _ many: String) -> String {
    "\(count) \(count == 1 ? one : many)"
}

enum PriorityLabel {
    /// 1 = alta, 2 = media, 3 = baja (como en la web).
    static func text(_ value: Int?) -> String? {
        switch value {
        case 1: return "Alta"
        case 2: return "Media"
        case 3: return "Baja"
        default: return nil
        }
    }
}

enum NoteTypeLabel {
    static func text(_ type: String?) -> String? {
        switch type {
        case "note": return "Nota"
        case "task": return "Tarea"
        case "project": return "Proyecto"
        case "journal": return "Diario"
        case "resource": return "Recurso"
        case "capture": return "Captura"
        case "database": return "Base"
        case "block": return "Bloque"
        case "area": return "Área"
        case "event": return "Evento"
        default: return nil
        }
    }
}
