// Bases de datos: lista de bases y vista de una base (cabecera, vistas guardadas, alta de filas). La definición vive en el frontmatter de la base;
// aquí solo se consulta y se edita (cada celda es una propiedad de su nota). Las vistas (tabla, lista, tablero) están en db-views.tsx,
// el panel de filtros en db-panel.tsx, las celdas en db-cells.tsx y las utilidades y tipos compartidos en db-common.ts.
import { useEffect, useState } from "preact/hooks";
import { isMobile } from "./role.ts";
import { api, lsGet, lsSet } from "./api.ts";
import { askConfirm, askText } from "./dialogs.tsx";
import { trashNote } from "./trash.ts";
import { useApi } from "./hooks.ts";
import { AddPropertyButton } from "./db-add-property.tsx";
import { enc, READONLY } from "./db-common.ts";
import { RowMenu } from "./row-menu.tsx";
import type { Result } from "./db-common.ts";
import { CustomizePanel } from "./db-customize.tsx";
import { ViewPanel } from "./db-panel.tsx";
import { Board, List, Table } from "./db-views.tsx";
import { Habits, Progress } from "./db-trackers.tsx";
import type { Guard, Say } from "./db-schema.ts";
import type { ResultRow, SchemaOp, View } from "./types.ts";

type Go = (route: string) => void;
interface DbListItem { path: string; title: string; icon?: string; rows: number; views: View[]; warnings: string[] }

const TEMPLATES: { id: string; label: string }[] = [
  { id: "vacía", label: "Vacía" }, { id: "hábitos", label: "Hábitos" }, { id: "biblia", label: "Lectura de la Biblia" }, { id: "tareas", label: "Tareas" }, { id: "proyectos", label: "Proyectos" }, { id: "libros", label: "Libros" },
];

/* ───────────────────────── lista de bases ───────────────────────── */

export function DatabasesList({ rev, go, guard }: { rev: number; go: Go; guard: Guard }) {
  const { data } = useApi<DbListItem[]>("/api/databases", rev);
  const [name, setName] = useState("");
  const [tpl, setTpl] = useState("vacía");
  const create = (e: Event) => {
    e.preventDefault();
    if (!name.trim()) return;
    void guard(async () => {
      const r = await api<{ path: string }>("POST", "/api/database/create", { name: name.trim(), template: tpl });
      setName("");
      go(`/bases/${r.path}`);
    });
  };
  return (
    <div class="page narrow">
      <header class="page-head"><h1>Bases</h1></header>
      <p class="muted">Colecciones de notas con propiedades y vistas: hábitos, lecturas, libros, lo que quieras seguir. Todo queda en ficheros Markdown.</p>
      {isMobile() && <p class="muted small">Crear bases, filas, columnas y vistas se hace desde el ordenador.</p>}
      {!isMobile() && <form class="inline addbar" onSubmit={create}>
        <input placeholder="Nombre de la nueva base…" value={name} onInput={(e) => setName(e.currentTarget.value)} aria-label="Nombre de la base" />
        <select value={tpl} onChange={(e) => setTpl(e.currentTarget.value)} aria-label="Plantilla">
          {TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
        </select>
        <button class="primary" disabled={!name.trim()}>Crear</button>
      </form>}
      {data && data.length === 0 && <div class="empty">{isMobile() ? "Aún no hay bases. Se crean desde el portátil." : "Aún no tienes bases. Crea una arriba, por ejemplo «Libros»."}</div>}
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

export function DatabaseView({ path, rev, go, guard, say }: { path: string; rev: number; go: Go; guard: Guard; say: Say }) {
  const [viewName, setViewName] = useState<string | null>(lsGet(`db.view.${path}`));
  const [draft, setDraft] = useState<View | null>(null);
  const [panel, setPanel] = useState(false);
  const [custom, setCustom] = useState(false);
  const [res, setRes] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("");

  useEffect(() => {
    let dead = false;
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
  const saved = db.views.find((v) => v.name === (viewName ?? db.views[0].name)) ?? db.views[0];
  const view = draft ?? saved;
  const kind = view.kind;
  // Escritorio: cada cambio (tipo, orden, filtros, columnas) se guarda solo en la vista en curso; sin «Guardar vista».
  // Móvil: queda como borrador local, como antes (las vistas se gestionan desde el ordenador).
  const edit = (patch: Partial<View>) => {
    const next = { ...view, ...patch };
    setDraft(next);
    if (!isMobile()) void guard(() => api("POST", "/api/database/view", { path, view: { ...next, name: saved.name } }));
  };
  const pick = (n: string) => { setViewName(n); setDraft(null); lsSet(`db.view.${path}`, n); };

  const setCell = (row: ResultRow, key: string, value: unknown) =>
    guard(() => api("POST", "/api/note/props", { path: row.path, props: { [key]: value === "" || (Array.isArray(value) && !value.length) ? null : value } }));
  const removeRow = (rowPath: string, rowTitle: string) => { void trashNote(rowPath, rowTitle, guard, say); };

  const addRow = async (customTitle?: string, extraProps?: Record<string, unknown>): Promise<boolean> => {
    const t = (customTitle ?? title).trim();
    if (!t) return false;
    // Lo que el filtro exige se rellena solo: así la fila nueva no desaparece al crearla (los filtros sin valor no aplican).
    const props: Record<string, unknown> = {};
    for (const f of view.filter) if (f.op === "is" && f.value !== undefined && f.value !== null && f.value !== "" && !READONLY.has(f.prop)) props[f.prop] = f.value;
    if (extraProps) Object.assign(props, extraProps);
    const r = await guard(() => api<{ path: string }>("POST", "/api/database/row", { path, title: t, props }));
    if (r && customTitle === undefined) setTitle("");
    return !!r;
  };

  const saveView = async () => {
    const name = await askText({ title: "Nueva vista", placeholder: "Nombre (p. ej. Pendientes)", confirm: "Crear" });
    if (!name) return;
    const exists = db.views.some((v) => v.name === name);
    if (exists && !(await askConfirm({ title: `Reemplazar «${name}»`, body: "Ya existe una vista con ese nombre.", confirm: "Reemplazar" }))) return;
    const ok = await guard(() => api("POST", "/api/database/view", { path, view: { ...view, name } }));
    if (ok) { setDraft(null); pick(name); say(`Vista «${name}» guardada`); }
  };
  const deleteView = async () => {
    if (db.views.length < 2 || !(await askConfirm({ title: `Borrar la vista «${saved.name}»`, body: "Solo se quita la vista; las filas no se tocan.", confirm: "Borrar", danger: true }))) return;
    const ok = await guard(() => api("POST", "/api/database/view/delete", { path, name: saved.name }));
    if (ok) { setViewName(null); setDraft(null); }
  };
  const sortBy = (key: string) => {
    const cur = view.sort[0];
    edit({ sort: cur?.prop === key ? (cur.dir === "asc" ? [{ prop: key, dir: "desc" }] : []) : [{ prop: key, dir: "asc" }] });
  };

  // Tras renombrar o borrar una propiedad, el borrador (si lo hay) no debe seguir apuntando a la clave antigua; las vistas guardadas ya las reescribe el servidor.
  const afterSchema = (op: SchemaOp) => {
    // Una vista con columnas explícitas no mostraría la propiedad nueva: se añade al borrador (la vista guardada no se toca).
    if (op.op === "add-property") { if (view.columns.length) edit({ columns: [...view.columns, op.name] }); return; }
    if (op.op !== "rename-property" && op.op !== "delete-property") return;
    const from = op.name;
    const to = op.op === "rename-property" ? op.to : null;
    const swap = (k: string) => (k === from ? to : k);
    setDraft((d) => d && {
      ...d,
      columns: d.columns.flatMap((k) => swap(k) ?? []),
      filter: d.filter.flatMap((f) => (f.prop === from ? (to ? [{ ...f, prop: to }] : []) : [f])),
      sort: d.sort.flatMap((s) => (s.prop === from ? (to ? [{ ...s, prop: to }] : []) : [s])),
      group: d.group === from ? to : d.group,
    });
  };
  const menu = isMobile() ? null : { path, guard, say, edit, onSchema: afterSchema };
  const tracker = kind === "habits" || kind === "progress";
  const boardNeedsAdd = menu && kind === "board" && (!view.group || READONLY.has(view.group));

  return (
    <div class="page wide">
      <header class="page-head">
        <h1>{db.icon && <span class="db-head-icon" aria-hidden="true">{db.icon}</span>}{db.title}</h1>
      </header>
      {isMobile() && <p class="muted small">Crear filas, columnas y vistas se hace desde el ordenador.</p>}

      {/* Una sola barra: vistas guardadas (solo si hay más de una) · cómo se ve · acciones. Los cambios se guardan solos. */}
      <div class="dbbar">
        {(db.views.length > 1 || !isMobile()) && (
          <div class="db-views" role="tablist" aria-label="Vistas">
            {db.views.length > 1 && db.views.map((v) => <button key={v.name} role="tab" aria-selected={v.name === saved.name} class={`db-view ${v.name === saved.name ? "on" : ""}`} onClick={() => pick(v.name)}>{v.name}</button>)}
            {!isMobile() && !tracker && <button type="button" class="db-view add" title="Guardar esta forma de ver la base con otro nombre" onClick={() => void saveView()}>+ Vista</button>}
          </div>
        )}
        {!tracker && <div class="seg" role="tablist" aria-label="Mostrar como">
          {(["table", "board", "list"] as const).map((k) => <button key={k} role="tab" aria-selected={kind === k} class={kind === k ? "on" : ""} onClick={() => edit({ kind: k })}>{{ table: "Tabla", board: "Tablero", list: "Lista" }[k]}</button>)}
        </div>}
        <span class="db-spacer" />
        {!tracker && <button type="button" class="subtle" onClick={() => setPanel(!panel)} aria-expanded={panel}>Filtrar y ordenar{view.filter.length + view.sort.length ? ` · ${view.filter.length + view.sort.length}` : ""}</button>}
        {menu && !tracker && <AddPropertyButton ctx={menu} variant="btn" labelText="+ Columna" />}
        {isMobile() && draft && <button class="subtle" onClick={() => setDraft(null)}>Deshacer cambios</button>}
        {!isMobile() && <RowMenu label={`Opciones de «${db.title}»`} items={[
          !tracker && { label: custom ? "Cerrar ajustes de la base" : "Ajustes de la base", icon: "edit", run: () => setCustom(!custom) },
          { label: "Abrir la nota de la base", icon: "open", run: () => go(`/nota/${path}`) },
          db.views.length > 1 && { label: `Borrar la vista «${saved.name}»`, icon: "trash", danger: true, run: () => void deleteView() },
        ]} />}
      </div>

      {db.warnings.length > 0 && <div class="notice warn" role="status">{db.warnings.map((w) => <div key={w}>{w}</div>)}</div>}
      {custom && menu && <CustomizePanel db={db} view={view} edit={edit} menu={menu} path={path} onClose={() => setCustom(false)} />}
      {panel && <ViewPanel view={view} available={db.available} edit={edit} />}

      {kind === "table" && <Table res={res} view={view} sortBy={sortBy} setCell={setCell} menu={menu} addRow={addRow} onDeleteRow={removeRow} />}
      {kind === "list" && <List res={res} setCell={setCell} menu={menu} addRow={addRow} onDeleteRow={removeRow} />}
      {kind === "habits" && <Habits res={res} view={view} setCell={setCell} addRow={isMobile() ? null : (t) => addRow(t)} />}
      {kind === "progress" && <Progress res={res} view={view} setCell={setCell} />}
      {kind === "board" && <Board res={res} view={view} available={db.available} edit={edit} setCell={setCell} menu={menu} addRow={addRow} onDeleteRow={removeRow} />}
      {boardNeedsAdd && <form class="inline addbar" onSubmit={(e) => { e.preventDefault(); void addRow(); }}>
        <input placeholder="Título de la nueva fila…" value={title} onInput={(e) => setTitle(e.currentTarget.value)} aria-label="Título de la nueva fila" />
        <button class="primary" disabled={!title.trim()}>Añadir</button>
      </form>}
      {!tracker && <p class="muted small">{res.total === 1 ? "1 fila" : `${res.total} filas`}</p>}
    </div>
  );
}
