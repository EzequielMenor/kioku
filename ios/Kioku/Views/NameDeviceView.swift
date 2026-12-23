import SwiftUI

struct NameDeviceView: View {
    @ObservedObject var model: ConnectionModel
    let link: EnrollmentLink
    @FocusState private var nameFocused: Bool

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                Image(systemName: "checkmark.seal.fill").font(.largeTitle).foregroundStyle(.green).accessibilityHidden(true)
                Text("Código correcto").font(.title.bold())
                Text("Vas a conectar este dispositivo con el Mac **\(link.origin.host)**. Ponle un nombre para reconocerlo después en la lista de dispositivos del Mac.")

                VStack(alignment: .leading, spacing: 6) {
                    Text("Nombre de este dispositivo").font(.headline)
                    TextField("Nombre de este dispositivo", text: $model.deviceName)
                        .textFieldStyle(.roundedBorder)
                        .textInputAutocapitalization(.words)
                        .autocorrectionDisabled()
                        .submitLabel(.go)
                        .focused($nameFocused)
                        .disabled(model.isConnecting)
                        .onSubmit { Task { await model.connect() } }
                    Text("Entre 1 y 80 caracteres.").font(.footnote).foregroundStyle(.secondary)
                }

                if let error = model.enrollmentError {
                    if model.enrollmentTimedOut {
                        ProblemView(message: "Tu Mac no ha respondido a tiempo.",
                                    advice: "Comprueba que el Mac está encendido y que Kioku y Tailscale funcionan en los dos. Puedes intentarlo otra vez o cancelar.")
                    } else {
                        ProblemView(message: error.message, advice: error.advice)
                    }
                }

                if model.enrollmentError?.needsNewLink == true {
                    Button { model.cancelEnrollment() } label: {
                        Label("Volver al inicio", systemImage: "arrow.uturn.backward").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                } else {
                    Button { Task { await model.connect() } } label: {
                        if model.isConnecting {
                            HStack(spacing: 10) {
                                ProgressView()
                                Text("Conectando…")
                            }
                            .frame(maxWidth: .infinity)
                        } else {
                            Label("Conectar este dispositivo", systemImage: "link").frame(maxWidth: .infinity)
                        }
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .disabled(model.isConnecting || DeviceName.validated(model.deviceName) == nil)
                }
            }
            .padding()
            .readableColumn()
        }
        .navigationTitle("Nombre del dispositivo")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button("Cancelar") { model.cancelEnrollment() }
            }
        }
    }
}
