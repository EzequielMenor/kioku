import Foundation

/// Errores de conexión con mensajes pensados para personas. Ninguno lleva datos asociados:
/// ni el enlace, ni el token, ni la credencial pueden acabar en un mensaje.
enum KiokuError: Error, Equatable {
    case linkExpired        // 401 al canjear: enlace inválido, usado o caducado
    case invalidName        // 400
    case deviceLimit        // 409
    case notAllowed         // 403: host u origen no permitido
    case revoked            // 401 en /api/session: acceso retirado
    case wrongRole          // /api/session con un rol distinto de mobile
    case unreachable        // red, DNS, tiempo agotado
    case secureConnection   // fallo TLS
    case redirected         // el servidor intentó redirigir: se bloquea
    case badResponse        // respuesta inesperada o sin credencial
    case storage            // no se pudo guardar o borrar en el llavero
    case macOnly            // 403 al leer: el rol móvil no permite esa acción
    case notFound           // 404 al leer: no existe o es privada para el móvil
    case serverError        // 5xx al leer
    case invalidRequest     // parámetros no válidos: la petición ni siquiera sale del iPhone
    case tooLarge           // respuesta de más de 8 MB: no se acepta

    var message: String {
        switch self {
        case .linkExpired: return "Este código ya no vale: ha caducado o ya se usó."
        case .invalidName: return "El nombre debe tener entre 1 y 80 caracteres y no puede llevar caracteres de control."
        case .deviceLimit: return "El Mac ha llegado al máximo de dispositivos o de códigos pendientes."
        case .notAllowed: return "El Mac no ha aceptado esta conexión."
        case .revoked: return "El Mac ya no reconoce este dispositivo."
        case .wrongRole: return "Este acceso no es de un dispositivo móvil, así que Kioku no lo usa."
        case .unreachable: return "No se ha podido contactar con tu Mac."
        case .secureConnection: return "No se ha podido establecer una conexión segura con tu Mac."
        case .redirected: return "El Mac ha respondido de una forma inesperada y se ha cancelado la conexión por seguridad."
        case .badResponse: return "El Mac ha dado una respuesta que Kioku no entiende."
        case .storage: return "No se ha podido guardar el acceso de forma segura en este dispositivo."
        case .macOnly: return "Eso se hace desde el Mac."
        case .notFound: return "No se ha encontrado lo que buscas."
        case .serverError: return "Tu Mac no ha podido atender la petición."
        case .invalidRequest: return "Esa petición no es válida."
        case .tooLarge: return "Esto es demasiado grande para abrirlo en este dispositivo."
        }
    }

    /// Siguiente paso concreto.
    var advice: String {
        switch self {
        case .linkExpired: return "Genera otro código QR en el Mac (Conexiones y sincronización → Añadir dispositivo) y escanéalo de nuevo."
        case .invalidName: return "Escribe un nombre más corto y sin caracteres especiales."
        case .deviceLimit: return "Retira dispositivos que ya no uses en el Mac, genera otro código y vuelve a intentarlo."
        case .notAllowed: return "Comprueba que la dirección de Tailscale del Mac no ha cambiado. Si cambió, genera otro código QR."
        case .revoked: return "Vuelve a añadir este dispositivo desde el Mac."
        case .wrongRole: return "Desconecta este dispositivo y vuelve a añadirlo con un código QR nuevo del Mac."
        case .unreachable: return "Comprueba que el Mac está encendido y con Kioku abierto, y que Tailscale está activo en el Mac y en este dispositivo."
        case .secureConnection: return "Comprueba que Tailscale está activo en este dispositivo y que el Mac sigue compartiendo Kioku por HTTPS con Tailscale Serve."
        case .redirected: return "Genera otro código QR en el Mac. Si se repite, revisa la configuración de Tailscale Serve del Mac."
        case .badResponse: return "Comprueba que Kioku está actualizado en el Mac e inténtalo de nuevo."
        case .storage: return "Genera otro código QR en el Mac e inténtalo de nuevo. Si se repite, reinicia el dispositivo."
        case .macOnly: return "Este dispositivo solo sirve para leer. Haz este cambio en Kioku, en tu Mac."
        case .notFound: return "Puede que se haya movido, borrado o que sea privado para este dispositivo. Vuelve atrás y actualiza la lista."
        case .serverError: return "Comprueba que Kioku está funcionando en el Mac e inténtalo de nuevo."
        case .invalidRequest: return "Prueba con otro texto o vuelve atrás y abre la nota de nuevo."
        case .tooLarge: return "Ábrelo en el Mac."
        }
    }

    /// Tras este error el código del enlace ya no sirve y hay que volver a empezar.
    var needsNewLink: Bool {
        switch self {
        case .linkExpired, .storage: return true
        default: return false
        }
    }
}

extension EnrollmentLink.ParseError {
    var message: String {
        switch self {
        case .empty: return "No hay ningún enlace que pegar."
        case .notALink, .wrongPath, .wrongToken: return "Este código no es de Kioku."
        case .notSecure, .hasPort, .hasCredentials, .notTailscaleHost, .hasQuery:
            return "Este enlace no apunta a un Mac con Kioku por Tailscale, así que no se usa."
        }
    }

    var advice: String {
        "Escanea o copia el código que aparece en el Mac, en Conexiones y sincronización → Añadir dispositivo."
    }
}
