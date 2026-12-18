// Enlaces de distribución de la portada.
//
// Cuando App Store Connect active «Public Link» en un grupo de testers externos de TestFlight,
// pega aquí la URL que ofrece (empieza por https://testflight.apple.com/join/). Hasta entonces
// la portada explica que la beta se comparte por invitación, sin mostrar un botón roto.
export const TESTFLIGHT_URL = "https://testflight.apple.com/join/vCg4EZW1";
export const TESTFLIGHT_APP_STORE_URL = "https://apps.apple.com/app/testflight/id899247664";
export const GITHUB_RELEASES_URL = "https://github.com/EzequielMenor/kioku/releases/latest";

/** Autoría del diseño de Kio Clásico (el bot 3D de pelo corto). */
export const STACKD_BOT_FURY_URL = "https://www.stackd.codes/components/bot-fury";

const PUBLIC_TESTFLIGHT = /^https:\/\/testflight\.apple\.com\/join\/[A-Za-z0-9_-]+$/;

/** Solo un enlace público válido de TestFlight se muestra como botón de instalación. */
export function publicTestFlightUrl(raw: string): string | null {
  const url = raw.trim();
  return PUBLIC_TESTFLIGHT.test(url) ? url : null;
}
