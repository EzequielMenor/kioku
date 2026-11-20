import Foundation

/// Ayudas para decodificar las respuestas del Mac con tolerancia: un campo que falta, que es `null`
/// o que trae un tipo inesperado no estropea la pantalla entera. Los campos desconocidos se ignoran siempre.
extension KeyedDecodingContainer {
    func lenient<T: Decodable>(_ key: Key) -> T? {
        (try? decodeIfPresent(T.self, forKey: key)) ?? nil
    }

    /// Lista que descarta los elementos mal formados en vez de fallar entera.
    func lenientList<T: Decodable>(_ key: Key) -> [T] {
        guard contains(key), let list = try? decode(LossyList<T>.self, forKey: key) else { return [] }
        return list.items
    }

    /// Entero que también acepta un número con decimales (`3.0`).
    func lenientInt(_ key: Key) -> Int? {
        if let value = try? decodeIfPresent(Int.self, forKey: key) { return value }
        if let value = try? decodeIfPresent(Double.self, forKey: key), value.isFinite, abs(value) < 1e9 { return Int(value) }
        return nil
    }
}

/// Lista JSON de la que se descartan los elementos que no se pueden leer.
struct LossyList<Element: Decodable>: Decodable {
    let items: [Element]

    private struct Discard: Decodable {}

    init(items: [Element]) { self.items = items }

    init(from decoder: Decoder) throws {
        var container = try decoder.unkeyedContainer()
        var items: [Element] = []
        while !container.isAtEnd {
            if let item = try? container.decode(Element.self) {
                items.append(item)
            } else {
                // Un struct vacío se «decodifica» siempre y avanza el cursor; si aun así fallara, se corta para no quedar en bucle.
                if (try? container.decode(Discard.self)) == nil { break }
            }
        }
        self.items = items
    }
}

/// Valor JSON arbitrario (las propiedades de una nota no tienen esquema fijo).
enum JSONValue: Decodable, Equatable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case array([JSONValue])
    case object([String: JSONValue])
    case null

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() { self = .null }
        else if let value = try? container.decode(Bool.self) { self = .bool(value) }
        else if let value = try? container.decode(Double.self) { self = .number(value) }
        else if let value = try? container.decode(String.self) { self = .string(value) }
        else if let value = try? container.decode([JSONValue].self) { self = .array(value) }
        else if let value = try? container.decode([String: JSONValue].self) { self = .object(value) }
        else { self = .null }
    }
}
