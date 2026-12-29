import Foundation

@MainActor
final class ConnectionModel: ObservableObject {
    enum Phase: Equatable {
        case welcome
        case naming(EnrollmentLink)
        case connected(StoredConnection)
        /// Se está terminando de retirar el acceso: no hay credencial en uso, ni réplica, ni contenido en pantalla.
        case retiring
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
    /// El Mac no ha respondido a tiempo al conectar: la pantalla lo explica con palabras claras y deja reintentar o cancelar.
    @Published private(set) var enrollmentTimedOut = false
    @Published private(set) var isConnecting = false
    @Published private(set) var health: Health = .checking
    /// La desconexión no se pudo completar (borrado local o del llavero): se vuelve a intentar con «Reintentar».
    @Published private(set) var disconnectFailed = false
    /// Mientras se retira el acceso no se lee ni se sirve nada guardado.
    var isRetiring: Bool { phase == .retiring }
    /// Cuántos cambios sin enviar se borraron del iPhone en la última desconexión (la bienvenida lo cuenta).
    @Published private(set) var discardedChanges = 0
    @Published var deviceName: String

    private let store: CredentialStore
    private let client: KiokuClient
    /// Réplica de lectura y cola de cambios: se borran cuando el iPhone deja de estar conectado.
    let localData: (any LocalDataWiping)?
    private var started = false
    private var checkGeneration = 0
    private var connectGeneration = 0
    private var connectTask: Task<Void, Never>?
    private let enrollmentTimeout: Duration
    private let sessionCheckInterval: Duration
    private var sessionStop: (@MainActor () -> Void)?
    private var retirementReason: Notice = .disconnected
    private var lostWhileRetiring: Set<String> = []
    private let retirementMarker: (any RetirementMarking)?
    /// Autorización compartida de la sesión conectada: la cola, su transporte y este modelo. Se invalida de forma síncrona al retirar el acceso.
    private(set) var sessionToken = SessionToken()

    init(store: CredentialStore, client: KiokuClient, defaultDeviceName: String = "Mi iPhone", localData: (any LocalDataWiping)? = nil,
         retirementMarker: (any RetirementMarking)? = nil, enrollmentTimeout: Duration = .seconds(15),
         sessionCheckInterval: Duration = .seconds(60)) {
        self.retirementMarker = retirementMarker
        self.store = store
        self.client = client
        self.deviceName = defaultDeviceName
        self.localData = localData
        self.enrollmentTimeout = enrollmentTimeout
        self.sessionCheckInterval = sessionCheckInterval
    }

    /// Recupera la conexión guardada, si la hay. Solo actúa la primera vez.
    /// Si quedó una retirada a medias (marca en el elemento de conexión o en el archivo de marca), la termina antes de mostrar nada:
    /// ni se carga la réplica ni se usa la credencial.
    func start() {
        guard !started else { return }
        started = true
        let marked = retirementMarker?.isMarked() ?? false
        do {
            let connection = try store.load()
            if marked || connection?.retiring == true {
                resumeRetirement()
            } else if let connection {
                localData?.prune(keeping: connection.storageID.isEmpty ? LocalDataStore.legacyID : connection.storageID) // nada de otras vinculaciones
                phase = .connected(connection)
            } else if let wipe = localData?.wipeAll(), wipe.failed {
                // Sin conexión no debe quedar nada de un acceso anterior: si no se pudo borrar, se reintenta (contando lo ya perdido).
                lostWhileRetiring.formUnion(wipe.lostIDs)
                resumeRetirement()
            }
        } catch {
            if marked { resumeRetirement() } else { notice = .storageUnavailable }
        }
    }

    private func resumeRetirement() {
        sessionToken.invalidate()
        retirementReason = .disconnected
        phase = .retiring
        finishRetirement()
    }

    func clearNotice() { notice = nil; discardedChanges = 0 }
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
            discardedChanges = 0
            phase = .naming(link)
            return true
        case .failure(let problem):
            linkProblem = problem
            return false
        }
    }

    /// Deja la pantalla de nombre y vuelve a la bienvenida. Si se estaba conectando, cancela la petición en curso.
    func cancelEnrollment() {
        if isConnecting {
            connectGeneration += 1
            connectTask?.cancel()
            connectTask = nil
            isConnecting = false
        }
        enrollmentError = nil
        enrollmentTimedOut = false
        phase = .welcome
    }

    private struct ConnectTimeout: Error {}

    func connect() async {
        guard case .naming(let link) = phase, !isConnecting else { return }
        guard let name = DeviceName.validated(deviceName) else {
            enrollmentError = .invalidName
            return
        }
        connectGeneration += 1
        let generation = connectGeneration
        isConnecting = true
        enrollmentError = nil
        enrollmentTimedOut = false
        let task = Task { [weak self] in
            guard let self else { return }
            await self.performConnect(link: link, name: name, generation: generation)
        }
        connectTask = task
        await withTaskCancellationHandler {
            await task.value
        } onCancel: {
            task.cancel()
        }
        if generation == connectGeneration {
            connectTask = nil
            isConnecting = false
        }
    }

    private func performConnect(link: EnrollmentLink, name: String, generation: Int) async {
        func isCurrent() -> Bool { generation == connectGeneration && isConnecting && !Task.isCancelled }
        do {
            let enrollment = try await redeemWithTimeout(link: link, name: name)
            guard isCurrent() else { return }
            let connection = StoredConnection(origin: link.origin, deviceID: enrollment.deviceID,
                                              deviceName: enrollment.deviceName, credential: enrollment.credential,
                                              storageID: LocalDataStore.newStorageID())
            // Antes de guardar: si el Mac entrega un acceso que no es móvil (o ya retirado), no se conserva.
            // Un fallo de red aquí no impide guardar: el token ya está consumido y la pantalla volverá a comprobar.
            do {
                try await client.verifySession(origin: connection.origin, credential: connection.credential)
            } catch let error as KiokuError where error == .wrongRole || error == .revoked {
                guard isCurrent() else { return }
                enrollmentError = error
                return
            } catch is CancellationError {
                return
            } catch {}
            guard isCurrent() else { return }
            do { try store.save(connection) } catch {
                guard isCurrent() else { return }
                enrollmentError = .storage
                return
            }
            setHealth(.checking)
            sessionToken = SessionToken()
            phase = .connected(connection)
        } catch is ConnectTimeout {
            guard isCurrent() else { return }
            enrollmentError = .unreachable
            enrollmentTimedOut = true
        } catch is CancellationError {
            return
        } catch let error as KiokuError {
            guard isCurrent() else { return }
            enrollmentError = error
            if error == .unreachable { enrollmentTimedOut = true }
        } catch {
            guard isCurrent() else { return }
            enrollmentError = .unreachable
            enrollmentTimedOut = true
        }
    }

    /// Canjea el enlace sin esperar más de lo debido: a los 15 s se avisa de que el Mac no responde y se puede cancelar.
    private func redeemWithTimeout(link: EnrollmentLink, name: String) async throws -> Enrollment {
        let client = self.client
        let timeout = enrollmentTimeout
        return try await withThrowingTaskGroup(of: Enrollment.self) { group in
            group.addTask { try await client.redeem(link: link, name: name) }
            group.addTask {
                try await Task.sleep(for: timeout)
                throw ConnectTimeout()
            }
            defer { group.cancelAll() }
            guard let first = try await group.next() else { throw ConnectTimeout() }
            return first
        }
    }

    /// Solo publica si cambia. Cada publicación repinta la ventana entera, y la comprobación periódica no debe hacerlo.
    private func setHealth(_ value: Health) {
        if health != value { health = value }
    }

    /// Mientras la app está abierta comprueba de vez en cuando la sesión: si el Mac retira el acceso, se vuelve a la bienvenida sin tocar nada.
    func watchSession() async {
        while !Task.isCancelled {
            do { try await Task.sleep(for: sessionCheckInterval) } catch { return }
            guard !Task.isCancelled else { return }
            if case .connected = phase { await checkConnection(showChecking: false) }
        }
    }

    func checkConnection(showChecking: Bool = true) async {
        guard case .connected(let connection) = phase else { return }
        checkGeneration += 1
        let generation = checkGeneration
        if showChecking { setHealth(.checking) }
        func isCurrent() -> Bool { generation == checkGeneration && phase == .connected(connection) }
        do {
            try await client.verifySession(origin: connection.origin, credential: connection.credential, token: sessionToken)
            if isCurrent() { setHealth(.connected) }
        } catch is CancellationError {
            return
        } catch is SessionToken.Ended {
            return
        } catch let error as KiokuError {
            guard isCurrent() else { return }
            if error == .revoked || error == .wrongRole {
                forget(after: .accessRevoked)
            } else {
                setHealth(.unreachable(error))
            }
        } catch {
            if isCurrent() { setHealth(.unreachable(.unreachable)) }
        }
    }

    /// Lectura autenticada con la conexión actual. Un 401 significa acceso retirado: se olvida la credencial y se vuelve a la bienvenida.
    /// Si mientras llegaba la respuesta cambió la conexión (desconexión, otro Mac), el resultado se descarta.
    func read<T: Decodable>(_ endpoint: KiokuEndpoint, as type: T.Type) async throws -> T {
        let data = try await readData(endpoint)
        guard let value = try? JSONDecoder().decode(T.self, from: data) else { throw KiokuError.badResponse }
        return value
    }

    /// Igual que `read`, pero devuelve los bytes de la respuesta (para guardar la última copia sin conexión).
    func readData(_ endpoint: KiokuEndpoint) async throws -> Data {
        guard case .connected(let connection) = phase else { throw CancellationError() }
        do {
            let data = try await client.getData(endpoint, connection: connection, token: sessionToken)
            guard phase == .connected(connection) else { throw CancellationError() }
            return data
        } catch is SessionToken.Ended {
            throw CancellationError()
        } catch let error as KiokuError where error == .revoked {
            if phase == .connected(connection) { forget(after: .accessRevoked) }
            throw error
        }
    }

    /// Solicitudes del asistente: solo en línea y vinculadas al token de la sesión actual.
    func askAssistant(body: Data, progress: (KioProgress) -> Void) async throws -> KioReply {
        guard case .connected(let connection) = phase else { throw CancellationError() }
        do {
            let reply = try await client.askAssistant(body: body, connection: connection, token: sessionToken, progress: progress)
            guard phase == .connected(connection) else { throw CancellationError() }
            return reply
        } catch let error as KiokuError where error == .revoked {
            if phase == .connected(connection) { forget(after: .accessRevoked) }
            throw error
        }
    }

    func setCaptureConsent(model: String?) async throws {
        let body = try JSONEncoder().encode(["model": model])
        _ = try await assistantRequest(path: "/api/assistant/capture-consent", body: body, timeout: 15)
    }

    func setPermissions(_ mode: KioPermissions) async throws -> Data {
        let body = try JSONEncoder().encode(["mode": mode.rawValue])
        return try await assistantRequest(path: "/api/assistant/permissions", body: body, timeout: 15)
    }

    /// Aplicar o descartar una propuesta visible para el móvil. Un 401 retira el acceso como cualquier otra petición.
    func resolveProposal(_ id: String, action: ProposalAction) async throws -> Proposal {
        guard case .connected(let connection) = phase else { throw CancellationError() }
        do {
            let proposal = try await client.resolveProposal(id: id, action: action, connection: connection, token: sessionToken)
            guard phase == .connected(connection) else { throw CancellationError() }
            return proposal
        } catch ProposalActionFailure.unauthorized {
            if phase == .connected(connection) { forget(after: .accessRevoked) }
            throw KiokuError.revoked
        } catch let error as KiokuError where error == .revoked {
            if phase == .connected(connection) { forget(after: .accessRevoked) }
            throw error
        }
    }

    /// Una petición con la conexión actual: se descarta si cambia mientras tanto y un 401 retira el acceso.
    func perform<T>(_ request: (KiokuClient, StoredConnection, SessionToken) async throws -> T) async throws -> T {
        guard case .connected(let connection) = phase else { throw CancellationError() }
        do {
            let value = try await request(client, connection, sessionToken)
            guard phase == .connected(connection) else { throw CancellationError() }
            return value
        } catch let error as KiokuError where error == .revoked {
            if phase == .connected(connection) { forget(after: .accessRevoked) }
            throw error
        }
    }

    func assistantRequest(path: String, body: Data, timeout: TimeInterval) async throws -> Data {
        guard case .connected(let connection) = phase else { throw CancellationError() }
        do {
            let data = try await client.assistantRequest(path: path, body: body,
                                                         connection: connection, token: sessionToken, timeout: timeout)
            guard phase == .connected(connection) else { throw CancellationError() }
            return data
        } catch let error as KiokuError where error == .revoked {
            if phase == .connected(connection) { forget(after: .accessRevoked) }
            throw error
        }
    }

    func makeCreator(for connection: StoredConnection) -> CreationClient {
        CreationClient(client: client, connection: connection, token: sessionToken) { [weak self] in
            self?.accessRevoked(for: connection)
        }
    }

    /// Transporte de la cola de cambios para esta conexión.
    func makeChangeTransport(for connection: StoredConnection) -> any ChangeTransport {
        KiokuChangeTransport(client: client, connection: connection, session: sessionToken)
    }

    /// El Mac devolvió 401 al enviar un cambio: el acceso está retirado.
    func accessRevoked(for connection: StoredConnection) {
        if phase == .connected(connection) { forget(after: .accessRevoked) }
    }

    func disconnect() {
        guard case .connected = phase else { return }
        forget(after: .disconnected)
    }

    /// La sesión conectada registra aquí cómo detener sus envíos (la cola de cambios): se llama antes de borrar nada.
    func setSessionStop(_ handler: (@MainActor () -> Void)?) { sessionStop = handler }

    /// «Reintentar» tras una retirada que no se completó.
    func retryDisconnect() {
        guard phase == .retiring else { return }
        finishRetirement()
    }

    /// Retira el acceso. Primero se corta la sesión (de forma síncrona) y se guarda que la retirada ha empezado; después se paran los envíos,
    /// se borran los datos locales (aunque falle el llavero) y por último la credencial. Solo si todo se borró se vuelve a la bienvenida:
    /// si algo falla, o si la app se cierra a medias, la retirada se retoma (también al arrancar) y mientras tanto solo se ve «Reintentar».
    private func forget(after reason: Notice) {
        guard case .connected(let connection) = phase else { return }
        sessionToken.invalidate()                 // síncrono: ninguna petición más llega a crearse
        checkGeneration += 1
        retirementReason = reason
        // La intención se persiste ANTES de borrar nada: en el elemento de conexión del llavero y, si eso falla, en un archivo aparte.
        let persisted = (try? store.save(connection.markedRetiring())) != nil
        if !persisted { retirementMarker?.mark() }
        phase = .retiring
        sessionStop?()
        finishRetirement()
    }

    private func finishRetirement() {
        let wipe = localData?.wipeAll() ?? LocalWipe(lostChanges: 0, failed: false)
        // Cada cambio se cuenta una vez por su `opId`, aunque haga falta más de un intento para borrar todas las colas.
        lostWhileRetiring.formUnion(wipe.lostIDs)
        var failed = wipe.failed
        // La marca de retirada vive en el elemento de conexión: no se borra hasta que el borrado local está confirmado.
        if !failed { do { try store.delete() } catch { failed = true } }
        if !failed, retirementMarker?.clear() == false { failed = true }
        if failed {
            setHealth(.unreachable(.storage))
            disconnectFailed = true
            return
        }
        disconnectFailed = false
        discardedChanges = lostWhileRetiring.count
        lostWhileRetiring = []
        sessionStop = nil
        phase = .welcome
        notice = retirementReason
    }

    func dismissDisconnectError() { disconnectFailed = false }
}
