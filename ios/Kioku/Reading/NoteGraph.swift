import Foundation

struct NoteGraph: Decodable, Equatable, Sendable {
    static let limit = 120

    struct Node: Decodable, Equatable, Identifiable, Sendable {
        let path: String
        let title: String
        let type: String
        let degree: Int

        var id: String { path }
        var displayTitle: String {
            let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
            return name.isEmpty ? NoteName.title(fromPath: path) : name
        }
    }

    struct Edge: Equatable, Hashable, Sendable {
        let first: Int
        let second: Int
    }

    let nodes: [Node]
    let edges: [Edge]
    let total: Int
    let isolated: Int

    private enum CodingKeys: String, CodingKey { case nodes, edges, total, isolated }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        let receivedNodes = try values.decode([Node].self, forKey: .nodes)
        var paths = Set<String>()
        var indices: [Int: Int] = [:]
        var visible: [Node] = []
        for (index, node) in receivedNodes.enumerated() {
            guard visible.count < Self.limit else { break }
            guard KiokuEndpoint.isValidNotePath(node.path), !KiokuEndpoint.isLegacyMemory(node.path),
                  node.type == "note" || node.type == "resource", paths.insert(node.path).inserted else { continue }
            indices[index] = visible.count
            visible.append(node)
        }
        nodes = visible
        // Los enlaces se refieren a los índices recibidos, incluidos los de las filas que no podemos mostrar.
        var seen = Set<Edge>()
        edges = try values.decode([[Int]].self, forKey: .edges).compactMap { pair in
            guard pair.count == 2, let first = indices[pair[0]], let second = indices[pair[1]], first != second else { return nil }
            let edge = Edge(first: min(first, second), second: max(first, second))
            return seen.insert(edge).inserted ? edge : nil
        }
        total = max(nodes.count, try values.decode(Int.self, forKey: .total))
        isolated = min(total, max(0, try values.decode(Int.self, forKey: .isolated)))
    }

    func neighbors(of index: Int) -> [Int] {
        edges.compactMap { edge in
            if edge.first == index { return edge.second }
            if edge.second == index { return edge.first }
            return nil
        }
    }
}

enum NoteGraphLayout {
    static func positions(for graph: NoteGraph) -> [CGPoint] {
        let count = graph.nodes.count
        guard count > 1 else { return count == 0 ? [] : [.zero] }

        // Como en el grafo web: espiral determinista, repulsión, muelles entre notas enlazadas y atracción al centro.
        // El mapa del iPhone solo se calcula al cargar; no hay una animación que mantener en cada fotograma.
        var points = (0..<count).map { index in
            let angle = Double(index) * 2.399963
            let radius = 24 * sqrt(Double(index))
            return CGPoint(x: cos(angle) * radius, y: sin(angle) * radius)
        }
        for step in 0..<72 {
            var forces = points.map { CGPoint(x: -$0.x * 0.006, y: -$0.y * 0.006) }
            for first in 0..<(count - 1) {
                for second in (first + 1)..<count {
                    let dx = points[second].x - points[first].x
                    let dy = points[second].y - points[first].y
                    let distance = max(4, hypot(dx, dy))
                    let force = 3800 / (distance * distance * distance)
                    forces[first].x -= dx * force
                    forces[first].y -= dy * force
                    forces[second].x += dx * force
                    forces[second].y += dy * force
                }
            }
            for edge in graph.edges {
                let dx = points[edge.second].x - points[edge.first].x
                let dy = points[edge.second].y - points[edge.first].y
                let distance = max(1, hypot(dx, dy))
                let force = (distance - 60) * 0.028 / distance
                forces[edge.first].x += dx * force
                forces[edge.first].y += dy * force
                forces[edge.second].x -= dx * force
                forces[edge.second].y -= dy * force
            }
            let maxStep = 12 - CGFloat(step) / 8
            for index in points.indices {
                let force = forces[index]
                let scale = min(1, maxStep / max(1, hypot(force.x, force.y)))
                points[index].x += force.x * scale
                points[index].y += force.y * scale
            }
        }

        let xs = points.map(\.x), ys = points.map(\.y)
        let left = xs.min() ?? 0, right = xs.max() ?? 0
        let top = ys.min() ?? 0, bottom = ys.max() ?? 0
        let diameter = max(100, right - left, bottom - top)
        let center = CGPoint(x: (left + right) / 2, y: (top + bottom) / 2)
        return points.map { CGPoint(x: ($0.x - center.x) / diameter, y: ($0.y - center.y) / diameter) }
    }
}
