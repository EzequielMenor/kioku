import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { api, ApiError, onChange, type ChangeEvent } from "./api.ts";
import { isStaticDemoHost } from "./demo/mode.ts";
import { navEnter } from "./nav-history.ts";

/** Contador que sube con cada cambio del vault (SSE) para refrescar las vistas. */
export function useRevision(onEvent?: (e: ChangeEvent) => void): number {
  const [rev, setRev] = useState(0);
  const cb = useRef(onEvent);
  cb.current = onEvent;
  useEffect(() => {
    let t: number | undefined;
    const off = onChange((e) => {
      cb.current?.(e);
      // El estado y el texto en vivo del asistente no cambian datos del vault: no hay nada que volver a cargar.
      if (e.kind === "navigate" || e.kind === "assistant.state" || e.kind === "assistant.delta" || e.kind === "assistant.message" || e.kind === "assistant.companion") return;
      clearTimeout(t);
      t = window.setTimeout(() => setRev((r) => r + 1), 120);
    });
    return () => { off(); clearTimeout(t); };
  }, []);
  return rev;
}

export function useApi<T>(path: string | null, rev: number): { data: T | null; error: string | null; status: number | null; reload(): void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (!path) return;
    let dead = false;
    if (last.current !== path) { setData(null); setError(null); setStatus(null); last.current = path; }
    api<T>("GET", path).then(
      (d) => { if (!dead) { setData(d); setError(null); setStatus(200); } },
      (e: Error) => { if (!dead) { setError(e.message); setStatus(e instanceof ApiError ? e.status : null); } },
    );
    return () => { dead = true; };
  }, [path, rev, tick]);
  return { data, error, status, reload: useCallback(() => setTick((t) => t + 1), []) };
}

/** ¿Cumple la ventana esta consulta? Se actualiza al redimensionar. */
export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const h = () => setOn(m.matches);
    h();
    m.addEventListener("change", h);
    return () => m.removeEventListener("change", h);
  }, [query]);
  return on;
}

/** Portada pública de la demo: solo en un alojamiento estático reconocido, nunca en un host propio con sesión real. */
export function isPublicWebHost(): boolean {
  if (typeof window === "undefined") return false;
  return isStaticDemoHost(location.hostname) && !new URLSearchParams(location.search).has("k");
}

/** Codifica una ruta para el hash: una sola vez y por segmentos, para no romper nombres con `%` o `#`. */
export function encodeRoute(route: string): string {
  return route.split("/").map(encodeURIComponent).join("/");
}

/** Decodifica la ruta del hash una sola vez; si viene mal formada, la deja tal cual. */
export function decodeRoute(hash: string): string {
  const raw = hash.replace(/^#/, "");
  try { return decodeURIComponent(raw); } catch { return raw; }
}

/** Ruta del cliente basada en el hash: "#/nota/Notas/x.md" → "/nota/Notas/x.md". */
export function useRoute(): [string, (r: string) => void] {
  const defaultRoute = () => (isPublicWebHost() && new URLSearchParams(location.search).get("demo") !== "1" ? "/inicio" : "/hoy");
  // Cada ruta leída entra en el historial propio (número de entrada, pantalla anterior, scroll): ver nav-history.ts.
  const read = () => navEnter(decodeRoute(location.hash) || defaultRoute());
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const h = () => setRoute(read());
    addEventListener("hashchange", h);
    h(); // la dirección pudo cambiar entre el primer pintado y esta suscripción
    return () => removeEventListener("hashchange", h);
  }, []);
  return [route, (r) => { location.hash = encodeRoute(r); }];
}
