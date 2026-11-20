import Foundation
import Network

/// Avisa cuando el iPhone gana o pierde conexión (para reenviar lo pendiente al recuperarla).
protocol NetworkMonitoring: AnyObject {
    func start(_ onChange: @escaping @Sendable (Bool) -> Void)
    func stop()
}

final class PathNetworkMonitor: NetworkMonitoring, @unchecked Sendable {
    private var monitor: NWPathMonitor?
    private let queue = DispatchQueue(label: "kioku.network-monitor")

    func start(_ onChange: @escaping @Sendable (Bool) -> Void) {
        stop()
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { path in onChange(path.status == .satisfied) }
        monitor.start(queue: queue)
        self.monitor = monitor
    }

    func stop() {
        monitor?.cancel()
        monitor = nil
    }

    deinit { monitor?.cancel() }
}
