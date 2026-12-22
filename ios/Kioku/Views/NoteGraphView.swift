import SwiftUI

struct NoteGraphView: View {
    let reader: any KiokuReader
    @EnvironmentObject private var navigator: NoteNavigator
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.scenePhase) private var scenePhase
    @State private var includeIsolated = false
    @State private var includeBaseRows = false
    @State private var preferList: Bool?
    @State private var selectedPath: String?
    @State private var revision = 0
    @State private var loadGeneration = 0
    @State private var loadedFilter: Request?
    @State private var state: LoadState = .loading

    private enum LoadState {
        case loading
        case ready(NoteGraph, [CGPoint])
        case failed(KiokuError)
    }

    private struct Request: Equatable {
        let includeIsolated: Bool
        let includeBaseRows: Bool
        let revision: Int
    }

    private var request: Request { Request(includeIsolated: includeIsolated, includeBaseRows: includeBaseRows, revision: revision) }
    private var showsList: Bool { voiceOver || (preferList ?? textSize.isAccessibilitySize) }

    var body: some View {
        Group {
            switch state {
            case .loading:
                LoadingView(text: "Cargando el grafo…")
            case .failed(let error):
                FullScreenFailure(error: error) { await load(request) }
            case .ready(let graph, let points):
                if graph.nodes.isEmpty { empty(graph) }
                else if showsList { noteList(graph) }
                else { graphContent(graph, points: points) }
            }
        }
        .background(Color.kiokuPaper.ignoresSafeArea())
        .navigationTitle("Grafo")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu("Opciones del grafo", systemImage: "ellipsis.circle") {
                    Toggle("Incluir notas sin enlaces", isOn: $includeIsolated)
                    Toggle("Incluir filas de bases", isOn: $includeBaseRows)
                    if !voiceOver {
                        Button(showsList ? "Ver grafo" : "Ver en lista",
                               systemImage: showsList ? "point.3.connected.trianglepath.dotted" : "list.bullet") {
                            preferList = !showsList
                        }
                    }
                    Button("Actualizar", systemImage: "arrow.clockwise") { revision += 1 }
                }
            }
        }
        .task(id: request) { await load(request) }
        .onChange(of: scenePhase) { _, phase in if phase == .active { revision += 1 } }
    }

    private func graphContent(_ graph: NoteGraph, points: [CGPoint]) -> some View {
        let selected = graph.nodes.firstIndex { $0.path == selectedPath }
        return VStack(alignment: .leading, spacing: 10) {
            summary(graph)
            NoteGraphMap(graph: graph, points: points, selected: selected) { index in
                selectedPath = index.map { graph.nodes[$0].path }
            }
            if let selected {
                let note = graph.nodes[selected]
                HStack {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(note.displayTitle).font(.headline).lineLimit(2)
                        Text(linkCount(note)).font(.footnote).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 12)
                    Button("Abrir nota", systemImage: "arrow.up.right") { navigator.open(note.path) }
                        .labelStyle(.iconOnly)
                        .frame(minWidth: 44, minHeight: 44)
                        .buttonStyle(.bordered)
                }
                .padding(.leading, 12)
                .padding(.trailing, 6)
                .padding(.vertical, 6)
                .background(Color.kiokuPage, in: RoundedRectangle(cornerRadius: 12))
            } else {
                Text("Toca un punto para ver la nota.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .frame(minHeight: 44)
            }
        }
        .padding(.horizontal)
        .padding(.vertical, 8)
    }

    private func noteList(_ graph: NoteGraph) -> some View {
        List {
            Section {
                ForEach(graph.nodes.sorted { $0.displayTitle.localizedStandardCompare($1.displayTitle) == .orderedAscending }) { note in
                    Button { navigator.open(note.path) } label: {
                        Label {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(note.displayTitle).foregroundStyle(.primary)
                                Text(linkCount(note)).font(.footnote).foregroundStyle(.secondary)
                            }
                        } icon: {
                            Image(systemName: note.type == "resource" ? "diamond.fill" : "doc.text")
                                .foregroundStyle(Color.kiokuInk)
                        }
                        .frame(minHeight: 44)
                    }
                }
            } header: {
                summary(graph)
            }
            .listRowBackground(Color.kiokuPage)
        }
        .scrollContentBackground(.hidden)
        .refreshable { await load(request) }
    }

    private func summary(_ graph: NoteGraph) -> some View {
        let available = includeIsolated ? graph.total : graph.total - graph.isolated
        let count = graph.nodes.count
        return Text(count < available
                    ? "\(count) de \(available) notas mostradas"
                    : count == 1 ? "1 nota en el grafo" : "\(count) notas en el grafo")
            .font(.footnote)
            .foregroundStyle(.secondary)
    }

    private func linkCount(_ note: NoteGraph.Node) -> String {
        let count = max(0, note.degree)
        if count == 0 { return "Sin enlaces" }
        return count == 1 ? "1 enlace" : "\(count) enlaces"
    }

    private func empty(_ graph: NoteGraph) -> some View {
        ContentUnavailableView {
            Label(graph.isolated > 0 ? "Aún no hay enlaces" : "Aún no hay notas en el grafo",
                  systemImage: "point.3.connected.trianglepath.dotted")
        } description: {
            Text("Enlaza dos notas escribiendo [[Título de la nota]] para ver cómo se conectan.")
        } actions: {
            if graph.isolated > 0 && !includeIsolated {
                Button("Mostrar notas sin enlaces") { includeIsolated = true }
                    .buttonStyle(.bordered)
            }
        }
    }

    @MainActor
    private func load(_ request: Request) async {
        loadGeneration += 1
        let generation = loadGeneration
        // Si vuelves de una nota, conserva el encuadre mientras se actualiza el mismo grafo.
        if loadedFilter?.includeIsolated != request.includeIsolated || loadedFilter?.includeBaseRows != request.includeBaseRows { state = .loading }
        do {
            let graph = try await reader.read(.graph(includeIsolated: request.includeIsolated, includeBaseRows: request.includeBaseRows), as: NoteGraph.self)
            try Task.checkCancellation()
            guard generation == loadGeneration else { return }
            let points = await Task.detached(priority: .userInitiated) { NoteGraphLayout.positions(for: graph) }.value
            try Task.checkCancellation()
            guard generation == loadGeneration else { return }
            loadedFilter = request
            state = .ready(graph, points)
        } catch {
            guard generation == loadGeneration, !Task.isCancelled, let issue = KiokuError.displayable(error) else { return }
            loadedFilter = nil
            state = .failed(issue)
        }
    }
}

private struct NoteGraphMap: View {
    let graph: NoteGraph
    let points: [CGPoint]
    let selected: Int?
    let pick: (Int?) -> Void
    @State private var camera = Camera()
    @GestureState private var drag: CGSize = .zero
    @GestureState private var pinch: MagnifyGesture.Value?

    var body: some View {
        GeometryReader { geometry in
            let size = geometry.size
            let current = camera.adjusted(by: pinch?.magnification ?? 1, anchor: pinch?.startAnchor ?? .center,
                                          drag: drag, size: size)
            Canvas { context, dimensions in draw(context, in: dimensions, camera: current) }
                .background(Color.kiokuPage, in: RoundedRectangle(cornerRadius: 16))
                .clipShape(RoundedRectangle(cornerRadius: 16))
                .contentShape(Rectangle())
                .accessibilityHidden(true)
                .gesture(DragGesture(minimumDistance: 8)
                    .updating($drag) { value, state, _ in state = value.translation }
                    .onEnded { value in
                        camera = camera.adjusted(drag: value.translation, size: size)
                    })
                .simultaneousGesture(MagnifyGesture()
                    .updating($pinch) { value, state, _ in state = value }
                    .onEnded { value in
                        camera = camera.adjusted(by: value.magnification, anchor: value.startAnchor, size: size)
                    })
                .simultaneousGesture(SpatialTapGesture().onEnded { value in
                    pick(nearest(to: value.location, in: size, camera: current))
                })
                .overlay(alignment: .bottomTrailing) { controls(in: size).padding(8) }
        }
    }

    private func controls(in size: CGSize) -> some View {
        HStack(spacing: 0) {
            Button("Alejar", systemImage: "minus") { camera = camera.adjusted(by: 0.7, size: size) }
                .disabled(camera.zoom <= 1)
            Button("Acercar", systemImage: "plus") { camera = camera.adjusted(by: 1.4, size: size) }
                .disabled(camera.zoom >= 5)
            Button("Encuadrar grafo", systemImage: "arrow.up.left.and.down.right.magnifyingglass") { camera = Camera() }
                .disabled(camera.zoom == 1 && camera.offset == .zero)
        }
        .labelStyle(.iconOnly)
        .buttonStyle(GraphControlStyle())
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
    }

    private func nearest(to location: CGPoint, in size: CGSize, camera: Camera) -> Int? {
        var distance: CGFloat = 22
        var closest: Int?
        for index in points.indices {
            let point = camera.project(points[index], in: size)
            let next = hypot(location.x - point.x, location.y - point.y)
            if next < distance { distance = next; closest = index }
        }
        return closest
    }

    private func draw(_ context: GraphicsContext, in size: CGSize, camera: Camera) {
        let projected = points.map { camera.project($0, in: size) }
        let neighbors = Set(selected.map(graph.neighbors(of:)) ?? [])
        var links = Path()
        var highlighted = Path()
        for edge in graph.edges {
            let first = projected[edge.first], second = projected[edge.second]
            if selected == edge.first || selected == edge.second {
                highlighted.move(to: first); highlighted.addLine(to: second)
            } else {
                links.move(to: first); links.addLine(to: second)
            }
        }
        context.stroke(links, with: .color(Color.kiokuInk.opacity(selected == nil ? 0.38 : 0.10)), lineWidth: 1)
        context.stroke(highlighted, with: .color(Color.kiokuInk.opacity(0.85)), lineWidth: 1.6)

        let visible = CGRect(origin: .zero, size: size).insetBy(dx: 4, dy: 4)
        for index in projected.indices {
            let point = projected[index]
            let radius = radius(of: index)
            let rect = CGRect(x: point.x - radius, y: point.y - radius, width: radius * 2, height: radius * 2)
            guard visible.intersects(rect) else { continue }
            let node = graph.nodes[index]
            let shape = node.type == "resource" ? diamond(in: rect) : Path(ellipseIn: rect)
            let inFocus = selected == nil || selected == index || neighbors.contains(index)
            let ink = Color.kiokuInk.opacity(inFocus ? 1 : 0.23)
            if node.degree == 0 {
                context.stroke(shape, with: .color(ink), lineWidth: 1.4)
            } else {
                context.fill(shape, with: .color(ink))
            }
            if index == selected {
                context.stroke(Path(ellipseIn: rect.insetBy(dx: -4, dy: -4)), with: .color(.kiokuInk), lineWidth: 1.6)
            }
        }
        drawLabels(context, positions: projected, neighbors: neighbors, visible: visible, zoom: camera.zoom)
    }

    private func drawLabels(_ context: GraphicsContext, positions: [CGPoint], neighbors: Set<Int>, visible: CGRect, zoom: CGFloat) {
        let candidates: [Int]
        if let selected {
            candidates = [selected] + neighbors.sorted()
        } else {
            candidates = graph.nodes.indices.filter { graph.nodes.count <= 12 || zoom >= 2 || graph.nodes[$0].degree >= 3 }
        }
        var occupied: [CGRect] = []
        for index in candidates where visible.contains(positions[index]) {
            let title = graph.nodes[index].displayTitle
            let label = title.count > 25 ? "\(title.prefix(24))…" : title
            let text = context.resolve(Text(label).font(.caption).foregroundColor(.primary))
            let size = text.measure(in: visible.size)
            let point = positions[index]
            let rect = CGRect(x: point.x - size.width / 2 - 3, y: point.y + radius(of: index) + 3,
                              width: size.width + 6, height: size.height + 2)
            guard visible.contains(rect), !occupied.contains(where: { $0.intersects(rect) }) else { continue }
            context.fill(Path(roundedRect: rect, cornerRadius: 4), with: .color(.kiokuPage))
            context.draw(text, at: CGPoint(x: rect.midX, y: rect.midY))
            occupied.append(rect)
            if occupied.count == 12 { break }
        }
    }

    private func radius(of index: Int) -> CGFloat {
        min(11, 4.5 + sqrt(CGFloat(max(0, graph.nodes[index].degree))) * 1.1)
    }

    private func diamond(in rect: CGRect) -> Path {
        Path { path in
            path.move(to: CGPoint(x: rect.midX, y: rect.minY))
            path.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
            path.addLine(to: CGPoint(x: rect.midX, y: rect.maxY))
            path.addLine(to: CGPoint(x: rect.minX, y: rect.midY))
            path.closeSubpath()
        }
    }

    private struct Camera {
        var zoom: CGFloat = 1
        var offset: CGSize = .zero

        func project(_ point: CGPoint, in size: CGSize) -> CGPoint {
            let scale = diameter(in: size) * zoom
            return CGPoint(x: size.width / 2 + offset.width + point.x * scale,
                           y: size.height / 2 + offset.height + point.y * scale)
        }

        func adjusted(by factor: CGFloat = 1, anchor: UnitPoint = .center, drag: CGSize = .zero, size: CGSize) -> Self {
            let next = min(5, max(1, zoom * factor))
            let ratio = next / zoom
            let x = offset.width * ratio + (anchor.x - 0.5) * size.width * (1 - ratio) + drag.width
            let y = offset.height * ratio + (anchor.y - 0.5) * size.height * (1 - ratio) + drag.height
            let reach = (next - 1) * diameter(in: size) / 2
            return Camera(zoom: next, offset: CGSize(width: min(reach, max(-reach, x)), height: min(reach, max(-reach, y))))
        }

        private func diameter(in size: CGSize) -> CGFloat { max(1, min(size.width, size.height) - 48) }
    }
}

private struct GraphControlStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
            .opacity(isEnabled ? (configuration.isPressed ? 0.55 : 1) : 0.35)
    }
}
