// Vistas de una base sobre el resultado ya consultado: tabla (con orden y grupos locales), lista y tablero agrupado. Solo consulta.
import { Fragment } from "preact";
import { Cell, isBlankCell } from "./db-cells.tsx";
import { enc, label } from "./db-common.ts";
import { useMedia } from "./hooks.ts";
import type { Result } from "./db-common.ts";
import { draftAbout } from "./kio-draft.ts";
import { optionClass } from "./option-colors.ts";
import { RowMenu, type MenuItem } from "./row-menu.tsx";
import type { Column, ResultRow, View } from "./types.ts";

/* ───────────────────────── vistas ───────────────────────── */

/** Celda compacta compartida por tarjetas del Tablero y filas de Lista. */
function CompactPropCell({ col, row }: { col: Column; row: ResultRow }) {
  if (isBlankCell(row.cells[col.key])) return null;
  return <Cell col={col} row={row} />;
}

const rowItems = (r: ResultRow): MenuItem[] => [
  { label: "Abrir nota", icon: "open", run: () => { location.hash = `/nota/${enc(r.path)}`; } },
  { label: "Preguntar a Kio", icon: "kio", run: () => { draftAbout(r.path); location.hash = "/asistente"; } },
];

/** La cabecera ordena la consulta en curso (ascendente, descendente o sin orden) sin guardar la vista. */
export function Table({ res, view, sortBy }: { res: Result; view: View; sortBy(k: string): void }) {
  const cur = view.sort[0];
  const rowsOf = res.groups ?? [{ key: "", rows: res.rows }];
  return (
    <div class="dbtable">
      <table>
        <thead>
          <tr>
            {res.columns.map((c) => (
              <th key={c.key} aria-sort={cur?.prop === c.key ? (cur.dir === "asc" ? "ascending" : "descending") : "none"}>
                <button type="button" class="th" onClick={() => sortBy(c.key)}>{label(c.key)}{cur?.prop === c.key && <span class="muted">{cur.dir === "asc" ? " ↑" : " ↓"}</span>}</button>
              </th>
            ))}
            <th class="col-more" aria-hidden="true" />
          </tr>
        </thead>
        <tbody>
          {rowsOf.map((g) => (
            <Fragment key={g.key}>
              {res.groups && <tr class="grouprow"><td colSpan={res.columns.length + 1}>{g.key || "Sin valor"} <span class="muted">{g.rows.length}</span></td></tr>}
              {g.rows.map((r) => (
                <tr key={`${g.key}:${r.path}`}>
                  {res.columns.map((c) => <td key={c.key}><Cell col={c} row={r} /></td>)}
                  <td class="col-more"><RowMenu label={`Opciones de «${r.title}»`} items={rowItems(r)} /></td>
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
      {res.rows.length === 0 && <div class="empty">Nada que mostrar con esta vista.</div>}
    </div>
  );
}

export function List({ res }: { res: Result }) {
  const rest = res.columns.filter((c) => c.key !== "title");
  const rowsOf = res.groups ?? [{ key: "", rows: res.rows }];
  return (
    <ul class="dblist">
      {rowsOf.map((g) => (
        <Fragment key={g.key}>
          {res.groups && <li class="grouprow">{g.key || "Sin valor"} <span class="muted">{g.rows.length}</span></li>}
          {g.rows.map((r) => (
            <li key={`${g.key}:${r.path}`}>
              <a href={`#/nota/${enc(r.path)}`}>{r.title}</a>
              <div class="dblist-props">
                {rest.map((c) => <CompactPropCell key={c.key} col={c} row={r} />)}
                <RowMenu label={`Opciones de «${r.title}»`} items={rowItems(r)} />
              </div>
            </li>
          ))}
        </Fragment>
      ))}
      {res.rows.length === 0 && <div class="empty">Nada que mostrar con esta vista.</div>}
    </ul>
  );
}

export function Board({ res, view, available, edit }: {
  res: Result; view: View; available: Column[]; edit(p: Partial<View>): void;
}) {
  const stacked = useMedia("(max-width: 720px)");
  const group = view.group;
  if (!group) {
    const candidates = available.filter((c) => c.type === "select");
    return (
      <div class="empty">
        Elige la propiedad por la que agrupar el tablero.
        <div class="row" style="justify-content:center">
          <select value="" onChange={(e) => e.currentTarget.value && edit({ group: e.currentTarget.value })} aria-label="Agrupar por">
            <option value="">Agrupar por…</option>
            {(candidates.length ? candidates : available).map((c) => <option key={c.key} value={c.key}>{label(c.key)}</option>)}
          </select>
        </div>
      </div>
    );
  }
  const col = available.find((c) => c.key === group);
  const optMap = new Map((col?.options ?? []).map((o) => [o.name, o]));
  const byKey = new Map((res.groups ?? []).map((g) => [g.key, g.rows]));
  // Columnas del tablero: todas las opciones del esquema (aunque estén vacías), luego otros valores presentes y «Sin valor».
  const optionNames = (col?.options ?? []).map((o) => o.name);
  const lanes = [...optionNames, ...[...byKey.keys()].filter((k) => k !== "" && !optionNames.includes(k)), ""];
  const filteredLanes = lanes.filter((l) => l !== "" || (byKey.get(l)?.length ?? 0) > 0);
  const visibleLanes = filteredLanes.length ? filteredLanes : [""];
  const rest = res.columns.filter((c) => c.key !== "title" && c.key !== group);
  const gridCols = Math.max(1, visibleLanes.length);
  return (
    <div class="board" style={stacked ? "grid-template-columns: 1fr" : `grid-template-columns: repeat(${gridCols}, minmax(210px, 1fr))`}>
      {visibleLanes.map((lane) => {
        const items = byKey.get(lane) ?? [];
        const opt = lane ? optMap.get(lane) : undefined;
        return (
          <section key={lane} class="col" aria-label={lane || "Sin valor"}>
            <h2 class="sec">
              {opt?.color ? <span class={`chip ${optionClass(opt.color)}`}>{lane}</span> : <span>{lane || "Sin valor"}</span>}
              {" "}<span class="muted">{items.length}</span>
            </h2>
            {items.map((r) => (
              <article key={r.path} class="kcard">
                <a href={`#/nota/${enc(r.path)}`}>{r.title}</a>
                <RowMenu label={`Opciones de «${r.title}»`} items={rowItems(r)} />
                <div class="meta">
                  {rest.map((c) => <CompactPropCell key={c.key} col={c} row={r} />)}
                </div>
              </article>
            ))}
            {items.length === 0 && <div class="kempty muted small">Vacío</div>}
          </section>
        );
      })}
    </div>
  );
}
