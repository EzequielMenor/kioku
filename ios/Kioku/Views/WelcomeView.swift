import SwiftUI

struct WelcomeView: View {
    @ObservedObject var model: ConnectionModel
    @State private var showScanner = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                header
                if let notice = model.notice { noticeView(notice) }
                if model.discardedChanges > 0 {
                    ProblemView(message: "Se borraron \(plural(model.discardedChanges, "cambio", "cambios")) que no se habían enviado al Mac.",
                                advice: "Estaban solo en este iPhone. Si eran importantes, vuelve a hacerlos desde el Mac o tras conectarte de nuevo.")
                }
                VStack(alignment: .leading, spacing: 18) {
                    step(1, "Activa Tailscale", "Instala Tailscale en el Mac y en este iPhone e inicia sesión con la misma cuenta en los dos.")
                    step(2, "Prepara el código en el Mac", "En Kioku para Mac, abre Conexiones y sincronización → Añadir dispositivo. Aparecerá un código QR que dura 5 minutos.")
                    step(3, "Escanéalo aquí", "Pulsa «Escanear código QR» y apunta la cámara al QR del Mac.")
                }
                if let problem = model.linkProblem {
                    ProblemView(message: problem.message, advice: problem.advice)
                }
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
                }
            }
            .padding()
        }
        .navigationTitle("Kioku")
        .navigationBarTitleDisplayMode(.inline)
        .fullScreenCover(isPresented: $showScanner) {
            ScanScreen(model: model, isPresented: $showScanner)
        }
        .onChange(of: model.phase) { _, _ in showScanner = false }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 8) {
            Image(systemName: "iphone.and.arrow.forward").font(.largeTitle).foregroundStyle(.tint).accessibilityHidden(true)
            Text("Conecta tu iPhone con tu Mac").font(.title.bold())
            Text("Kioku vive en tu Mac y este iPhone se conecta a él de forma privada. Solo hace falta hacerlo una vez.")
                .foregroundStyle(.secondary)
        }
    }

    @ViewBuilder
    private func noticeView(_ notice: ConnectionModel.Notice) -> some View {
        switch notice {
        case .accessRevoked:
            ProblemView(message: "Se retiró el acceso de este iPhone.", advice: "Si no fuiste tú, revisa los dispositivos en el Mac. Para volver a conectarte, genera un código QR nuevo.")
        case .disconnected:
            Label("Este iPhone se ha desconectado y su acceso se ha borrado.", systemImage: "checkmark.circle.fill")
                .foregroundStyle(.green)
        case .storageUnavailable:
            ProblemView(message: "No se ha podido leer el acceso guardado.", advice: "Desbloquea el iPhone y vuelve a abrir Kioku. Si sigue igual, añade el iPhone de nuevo.")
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
