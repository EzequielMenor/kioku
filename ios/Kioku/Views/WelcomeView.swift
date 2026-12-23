import SwiftUI

struct WelcomeView: View {
    @ObservedObject var model: ConnectionModel
    @State private var showScanner = false

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    header.id("inicio")
                    if let notice = model.notice { noticeView(notice) }
                    if model.discardedChanges > 0 {
                        ProblemView(message: WelcomeCopy.discardedChanges(model.discardedChanges),
                                    advice: WelcomeCopy.discardedAdvice(model.discardedChanges))
                    }
                    if let problem = model.linkProblem {
                        ProblemView(message: problem.message, advice: problem.advice)
                    }
                    VStack(alignment: .leading, spacing: 18) {
                        step(1, "Activa Tailscale", "Instala Tailscale en el Mac y en este dispositivo e inicia sesión con la misma cuenta en los dos.")
                        step(2, "Prepara el código en el Mac", "En Kioku para Mac, abre Conexiones y sincronización → Añadir dispositivo. Aparecerá un código QR que dura 5 minutos.")
                        step(3, "Escanéalo aquí", "Pulsa «Escanear código QR» y apunta la cámara al QR del Mac.")
                    }
                }
                .padding(24)
                .readableColumn()
            }
            .safeAreaInset(edge: .bottom, spacing: 0) { actions }
            .onChange(of: model.linkProblem) { _, problem in
                if problem != nil { withAnimation { proxy.scrollTo("inicio", anchor: .top) } }
            }
        }
        .background(Color.kiokuPaper.ignoresSafeArea())
        .navigationTitle("Kioku")
        .navigationBarTitleDisplayMode(.inline)
        .fullScreenCover(isPresented: $showScanner) {
            ScanScreen(model: model, isPresented: $showScanner)
        }
        .onChange(of: model.phase) { _, _ in showScanner = false }
    }

    private var actions: some View {
        VStack(spacing: 12) {
            Button {
                model.clearLinkProblem()
                showScanner = true
            } label: {
                Label("Escanear código QR", systemImage: "qrcode.viewfinder").frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)

            PasteButton(payloadType: String.self) { strings in
                let text = strings.first ?? ""
                Task { @MainActor in model.accept(linkText: text) }
            }
            .labelStyle(.titleAndIcon)
            .buttonBorderShape(.roundedRectangle)
            .controlSize(.large)
            .accessibilityLabel("Pegar enlace")
            .accessibilityHint("Pega el enlace copiado del Mac, sin necesidad de escanear.")
            Text("¿No puedes escanear? Copia el enlace en el Mac y pulsa Pegar.")
                .font(.footnote).foregroundStyle(.secondary)
            Link("Política de privacidad", destination: PrivacyPolicy.url)
                .font(.footnote)
                .accessibilityHint("Abre la política de privacidad de Kioku")
        }
        .padding(.horizontal, 24)
        .padding(.vertical, 12)
        .readableColumn()
        .background(Color.kiokuPaper)
        .overlay(alignment: .top) { Divider() }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 8) {
            KioMark().frame(width: 68, height: 68)
            Text("Tu Kioku, a mano").font(.system(.largeTitle, design: .serif, weight: .semibold))
            Text("Apunta ideas, consulta tus notas y habla con Kio. Vincula tu Mac una vez para empezar.")
                .foregroundStyle(.secondary)
        }
    }

    @ViewBuilder
    private func noticeView(_ notice: ConnectionModel.Notice) -> some View {
        switch notice {
        case .accessRevoked:
            ProblemView(message: "Se retiró el acceso de este dispositivo.", advice: "Si no fuiste tú, revisa los dispositivos en el Mac. Para volver a conectarte, genera un código QR nuevo.")
        case .disconnected:
            Label("Este dispositivo se ha desconectado y su acceso se ha borrado.", systemImage: "checkmark.circle.fill")
                .foregroundStyle(.green)
        case .storageUnavailable:
            ProblemView(message: "No se ha podido leer el acceso guardado.", advice: "Desbloquea el dispositivo y vuelve a abrir Kioku. Si sigue igual, añade el dispositivo de nuevo.")
        }
    }

    private func step(_ number: Int, _ title: String, _ detail: String) -> some View {
        HStack(alignment: .top, spacing: 14) {
            Text("\(number)")
                .font(.headline)
                .frame(width: 32, height: 32)
                .background(Circle().fill(Color.accentColor.opacity(0.15)))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.headline)
                Text(detail).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Paso \(number). \(title). \(detail)")
    }
}

/// Enlace público de la política de privacidad (se muestra dentro de la app y en App Store Connect).
enum PrivacyPolicy {
    static let url = URL(string: "https://github.com/EzequielMenor/kioku/blob/main/docs/privacy-policy.md")!
}

/// Textos de la bienvenida con la concordancia correcta en singular y plural.
enum WelcomeCopy {
    static func discardedChanges(_ count: Int) -> String {
        count == 1
            ? "Se borró 1 cambio que no se había enviado al Mac."
            : "Se borraron \(count) cambios que no se habían enviado al Mac."
    }

    static func discardedAdvice(_ count: Int) -> String {
        count == 1
            ? "Estaba solo en este dispositivo. Si era importante, vuelve a hacerlo desde el Mac o tras conectarte de nuevo."
            : "Estaban solo en este dispositivo. Si eran importantes, vuelve a hacerlos desde el Mac o tras conectarte de nuevo."
    }
}
