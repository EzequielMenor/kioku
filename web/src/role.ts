// Rol de quien usa la interfaz (lo dice el daemon en /api/session). Solo adapta controles: el servidor es quien lo impone.
import { lsGet, lsSet } from "./api.ts";

export type Role = "full" | "mobile";

let role: Role = lsGet("role") === "mobile" ? "mobile" : "full"; // último rol visto: evita el parpadeo de controles al abrir

let admin = lsGet("admin") !== "0"; // ¿es el ordenador principal? Un segundo ordenador emparejado tiene rol completo, sin administración

export const getRole = (): Role => role;
export const isMobile = (): boolean => role === "mobile";
/** Ordenador principal: dispositivos, conexión, actualizaciones y modelo de Kio solo se gestionan aquí. */
export const isAdmin = (): boolean => role === "full" && admin;

export function setRole(r: Role, isAdminDevice = r === "full"): void {
  role = r;
  admin = isAdminDevice;
  lsSet("role", r);
  lsSet("admin", isAdminDevice ? "1" : "0");
}

/**
 * Pantallas que el rol móvil no tiene. Ahora ninguna: el asistente y las propuestas funcionan también en el móvil
 * (con la privacidad del móvil que impone el daemon y solo con el portátil encendido).
 */
export const MOBILE_HIDDEN = new Set<string>();
