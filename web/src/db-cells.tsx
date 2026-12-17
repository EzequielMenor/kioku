// Celda de una base en modo consulta: muestra el valor de una propiedad de la fila según el tipo de su columna, sin editar.
import { misfit, safeHref } from "./cell-values.ts";
import { enc, READONLY, text } from "./db-common.ts";
import { valueClass } from "./option-colors.ts";
import type { Column, ResultRow } from "./types.ts";

/* ───────────────────────── celdas ───────────────────────── */

function multiList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  return typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : [];
}

const rawText = (v: unknown): string => (typeof v === "object" && v !== null && !Array.isArray(v) ? JSON.stringify(v) : text(v));

/** Muestra una propiedad de la fila como lectura; los valores que no encajan con el tipo se señalan con un aviso. */
export function Cell({ col, row, emptyLabel }: { col: Column; row: ResultRow; emptyLabel?: string }) {
  const v = row.cells[col.key];
  const aria = `${col.key} de «${row.title}»`;
  if (col.key === "title") return <a href={`#/nota/${enc(row.path)}`}>{row.title}</a>;
  if (col.key === "tags") return <>{(Array.isArray(v) ? v : []).map((t) => <span class="chip" key={String(t)}>#{String(t)}</span>)}</>;
  if (col.key === "mtime") return <span class="muted">{typeof v === "number" ? new Date(v).toLocaleDateString("es") : ""}</span>;
  if (READONLY.has(col.key)) return <span class="muted">{text(v)}</span>;
  const why = misfit(col.type, v);
  if (why) {
    const raw = rawText(v);
    return <span class="cell-misfit" title={why} aria-label={`${aria}: «${raw}». ${why}`}><span aria-hidden="true">⚠</span> {raw}</span>;
  }
  switch (col.type) {
    case "checkbox":
      return <span class={`cell-check ${v === true ? "on" : ""}`}>{v === true ? "Sí" : "No"}</span>;
    case "select": {
      const cur = text(v);
      return <span class={`opt-chip cell-chip ${cur ? valueClass(col.options, cur) : "empty"}`}>{cur || emptyLabel || "—"}</span>;
    }
    case "multi": {
      const selected = multiList(v);
      const options = col.options ?? [];
      if (!selected.length) return <span class="muted">{emptyLabel || "—"}</span>;
      return <span class="multi-cell">{selected.map((s) => <span key={s} class={`chip ${valueClass(options, s)}`}>{s}</span>)}</span>;
    }
    case "date":
      return <span>{text(v)}</span>;
    case "number":
      return <span class="num">{text(v)}</span>;
    case "relation":
      return <span>{text(v)}</span>;
    case "url": {
      const value = text(v), href = safeHref(value);
      return <span class="cell-text">{value}{href && <a href={href} target="_blank" rel="noreferrer noopener" aria-label="Abrir enlace">↗</a>}</span>;
    }
    default:
      return <span>{text(v)}</span>;
  }
}

/** Variante compacta para listas y tarjetas: oculta los huecos sin valor y usa etiquetas sencillas. */
export function isBlankCell(v: unknown): boolean {
  return v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);
}
