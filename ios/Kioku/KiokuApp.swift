import SwiftUI
import UIKit

@main
struct KiokuApp: App {
    @StateObject private var model = ConnectionModel(
        store: KeychainCredentialStore(),
        client: KiokuClient(transport: URLSessionTransport()),
        defaultDeviceName: Self.suggestedDeviceName()
    )

    var body: some Scene {
        WindowGroup {
            if Self.isRunningTests {
                Color.clear // las pruebas unitarias no deben tocar el llavero ni la red
            } else {
                RootView(model: model)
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
