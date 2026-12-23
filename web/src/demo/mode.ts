// Modo demo: lo mínimo para saber si arranca (sin cargar el motor ni los datos de ejemplo hasta que hace falta).
import { lsGet, lsSet } from "../api.ts";

const DEMO_MODE_KEY = "kioku.demo.active";

/** Alojamientos estáticos que solo sirven la demo (no hay daemon detrás). Un host propio o privado nunca se da por demo. */
export function isStaticDemoHost(hostname: string): boolean {
  return hostname.endsWith(".vercel.app");
}

/** La demo solo arranca en un host estático reconocido o si el usuario la pide (`?demo=1`, `#/demo` o la marca que dejó al activarla). */
export function isDemoMode(): boolean {
  if (typeof window === "undefined" || typeof location === "undefined") return false;
  const params = new URLSearchParams(location.search);
  if (params.get("demo") === "1" || location.hash.startsWith("#/demo")) return true;
  if (isStaticDemoHost(location.hostname)) return true;
  return lsGet(DEMO_MODE_KEY) === "1";
}

export function enableDemoMode(): void {
  lsSet(DEMO_MODE_KEY, "1");
}

export function disableDemoMode(): void {
  try {
    localStorage.removeItem(DEMO_MODE_KEY);
  } catch {
    /* ignorar */
  }
  if (typeof window === "undefined" || typeof location === "undefined") return;
  const params = new URLSearchParams(location.search);
  if (!params.has("demo")) return;
  params.delete("demo");
  const query = params.toString();
  const next = `${location.pathname}${query ? `?${query}` : ""}${location.hash}`;
  try {
    history.replaceState(history.state, "", next);
  } catch {
    /* sin History API: al menos queda borrada la marca */
  }
}
