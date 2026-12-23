// JARV-23: búsqueda, Hoy y Calendario nuevos tienen que dar exactamente el mismo contenido y orden que los antiguos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, utimesSync } from "node:fs";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { fuzzyScore, Index, type NoteType, type SearchHit } from "../src/core/index.ts";
import { plainMarkdown, normKey } from "../src/core/markdown.ts";
import { addDays, localDate } from "../src/core/dates.ts";
import { taskEstimate, type CalendarItem } from "../src/core/calendar.ts";
import { tmpVault } from "./helpers.ts";

/* ---------- implementaciones antiguas, guardadas aquí como referencia ---------- */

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

function oldSuggestLinks(ix: Index, query: string, limit = 8): { path: string; title: string; type: NoteType }[] {
  const qk = normKey(query);
  const titles = (ix.db.prepare("SELECT path,title,type FROM notes").all() as { path: string; title: string; type: NoteType }[])
    .map((r) => ({ ...r, key: normKey(r.title) }));
  return titles
    .map((t) => ({ t, s: qk ? fuzzyScore(qk, t.key) : 1 }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.t.title.localeCompare(b.t.title))
    .slice(0, limit)
    .map((x) => ({ path: x.t.path, title: x.t.title, type: x.t.type }));
}

function oldProjectLastTouch(j: Kioku, projectPath: string): string | null {
  const p = j.index.getNote(projectPath);
  if (!p) return null;
  let last = new Date(p.mtime).toISOString();
  for (const t of j.index.tasks({ projectPath })) {
    const iso = new Date(t.mtime).toISOString();
    if (iso > last) last = iso;
  }
  for (const e of j.index.events({ limit: 500 })) {
    if (e.data.project === projectPath && e.ts > last) last = e.ts;
  }
  return last;
}

function compareSuggestions(a: { score: number; task: { due: string | null; title: string } }, b: { score: number; task: { due: string | null; title: string } }): number {
  return (
    b.score - a.score ||
    (a.task.due ?? "9999").localeCompare(b.task.due ?? "9999") ||
    a.task.title.localeCompare(b.task.title)
  );
}

async function oldToday(j: Kioku) {
  const date = j.today_();
  const focus = j.focusState();
  const projects = j.index.listNotes({ type: "project", limit: 500 }).filter((p) => {
    const status = j.index.getNote(p.path)!.fm.status;
    return !status || status === "active";
  });
  const cutoff = addDays(date, -2);
  const hot = new Set<string>();
  const touch = new Map<string, string>();
  for (const p of projects) {
    const t = oldProjectLastTouch(j, p.path);
    if (t) touch.set(p.path, t);
    if (t && localDate(new Date(t)) >= cutoff) hot.add(p.path);
  }
  const dayFocus = await j.dayFocusPaths(date);
  const open = j.index.tasks({ status: ["todo", "doing"] }).filter((t) => {
    const f = j.focusState();
    return !(!!t.focus && f.active && t.focus === f.id);
  });
  const ranked = open
    .filter((t) => (t.due !== null && t.due <= date) || dayFocus.has(t.path))
    .map((t) => {
      let score = 0;
      const reasons: string[] = [];
      if (t.due) {
        const d = Math.round((Date.parse(`${t.due}T00:00`) - Date.parse(`${date}T00:00`)) / 86_400_000);
        if (d < 0) { score += 100; reasons.push(d === -1 ? "venció ayer" : `venció hace ${-d} días`); }
        else if (d === 0) { score += 80; reasons.push("vence hoy"); }
        else if (d <= 3) { score += 40; reasons.push(d === 1 ? "vence mañana" : `vence en ${d} días`); }
        else if (d <= 7) { score += 15; reasons.push("vence esta semana"); }
      }
      if (t.status === "doing") { score += 60; reasons.push("ya la empezaste"); }
      if (dayFocus.has(t.path)) { score += 50; reasons.push("la elegiste como foco de hoy"); }
      if (t.projectPath && hot.has(t.projectPath)) { score += 20; reasons.push("proyecto con actividad reciente"); }
      if (t.priority === 1) { score += 30; reasons.push("prioridad alta"); }
      else if (t.priority === 2) { score += 15; reasons.push("prioridad media"); }
      return { task: t, score, reasons };
    })
    .sort(compareSuggestions);
  const resume = projects
    .sort((a, b) => (touch.get(b.path) ?? "").localeCompare(touch.get(a.path) ?? ""))
    .slice(0, 3)
    .map((p) => j.resume(p.path)!)
    .filter(Boolean);
  const inbox = j.inbox();
  return {
    date, focus,
    suggestion: ranked[0] ?? null,
    alternatives: ranked.slice(1, 3),
    resume,
    inbox: { count: inbox.length, items: inbox.slice(0, 3).map((n) => ({ path: n.path, title: n.title })) },
    overdue: open.filter((t) => t.due && t.due < date).length,
    proposals: (await j.proposals.list("pending")).length,
  };
}

function oldCalendarRange(j: Kioku, from: string, to: string) {
  const cal = j.calendar as any;
  const items: CalendarItem[] = [], invalid: { path: string }[] = [];
  for (const note of j.index.noteRows()) {
    if (note.type !== "block") continue;
    try {
      const b = cal.item(note.path);
      if (b.start < addDays(to, 1) + "T00:00" && b.end > from + "T00:00") items.push(b);
    } catch { invalid.push({ path: note.path }); }
  }
  const tasks = j.index.tasks({ status: ["todo", "doing"] }).map((t) => {
    const note = j.index.getNote(t.path);
    return { ...t, estimate: taskEstimate(note?.fm.estimate), hash: note?.hash ?? "" };
  });
  return { items: items.sort((a, b) => a.start.localeCompare(b.start) || a.path.localeCompare(b.path)), tasks, invalid, now: cal.now().toISOString() };
}

/* ---------- bóveda sintética ---------- */

const FILES: Record<string, string> = {
  "Notas/Reunión Café.md": "---\ntype: note\naliases: [Encuentro]\n---\n# Reunión Café\nPresupuesto del jardín y canción de la mañana. [[Proyectos/Alfa]]\n",
  "Notas/REUNIÓN.md": "---\ntype: note\ntitle: Reunión\n---\n# Otra\nHabla de REUNIÓN en mayúsculas y de informe cliente.\n",
  "Notas/Otra/Reunión.md": "---\ntype: note\ntitle: Reunión\n---\n# Duplicado\nMismo título duplicado con presupuesto, jardín y reunión.\n",
  "Notas/C++ moderno.md": "---\ntype: note\n---\n# C++ moderno\nPunteros y plantillas.\n",
  "Notas/Árbol Ñandú.md": "---\ntype: note\n---\n# Árbol Ñandú\nBúsqueda con acentos: canción, jardín, mañana.\n",
  "Notas/Larga.md": `---\ntype: note\ntitle: Larga\n---\n# Larga\n${"palabra ".repeat(180)}reunión al final\n`,
  "Privado/Secreto.md": "---\ntype: note\naliases: [Reunión privada]\n---\n# Secreto privado\nREUNIÓN privada con presupuesto y jardín.\n",
  "Proyectos/Alfa.md": "---\ntype: project\nstatus: active\n---\n# Alfa\nProyecto con evento reciente.\n",
  "Proyectos/Beta.md": "---\ntype: project\nstatus: active\n---\n# Beta\nProyecto sin actividad.\n",
  "Proyectos/Gamma.md": "---\ntype: project\nstatus: active\n---\n# Gamma\nProyecto con una tarea reciente.\n",
  "Proyectos/Delta.md": "---\ntype: project\nstatus: active\n---\n# Delta\nSolo tiene un evento viejo fuera de los últimos 500.\n",
  "Proyectos/Pausado.md": "---\ntype: project\nstatus: paused\n---\n# Pausado\nNo entra en Hoy.\n",
  "Tareas/Tarea Alfa uno.md": "---\ntype: task\nstatus: todo\nproject: \"[[Proyectos/Alfa]]\"\ndue: 2026-10-26\npriority: 1\nestimate: 45\n---\n# Tarea Alfa uno\nCuerpo con reunión.\n",
  "Tareas/Tarea Alfa dos.md": "---\ntype: task\nstatus: doing\nproject: \"[[Proyectos/Alfa]]\"\ndue: 2026-10-27\n---\n# Tarea Alfa dos\nOtra cosa.\n",
  "Tareas/Tarea Gamma.md": "---\ntype: task\nstatus: todo\nproject: \"[[Proyectos/Gamma]]\"\ndue: 2026-10-25\n---\n# Tarea Gamma\nTarea vencida.\n",
  "Tareas/Sin proyecto.md": "---\ntype: task\nstatus: todo\ndue: 2026-10-26\n---\n# Sin proyecto\nPara hoy.\n",
  "Tareas/Hecha.md": "---\ntype: task\nstatus: done\nproject: \"[[Proyectos/Alfa]]\"\n---\n# Hecha\nYa está.\n",
  "Calendario/cruce-001.md": "---\ntype: block\ntitle: Cruza medianoche\nkind: block\nstart: 2026-10-28T23:00\nend: 2026-10-29T01:00\ntask: \"[[Tareas/Tarea Alfa uno]]\"\nproject: \"[[Proyectos/Alfa]]\"\n---\n# Cruza medianoche\n",
  "Calendario/cruce-002.md": "---\ntype: block\ntitle: Evento cruza medianoche\nkind: event\nstart: 2026-10-28T22:30\nend: 2026-10-29T00:30\n---\n# Evento cruza medianoche\n",
  "Calendario/fuera-003.md": "---\ntype: block\ntitle: Fuera de rango\nkind: block\nstart: 2026-11-10T10:00\nend: 2026-11-10T11:00\n---\n# Fuera de rango\n",
  "Calendario/malo-004.md": "---\ntype: block\ntitle: Fin antes\nkind: block\nstart: 2026-10-28T12:00\nend: 2026-10-28T11:00\n---\n# Malo\n",
  "Calendario/malo-005.md": "---\ntype: block\ntitle: Evento terminado\nkind: event\nstart: 2026-10-28T12:00\nend: 2026-10-28T13:00\ndone_at: 2026-10-28T12:30:00.000Z\n---\n# Malo\n",
  "Calendario/malo-006.md": "---\ntype: block\ntitle: Fecha imposible\nkind: block\nstart: 2026-02-30T10:00\nend: 2026-02-30T11:00\n---\n# Malo\n",
  "Bases/Tareas.md": "---\ntype: database\nsource:\n  type: task\nviews:\n  - name: Tabla\n    kind: table\n    columns: [title]\n---\n# Tareas\n",
  "Bases/Lecturas.md": "---\ntype: database\nsource:\n  folder: Recursos/\nviews:\n  - name: Tabla\n    kind: table\n    columns: [title]\n---\n# Lecturas\n",
  "Recursos/Lectura Café.md": "---\ntype: resource\ntags: [cocina]\n---\n# Lectura Café\nReseña con acentos y presupuesto.\n",
  "Bandeja/Idea.md": "---\ntype: capture\n---\n# Idea\nReunión pendiente y jardín.\n",
};

function logLines(): string {
  const rows: Record<string, unknown>[] = [];
  // 518 eventos de fondo + uno reciente de Alfa + uno viejo de Delta: el viejo queda fuera de los últimos 500.
  for (let i = 0; i < 518; i++) {
    const ts = new Date(2026, 9, 1, 0, 0, 0).getTime() + i * 60_000;
    rows.push({ ts: new Date(ts).toISOString(), kind: i % 2 ? "note.open" : "task.status", path: "Notas/Reunión Café.md", data: i % 50 === 0 ? { project: "Proyectos/Gamma.md" } : {} });
  }
  rows.push({ ts: new Date(2026, 9, 25, 12, 0, 0).toISOString(), kind: "note.edit", path: "Proyectos/Alfa.md", data: { project: "Proyectos/Alfa.md" } });
  rows.push({ ts: new Date(2024, 0, 1, 12, 0, 0).toISOString(), kind: "note.edit", path: "Proyectos/Delta.md", data: { project: "Proyectos/Delta.md" } });
  return rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
}

async function syntheticKioku(): Promise<{ root: string; cleanup: () => void; j: Kioku }> {
  const files = { ...FILES, ".kioku/log/2026-10.jsonl": logLines() };
  const { root, cleanup } = tmpVault(files);
  const rotate = (rel: string, date: Date) => utimesSync(path.join(root, rel), date, date);
  rotate("Proyectos/Alfa.md", new Date(2026, 8, 1, 12));
  rotate("Proyectos/Beta.md", new Date(2026, 9, 20, 12));
  rotate("Proyectos/Gamma.md", new Date(2026, 9, 1, 12));
  rotate("Proyectos/Delta.md", new Date(2026, 9, 1, 12));
  rotate("Proyectos/Pausado.md", new Date(2026, 9, 25, 12));
  rotate("Tareas/Tarea Alfa uno.md", new Date(2026, 9, 10, 12));
  rotate("Tareas/Tarea Alfa dos.md", new Date(2026, 8, 15, 12));
  rotate("Tareas/Tarea Gamma.md", new Date(2026, 9, 26, 8));
  rotate("Tareas/Sin proyecto.md", new Date(2026, 8, 20, 12));
  const j = await Kioku.open({ root, now: () => new Date(2026, 9, 26, 12, 0, 0) });
  return { root, cleanup, j };
}

test("diferencial: búsqueda, sugerencias, Hoy, última actividad y Calendario dan lo mismo que antes", async () => {
  const { j, cleanup } = await syntheticKioku();
  try {
    const allPaths = j.index.listNotes({ limit: 10_000 }).map((n) => n.path);
    // Como el móvil: la carpeta privada y Recursos no entran en el conjunto de rutas visibles.
    const visible = new Set(allPaths.filter((p) => !p.startsWith("Privado/") && !p.startsWith("Recursos/")));
    const queries = [
      "reunión", "reunion", "REUNIÓN", "reu", "Reunión", "canción", "cancion", "jardín", "arbol nandu", "árbol ñandú",
      "presupuesto jardín", "informe cliente", "C++", "de la", "Café", "privada", "z", "zzzz", "   ", "a", "ab", "Encuentro",
      "Tarea Alfa", "evento cruza",
    ];
    for (const q of queries) {
      for (const limit of [1, 5, 20]) {
        assert.deepEqual(j.index.search(q, limit), oldSearch(j.index, q, limit), `sin filtro · «${q}» · ${limit}`);
        assert.deepEqual(j.index.search(q, limit, visible), oldSearch(j.index, q, limit, visible), `rutas visibles · «${q}» · ${limit}`);
      }
      assert.deepEqual(j.index.search(q, 20, new Set()), oldSearch(j.index, q, 20, new Set()), `sin rutas · «${q}»`);
    }
    assert.ok(j.index.search("privada", 20, visible).every((h) => !h.path.startsWith("Privado/")), "el filtro de privacidad no deja pasar la nota privada");
    assert.deepEqual(j.index.search("privada"), oldSearch(j.index, "privada"), "sin filtro de rutas, como el escritorio");

    for (const q of ["", "reun", "Reunión", "r", "arquit", "zz", "C++", "Café"]) {
      for (const limit of [3, 8, 50]) {
        assert.deepEqual(j.index.suggestLinks(q, limit), oldSuggestLinks(j.index, q, limit), `sugerencias · «${q}» · ${limit}`);
      }
    }

    const projectPaths = [
      ...allPaths.filter((p) => p.startsWith("Proyectos/")),
      "No/Existe.md",
      "Notas/Reunión Café.md",
    ];
    for (const p of projectPaths) {
      assert.equal(j.projectLastTouch(p), oldProjectLastTouch(j, p), `última actividad · ${p}`);
    }
    assert.deepEqual(await j.today(), await oldToday(j), "Hoy");
    assert.deepEqual(j.resume("Proyectos/Alfa.md"), (await oldToday(j)).resume.find((r) => r.project.path === "Proyectos/Alfa.md") ?? j.resume("Proyectos/Alfa.md"));

    for (const [from, to] of [
      ["2026-10-27", "2026-10-27"],
      ["2026-10-28", "2026-10-28"],
      ["2026-10-29", "2026-10-29"],
      ["2026-10-28", "2026-10-29"],
      ["2026-10-01", "2026-10-31"],
      ["2026-11-01", "2026-11-30"],
    ] as const) {
      assert.deepEqual(j.calendar.range(from, to), oldCalendarRange(j, from, to), `Calendario · ${from}..${to}`);
    }
    const crossing = j.calendar.range("2026-10-29", "2026-10-29").items.map((i) => i.path).sort();
    assert.deepEqual(crossing, ["Calendario/cruce-001.md", "Calendario/cruce-002.md"], "los bloques que cruzan medianoche aparecen el día siguiente");
    assert.equal(j.calendar.range("2026-10-28", "2026-10-28").items.length, 2, "y también el día en que empiezan");
    assert.equal(j.calendar.range("2026-10-28", "2026-10-28").invalid.length, 3, "los bloques inválidos se avisan");
  } finally {
    j.close();
    cleanup();
  }
});

test("migración: una base v2 existente gana el título normalizado y el índice de bloques sin reconstruirse", () => {
  const { root, cleanup } = tmpVault();
  const dbPath = path.join(root, ".kioku", "index.db");
  mkdirSync(path.dirname(dbPath), { recursive: true });
  const oldDdl = `
    CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE notes(
      rid INTEGER PRIMARY KEY, path TEXT UNIQUE NOT NULL, uid TEXT, type TEXT NOT NULL, title TEXT NOT NULL,
      mtime REAL NOT NULL, size INTEGER NOT NULL, hash TEXT NOT NULL, body TEXT NOT NULL,
      fm_json TEXT NOT NULL, fm_error INTEGER NOT NULL DEFAULT 0, tags_json TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE links(src TEXT NOT NULL, dst_raw TEXT NOT NULL, dst_key TEXT NOT NULL, dst_path TEXT, anchor TEXT, alias TEXT, embed INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE names(key TEXT NOT NULL, path TEXT NOT NULL, rank INTEGER NOT NULL);
    CREATE TABLE tags(path TEXT NOT NULL, tag TEXT NOT NULL);
    CREATE TABLE tasks(path TEXT PRIMARY KEY, status TEXT NOT NULL, project_key TEXT, project_path TEXT, due TEXT, priority INTEGER, done_at TEXT, focus TEXT);
    CREATE TABLE events(id INTEGER PRIMARY KEY, ts TEXT NOT NULL, kind TEXT NOT NULL, path TEXT, data TEXT NOT NULL DEFAULT '{}');
    CREATE VIRTUAL TABLE notes_fts USING fts5(title, body, tags, tokenize = 'unicode61 remove_diacritics 2');
  `;
  const db = new DatabaseSync(dbPath);
  db.exec(oldDdl);
  db.prepare("INSERT INTO meta(key,value) VALUES('schema_version','2')").run();
  const ins = db.prepare("INSERT INTO notes(path,uid,type,title,mtime,size,hash,body,fm_json,fm_error,tags_json) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
  ins.run("Notas/Reunión.md", null, "note", "Reunión", Date.parse("2026-10-20T12:00:00Z"), 40, "h1", "# Reunión\nPresupuesto café", '{"type":"note"}', 0, "[]");
  ins.run("Calendario/cruce-001.md", null, "block", "Cruce", Date.parse("2026-10-20T12:00:00Z"), 10, "h2", "", JSON.stringify({ type: "block", title: "Cruce", kind: "block", start: "2026-10-28T23:00", end: "2026-10-29T01:00" }), 0, "[]");
  ins.run("Calendario/malo-002.md", null, "block", "Malo", Date.parse("2026-10-20T12:00:00Z"), 10, "h3", "", JSON.stringify({ type: "block", title: "Malo", kind: "block", start: "2026-10-28T12:00", end: "2026-10-28T11:00" }), 0, "[]");
  ins.run("Calendario/fuera-003.md", null, "block", "Fuera", Date.parse("2026-10-20T12:00:00Z"), 10, "h4", "", JSON.stringify({ type: "block", title: "Fuera", kind: "block", start: "2026-11-10T10:00", end: "2026-11-10T11:00" }), 0, "[]");
  const fts = db.prepare("INSERT INTO notes_fts(rowid,title,body,tags) SELECT rid,title,body,tags_json FROM notes WHERE path=?");
  for (const rel of ["Notas/Reunión.md", "Calendario/cruce-001.md", "Calendario/malo-002.md", "Calendario/fuera-003.md"]) fts.run(rel);
  // Lo que deja volver a una versión anterior: vacía las notas, pero no conoce la tabla de bloques.
  db.exec("CREATE TABLE blocks(path TEXT PRIMARY KEY, start_at TEXT, end_at TEXT, valid INTEGER NOT NULL DEFAULT 0)");
  db.prepare("INSERT INTO blocks VALUES('Calendario/borrado.md','2026-10-29T09:00','2026-10-29T10:00',1)").run();
  db.close();

  const ix = new Index(dbPath);
  try {
    const cols = (ix.db.prepare("PRAGMA table_info(notes)").all() as { name: string }[]).map((c) => c.name);
    assert.ok(cols.includes("title_key"), "la columna title_key se añade a la base existente");
    const ver = ix.db.prepare("SELECT value FROM meta WHERE key='schema_version'").get() as { value: string };
    assert.equal(ver.value, "3");
    const hit = ix.search("reunion")[0];
    assert.equal(hit?.path, "Notas/Reunión.md");
    assert.equal(hit?.kind, "title");
    assert.equal(hit?.snippet, "Reunión Presupuesto café");
    assert.equal(ix.search("presupuesto")[0]?.path, "Notas/Reunión.md", "el FTS existente sigue disponible");
    assert.deepEqual(ix.blockRange("2026-10-29T00:00", "2026-10-30T00:00"), [
      { path: "Calendario/cruce-001.md", valid: true },
      { path: "Calendario/malo-002.md", valid: false },
    ]);
  } finally {
    ix.close();
    cleanup();
  }
});
