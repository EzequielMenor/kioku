// Aparte de confirmation.ts y sin imports: la web lo carga al abrir y no debe arrastrar el analizador YAML.
/**
 * Cuánto pregunta Kio antes de cambiar algo. `ask`: siempre enseña un borrador; `auto`: hace lo que se le pide y solo
 * pregunta si no está claro o hay que borrar; `full`: no pregunta, tampoco para borrar (a la papelera, con Deshacer).
 */
export const PERMISSIONS = ["ask", "auto", "full"] as const;
export type KioPermissions = (typeof PERMISSIONS)[number];
export const DEFAULT_PERMISSIONS: KioPermissions = "auto";
export const isPermissions = (x: unknown): x is KioPermissions => PERMISSIONS.includes(x as KioPermissions);
