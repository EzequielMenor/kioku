import Foundation

/// Estados que admite una tarea al enviarla (los mismos que valida el servidor).
enum TaskState: String, Codable, Equatable, Sendable, CaseIterable {
    case todo, doing, done, dropped

    init?(_ status: TaskStatus) {
        switch status {
        case .todo: self = .todo
        case .doing: self = .doing
        case .done: self = .done
        case .dropped: self = .dropped
        case .unknown: return nil
        }
    }

    var status: TaskStatus {
        switch self {
        case .todo: return .todo
        case .doing: return .doing
        case .done: return .done
        case .dropped: return .dropped
        }
    }

    var label: String {
        switch self {
        case .todo: return "Por hacer"
        case .doing: return "En curso"
        case .done: return "Hecha"
        case .dropped: return "Descartada"
        }
    }
}

/// Respuesta del servidor a una operación aplicada o en conflicto.
struct ChangeReceipt: Codable, Equatable, Sendable {
    var path: String
    var hash: String
    /// Instantánea canónica guardada por el servidor (solo viene si la operación se aplicó).
    var text: String?
}

/// Un cambio hecho en el iPhone que aún no se ha confirmado (o cuyo resultado el usuario debe ver).
/// Es lo que se guarda en la cola: la intención se persiste antes de enviar nada, y el cuerpo exacto se congela
/// (`attempted`) antes del primer envío para que un reintento mande el mismo contenido con el mismo `opId`.
struct PendingChange: Codable, Equatable, Identifiable, Sendable, CustomStringConvertible {
    enum Kind: String, Codable, Sendable { case capture, create, task, edit, delete }
    /// `conflict`: el Mac devolvió 409 y guardó tu versión como copia de conflicto. `stale`: la cola vio, antes de enviar, que la nota había
    /// cambiado en el Mac y no envió nada (no existe copia en el Mac).
    enum State: String, Codable, Sendable { case pending, applied, conflict, failed, stale }

    let opId: String
    let kind: Kind
    let createdAt: Date
    /// Nota afectada (tareas y ediciones).
    var path: String?
    /// Texto corto para mostrar: el título de la tarea o el principio de la captura.
    var title: String
    /// Estado pedido (solo tareas).
    var status: TaskState?
    /// Captura: el texto completo. Tarea o edición: la instantánea completa de la nota con el cambio ya aplicado (se materializa al encolar,
    /// sobre la copia que veía el usuario).
    var text: String?
    /// Hash de la copia de la que parte el cambio. Si va detrás de otro cambio de la misma nota, se sustituye al enviar por el que devolvió el Mac.
    var baseHash: String?
    /// Cambio anterior de la misma nota que debe aplicarse antes.
    var predecessor: String?
    /// El cuerpo está congelado y guardado en disco: se envía siempre igual, sin volver a calcularlo ni a leer la nota.
    var attempted: Bool
    var state: State
    var receipt: ChangeReceipt?
    /// Motivo del rechazo definitivo, en lenguaje llano.
    var failure: String?
    var updatedAt: Date
    /// La base se leyó del Mac al encolar (true) o se usó la copia local porque el Mac no respondía (false). Solo sirve para explicar el aviso.
    var verifiedBase: Bool? = nil
    /// La captura nueva usa el endpoint protegido; las operaciones antiguas reintentan por su ruta original.
    var quickCapture: Bool? = nil
    /// La misma sesión de escritura puede publicar varias revisiones sobre su propia base.
    var noteWriter: String? = nil

    var id: String { opId }

    /// Todavía no ha llegado al Mac: pendiente, rechazado o no enviado por haber cambiado la nota. Un conflicto no cuenta: su copia ya está en el Mac.
    var isUnsent: Bool { state == .pending || state == .failed || state == .stale }

    static let staleMessage = "No se envió: la nota cambió en el Mac. Vuelve a marcarla."

    var description: String { "PendingChange(\(kind.rawValue), \(state.rawValue))" }
}

/// Lo que viaja a `POST /api/mobile/operation`. Con `sortedKeys` el mismo cambio produce siempre los mismos bytes.
struct MobileOperationBody: Encodable, Equatable, Sendable, CustomStringConvertible {
    let opId: String
    let kind: String
    let path: String
    let baseHash: String
    let text: String
    let status: String?

    var description: String { "MobileOperationBody(\(kind))" }
}

/// Texto y hash de una nota leídos de `GET /api/note`.
struct NoteSnapshot: Equatable, Sendable, CustomStringConvertible {
    let text: String
    let hash: String
    var description: String { "NoteSnapshot(\(text.utf8.count) bytes)" }
}

enum ChangeOutcome: Equatable, Sendable {
    case applied(ChangeReceipt)
    case conflict(ChangeReceipt)
}

/// Por qué no se pudo enviar. El transporte solo lanza estos tres.
enum ChangeFailure: Error, Equatable, Sendable {
    /// Sin red, servidor ocupado o respuesta rara: el cambio sigue pendiente y se reintenta igual.
    case retryLater
    /// El Mac lo rechaza (4xx distinto de 401 y 409): no se reintenta solo.
    case rejected(String)
    /// 401: el acceso de este iPhone se retiró.
    case unauthorized
}

/// Lo que la cola necesita del Mac. En producción es `KiokuChangeTransport`; en pruebas, un doble.
protocol ChangeTransport: Sendable {
    /// `POST /api/capture` con `x-kioku-op`: reenviar el mismo `opId` devuelve el mismo resultado sin duplicar.
    func capture(text: String, opId: String) async throws
    func quickCapture(text: String, opId: String) async throws
    func createNote(title: String, body: String, opId: String) async throws -> ChangeReceipt
    /// Texto y hash actuales de una nota (base de un cambio sin instantánea previa).
    func fetchNote(path: String) async throws -> NoteSnapshot
    /// `POST /api/mobile/operation`.
    func send(_ body: MobileOperationBody) async throws -> ChangeOutcome
}

extension ChangeTransport {
    func createNote(title: String, body: String, opId: String) async throws -> ChangeReceipt {
        throw ChangeFailure.retryLater
    }
}

/// Último texto guardado en el dispositivo, antes de que la cola lo prepare para el Mac.
struct NoteWrite: Equatable, Identifiable, Sendable {
    let id: String
    let path: String?
    let title: String
    let text: String
    let baseHash: String?
    let pendingID: String?
    let revision: String
}

extension ChangeFailure {
    /// Mensaje para una operación rechazada cuando el servidor no dio ninguno.
    static func message(forStatus status: Int) -> String {
        switch status {
        case 403: return "Esa nota no se puede cambiar desde este dispositivo."
        case 404: return "La nota ya no existe en el Mac."
        case 413: return "El cambio es demasiado grande."
        default: return "El Mac no ha aceptado este cambio (código \(status))."
        }
    }
}

/// Autorización de una sesión conectada para hablar con el Mac. Se comparte entre la cola, el transporte y el modelo de conexión:
/// al detener los envíos o retirar el acceso se invalida de forma síncrona, antes de cualquier `await`, y el transporte la comprueba
/// justo antes de crear la tarea de red, bajo el mismo bloqueo (no queda hueco entre comprobar y empezar la petición).
final class SessionToken: @unchecked Sendable {
    struct Ended: Error, Equatable {}

    private let lock = NSLock()
    private var valid = true

    var isValid: Bool { lock.lock(); defer { lock.unlock() }; return valid }

    func invalidate() { lock.lock(); valid = false; lock.unlock() }

    /// Ejecuta `body` con la sesión vigente y el bloqueo tomado; `invalidate` espera a que termine. Lanza `Ended` si ya no es válida.
    func perform<T>(_ body: () -> T) throws -> T {
        lock.lock(); defer { lock.unlock() }
        guard valid else { throw Ended() }
        return body()
    }
}

/// Las cadenas de cambios de una nota: cada cambio apunta al anterior (`predecessor`).
enum ChangeChain {
    /// Si el cambio pertenece a una cadena parada (él o algún anterior está en error o en conflicto), devuelve el cambio que la para
    /// seguido de todos sus dependientes, en orden. `nil` si la cadena no está parada.
    static func blocked(containing opId: String, in changes: [PendingChange]) -> [PendingChange]? {
        var blocker: PendingChange?
        var seen: Set<String> = []
        var cursor = changes.first { $0.opId == opId }
        while let current = cursor, seen.insert(current.opId).inserted {
            if current.state == .failed || current.state == .conflict || current.state == .stale { blocker = current }   // se queda el más antiguo
            cursor = current.predecessor.flatMap { id in changes.first { $0.opId == id } }
        }
        guard let blocker else { return nil }
        var members: Set<String> = [blocker.opId]
        var grew = true
        while grew {
            grew = false
            for change in changes where !members.contains(change.opId) && change.predecessor.map(members.contains) == true {
                members.insert(change.opId); grew = true
            }
        }
        return changes.filter { members.contains($0.opId) }
    }
}

/// Texto y hash de la copia de una nota que tenía el usuario cuando hizo el cambio (la base del cambio).
/// `asOf` es de cuándo es esa copia: entre dos bases se usa la más reciente.
struct NoteBase: Equatable, Sendable, CustomStringConvertible {
    let text: String
    let hash: String
    let asOf: Date?
    init(text: String, hash: String, asOf: Date? = nil) { self.text = text; self.hash = hash; self.asOf = asOf }
    var description: String { "NoteBase(\(text.utf8.count) bytes)" }
}
