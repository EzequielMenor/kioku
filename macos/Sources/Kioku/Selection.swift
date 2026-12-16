import AppKit
import ApplicationServices
import Carbon
import KiokuKit

/// El texto seleccionado en la app que tienes delante, para ⌥⌘K. Necesita el permiso de Accesibilidad; sin él no lee nada.
@MainActor
enum SelectionReader {
    private static let askedKey = "selectionPermissionAsked"
    static let maxChars = 200_000

    /// Se pide una sola vez, la primera que usas el atajo. Después se activa desde Ajustes del Sistema.
    static func askOnce() {
        guard !AXIsProcessTrusted(), !UserDefaults.standard.bool(forKey: askedKey), ProcessInfo.processInfo.environment["KIOKU_MAC_SMOKE_DIR"] == nil else { return }
        UserDefaults.standard.set(true, forKey: askedKey)
        _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
    }

    static func read() -> (text: String, app: String)? {
        // Con un campo de contraseña activo en el sistema no se mira nada.
        guard AXIsProcessTrusted(), !IsSecureEventInputEnabled(), let front = NSWorkspace.shared.frontmostApplication, front.processIdentifier != getpid() else { return nil }
        let app = AXUIElementCreateApplication(front.processIdentifier)
        AXUIElementSetMessagingTimeout(app, 0.25)  // una app colgada no retrasa el panel
        guard let el = attribute(app, kAXFocusedUIElementAttribute), CFGetTypeID(el) == AXUIElementGetTypeID() else { return nil }
        let focused = el as! AXUIElement
        AXUIElementSetMessagingTimeout(focused, 0.25)
        if attribute(focused, kAXSubroleAttribute) as? String == kAXSecureTextFieldSubrole as String { return nil }
        guard let text = attribute(focused, kAXSelectedTextAttribute) as? String else { return nil }
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.isEmpty ? nil : (String(t.prefix(maxChars)), front.localizedName ?? "otra app")
    }

    private static func attribute(_ e: AXUIElement, _ name: String) -> CFTypeRef? {
        var v: CFTypeRef?
        return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v : nil
    }
}
