// Separa el frontmatter del cuerpo de una nota sin cargar CodeMirror (lo usan la ficha lateral y el editor).
const FM_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** Separa el bloque de frontmatter (texto exacto) del cuerpo. */
export function splitNote(text: string): { fm: string; body: string } {
  const bom = text.charCodeAt(0) === 0xfeff ? "﻿" : "";
  const src = bom ? text.slice(1) : text;
  const m = FM_RE.exec(src);
  return m ? { fm: bom + m[0], body: src.slice(m[0].length) } : { fm: bom, body: src };
}

/**
 * Texto de «Aviso» a partir de `due` y `remind`: null si la tarea no tiene aviso, «HH:MM» si se entiende,
 * o «Aviso no válido» si la hora no se entiende o falta una fecha válida (la ficha no lo calla).
 */
export function remindLabel(due: unknown, remind: unknown): string | null {
  if (remind === null || remind === undefined || remind === "") return null;
  const time = typeof remind === "string" ? /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(remind.trim()) : null;
  const date = typeof due === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(due) : null;
  if (!time || !date) return "Aviso no válido";
  const [y, mo, d] = [Number(date[1]), Number(date[2]), Number(date[3])];
  const valid = new Date(y, mo - 1, d);
  if (valid.getFullYear() !== y || valid.getMonth() !== mo - 1 || valid.getDate() !== d) return "Aviso no válido";
  return `${time[1].padStart(2, "0")}:${time[2]}`;
}
