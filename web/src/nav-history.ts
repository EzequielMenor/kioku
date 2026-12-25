// Historial propio de la app (JARV-2): cada entrada del historial del navegador lleva su número en `history.state`, así
// se sabe si «Atrás» vuelve a una pantalla de Kioku (y a cuál) y con qué scroll estaba. La navegación sigue siendo por hash.

import { isMobile } from "./role.ts";

export interface Nav {
  /** Posición actual en `routes`. */
  idx: number;
  routes: string[];
  /** Scroll de la vista principal en cada entrada. */
  scroll: (number | undefined)[];
  /** La última entrada se alcanzó con atrás/adelante del navegador (no es una visita nueva). */
  traversed: boolean;
}

export const EMPTY_NAV: Nav = { idx: -1, routes: [], scroll: [], traversed: false };

/** Una ruta pasa a ser la actual. `stateIdx`: el número que trae `history.state` (undefined si es una entrada nueva). */
export function enter(nav: Nav, route: string, stateIdx: number | undefined): Nav {
  if (stateIdx !== undefined && Number.isInteger(stateIdx) && stateIdx >= 0 && stateIdx < nav.routes.length) {
    // Manda la ruta guardada: si la nota se renombró desde entonces, la dirección vieja ya no existe.
    return { ...nav, idx: stateIdx, traversed: true };
  }
  if (stateIdx === undefined && nav.idx >= 0 && nav.routes[nav.idx] === route) return nav;
  // Visita nueva (o un número que no conocemos, de otra pestaña o sesión): lo de delante deja de existir.
  const routes = [...nav.routes.slice(0, nav.idx + 1), route];
  return { idx: routes.length - 1, routes, scroll: nav.scroll.slice(0, nav.idx + 1), traversed: false };
}

/** La entrada actual pasa a ser otra ruta sin crear una nueva (renombrar la nota abierta). */
export function replaceCurrent(nav: Nav, route: string): Nav {
  if (nav.idx < 0) return enter(nav, route, undefined);
  const routes = [...nav.routes];
  routes[nav.idx] = route;
  return { ...nav, routes };
}

/** Una ruta cambia de nombre en todo el historial (nota renombrada o borrada al salir). */
export function renameRoute(nav: Nav, from: string, to: string): Nav {
  return nav.routes.includes(from) ? { ...nav, routes: nav.routes.map((r) => (r === from ? to : r)) } : nav;
}

/** Guarda el scroll de la entrada actual. */
export function withScroll(nav: Nav, y: number): Nav {
  if (nav.idx < 0 || nav.scroll[nav.idx] === y) return nav;
  const scroll = [...nav.scroll];
  scroll[nav.idx] = y;
  return { ...nav, scroll };
}

/** Scroll que hay que recuperar: solo al volver con atrás/adelante; una visita nueva empieza arriba. */
export function savedScroll(nav: Nav): number | undefined {
  return nav.traversed ? nav.scroll[nav.idx] : undefined;
}

/** La pantalla de Kioku a la que vuelve «Atrás», o null si no hay ninguna en esta pestaña. */
export function previous(nav: Nav): string | null {
  return nav.idx > 0 ? nav.routes[nav.idx - 1] ?? null : null;
}

/** Sin historial: una sección con sentido según lo que se estaba viendo. */
export function backFallback(type: string | undefined): string {
  if (type === "project") return "/proyectos";
  if (type === "task") return "/tareas";
  if (type === "journal") return "/hoy";
  return "/notas";
}

const SECTION_LABEL: Record<string, string> = {
  hoy: "Inicio", notas: "Notas", proyectos: "Proyectos", tareas: "Tareas", calendario: "Calendario", bandeja: "Sin organizar", reuniones: "Reuniones",
  grafo: "Grafo", bases: "Bases", asistente: "Kio", propuestas: "Propuestas", papelera: "Papelera", ajustes: "Ajustes", conexiones: "Ajustes",
};

/** «Viaje a Lisboa», «Proyectos»…: el nombre de la pantalla a la que se vuelve. */
export function routeLabel(route: string): string {
  const [head, ...rest] = route.split("/").filter(Boolean);
  if ((head === "nota" || head === "proyecto" || head === "bases") && rest.length) return rest.at(-1)!.replace(/\.md$/i, "");
  if (head === "hoy" && isMobile()) return "Hoy"; // el móvil conserva su pantalla Hoy
  return (head && SECTION_LABEL[head]) || "la pantalla anterior";
}

// ── Estado de esta pestaña (sessionStorage: sobrevive a recargar) ──

const KEY = "kioku.nav";
let current: Nav = EMPTY_NAV;
let loaded = false;

function load(): Nav {
  if (loaded) return current;
  loaded = true;
  try {
    const raw = typeof sessionStorage === "undefined" ? null : sessionStorage.getItem(KEY);
    const v = raw ? (JSON.parse(raw) as Partial<Nav>) : null;
    if (v && Array.isArray(v.routes) && typeof v.idx === "number") current = { idx: v.idx, routes: v.routes.map(String), scroll: Array.isArray(v.scroll) ? v.scroll : [], traversed: false };
  } catch { /* sin almacenamiento: solo en memoria */ }
  return current;
}

function save(): void {
  try { sessionStorage.setItem(KEY, JSON.stringify({ idx: current.idx, routes: current.routes, scroll: current.scroll })); } catch { /* sin almacenamiento */ }
}

const stateIdx = (): number | undefined => {
  const s = typeof history === "undefined" ? null : (history.state as { kiokuNav?: unknown } | null);
  return typeof s?.kiokuNav === "number" ? s.kiokuNav : undefined;
};

const hashOf = (route: string) => `#${route.split("/").map(encodeURIComponent).join("/")}`;
let replacing = false;

/**
 * Llamar cada vez que cambia el hash. Marca la entrada del navegador con su número y devuelve la ruta que hay que
 * enseñar: la guardada, si la nota de esa entrada se renombró desde entonces.
 */
export function navEnter(route: string): string {
  const next = replacing ? replaceCurrent(load(), route) : enter(load(), route, stateIdx());
  replacing = false;
  if (next !== current) { current = next; save(); }
  const shown = current.routes[current.idx] ?? route;
  if (stateIdx() !== current.idx || shown !== route) {
    try { history.replaceState({ ...(history.state ?? {}), kiokuNav: current.idx }, "", shown !== route ? hashOf(shown) : location.href); } catch { /* sin historial */ }
  }
  return shown;
}

/** Ir a `route` sustituyendo la entrada actual (p. ej. tras renombrar la nota abierta): «Atrás» no vuelve al nombre viejo. */
export function navReplace(route: string): void {
  replacing = true;
  location.replace(hashOf(route));
}

/** Una nota cambió de ruta fuera de la vista (nombre automático al salir, o borrada): el historial la sigue. */
export function navRename(from: string, to: string): void {
  const next = renameRoute(load(), from, to);
  if (next !== current) { current = next; save(); }
}

export function navSaveScroll(y: number): void {
  const next = withScroll(load(), Math.max(0, Math.round(y)));
  if (next !== current) { current = next; save(); }
}

export const navSavedScroll = (): number | undefined => savedScroll(load());
export const navPrevious = (): string | null => previous(load());

/** «Atrás»: el historial del navegador si la pantalla anterior es de Kioku; si no, `fallback`. */
export function navBack(go: (route: string) => void, fallback: string): void {
  if (navPrevious() !== null) history.back();
  else go(fallback);
}
