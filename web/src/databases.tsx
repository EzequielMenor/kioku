// Bases de datos en modo consulta: lista de bases y vista de una base (cabecera, vistas guardadas, filtros y orden locales).
// La definición vive en el frontmatter de la base; aquí solo se lee. Las vistas (tabla, lista, tablero) están en db-views.tsx,
// el panel de filtros en db-panel.tsx, las celdas en db-cells.tsx y las utilidades y tipos compartidos en db-common.ts.
import { useEffect, useState } from "preact/hooks";
import { api, lsGet, lsSet } from "./api.ts";
import { useApi } from "./hooks.ts";
import { enc } from "./db-common.ts";
import type { Result } from "./db-common.ts";
import { ViewPanel } from "./db-panel.tsx";
import { Board, List, Table } from "./db-views.tsx";
import { Habits, Progress } from "./db-trackers.tsx";
import { RowMenu } from "./row-menu.tsx";
import { pinAction } from "./pins.tsx";
import { isMobile } from "./role.ts";
import type { View } from "./types.ts";

interface DbListItem { path: string; title: string; icon?: string; pinned?: true; rows: number; views: View[]; warnings: string[] }

/* ───────────────────────── lista de bases ───────────────────────── */

export function DatabasesList({ rev }: { rev: number; go?: unknown; guard?: unknown }) {
  const { data } = useApi<DbListItem[]>("/api/databases", rev);
  return (
    <div class="page narrow">
      <header class="page-head"><h1>Bases</h1></header>
      <p class="muted">Colecciones de notas con propiedades y vistas: hábitos, lecturas, libros, lo que quieras seguir. Todo queda en ficheros Markdown.</p>
      <p class="muted small">Las bases son de solo consulta. Para crear una base o cambiar sus filas, propiedades o vistas, pídeselo a Kio o usa «Captura rápida».</p>
      {data && data.length === 0 && <div class="empty">Aún no hay bases. Pídeselo a Kio o usa «Captura rápida».</div>}
      <div class="cards">
        {(data ?? []).map((d) => (
          <a key={d.path} class="card dbcard" href={`#/bases/${enc(d.path)}`}>
            <b>{d.icon && <span class="db-head-icon" aria-hidden="true">{d.icon}</span>}{d.title}</b>
            <span class="muted small">{d.rows === 1 ? "1 fila" : `${d.rows} filas`} · {d.views.length === 1 ? "1 vista" : `${d.views.length} vistas`}</span>
            {d.warnings.length > 0 && <span class="chip bad">{d.warnings.length} aviso{d.warnings.length > 1 ? "s" : ""}</span>}
          </a>
        ))}
      </div>
    </div>
  );
}

/* ───────────────────────── una base ───────────────────────── */

export function DatabaseView({ path, rev, say }: { path: string; rev: number; go?: unknown; guard?: unknown; say?: (t: string, e?: boolean, action?: { label: string; run(): void }) => void }) {
  const [viewName, setViewName] = useState<string | null>(lsGet(`db.view.${path}`));
  const [draft, setDraft] = useState<View | null>(null);
  const [panel, setPanel] = useState(false);
  const [res, setRes] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let dead = false;
    // La consulta acepta una vista ad hoc (filtros, orden, agrupación y columnas) sin escribir nada en la base.
    api<Result>("POST", "/api/database/query", { path, view: draft ?? viewName ?? undefined }).then(
      (r) => { if (!dead) { setRes(r); setError(null); } },
      (e: Error) => {
        if (dead) return;
        if (!draft && viewName) { setViewName(null); return; } // la vista guardada ya no existe: vuelve a la primera
        setError(e.message);
      },
    );
    return () => { dead = true; };
  }, [path, viewName, draft, rev]);

  if (error) return <div class="page narrow"><div class="empty">{error}<div class="row" style="justify-content:center"><a href="#/bases">Volver a Bases</a></div></div></div>;
  if (!res) return <div class="page"><div class="empty">Cargando…</div></div>;

  const db = res.database;
  const pinned = (db as { pinned?: unknown }).pinned === true;
  const saved = db.views.find((v) => v.name === (viewName ?? db.views[0].name)) ?? db.views[0];
  const view = draft ?? saved;
  const kind = view.kind;
  // Ajustes de consulta locales: cambian lo que se ve ahora, nunca la vista guardada ni las notas.
  const edit = (patch: Partial<View>) => setDraft({ ...view, ...patch, name: saved.name });
  const pick = (n: string) => { setViewName(n); setDraft(null); lsSet(`db.view.${path}`, n); };
  const sortBy = (key: string) => {
    const cur = view.sort[0];
    edit({ sort: cur?.prop === key ? (cur.dir === "asc" ? [{ prop: key, dir: "desc" }] : []) : [{ prop: key, dir: "asc" }] });
  };
  const tracker = kind === "habits" || kind === "progress";

  return (
    <div class="page wide">
      <header class="page-head">
        <h1>{db.icon && <span class="db-head-icon" aria-hidden="true">{db.icon}</span>}{db.title}</h1>
        <div class="row">
          <a class="muted small" href="#/bases">Todas las bases</a>
          <a class="muted small" href={`#/nota/${enc(path)}`}>Abrir la nota de la base</a>
          {!isMobile() && say && <RowMenu label="Opciones de la base" items={[pinAction({ path: db.path, title: db.title, pinned }, say)]} />}
        </div>
      </header>
      <p class="muted small">Consulta de solo lectura. Para crear o cambiar bases, filas, propiedades o vistas, pídeselo a Kio o usa «Captura rápida».</p>

      <div class="dbbar">
        {db.views.length > 1 && (
          <div class="db-views" role="tablist" aria-label="Vistas">
            {db.views.map((v) => <button key={v.name} role="tab" aria-selected={v.name === saved.name} class={`db-view ${v.name === saved.name ? "on" : ""}`} onClick={() => pick(v.name)}>{v.name}</button>)}
          </div>
        )}
        {!tracker && <div class="seg" role="tablist" aria-label="Mostrar como">
          {(["table", "board", "list"] as const).map((k) => <button key={k} role="tab" aria-selected={kind === k} class={kind === k ? "on" : ""} onClick={() => edit({ kind: k })}>{{ table: "Tabla", board: "Tablero", list: "Lista" }[k]}</button>)}
        </div>}
        <span class="db-spacer" />
        {!tracker && <button type="button" class="subtle" onClick={() => setPanel(!panel)} aria-expanded={panel}>Filtrar y ordenar{view.filter.length + view.sort.length ? ` · ${view.filter.length + view.sort.length}` : ""}</button>}
        {draft && <button type="button" class="subtle" onClick={() => setDraft(null)}>Restablecer vista</button>}
      </div>

      {db.warnings.length > 0 && <div class="notice warn" role="status">{db.warnings.map((w) => <div key={w}>{w}</div>)}</div>}
      {panel && <ViewPanel view={view} available={db.available} edit={edit} />}

      {kind === "table" && <Table res={res} view={view} sortBy={sortBy} />}
      {kind === "list" && <List res={res} />}
      {kind === "habits" && <Habits res={res} view={view} />}
      {kind === "progress" && <Progress res={res} view={view} />}
      {kind === "board" && <Board res={res} view={view} available={db.available} edit={edit} />}
      {!tracker && <p class="muted small">{res.total === 1 ? "1 fila" : `${res.total} filas`}</p>}
    </div>
  );
}
