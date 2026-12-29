# Lista de espera en la portada y tutorial en iPhone y iPad

- **Objetivo:** fases 1 y 2 del plan de comercialización. Sin modo iPhone independiente, IA gestionada, compras ni sincronización.
- **Estado (2026-12-29):** hecho y verificado en local. Sin commit ni publicar. ProjectOS no estaba disponible: falta registrarlo en JARV.
- **Versión objetivo:** iPhone y iPad `0.7.0` (previsto). La `0.6.0 (5)` ya está en TestFlight interno y sale de `fix/notes-autosave-offline`, que no está en `main`: hay que juntarlas antes de preparar la `0.7.0`. No necesita una versión mínima del Mac. La portada se despliega aparte.

## Portada

- «Probar Kioku» abre la demo sin registro. «Apuntarme a la beta» solo aparece con una URL válida en `WAITLIST_URL` (`web/src/landing-links.ts`), hoy vacía.
- `TESTFLIGHT_URL` está vacía: el 2026-12-29 el enlace público respondía que no admite testers nuevos.

## Tutorial

- Tarjeta en la bienvenida con «Hacer tutorial» y «Omitir»; no se abre sola. Se repite desde la bienvenida o desde Ajustes → Ayuda.
- Vive en memoria (`ios/Kioku/Views/QuickTutorialView.swift`). Solo se guarda `tutorial.decided` en `UserDefaults`.
- Con letra de accesibilidad, los botones de la bienvenida y del tutorial van dentro del contenido: fijos abajo tapaban la pantalla de un iPhone SE.

## Verificación

- `build:web` y `typecheck` en verde. `npm test`: 1679 pasan, 117 se omiten (casi todas por no haber Chromium) y falla «parado…» (`assistant-routine-presets.test.ts`), ya conocida por su fecha fija.
- `ios/check-app.sh` y 497 pruebas en iPhone y otras tantas en iPad, sin fallos.
- Recorrido pulsando botones en iPhone, iPad e iPhone SE con la letra al máximo, con una copia temporal de la app sin red: completar, omitir, relanzar, repetir y entrar con un Mac emparejado simulado.
- Portada vista a 375 px y en escritorio con un enlace ficticio, en una copia temporal.
- **Sin probar:** dispositivo real, modo avión real, Split View del iPad y VoiceOver hablado.

## Para abrir la lista

1. Crear el formulario en Brevo y probar alta, confirmación y baja (pasos en `docs/releases.md`).
2. Completar la sección de la lista en `docs/privacy-policy.md`.
3. Pegar la misma URL en `WAITLIST_URL` y en `WaitlistLink.raw`; una prueba comprueba que coinciden.
4. Desplegar la portada y sacar una build de iPhone.

## Beta pública

- Decidido el 2026-12-29: ninguna build va al grupo Public hasta terminar el plan completo. La que se suba entonces no puede llevar `testFlightInternalTestingOnly`, o App Store Connect no dejará añadirla a un grupo externo.
