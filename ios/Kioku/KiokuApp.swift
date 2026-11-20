import SwiftUI
import UIKit

@main
struct KiokuApp: App {
    private let localData: LocalDataStore
    @StateObject private var model: ConnectionModel

    init() {
        // Réplica de lectura y cola de cambios viven en el almacén seguro; el modelo de conexión lo borra al desconectar.
        let localData = LocalDataStore.standard()
        self.localData = localData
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
                RootView(model: model, localData: localData)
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
        let name = UIDevice.current.name.trimmingCharacters(in: .whitespacesAndNewlines)
        return DeviceName.validated(name) ?? "Mi iPhone"
    }
}
