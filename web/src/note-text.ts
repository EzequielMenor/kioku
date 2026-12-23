// Separa el frontmatter del cuerpo de una nota sin cargar CodeMirror (lo usan la ficha lateral y el editor).
const FM_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** Separa el bloque de frontmatter (texto exacto) del cuerpo. */
export function splitNote(text: string): { fm: string; body: string } {
  const bom = text.charCodeAt(0) === 0xfeff ? "﻿" : "";
  const src = bom ? text.slice(1) : text;
  const m = FM_RE.exec(src);
  return m ? { fm: bom + m[0], body: src.slice(m[0].length) } : { fm: bom, body: src };
}
