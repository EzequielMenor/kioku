import SwiftUI

/// Tinta y papel: los colores de Kioku en el Mac, adaptados al contraste de iOS.
extension Color {
    static let kiokuInk = adaptive(0x2F4B8A, 0x7F9BD6)
    static let kiokuPaper = adaptive(0xF6F1E7, 0x0F0E0C)
    static let kiokuPage = adaptive(0xFBF8F1, 0x181714)
    static let kiokuOnInk = adaptive(0xFFFFFF, 0x0C1220)

    private static func adaptive(_ light: Int, _ dark: Int) -> Color {
        Color(uiColor: UIColor { traits in
            let rgb = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat(rgb >> 16) / 255, green: CGFloat(rgb >> 8 & 255) / 255,
                           blue: CGFloat(rgb & 255) / 255, alpha: 1)
        })
    }
}

/// Sello en reposo de companion/character.json. Solo parpadea mientras está visible.
struct KioMark: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var phase
    @State private var blinking = false

    var body: some View {
        GeometryReader { proxy in
            let size = min(proxy.size.width, proxy.size.height)
            ZStack {
                RoundedRectangle(cornerRadius: size * 0.86 * 0.26, style: .circular)
                    .fill(Color.kiokuInk)
                    .frame(width: size * 0.86, height: size * 0.86)
                HStack(spacing: size * 0.19) {
                    ForEach(0..<2, id: \.self) { _ in
                        Capsule().fill(Color.kiokuOnInk)
                            .frame(width: size * 0.15, height: size * (blinking ? 0.03 : 0.25))
                    }
                }
                .offset(y: -size * 0.03)
            }
            .frame(width: proxy.size.width, height: proxy.size.height)
        }
        .accessibilityHidden(true)
        .task(id: !reduceMotion && phase == .active) {
            blinking = false
            guard !reduceMotion, phase == .active else { return }
            do {
                while !Task.isCancelled {
                    try await Task.sleep(for: .seconds(4.2))
                    withAnimation(.easeIn(duration: 0.07)) { blinking = true }
                    try await Task.sleep(for: .milliseconds(70))
                    withAnimation(.easeOut(duration: 0.07)) { blinking = false }
                }
            } catch { blinking = false }
        }
    }
}
