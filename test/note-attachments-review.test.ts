// Revisión JARV-49: privacidad de búsqueda móvil, huérfanos conservadores, restauración de adjuntos,
// rutas desde la raíz, migración/refs tardías/arranque en segundo plano, reintentos y enlaces alternativos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, promises as fsp, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { markdownAttachmentLink } from "../src/core/attachment-links.ts";
import { hashText } from "../src/core/vault.ts";
import { normKey, parseNote } from "../src/core/markdown.ts";
import { UndoStore } from "../src/assistant/undo.ts";
import { AssistantTools } from "../src/assistant/tools.ts";
import { SessionRegistry } from "../src/assistant/session.ts";
import type { Extractor } from "../src/assistant/attachments.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "c".repeat(64);
const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a0000", "hex"), Buffer.from("imagen")]);
const PNG2 = Buffer.concat([Buffer.from("89504e470d0a1a0a0000", "hex"), Buffer.from("imagen visible")]);
const PNG3 = Buffer.concat([Buffer.from("89504e470d0a1a0a0000", "hex"), Buffer.from("imagen nombre")]);
const PDF = Buffer.from("%PDF-1.7\nprueba\n");

type Opts = { files?: Record<string, string>; rootFiles?: Record<string, Buffer>; extract?: Extractor | null; mobileExclude?: string[] };

async function setup(opts: Opts = {}) {
  const { root, cleanup } = tmpVault(opts.files ?? {});
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  for (const [rel, data] of Object.entries(opts.rootFiles ?? {})) {
    const full = path.join(root, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, data);
  }
  writeFileSync(path.join(root, ".kioku", "mobile.json"), JSON.stringify({ exclude: opts.mobileExclude ?? ["Privado/"] }));
  const j = await Kioku.open({ root, ...(opts.extract !== undefined ? { extractAttachment: opts.extract } : {}) });
  const srv = await startServer(j, { port: 0, webDir: root, key: KEY });
  const mk = loadOrCreateMobileKey(root);
  const get = async (route: string, key: string | null = KEY) => {
    const r = await fetch(`${srv.url}${route}`, { headers: key ? { "x-kioku-key": key } : {} });
    const data = Buffer.from(await r.arrayBuffer());
    const text = r.headers.get("content-type")?.includes("json") ? data.toString("utf8") : "";
    return { status: r.status, headers: r.headers, data, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() as any };
  };
  const post = async (route: string, body: unknown, key: string | null = KEY) => {
    const r = await fetch(`${srv.url}${route}`, { method: "POST", headers: { "content-type": "application/json", ...(key ? { "x-kioku-key": key } : {}) }, body: JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() as any };
  };
  const done = async () => { await srv.close(); j.close(); cleanup(); };
  return { j, srv, root, mk, get, post, done };
}

test("1 privacidad: el texto de un adjunto privado no sale en búsqueda móvil, Kio móvil ni ?name=; el extracto dice adjunto", async () => {
  const extract: Extractor = async (file) => ({
    text: file.includes("secreta.png") ? "PALABRASECRETA4521 desde el adjunto"
      : file.includes("visible.png") ? "TEXTOVISIBLE7777 desde el adjunto"
      : "OTROTEXTO3333",
  });
  const s = await setup({ extract });
  try {
    // Adjunto en carpeta privada enlazado por una nota pública.
    mkdirSync(path.join(s.root, "Privado"), { recursive: true });
    writeFileSync(path.join(s.root, "Privado/secreta.png"), PNG);
    const pub = await s.j.createNote({ title: "Pública", folder: "Notas", body: "![Foto](../Privado/secreta.png)\n" });
    assert.equal(pub.path, "Notas/Pública.md");
    await s.j.waitForAttachmentIndexing();
    // El escritorio sí lo encuentra (control positivo).
    assert.ok((await s.get("/api/search?q=PALABRASECRETA4521")).json.some((h: any) => h.path === pub.path));
    // El móvil no lo encuentra ni en /api/search ni en la búsqueda filtrada.
    assert.deepEqual((await s.get("/api/search?q=PALABRASECRETA4521", s.mk)).json, []);
    assert.deepEqual((await s.get("/api/search/filtered?collection=notes&q=PALABRASECRETA4521", s.mk)).json, []);
    // Kio desde el móvil tampoco lo devuelve.
    const tools = new AssistantTools(s.j, new UndoStore(s.j));
    const sess = new SessionRegistry().open("mobile", "scope");
    const tool = await tools.call(sess, "search", { query: "PALABRASECRETA4521" }, ["Privado/"]);
    assert.equal(tool.isError, undefined);
    assert.equal(tool.text.includes("PALABRASECRETA4521"), false, "Kio móvil no ve texto de un adjunto privado");

    // Adjunto visible: el extracto debe decir que viene de un adjunto.
    const up = await s.j.addAttachment(PNG2, "visible.png");
    const visible = await s.j.createNote({ title: "Visible", folder: "Notas", body: markdownAttachmentLink("Notas/Visible.md", up.path, "Visible") });
    await s.j.waitForAttachmentIndexing();
    const hits = (await s.get("/api/search?q=TEXTOVISIBLE7777", s.mk)).json as any[];
    const hit = hits.find((h) => h.path === visible.path);
    assert.ok(hit, JSON.stringify(hits));
    assert.match(hit.snippet, /adjunto/i, "el extracto identifica que el texto viene de un adjunto");
    assert.match(hit.snippet.toLowerCase(), /textovisible7777/);

    // ?name= en el móvil resuelve solo entre lo visible (no elige el archivo privado más corto).
    mkdirSync(path.join(s.root, "Notas/sub"), { recursive: true });
    writeFileSync(path.join(s.root, "Notas/sub/compartida.png"), PNG3);
    const pubName = await s.j.createNote({ title: "Con nombre", folder: "Notas", body: "![x](sub/compartida.png)\n" });
    writeFileSync(path.join(s.root, "Privado/compartida.png"), PDF); // el privado es más corto si se mira todo el vault
    // Enlazar el privado también en una nota privada para que exista en el índice.
    await s.j.createNote({ title: "Privada nombre", folder: "Privado", body: "![y](../Privado/compartida.png)\n" });
    const byName = await s.get("/api/attachment?name=compartida.png", s.mk);
    assert.equal(byName.status, 200, "debe resolver al visible, no al privado");
    assert.equal(byName.data.equals(PNG3), true);
    assert.equal(pubName.path, "Notas/Con nombre.md");

    // Si Adjuntos/ es privada, el móvil tampoco ve su texto aunque la nota sea pública.
    await s.j.vault.writeInternal("mobile.json", JSON.stringify({ exclude: ["Privado/", "Adjuntos/"] }));
    assert.deepEqual((await s.get("/api/search?q=TEXTOVISIBLE7777", s.mk)).json, []);
  } finally { await s.done(); }
});

test("2 huérfanos conservadores: no se mueve si el nombre aparece en código, HTML, referencias, frontmatter o .canvas", async () => {
  const s = await setup();
  try {
    const patterns: { name: string; key: string; make: (base: string, rel: string) => { path: string; text: string } }[] = [
      { name: "code", key: "code.png", make: (_b, rel) => ({ path: "Notas/Otra code.md", text: `\`\`\`md\n![x](${rel})\n\`\`\`\n` }) },
      { name: "html", key: "html.png", make: (_b, rel) => ({ path: "Notas/Otra html.md", text: `<img src="${rel}">\n` }) },
      { name: "ref", key: "ref.png", make: (_b, rel) => ({ path: "Notas/Otra ref.md", text: `![x][foto]\n\n[foto]: ${rel}\n` }) },
      { name: "front", key: "front.png", make: (b) => ({ path: "Notas/Otra front.md", text: `---\ncover: ../Adjuntos/${b}\n---\nportada\n` }) },
      { name: "canvas", key: "canvas.png", make: (b) => ({ path: "Mapa.canvas", text: JSON.stringify({ nodes: [{ type: "file", file: `Adjuntos/${b}` }] }) }) },
      { name: "encoded", key: "con espacio.png", make: () => ({ path: "Notas/Otra enc.md", text: "```\n![](../Adjuntos/con%20espacio.png)\n```\n" }) },
    ];
    for (const p of patterns) {
      const up = await s.j.addAttachment(PNG, p.key);
      const base = up.name;
      const nota = await s.j.createNote({ title: `Dueña ${p.name}`, folder: "Notas", body: markdownAttachmentLink(`Notas/Dueña ${p.name}.md`, up.path, "Foto") });
      const other = p.make(base, path.posix.relative("Notas", up.path));
      const full = path.join(s.root, other.path);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, other.text);
      await s.j.deleteNote(nota.path);
      assert.equal(existsSync(path.join(s.root, up.path)), true, `«${p.name}» no debe llevarse el adjunto`);
    }
  } finally { await s.done(); }
});

test("3 restaurar una nota recupera de la papelera los adjuntos que enlaza y faltan (A/B comparten X)", async () => {
  const s = await setup();
  try {
    const up = await s.j.addAttachment(PNG, "compartido.png");
    const bodyLink = markdownAttachmentLink("Notas/Tmp.md", up.path, "X");
    const a = await s.j.createNote({ title: "A", folder: "Notas", body: bodyLink });
    const b = await s.j.createNote({ title: "B", folder: "Notas", body: bodyLink });
    await s.j.deleteNote(a.path);
    assert.equal(existsSync(path.join(s.root, up.path)), true, "B aún lo enlaza");
    await s.j.deleteNote(b.path);
    assert.equal(existsSync(path.join(s.root, up.path)), false, "B se lleva X a la papelera");
    assert.equal((await s.post("/api/note/restore", { path: a.path })).status, 200);
    assert.equal(existsSync(path.join(s.root, up.path)), true, "restaurar A recupera X de la papelera");
    assert.equal(readFileSync(path.join(s.root, up.path)).equals(PNG), true);
  } finally { await s.done(); }
});

test("4 rutas: resuelve relativa y luego desde la raíz; al mover solo reescribe relativas existentes", async () => {
  const s = await setup();
  try {
    const up = await s.j.addAttachment(PNG, "x.png");
    // Existente relativa, root-relative y un destino inexistente.
    const body = "![rel](../Adjuntos/x.png)\n![root](Adjuntos/x.png)\n![missing](../Adjuntos/no-existe.png)\n";
    const nota = await s.j.createNote({ title: "Rutas", folder: "Notas", body });
    const cur = await s.j.readNote(nota.path);
    const moved = await s.j.renameNote(nota.path, { folder: "Proyectos/Sub" }, cur.hash);
    const text = readFileSync(path.join(s.root, moved.path), "utf8");
    assert.match(text, /!\[rel\]\(\.\.\/\.\.\/Adjuntos\/x\.png\)/, "la relativa existente se actualiza");
    assert.match(text, /!\[root\]\(Adjuntos\/x\.png\)/, "la ruta desde la raíz queda byte a byte");
    assert.match(text, /!\[missing\]\(\.\.\/Adjuntos\/no-existe\.png\)/, "un destino inexistente no se toca");
    assert.equal(up.path, "Adjuntos/x.png");

    // Propuesta de mover (runOp): También conserva el enlace.
    const n2 = await s.j.createNote({ title: "Prop", folder: "Notas", body: "![rel](../Adjuntos/x.png)\n" });
    const h = (await s.j.readNote(n2.path)).hash;
    const pr = await s.j.createProposal({
      source: "assistant", title: "Mover", rationale: "prueba",
      ops: [{ op: "move", from: n2.path, to: "Proyectos/Sub/Prop.md", before: h }],
    });
    await s.j.applyProposal(pr.id);
    assert.match(readFileSync(path.join(s.root, "Proyectos/Sub/Prop.md"), "utf8"), /!\[rel\]\(\.\.\/\.\.\/Adjuntos\/x\.png\)/);
  } finally { await s.done(); }
});

test("5 papelera: los adjuntos no salen como entradas sueltas; borrar/restaurar móvil y propuesta pasan por el código", async () => {
  const s = await setup();
  try {
    const up = await s.j.addAttachment(PNG, "movil.png");
    const nota = await s.j.createNote({ title: "Móvil", folder: "Notas", body: markdownAttachmentLink("Notas/Móvil.md", up.path, "M") });
    const hash = (await s.j.vault.read(nota.path)).hash;
    const op = await s.post("/api/mobile/operation", { opId: "cccccccc-0001", kind: "delete", path: nota.path, baseHash: hash }, s.mk);
    assert.equal(op.status, 200, op.text);
    assert.equal(existsSync(path.join(s.root, up.path)), false);
    const trash = await s.get("/api/trash");
    assert.equal(trash.json.items.some((i: any) => String(i.path).includes(up.path) || String(i.id).includes("Adjuntos")), false, "los adjuntos no aparecen como entradas sueltas");
    assert.equal((await s.post("/api/note/restore", { path: nota.path }, s.mk)).status, 200);
    assert.equal(existsSync(path.join(s.root, up.path)), true);

    // Propuesta de papelera: aplica con deleteNote (adjunto huérfano a la papelera) y Deshacer lo devuelve.
    const up2 = await s.j.addAttachment(PNG, "propuesta.png");
    const n2 = await s.j.createNote({ title: "Propuesta papelera", folder: "Notas", body: markdownAttachmentLink("Notas/Propuesta papelera.md", up2.path, "P") });
    const h2 = (await s.j.readNote(n2.path)).hash;
    const pr = await s.j.createProposal({ source: "assistant", title: "Borrar", rationale: "prueba", ops: [{ op: "trash", path: n2.path, before: h2 }] });
    await s.j.applyProposal(pr.id);
    assert.equal(existsSync(path.join(s.root, up2.path)), false);
    const list = await s.j.vault.listTrash();
    assert.ok(list.every((e) => e.path.endsWith(".md")), "la papelera pública solo lista notas");
  } finally { await s.done(); }
});

test("6 writeBinaryExclusive: si el enlace duro no se admite (exFAT/red) usa alternativa exclusiva sin pisar", async () => {
  const s = await setup();
  const origLink = fsp.link;
  try {
    (fsp as typeof fsp & { link: typeof fsp.link }).link = (async () => {
      const e = new Error("not supported") as NodeJS.ErrnoException;
      e.code = "ENOTSUP";
      throw e;
    }) as typeof fsp.link;
    const a = await s.j.addAttachment(PNG, "exfat.png");
    assert.equal(a.path, "Adjuntos/exfat.png");
    assert.equal(readFileSync(path.join(s.root, a.path)).equals(PNG), true);
    const b = await s.j.addAttachment(PNG, "exfat.png");
    assert.equal(b.path, "Adjuntos/exfat-2.png");
    assert.equal(readFileSync(path.join(s.root, a.path)).equals(PNG), true);
    assert.deepEqual(readdirSync(path.join(s.root, "Adjuntos")).filter((f) => f.includes(".tmp")), []);
  } finally {
    (fsp as typeof fsp & { link: typeof fsp.link }).link = origLink;
    await s.done();
  }
});

test("7 migración: index.db de main (v3 sin tablas de adjuntos) rellena referencias sin borrar el índice", async () => {
  const { root, cleanup } = tmpVault({
    "Notas/Migrada.md": "![Foto](../Adjuntos/migrada.png)\nTexto propio de la nota migrada\n",
  });
  mkdirSync(path.join(root, "Adjuntos"), { recursive: true });
  writeFileSync(path.join(root, "Adjuntos/migrada.png"), PNG);
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  const noteRel = "Notas/Migrada.md";
  const fullNote = path.join(root, noteRel);
  const noteText = readFileSync(fullNote, "utf8");
  const parsed = parseNote(noteText, noteRel);
  const st = statSync(fullNote);
  const dbPath = path.join(root, ".kioku", "index.db");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE notes(
      rid INTEGER PRIMARY KEY, path TEXT UNIQUE NOT NULL, uid TEXT, type TEXT NOT NULL, title TEXT NOT NULL,
      mtime REAL NOT NULL, size INTEGER NOT NULL, hash TEXT NOT NULL, body TEXT NOT NULL,
      fm_json TEXT NOT NULL, fm_error INTEGER NOT NULL DEFAULT 0, tags_json TEXT NOT NULL DEFAULT '[]',
      title_key TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE links(src TEXT NOT NULL, dst_raw TEXT NOT NULL, dst_key TEXT NOT NULL, dst_path TEXT, anchor TEXT, alias TEXT, embed INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE names(key TEXT NOT NULL, path TEXT NOT NULL, rank INTEGER NOT NULL);
    CREATE TABLE tags(path TEXT NOT NULL, tag TEXT NOT NULL);
    CREATE TABLE tasks(path TEXT PRIMARY KEY, status TEXT NOT NULL, project_key TEXT, project_path TEXT, due TEXT, priority INTEGER, done_at TEXT, focus TEXT);
    CREATE TABLE blocks(path TEXT PRIMARY KEY, start_at TEXT, end_at TEXT, valid INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE events(id INTEGER PRIMARY KEY, ts TEXT NOT NULL, kind TEXT NOT NULL, path TEXT, data TEXT NOT NULL DEFAULT '{}');
    CREATE VIRTUAL TABLE notes_fts USING fts5(title, body, tags, tokenize = 'unicode61 remove_diacritics 2');
  `);
  db.prepare("INSERT INTO meta(key,value) VALUES('schema_version','3')").run();
  db.prepare("INSERT INTO meta(key,value) VALUES('prueba_main','sigue')").run();
  db.prepare("INSERT INTO notes(path,uid,type,title,mtime,size,hash,body,fm_json,fm_error,tags_json,title_key) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(noteRel, null, "note", parsed.title, st.mtimeMs, Buffer.byteLength(noteText), hashText(noteText), parsed.body, JSON.stringify(parsed.frontmatter), 0, JSON.stringify(parsed.tags), normKey(parsed.title));
  db.prepare("INSERT INTO notes_fts(rowid,title,body,tags) VALUES(1,?,?,?)").run(parsed.title, parsed.body, parsed.tags.join(" "));
  db.prepare("INSERT INTO events(ts,kind,path,data) VALUES('2026-12-20T00:00:00Z','prueba','', '{}')").run();
  db.close();

  const extract: Extractor = async () => ({ text: "TEXTOMIGRADO9876" });
  const j = await Kioku.open({ root, extractAttachment: extract });
  const srv = await startServer(j, { port: 0, webDir: root, key: KEY });
  const mk = loadOrCreateMobileKey(root);
  try {
    await j.waitForAttachmentIndexing();
    const keep = j.index.db.prepare("SELECT value FROM meta WHERE key='prueba_main'").get() as { value: string } | undefined;
    assert.equal(keep?.value, "sigue", "no se borró ni reconstruyó el índice");
    const r = await fetch(`${srv.url}/api/attachment?path=${encodeURIComponent("Adjuntos/migrada.png")}`, { headers: { "x-kioku-key": mk } });
    assert.equal(r.status, 200, "el ref backfill hace visible el adjunto al móvil");
    const search = await fetch(`${srv.url}/api/search?q=TEXTOMIGRADO9876`, { headers: { "x-kioku-key": mk } });
    const hits = await search.json() as any[];
    assert.ok(hits.some((h) => h.path === noteRel && /adjunto/i.test(h.snippet)), JSON.stringify(hits));
  } finally { await srv.close(); j.close(); cleanup(); }
});

test("8 referencia guardada aunque el adjunto llegue después; se resuelve al comprobar", async () => {
  const extract: Extractor = async () => ({ text: "TARDIO5555" });
  const s = await setup({ extract });
  try {
    const note = await s.j.createNote({ title: "Tarde", folder: "Notas", body: "![Foto](../Adjuntos/tarde.png)\n" });
    await s.j.waitForAttachmentIndexing();
    await s.j.attachmentIndexer.refresh();
    assert.equal(s.j.index.search("TARDIO5555").length, 0);
    // La sincronización externa trae el adjunto más tarde.
    mkdirSync(path.join(s.root, "Adjuntos"), { recursive: true });
    writeFileSync(path.join(s.root, "Adjuntos/tarde.png"), PNG);
    await s.j.attachmentIndexer.refresh();
    await s.j.waitForAttachmentIndexing();
    const mobile = await s.get(`/api/attachment?path=${encodeURIComponent("Adjuntos/tarde.png")}`, s.mk);
    assert.equal(mobile.status, 200, "visible al móvil en cuanto llega y la nota lo enlaza");
    assert.ok(s.j.index.search("TARDIO5555").some((h) => h.path === note.path));
  } finally { await s.done(); }
});

test("9 arranque: Kioku.open no espera a leer los adjuntos; un cambio externo revisa solo su nota", async () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 20; i++) files[`Notas/N${i}.md`] = `![F${i}](../Adjuntos/f${i}.png)\n`;
  const rootFiles: Record<string, Buffer> = {};
  for (let i = 0; i < 20; i++) rootFiles[`Adjuntos/f${i}.png`] = PNG;
  const { root, cleanup } = tmpVault(files);
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  for (const [rel, data] of Object.entries(rootFiles)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), data);
  }
  const origLstat = fsp.lstat;
  (fsp as typeof fsp & { lstat: typeof fsp.lstat }).lstat = (async (...args: Parameters<typeof fsp.lstat>) => {
    if (String(args[0]).includes(`${path.sep}Adjuntos${path.sep}`)) await new Promise((r) => setTimeout(r, 40));
    return origLstat(...args);
  }) as typeof fsp.lstat;
  let j: Kioku | null = null;
  try {
    const t0 = performance.now();
    j = await Kioku.open({ root, extractAttachment: null });
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 600, `Kioku.open tardó ${Math.round(elapsed)} ms; debe lanzar la revisión en segundo plano`);
    // Cambio externo: solo se revisa la nota cambiada (no todas).
    const current = j!;
    const calls: (readonly string[] | undefined)[] = [];
    const origPaths = current.index.attachmentPathsForNotes.bind(current.index);
    current.index.attachmentPathsForNotes = (notes?: readonly string[]) => { calls.push(notes); return origPaths(notes); };
    current.watch({ catchUpMs: 60_000, sweepMs: 60_000 });
    await new Promise((r) => setTimeout(r, 100));
    calls.length = 0;
    const target = "Notas/N0.md";
    const updated = "![F0](../Adjuntos/f0.png)\nCambio externo\n";
    writeFileSync(path.join(root, target), updated);
    const until = Date.now() + 8000;
    while (Date.now() < until && current.index.getNote(target)?.hash !== hashText(updated)) await new Promise((r) => setTimeout(r, 20));
    assert.equal(current.index.getNote(target)?.hash, hashText(updated), "la nota externa se indexó");
    const untilCall = Date.now() + 5000;
    while (Date.now() < untilCall && !calls.some((c) => Array.isArray(c) && c.length === 1 && c[0] === target)) await new Promise((r) => setTimeout(r, 20));
    assert.ok(calls.some((c) => Array.isArray(c) && c.length === 1 && c[0] === target), `revisó ${JSON.stringify(calls)}; debía revisar solo ${target}`);
    assert.equal(calls.some((c) => c === undefined), false, "no debe revisar toda la bóveda por un cambio externo de una nota");
  } finally {
    (fsp as typeof fsp & { lstat: typeof fsp.lstat }).lstat = origLstat;
    j?.close();
    cleanup();
  }
});

test("10 extractor: un fallo pasajero no se guarda como texto vacío para siempre; reintenta con límite", async () => {
  // Primer arranque falla; el segundo con el mismo contenido sí extrae.
  const root1 = tmpVault();
  let calls = 0;
  const failOnce: Extractor = async () => { calls++; throw new Error("tiempo agotado"); };
  const noteBody = "![P](../Adjuntos/p.pdf)\n";
  try {
    let j = await Kioku.open({ root: root1.root, extractAttachment: failOnce });
    const up = await j.addAttachment(PDF, "p.pdf");
    const note = await j.createNote({ title: "PDF", folder: "Notas", body: noteBody });
    await j.waitForAttachmentIndexing();
    assert.equal(calls, 1);
    const hash = j.index.attachmentMeta(up.path)!.hash;
    assert.equal(j.index.attachmentText(hash) === "", false, "un fallo no debe quedar cacheado como texto vacío");
    j.close();
    let calls2 = 0;
    const succeed: Extractor = async () => { calls2++; return { text: "REINTENTOOK4444" }; };
    j = await Kioku.open({ root: root1.root, extractAttachment: succeed });
    try {
      await j.waitForAttachmentIndexing();
      assert.equal(calls2, 1, "en otro arranque se reintenta");
      assert.ok(j.index.search("REINTENTOOK4444").some((h) => h.path === note.path));
    } finally { j.close(); }
  } finally { root1.cleanup(); }

  // Con fallos repetidos se deja de intentar tras el límite (3 arranques).
  const root2 = tmpVault();
  try {
    let attempts = 0;
    const always: Extractor = async () => { attempts++; throw new Error("sigue fallando"); };
    for (let i = 0; i < 5; i++) {
      const j = await Kioku.open({ root: root2.root, extractAttachment: always });
      if (i === 0) {
        const up = await j.addAttachment(PDF, "limite.pdf");
        await j.createNote({ title: "Límite", folder: "Notas", body: markdownAttachmentLink("Notas/Límite.md", up.path, "L") });
      }
      await j.waitForAttachmentIndexing();
      j.close();
    }
    assert.equal(attempts, 3, "debe reintentar en otros arranques pero con límite");
  } finally { root2.cleanup(); }
});
