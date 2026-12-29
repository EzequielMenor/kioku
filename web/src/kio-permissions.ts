// Textos y opciones del selector de permisos de Kio, comunes a la página Asistente y al panel flotante.
import { PERMISSIONS, isPermissions, type KioPermissions } from "../../src/assistant/permissions.ts";

export { isPermissions };
export type { KioPermissions };
export const KIO_PERMISSIONS = PERMISSIONS;

export const KIO_PERMISSION_TEXT: Record<KioPermissions, { label: string; detail: string }> = {
  ask: { label: "Preguntar", detail: "Te enseña los cambios antes de hacerlos" },
  auto: { label: "Auto", detail: "Hace lo que le pides; pregunta si no está claro y antes de borrar" },
  full: { label: "Permisos completos", detail: "Hace todo, también borrar. Puedes deshacerlo" },
};

export const KIO_FULL_CONFIRM = {
  title: "¿Dejar que Kio lo haga todo sin preguntar?",
  body: "También podrá mandar notas a la papelera. Podrás deshacer lo que haga. Los cambios que vengan de una web o un adjunto seguirán pidiendo permiso.",
  confirm: "Usar permisos completos",
};
