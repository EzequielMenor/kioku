// JARV-52: una consulta sin operadores tiene que dar exactamente lo mismo (contenido y orden) que la búsqueda anterior.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Index, type NoteType, type SearchHit } from "../src/core/index.ts";
import { plainMarkdown, normKey } from "../src/core/markdown.ts";
import { Vault } from "../src/core/vault.ts";
import { tmpVault } from "./helpers.ts";

const OLD_STOPWORDS = new Set(("a al algo algún alguna algunas algunos ante como cómo con cual cuál cuales cuáles cuando cuándo cuanto cuánto cuanta cuánta " +
  "cuantos cuántos cuantas cuántas de del desde donde dónde e el él ella ellas ellos en entre era es esa ese eso esta está este esto estos estas " +
  "fue ha han hay la las le les lo los me mi mí mis muy nos o os para pero por que qué quien quién se sea ser si sí sin sobre soy su sus " +
  "también te tengo tiene tienen tu tú tus un una uno unos unas y ya yo").split(" "));
const OLD_NORM_STOPWORDS = new Set([...OLD_STOPWORDS].map((w) => normKey(w)));

function oldFtsQuery(ix: Index, match: string, limit: number, cols?: string[], paths?: string): SearchHit[] {
  const colFilter = cols ? `{${cols.join(" ")}} : ` : "";
  const pathFilter = paths ? " AND n.path IN (SELECT value FROM json_each(?))" : "";
  try {
    const rows = ix.db
      .prepare(
        `SELECT n.path, n.title, n.type, snippet(notes_fts, 1, '«', '»', '…', 14) AS snip, bm25(notes_fts, 10.0, 1.0, 5.0) AS rank
         FROM notes_fts JOIN notes n ON n.rid = notes_fts.rowid
         WHERE notes_fts MATCH ?${pathFilter} ORDER BY rank LIMIT ?`,
      )
      .all(colFilter + match, ...(paths ? [paths] : []), limit) as { path: string; title: string; type: NoteType; snip: string; rank: number }[];
    return rows.map((r) => ({ path: r.path, title: r.title, type: r.type, snippet: plainMarkdown(r.snip), kind: "content", score: -r.rank }));
  } catch {
    return [];
  }
}

function oldSearch(ix: Index, query: string, limit = 20, paths?: ReadonlySet<string>): SearchHit[] {
  const q = query.trim();
  if (!q) return [];
  const qk = normKey(q);
  const all = q.match(/[\p{L}\p{N}_]+/gu) ?? [];
  const meaningful = all.filter((t) => t.length > 1 && !OLD_NORM_STOPWORDS.has(normKey(t)));
  const out = new Map<string, SearchHit>();
  const pathFilter = paths && JSON.stringify([...paths]);
  const titles = (ix.db.prepare("SELECT path,title,type FROM notes").all() as { path: string; title: string; type: NoteType }[])
    .map((r) => ({ ...r, key: normKey(r.title) }));
  for (const t of titles) {
    if (paths && !paths.has(t.path)) continue;
    const s = meaningful.length ? fuzzyScore(qk, t.key) : t.key.includes(qk) ? 1 : 0;
    if (s > 0) {
      const body = plainMarkdown((ix.db.prepare("SELECT substr(body,1,1000) b FROM notes WHERE path=?").get(t.path) as { b: string }).b);
      out.set(t.path, { path: t.path, title: t.title, type: t.type, snippet: body.length > 140 ? body.slice(0, 139).trimEnd() + "…" : body, kind: "title", score: 1000 + s });
    }
  }
  if (!meaningful.length) return [...out.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  const match = meaningful.map((t) => `"${t}"*`).join(" ");
  for (const h of oldFtsQuery(ix, match, limit, undefined, pathFilter)) if (!out.has(h.path)) out.set(h.path, h);
  if (meaningful.length > 1 && out.size < limit) {
    for (const h of oldFtsQuery(ix, meaningful.map((t) => `"${t}"*`).join(" OR "), limit, undefined, pathFilter)) {
      if (!out.has(h.path)) out.set(h.path, { ...h, score: h.score - 1000 });
    }
  }
  return [...out.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

function fuzzyScore(q: string, target: string): number {
  if (!q) return 0;
  if (target === q) return 100;
  if (target.startsWith(q)) return 80 - Math.min(20, target.length - q.length);
  if (target.split(" ").some((w) => w.startsWith(q))) return 60;
  if (target.includes(q)) return 50;
  if (q.length < 3) return 0;
  let ti = 0, gaps = 0, last = -1;
  for (const ch of q) {
    const idx = target.indexOf(ch, ti);
    if (idx < 0) return 0;
    if (last >= 0) gaps += idx - last - 1;
    last = idx;
    ti = idx + 1;
  }
  const s = 30 - gaps;
  return s > 5 ? s : 0;
}

const FILES: Record<string, string> = {
  "Notas/Reunión Café.md": "---\ntype: note\naliases: [Encuentro]\n---\n# Reunión Café\nPresupuesto del jardín y canción de la mañana. [[Proyectos/Alfa]]\n",
  "Notas/REUNIÓN.md": "---\ntype: note\ntitle: Reunión\n---\n# Otra\nHabla de REUNIÓN en mayúsculas y de informe cliente. https://ejemplo.com/ruta a las 10:30.\n",
  "Notas/Otra/Reunión.md": "---\ntype: note\ntitle: Reunión\n---\n# Duplicado\nMismo título duplicado con presupuesto, jardín y reunión.\n",
  "Notas/C++ moderno.md": "---\ntype: note\n---\n# C++ moderno\nPunteros y plantillas.\n",
  "Notas/Árbol Ñandú.md": "---\ntype: note\n---\n# Árbol Ñandú\nBúsqueda con acentos: canción, jardín, mañana.\n",
  "Notas/Plural.md": "---\ntype: note\n---\n# Capítulos\nMuchos capítulos y palabras.\n",
  "Privado/Secreto.md": "---\ntype: note\naliases: [Reunión privada]\n---\n# Secreto privado\nREUNIÓN privada con presupuesto y jardín.\n",
  "Proyectos/Alfa.md": "---\ntype: project\nstatus: active\n---\n# Alfa\nProyecto con reunión.\n",
  "Tareas/Tarea Alfa uno.md": "---\ntype: task\nstatus: todo\nproject: \"[[Proyectos/Alfa]]\"\ndue: 2026-10-26\npriority: 1\n---\n# Tarea Alfa uno\nCuerpo con reunión.\n",
  "Recursos/Lectura.md": "---\ntype: resource\ntags: [cocina]\n---\n# Lectura\nReseña con acentos y presupuesto.\n",
};

test("diferencial: sin operadores, búsqueda y límites dan exactamente lo mismo que antes", async () => {
  const { root, cleanup } = tmpVault(FILES);
  const ix = new Index(":memory:");
  try {
    await ix.sync(new Vault(root));
    const allPaths = ix.listNotes({ limit: 100 }).map((n) => n.path);
    const visible = new Set(allPaths.filter((p) => !p.startsWith("Privado/")));
    const queries = [
      "reunión", "reunion", "REUNIÓN", "reu", "Reunión", "canción", "cancion", "jardín", "arbol nandu", "árbol ñandú",
      "presupuesto jardín", "informe cliente", "C++", "de la", "Café", "privada", "z", "zzzz", "   ", "a", "ab", "Encuentro",
      "Tarea Alfa", "https://ejemplo.com/ruta", "10:30", "https://ejemplo.com", "capítulo", "capítulos", "¿qué es?", "<b>hola</b>",
    ];
    for (const q of queries) {
      for (const limit of [1, 5, 20]) {
        assert.deepEqual(ix.search(q, limit), oldSearch(ix, q, limit), `sin filtro · «${q}» · ${limit}`);
        assert.deepEqual(ix.search(q, limit, visible), oldSearch(ix, q, limit, visible), `rutas visibles · «${q}» · ${limit}`);
      }
      assert.deepEqual(ix.search(q, 20, new Set()), oldSearch(ix, q, 20, new Set()), `sin rutas · «${q}»`);
    }
    // Un espacio inicial o final no cambia nada; y las comillas no son operador si no forman frase.
    assert.deepEqual(ix.search("  reunión  "), oldSearch(ix, "  reunión  "));
  } finally { ix.close(); cleanup(); }
});
