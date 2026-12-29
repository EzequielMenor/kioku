// Enlaces de distribución de la portada.
//
// El grupo público de TestFlight es https://testflight.apple.com/join/Cezh4ng9, comprobado el 2026-12-29
// y aún no admite testers nuevos; ponlo aquí cuando los admita.
export const TESTFLIGHT_URL = "";
export const TESTFLIGHT_APP_STORE_URL = "https://apps.apple.com/app/testflight/id899247664";
export const GITHUB_RELEASES_URL = "https://github.com/EzequielMenor/kioku/releases/latest";

// URL del formulario alojado de Brevo; vacío = no se muestra ningún botón.
// La app de iPhone tiene su propia copia en ios/Kioku/Views/QuickTutorialView.swift (WaitlistLink.raw)
// y las dos deben coincidir.
export const WAITLIST_URL = "";

/** Autoría del diseño de Kio Clásico (el bot 3D de pelo corto). */
export const STACKD_BOT_FURY_URL = "https://www.stackd.codes/components/bot-fury";

const PUBLIC_TESTFLIGHT = /^https:\/\/testflight\.apple\.com\/join\/[A-Za-z0-9_-]+$/;

/** Solo un enlace público válido de TestFlight se muestra como botón de instalación. */
export function publicTestFlightUrl(raw: string): string | null {
  const url = raw.trim();
  return PUBLIC_TESTFLIGHT.test(url) ? url : null;
}

const PUBLIC_WAITLIST = /^https:\/\/[a-z0-9-]+\.sibforms\.com\/serve\/[A-Za-z0-9_-]+$/;

/** Solo una URL pública válida del formulario de Brevo se muestra como botón de la lista de espera. */
export function publicWaitlistUrl(raw: string): string | null {
  const url = raw.trim();
  return PUBLIC_WAITLIST.test(url) ? url : null;
}
