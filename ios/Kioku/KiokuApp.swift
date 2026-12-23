import SwiftUI
import UIKit

@main
struct KiokuApp: App {
    @StateObject private var model: ConnectionModel
    /// Los servicios de la vinculación son uno solo para todas las ventanas.
    @State private var sessions: SessionRegistry

    init() {
        // Réplica de lectura y cola de cambios viven en el almacén seguro; el modelo de conexión lo borra al desconectar.
        let localData = LocalDataStore.standard()
        _sessions = State(initialValue: SessionRegistry(localData: localData))
        _model = StateObject(wrappedValue: ConnectionModel(
            store: KeychainCredentialStore(),
            client: KiokuClient(transport: URLSessionTransport()),
            defaultDeviceName: Self.suggestedDeviceName(),
            localData: localData,
            retirementMarker: FileRetirementMarker.standard()
        ))
    }

    var body: some Scene {
        WindowGroup {
            if Self.isRunningTests {
                Color.clear // las pruebas unitarias no deben tocar el llavero ni la red
            } else {
                RootView(model: model, sessions: sessions)
            }
        }
    }

    private static var isRunningTests: Bool {
        #if DEBUG
        ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
        #else
        false
        #endif
    }

    private static func suggestedDeviceName() -> String {
        DeviceName.suggested(systemName: UIDevice.current.name, model: UIDevice.current.model)
    }
}
