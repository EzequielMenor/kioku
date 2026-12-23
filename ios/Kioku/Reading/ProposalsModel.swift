import Foundation

/// Una operación de una propuesta, tal como la enseña el Mac. Se decodifica con tolerancia, pero se conserva
/// hasta la operación desconocida para no ocultar nada de lo que se tocará.
struct ProposalOp: Decodable, Equatable {
    let op: String
    let path: String?
    let from: String?
    let to: String?
    let text: String?
    let props: [String: JSONValue]?
    let current: [String: JSONValue]?

    private enum CodingKeys: String, CodingKey { case op, path, from, to, text, props, current }

    init(op: String, path: String? = nil, from: String? = nil, to: String? = nil, text: String? = nil,
         props: [String: JSONValue]? = nil, current: [String: JSONValue]? = nil) {
        self.op = op; self.path = path; self.from = from; self.to = to; self.text = text
        self.props = props; self.current = current
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        op = try c.decode(String.self, forKey: .op)
        path = c.lenient(.path)
        from = c.lenient(.from)
        to = c.lenient(.to)
        text = c.lenient(.text)
        props = c.lenient(.props)
        current = c.lenient(.current)
    }

    var actionLabel: String {
        switch op {
        case "create": return "Crear"
        case "update": return "Reemplazar contenido de"
        case "move": return "Mover"
        case "trash": return "Mover a la papelera"
        case "setProp": return "Cambiar propiedades de"
        default: return "Cambio «\(op)»"
        }
    }

    var symbol: String {
        switch op {
        case "create": return "plus.circle"
        case "update": return "doc.text"
        case "move": return "arrow.right"
        case "trash": return "trash"
        case "setProp": return "slider.horizontal.3"
        default: return "questionmark.circle"
        }
    }

    /// Ruta o rutas que toca la operación: origen y destino en un traslado.
    var routeSummary: String? {
        switch op {
        case "move":
            let parts = [from, to].compactMap { $0 }
            return parts.isEmpty ? nil : parts.joined(separator: " → ")
        default:
            return path
        }
    }

    var propertyChanges: [ProposalPropertyChange] {
        guard op == "setProp" else { return [] }
        let next = props ?? [:]
        let before = current ?? [:]
        return Set(next.keys).union(before.keys).sorted().map { key in
            ProposalPropertyChange(name: key, before: Self.readable(before[key], missing: "—"),
                                   after: Self.readable(next[key], missing: "—"))
        }
    }

    private static func readable(_ value: JSONValue?, missing: String) -> String {
        guard let value else { return missing }
        switch value {
        case .string(let text): return text
        case .number(let number): return number == number.rounded() && abs(number) < 1e12 ? String(Int(number)) : String(number)
        case .bool(let flag): return flag ? "Sí" : "No"
        case .array(let items): return items.map { readable($0, missing: missing) }.joined(separator: ", ")
        case .object(let object): return object.keys.sorted().map { "\($0): \(readable(object[$0], missing: missing))" }.joined(separator: ", ")
        case .null: return "(quitar)"
        }
    }
}

struct ProposalPropertyChange: Equatable {
    let name: String
    let before: String
    let after: String
}

/// Propuesta pendiente tal como la devuelve `GET /api/proposals`: solo la del móvil y visible con la privacidad actual.
struct Proposal: Decodable, Identifiable, Equatable {
    let id: String
    let title: String
    let rationale: String
    let source: String
    let status: String
    let createdAt: String?
    let ops: [ProposalOp]
    let error: String?

    private enum CodingKeys: String, CodingKey { case id, title, rationale, source, status, createdAt, ops, error }

    init(id: String, title: String, rationale: String = "", source: String = "assistant", status: String = "pending",
         createdAt: String? = nil, ops: [ProposalOp] = [], error: String? = nil) {
        self.id = id; self.title = title; self.rationale = rationale; self.source = source; self.status = status
        self.createdAt = createdAt; self.ops = ops; self.error = error
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        guard Self.isValidID(id) else { throw KiokuError.badResponse }
        title = c.lenient(.title) ?? "Propuesta"
        rationale = c.lenient(.rationale) ?? ""
        source = c.lenient(.source) ?? ""
        status = c.lenient(.status) ?? "pending"
        createdAt = c.lenient(.createdAt)
        ops = c.lenientList(.ops)
        error = c.lenient(.error)
    }

    /// El servidor solo usa ids de 26 letras mayúsculas y números; cualquier otra cosa no llega a la red.
    static func isValidID(_ id: String) -> Bool {
        id.utf8.count == 26 && id.utf8.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 65 && $0 <= 90) }
    }
}

@MainActor
final class ProposalsModel: ObservableObject {
    struct Notice: Equatable {
        let title: String
        let message: String
        let isError: Bool
    }

    @Published private(set) var proposals: [Proposal] = []
    @Published private(set) var isLoading = false
    @Published private(set) var error: KiokuError?
    @Published private(set) var busyID: String?
    @Published private(set) var notice: Notice?
    /// Sube cuando hay que volver a leer «Hoy» y las listas tocadas por una propuesta resuelta.
    @Published private(set) var revision = 0

    private let connection: ConnectionModel
    private var generation = 0

    init(connection: ConnectionModel) { self.connection = connection }

    func load() async {
        generation += 1
        let mine = generation
        isLoading = true
        error = nil
        defer { if mine == generation { isLoading = false } }
        do {
            let list = try await connection.read(.proposals(status: "pending"), as: LossyList<Proposal>.self).items
            guard mine == generation else { return }
            proposals = list
        } catch {
            guard mine == generation else { return }
            let shown = KiokuError.displayable(error)
            self.error = shown
            // 404: el Mac no tiene la ruta o esta privacidad ya no deja verlas; no se sigue enseñando la lista antigua.
            if shown == .notFound || shown == .tooLarge { proposals = [] }
        }
    }

    /// Aplica o descarta una propuesta. Pide confirmación la vista; aquí solo se resuelve y se explica el contrato.
    func resolve(_ proposal: Proposal, action: ProposalAction) async {
        guard busyID == nil else { return }
        busyID = proposal.id
        notice = nil
        defer { busyID = nil }
        do {
            let result = try await connection.resolveProposal(proposal.id, action: action)
            guard result.id == proposal.id else {
                notice = Notice(title: "No se pudo confirmar", message: "El Mac devolvió otra propuesta. La lista se ha actualizado.", isError: true)
                await reloadAfterAction()
                return
            }
            if result.status == action.expectedStatus {
                notice = Notice(title: action == .apply ? "Propuesta aplicada" : "Propuesta descartada",
                                message: action == .apply ? "Los cambios ya están en tu Mac." : "No se tocó nada: la propuesta se descartó.", isError: false)
            } else if result.status == "failed" {
                notice = Notice(title: "La propuesta falló",
                                message: result.error ?? "No se pudo aplicar la propuesta. La lista se ha actualizado.", isError: true)
            } else {
                notice = Notice(title: "La propuesta no se resolvió", message: "Revisa el estado de la propuesta en el Mac.", isError: true)
            }
            await reloadAfterAction()
        } catch let failure as ProposalActionFailure {
            switch failure {
            case .gone:
                notice = Notice(title: "La propuesta ya no está disponible",
                                message: "Pudo resolverse en el Mac o tocar una carpeta privada. La lista se ha actualizado.", isError: true)
            case .rejected(let message):
                if let explanation = Self.resolvedExplanation(message) {
                    notice = Notice(title: "La propuesta ya se resolvió", message: explanation, isError: true)
                } else {
                    notice = Notice(title: "No se pudo resolver la propuesta", message: message, isError: true)
                }
            case .unauthorized:
                notice = Notice(title: "Se retiró el acceso", message: KiokuError.revoked.message, isError: true)
            case .unavailable:
                notice = Notice(title: "No se pudo confirmar",
                                message: "Comprueba la lista actualizada antes de volver a intentarlo. Las propuestas se resuelven con el Mac encendido y con red.",
                                isError: true)
            }
            await reloadAfterAction()
        } catch let error as KiokuError where error == .revoked {
            notice = Notice(title: "Se retiró el acceso", message: error.message, isError: true)
            await reloadAfterAction()
        } catch is CancellationError {
        } catch {
            notice = Notice(title: "No se pudo resolver la propuesta",
                            message: KiokuError.displayable(error)?.message ?? KiokuError.badResponse.message, isError: true)
            await reloadAfterAction()
        }
    }

    private func reloadAfterAction() async {
        revision += 1
        await load()
    }

    /// El 400 del servidor («La propuesta ya está applied|rejected|failed») dicho para personas.
    static func resolvedExplanation(_ message: String) -> String? {
        let prefix = "La propuesta ya está "
        let text = message.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.hasPrefix(prefix) else { return nil }
        let state = String(text.dropFirst(prefix.count)).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        switch state {
        case "applied": return "Esta propuesta ya se aplicó. La lista se ha actualizado."
        case "rejected": return "Esta propuesta ya se descartó. La lista se ha actualizado."
        case "failed": return "Esta propuesta falló. La lista se ha actualizado."
        default: return "Esta propuesta ya está resuelta. La lista se ha actualizado."
        }
    }
}
