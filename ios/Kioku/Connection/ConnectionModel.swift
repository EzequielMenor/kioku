import Foundation

@MainActor
final class ConnectionModel: ObservableObject {
    enum Phase: Equatable {
        case welcome
        case naming(EnrollmentLink)
        case connected(StoredConnection)
    }

    enum Notice: Equatable {
        case accessRevoked
        case disconnected
        case storageUnavailable
    }

    enum Health: Equatable {
        case checking
        case connected
        case unreachable(KiokuError)
    }

    @Published private(set) var phase: Phase = .welcome
    @Published private(set) var notice: Notice?
    @Published private(set) var linkProblem: EnrollmentLink.ParseError?
    @Published private(set) var enrollmentError: KiokuError?
    @Published private(set) var isConnecting = false
    @Published private(set) var health: Health = .checking
    @Published private(set) var disconnectFailed = false
    @Published var deviceName: String

    private let store: CredentialStore
    private let client: KiokuClient
    private var started = false
    private var checkGeneration = 0

    init(store: CredentialStore, client: KiokuClient, defaultDeviceName: String = "Mi iPhone") {
        self.store = store
        self.client = client
        self.deviceName = defaultDeviceName
    }

    /// Recupera la conexión guardada, si la hay. Solo actúa la primera vez.
    func start() {
        guard !started else { return }
        started = true
        do {
            if let connection = try store.load() { phase = .connected(connection) }
        } catch {
            notice = .storageUnavailable
        }
    }

    func clearNotice() { notice = nil }
    func clearLinkProblem() { linkProblem = nil }

    /// Acepta el texto leído del QR o pegado. Devuelve `true` si era un enlace de Kioku válido.
    @discardableResult
    func accept(linkText: String) -> Bool {
        guard !isConnecting else { return false } // un canje en curso no puede cambiar de enlace
        switch EnrollmentLink.parse(linkText) {
        case .success(let link):
            linkProblem = nil
            enrollmentError = nil
            notice = nil
            phase = .naming(link)
            return true
        case .failure(let problem):
            linkProblem = problem
            return false
        }
    }

    func cancelEnrollment() {
        guard !isConnecting else { return }
        enrollmentError = nil
        phase = .welcome
    }

    func connect() async {
        guard case .naming(let link) = phase, !isConnecting else { return }
        guard let name = DeviceName.validated(deviceName) else {
            enrollmentError = .invalidName
            return
        }
        isConnecting = true
        enrollmentError = nil
        defer { isConnecting = false }
        do {
            let enrollment = try await client.redeem(link: link, name: name)
            let connection = StoredConnection(origin: link.origin, deviceID: enrollment.deviceID,
                                              deviceName: enrollment.deviceName, credential: enrollment.credential)
            // Antes de guardar: si el Mac entrega un acceso que no es móvil (o ya retirado), no se conserva.
            // Un fallo de red aquí no impide guardar: el token ya está consumido y la pantalla volverá a comprobar.
            do {
                try await client.verifySession(origin: connection.origin, credential: connection.credential)
            } catch let error as KiokuError where error == .wrongRole || error == .revoked {
                enrollmentError = error
                return
            } catch is CancellationError {
                return
            } catch {}
            do { try store.save(connection) } catch {
                enrollmentError = .storage
                return
            }
            health = .checking
            phase = .connected(connection)
        } catch is CancellationError {
            return
        } catch let error as KiokuError {
            enrollmentError = error
        } catch {
            enrollmentError = .unreachable
        }
    }

    func checkConnection() async {
        guard case .connected(let connection) = phase else { return }
        checkGeneration += 1
        let generation = checkGeneration
        health = .checking
        func isCurrent() -> Bool { generation == checkGeneration && phase == .connected(connection) }
        do {
            try await client.verifySession(origin: connection.origin, credential: connection.credential)
            if isCurrent() { health = .connected }
        } catch is CancellationError {
            return
        } catch let error as KiokuError {
            guard isCurrent() else { return }
            if error == .revoked || error == .wrongRole {
                forget(after: .accessRevoked)
            } else {
                health = .unreachable(error)
            }
        } catch {
            if isCurrent() { health = .unreachable(.unreachable) }
        }
    }

    /// Lectura autenticada con la conexión actual. Un 401 significa acceso retirado: se olvida la credencial y se vuelve a la bienvenida.
    /// Si mientras llegaba la respuesta cambió la conexión (desconexión, otro Mac), el resultado se descarta.
    func read<T: Decodable>(_ endpoint: KiokuEndpoint, as type: T.Type) async throws -> T {
        guard case .connected(let connection) = phase else { throw CancellationError() }
        do {
            let value = try await client.get(endpoint, as: type, connection: connection)
            guard phase == .connected(connection) else { throw CancellationError() }
            return value
        } catch let error as KiokuError where error == .revoked {
            if phase == .connected(connection) { forget(after: .accessRevoked) }
            throw error
        }
    }

    func disconnect() {
        guard case .connected = phase else { return }
        forget(after: .disconnected)
    }

    /// Borra la credencial y vuelve a la bienvenida. Si el llavero falla, NO se sale de la pantalla conectada:
    /// la credencial seguiría guardada y se reutilizaría al reabrir, así que se pide reintentar «Desconectar».
    private func forget(after reason: Notice) {
        do {
            try store.delete()
            disconnectFailed = false
            checkGeneration += 1
            phase = .welcome
            notice = reason
        } catch {
            health = .unreachable(.storage)
            disconnectFailed = true
        }
    }

    func dismissDisconnectError() { disconnectFailed = false }
}
