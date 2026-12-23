// Carga perezosa de vistas: cada ruta se pide al navegar por primera vez, sin bloquear el arranque de la app.
// Si el fragmento desapareció (Kioku se actualizó con una pestaña abierta) o no hay red para bajarlo, se avisa
// con opciones de reintentar o recargar en vez de dejar la pantalla en blanco.
import type { ComponentType } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";

export function lazyNamed<P extends object>(load: () => Promise<object>, key: string, silent = false): ComponentType<P> {
  return lazyView<P>(() => load().then((m) => (m as Record<string, unknown>)[key] as ComponentType<P>), silent);
}

/** Espera a que la página termine de cargar: para piezas secundarias que no deben competir con la primera pantalla. */
export const afterLoad = (): Promise<void> =>
  document.readyState === "complete" ? Promise.resolve() : new Promise((done) => addEventListener("load", () => done(), { once: true }));

/** `silent`: una pieza secundaria (un aviso) no enseña nada mientras se carga ni si no se puede cargar. */
export function lazyView<P extends object>(load: () => Promise<ComponentType<P>>, silent = false): ComponentType<P> {
  let loaded: ComponentType<P> | null = null;
  let pending: Promise<ComponentType<P>> | null = null;
  const loadOnce = (): Promise<ComponentType<P>> => {
    if (loaded) return Promise.resolve(loaded);
    pending ??= load().then(
      (C) => { loaded = C; return C; },
      (e: unknown) => { pending = null; throw e; },
    );
    return pending;
  };
  return function Lazy(props: P) {
    const [, bump] = useState(0);
    const [failed, setFailed] = useState(false);
    const alive = useRef(false);
    useEffect(() => {
      alive.current = true;
      if (!loaded) {
        loadOnce().then(
          () => { if (alive.current) bump((n) => n + 1); },
          () => { if (alive.current) setFailed(true); },
        );
      }
      return () => { alive.current = false; };
    }, []);
    if (loaded) {
      const View = loaded;
      return <View {...props} />;
    }
    if (silent) return null;
    if (failed) {
      return (
        <div class="page narrow">
          <div class="empty" role="alert">
            <h1>No se pudo cargar esta sección</h1>
            <p class="muted">Puede que Kioku se haya actualizado mientras tenías la página abierta o que no haya conexión para descargarla. Recarga la página para tener la última versión.</p>
            <div class="row" style="justify-content:center">
              <button class="primary" onClick={() => location.reload()}>Recargar página</button>
            </div>
          </div>
        </div>
      );
    }
    return <div class="page"><div class="empty muted" role="status">Cargando…</div></div>;
  };
}
