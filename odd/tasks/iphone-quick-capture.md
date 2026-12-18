# Captura rápida en el iPhone

- **Objetivo:** iPhone `0.2.0`, Mac/servidor `0.9.0` (previstos). Actualizar primero el Mac. Un iPhone con la app anterior conserva su flujo; un iPhone nuevo con un Mac anterior mantiene las capturas nuevas en la Bandeja local hasta reintentar tras actualizar.
- **Seguimiento local:** `next_work` con `project: JARV` respondió «Proyecto JARV no encontrado».
- **Entregado localmente:** hoja que se puede cerrar, borrador recuperable, cola local con deduplicación, Bandeja visible sin conexión y ordenado por el Mac. El consentimiento de un modelo externo vale para ese modelo y ese iPhone, se comparte con el chat y se puede revocar.
- **Verificación:** 381 pruebas en simulador (iPhone 17 Pro Max), 1116 pruebas de Node aprobadas y 53 omitidas, `npm run typecheck`, `npm run build:web` y `npm run release:check`. El servidor de pruebas recibe una sola captura tras los reintentos, no la organiza con un proveedor sin permiso y conserva las exclusiones del iPhone durante el ordenado.
- **Pendiente en dispositivo real:** capturar con el Mac apagado, cerrar la hoja, consultar Bandeja, volver a conectar, comprobar que llega una sola vez y probar el ordenado con el permiso puesto y retirado.
- **TestFlight:** disponible en iPhone `0.2.0 (1)` (estado `VALID`, grupo **Kioku interno**). El envío directo y el ordenado necesitan el Mac actualizado a `0.9.0`.
