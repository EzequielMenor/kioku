// Adjuntos de notas (JARV-49): subida/servido seguros, privacidad móvil, huérfanos con la papelera,
// enlaces al mover/renombrar y extracción de texto en segundo plano para la búsqueda.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { markdownAttachmentLink, isKiokuAttachmentPath } from "../src/core/attachment-links.ts";
import type { Extractor } from "../src/assistant/attachments.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "a".repeat(64);
const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a0000", "hex"), Buffer.from("imagen de prueba")]);
const PDF = Buffer.from("%PDF-1.7\ncontenido de prueba\n");

type Opts = { files?: Record<string, string>; extract?: Extractor | null; rootFiles?: Record<string, Buffer> };

async function setup(opts: Opts = {}) {
  const { root, cleanup } = tmpVault(opts.files ?? {});
  for (const [rel, data] of Object.entries(opts.rootFiles ?? {})) {
    const full = path.join(root, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, data);
  }
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  await (async () => {
    const { promises: fs } = await import("node:fs");
    await fs.mkdir(path.join(root, ".kioku"), { recursive: true });
  })();
  writeFileSync(path.join(root, ".kioku", "mobile.json"), JSON.stringify({ exclude: ["Privado/"] }));
  const j = await Kioku.open({ root, ...(opts.extract !== undefined ? { extractAttachment: opts.extract } : {}) });
  const srv = await startServer(j, { port: 0, webDir: web, key: KEY });
  const mk = loadOrCreateMobileKey(root);
  const upload = async (data: Buffer, name: string, key: string | null = KEY) => {
    const r = await fetch(`${srv.url}/api/attachment`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream", "x-file-name": encodeURIComponent(name), ...(key ? { "x-kioku-key": key } : {}) },
      body: new Uint8Array(data),
    });
    const text = await r.text();
    return { status: r.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() as any };
  };
  const get = async (route: string, key: string | null = KEY) => {
    const r = await fetch(`${srv.url}${route}`, { headers: key ? { "x-kioku-key": key } : {} });
    const data = Buffer.from(await r.arrayBuffer());
    return { status: r.status, headers: r.headers, data };
  };
  const post = async (route: string, body: unknown, key: string | null = KEY) => {
    const r = await fetch(`${srv.url}${route}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(key ? { "x-kioku-key": key } : {}) },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() as any };
  };
  return { j, srv, root, mk, upload, get, post, done: async () => { await srv.close(); j.close(); cleanup(); } };
}

test("subida: solo imágenes habituales y PDF por contenido, nombre legible único y sin pisar", async () => {
  const s = await setup();
  try {
    assert.equal((await s.upload(PNG, "x.png", null)).status, 401);
    const a = await s.upload(PNG, "../../Captura de pantalla.PNG");
    assert.equal(a.status, 200, a.text);
    assert.equal(a.json.path, "Adjuntos/Captura de pantalla.png");
    assert.equal(a.json.kind, "image");
    assert.equal(readFileSync(path.join(s.root, a.json.path)).equals(PNG), true);

    const again = await s.upload(PNG, "Captura de pantalla.png");
    assert.equal(again.json.path, "Adjuntos/Captura de pantalla-2.png", "no pisa la anterior");
    assert.equal(readFileSync(path.join(s.root, "Adjuntos/Captura de pantalla.png")).equals(PNG), true);

    const pdf = await s.upload(PDF, "informe.png");
    assert.equal(pdf.json.path, "Adjuntos/informe.pdf", "la extensión la decide el contenido");
    assert.equal(pdf.json.kind, "pdf");

    const svg = await s.upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), "dibujo.svg");
    assert.equal(svg.status, 400);
    assert.match(svg.json.error, /SVG/i);
    const html = await s.upload(Buffer.from("<!doctype html><script>alert(1)</script>"), "falso.png");
    assert.equal(html.status, 400);
    assert.equal((await s.upload(Buffer.alloc(0), "vacio.png")).status, 400);
    assert.equal((await s.upload(Buffer.alloc(20_000_001, 0x41), "grande.png")).status, 413);
    assert.ok(!existsSync(path.join(s.root, "Adjuntos/dibujo.svg")));
  } finally { await s.done(); }
});

test("subida atómica: no sigue un enlace simbólico en Adjuntos ni escribe fuera de la bóveda", async () => {
  const { root, cleanup } = tmpVault();
  const outside = mkdtempSync(path.join(tmpdir(), "kioku-fuera-"));
  try {
    await (async () => { const { promises: fs } = await import("node:fs"); await fs.mkdir(path.join(root, ".kioku"), { recursive: true }); })();
    symlinkSync(outside, path.join(root, "Adjuntos"));
    const j = await Kioku.open({ root });
    try {
      await assert.rejects(j.addAttachment(PNG, "foto.png"), /Ruta no permitida/);
      assert.deepEqual(readdirSync(outside), [], "no se escribió fuera");
    } finally { j.close(); }
  } finally { cleanup(); }
});

test("servir: misma sesión, tipo por contenido, nosniff y sin ejecutar nada en el origen", async () => {
  const s = await setup({
    rootFiles: {
      "Adjuntos/malo.svg": Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>"),
      "Adjuntos/falso.png": Buffer.from("<!doctype html><script>alert(1)</script>"),
      "Adjuntos/fuera.txt": Buffer.from("texto secreto"),
    },
  });
  try {
    const up = await s.upload(PNG, "foto.png");
    const rel = up.json.path as string;
    const route = `/api/attachment?path=${encodeURIComponent(rel)}`;
    assert.equal((await s.get(route, null)).status, 401);
    const r = await s.get(route);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "image/png");
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.match(r.headers.get("content-security-policy") ?? "", /default-src 'none'/);
    assert.match(r.headers.get("content-security-policy") ?? "", /sandbox/);
    assert.match(r.headers.get("cache-control") ?? "", /private/);
    assert.equal(r.data.equals(PNG), true);

    const pdfUp = await s.upload(PDF, "guia.pdf");
    const pdfRoute = `/api/attachment?path=${encodeURIComponent(pdfUp.json.path)}`;
    const pdfRes = await s.get(pdfRoute);
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get("content-type"), "application/pdf");
    assert.equal(pdfRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(pdfRes.data.equals(PDF), true);

    const byName = await s.get(`/api/attachment?name=${encodeURIComponent("foto.png")}`);
    assert.equal(byName.status, 200);
    assert.equal(byName.data.equals(PNG), true);

    for (const bad of ["Adjuntos/malo.svg", "Adjuntos/falso.png", "Adjuntos/fuera.txt", "Adjuntos/../.kioku/secret", "/etc/passwd.png", "Notas/no.md"]) {
      assert.equal((await s.get(`/api/attachment?path=${encodeURIComponent(bad)}`)).status, 404, bad);
    }
    // Enlace simbólico a un PNG válido fuera de la bóveda: no se sigue.
    const outside = mkdtempSync(path.join(tmpdir(), "kioku-fuera-"));
    const target = path.join(outside, "secreto.png");
    writeFileSync(target, PNG);
    symlinkSync(target, path.join(s.root, "Adjuntos/enlace.png"));
    assert.equal((await s.get(`/api/attachment?path=${encodeURIComponent("Adjuntos/enlace.png")}`)).status, 404);
  } finally { await s.done(); }
});

test("móvil: solo ve un adjunto si puede ver alguna nota que lo enlaza (privada vs pública)", async () => {
  const s = await setup();
  try {
    const up = await s.upload(PNG, "compartida.png");
    const rel = up.json.path as string;
    const url = `/api/attachment?path=${encodeURIComponent(rel)}`;
    const priv = await s.j.createNote({ title: "Secreta", type: "note", folder: "Privado", body: markdownAttachmentLink("Privado/Secreta.md", rel, "Foto") });
    assert.equal(priv.path, "Privado/Secreta.md");
    assert.equal((await s.get(url, s.mk)).status, 404, "solo la enlaza una nota privada");
    assert.equal((await s.get(`/api/attachment?name=compartida.png`, s.mk)).status, 404, "tampoco por ![[nombre]]");

    const pub = await s.j.createNote({ title: "Pública", type: "note", folder: "Notas", body: markdownAttachmentLink("Notas/Pública.md", rel, "Foto") });
    assert.equal(pub.path, "Notas/Pública.md");
    const ok = await s.get(url, s.mk);
    assert.equal(ok.status, 200);
    assert.equal(ok.data.equals(PNG), true);
    assert.equal((await s.get("/api/attachment?name=compartida.png", s.mk)).status, 200);

    // Un adjunto dentro de una carpeta privada no sale aunque una nota pública lo enlace.
    const privFolder = path.join(s.root, "Privado");
    writeFileSync(path.join(privFolder, "secreta.png"), PNG);
    const n = await s.j.createNote({ title: "Pública 2", type: "note", folder: "Notas", body: markdownAttachmentLink("Notas/Pública 2.md", "Privado/secreta.png", "Secreta") });
    assert.equal(n.path, "Notas/Pública 2.md");
    assert.equal((await s.get(`/api/attachment?path=${encodeURIComponent("Privado/secreta.png")}`, s.mk)).status, 404);

    // El móvil también puede subir adjuntos (si Adjuntos no es privado).
    const mobileUp = await s.upload(PNG, "movil.png", s.mk);
    assert.equal(mobileUp.status, 200, mobileUp.text);
    assert.match(mobileUp.json.path, /^Adjuntos\/movil/);
  } finally { await s.done(); }
});

test("huérfanos: al borrar una nota el adjunto va a la papelera solo si ninguna otra nota lo enlaza; restaurar lo devuelve", async () => {
  const s = await setup();
  try {
    const a = (await s.upload(PNG, "a.png")).json.path as string;
    const b = (await s.upload(PNG, "b.png")).json.path as string;
    const c = (await s.upload(PNG, "c.png")).json.path as string;
    const fuera = "Recursos/fuera.png";
    mkdirSync(path.join(s.root, "Recursos"), { recursive: true });
    writeFileSync(path.join(s.root, fuera), PNG);

    const una = await s.j.createNote({ title: "Una", folder: "Notas", body: `${markdownAttachmentLink("Notas/Una.md", a, "A")}\n${markdownAttachmentLink("Notas/Una.md", b, "B")}\n` });
    const otra = await s.j.createNote({ title: "Otra", folder: "Notas", body: `${markdownAttachmentLink("Notas/Otra.md", b, "B")}\n${markdownAttachmentLink("Notas/Otra.md", c, "C")}\n` });
    // Nota tocada desde Obsidian (no por Kioku): enlace wiki por nombre.
    writeFileSync(path.join(s.root, "Obsidiana.md"), "![[c.png]]\n");
    const fueraNota = await s.j.createNote({ title: "Fuera", folder: "Notas", body: `![F](../${fuera})\n` });
    assert.ok(isKiokuAttachmentPath(a) && isKiokuAttachmentPath(b) && isKiokuAttachmentPath(c));
    assert.equal(isKiokuAttachmentPath(fuera), false);

    // Borrar «Una»: A queda huérfano y va a la papelera con la nota; B sigue enlazado por «Otra».
    assert.equal((await s.post("/api/note/delete", { path: una.path })).status, 200);
    assert.equal(existsSync(path.join(s.root, a)), false, "A fuera de Adjuntos");
    assert.equal(existsSync(path.join(s.root, b)), true, "B tiene otro enlace");
    assert.equal(existsSync(path.join(s.root, c)), true);
    assert.ok(readdirSync(path.join(s.root, ".kioku/trash")).some((f) => f.includes("__Adjuntos__") && f.endsWith(".png")));
    // Deshacer / restaurar devuelve la nota y su adjunto huérfano.
    assert.equal((await s.post("/api/note/restore", { path: una.path })).status, 200);
    assert.equal(existsSync(path.join(s.root, a)), true);
    assert.equal(readFileSync(path.join(s.root, a)).equals(PNG), true);

    // Borrar «Otra»: B y C; B lo enlaza «Una» (restaurada) y C la nota de Obsidian; no se mueve ninguno.
    assert.equal((await s.post("/api/note/delete", { path: otra.path })).status, 200);
    assert.equal(existsSync(path.join(s.root, b)), true);
    assert.equal(existsSync(path.join(s.root, c)), true);

    // Borrar la nota de Obsidian y «Otra» no estaba: al borrar la de Obsidian, C se queda huérfano solo si se borra también su enlace.
    writeFileSync(path.join(s.root, "Obsidiana.md"), "sin enlaces\n");
    // Borrar «Fuera» no toca un adjunto fuera de Adjuntos.
    assert.equal((await s.post("/api/note/delete", { path: fueraNota.path })).status, 200);
    assert.equal(existsSync(path.join(s.root, fuera)), true);
  } finally { await s.done(); }
});

test("huérfanos con ![[archivo]] y restauración desde Deshacer del asistente", async () => {
  const s = await setup();
  try {
    const a = (await s.upload(PNG, "wiki.png")).json.path as string;
    const nota = await s.j.createNote({ title: "Wiki", folder: "Notas", body: "![[wiki.png]]\n" });
    const text = readFileSync(path.join(s.root, nota.path), "utf8");
    await s.j.deleteNote(nota.path);
    assert.equal(existsSync(path.join(s.root, a)), false);
    await s.j.restoreSnapshot([{ path: nota.path, text }]);
    assert.equal(existsSync(path.join(s.root, a)), true, "Deshacer devuelve el adjunto");
    assert.equal(existsSync(path.join(s.root, nota.path)), true);
  } finally { await s.done(); }
});

test("mover o renombrar la nota no rompe el enlace al adjunto", async () => {
  const s = await setup();
  try {
    const up = await s.upload(PNG, "foto.png");
    const rel = up.json.path as string;
    const note = await s.j.createNote({ title: "Mover", folder: "Notas", body: `${markdownAttachmentLink("Notas/Mover.md", rel, "Foto")}\n![[foto.png]]\n` });
    const cur = await s.j.readNote(note.path);
    const moved = await s.j.renameNote(note.path, { folder: "Proyectos/Sub" }, cur.hash);
    assert.equal(moved.path, "Proyectos/Sub/Mover.md");
    const after = readFileSync(path.join(s.root, moved.path), "utf8");
    assert.match(after, /!\[Foto\]\(\.\.\/\.\.\/Adjuntos\/foto\.png\)/);
    assert.match(after, /!\[\[foto\.png\]\]/);
    const re = await s.j.readNote(moved.path);
    const renamed = await s.j.renameNote(moved.path, { fileName: "otra" }, re.hash);
    assert.equal(renamed.path, "Proyectos/Sub/otra.md");
    assert.equal(readFileSync(path.join(s.root, renamed.path), "utf8"), after, "renombrar en la misma carpeta no cambia la ruta relativa");

    // El plan de mover varias notas (asistente) calcula también el texto con la ruta nueva.
    const ops = await s.j.planMoveNotesOps([{ path: "Proyectos/Sub/otra.md", folder: "Raiz" }]);
    const upd = ops.find((o) => o.op === "update");
    assert.ok(upd && upd.op === "update" && upd.text.includes("![Foto](../Adjuntos/foto.png)"));
  } finally { await s.done(); }
});

test("búsqueda: el texto extraído de un PDF o una imagen encuentra la nota que lo enlaza, una vez por contenido", async () => {
  const calls: { file: string; kind: string }[] = [];
  const extract: Extractor = async (file, kind) => {
    calls.push({ file, kind });
    await new Promise((r) => setTimeout(r, 15));
    return { text: kind === "pdf" ? "Presupuesto secreto del jardín 4242" : "Texto reconocido de la captura" };
  };
  const s = await setup({ extract });
  try {
    const pdf = await s.upload(PDF, "presupuesto.pdf");
    assert.equal(pdf.json.kind, "pdf");
    // La subida vuelve sin esperar a la extracción; el índice de notas sigue funcionando.
    await s.j.createNote({ title: "Nota indexable", folder: "Notas", body: "texto propio" });
    assert.equal(s.j.index.search("texto propio").length, 1);
    await s.j.createNote({ title: "Con PDF", folder: "Notas", body: markdownAttachmentLink("Notas/Con PDF.md", pdf.json.path, "Presupuesto") });
    await s.j.waitForAttachmentIndexing();
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.kind, "pdf");
    const found = s.j.index.search("presupuesto secreto 4242").map((h) => h.path);
    assert.ok(found.includes("Notas/Con PDF.md"), JSON.stringify(found));

    // Mismo contenido en otro nombre: no se vuelve a extraer (una vez por contenido).
    const copy = await s.upload(PDF, "copia.pdf");
    await s.j.createNote({ title: "Con copia", folder: "Notas", body: markdownAttachmentLink("Notas/Con copia.md", copy.json.path, "Copia") });
    await s.j.waitForAttachmentIndexing();
    assert.equal(calls.length, 1, "una vez por hash de contenido");
    assert.ok(s.j.index.search("presupuesto secreto").some((h) => h.path === "Notas/Con copia.md"));

    // Imagen: OCR de la captura.
    const img = await s.upload(PNG, "captura.png");
    await s.j.createNote({ title: "Con captura", folder: "Notas", body: markdownAttachmentLink("Notas/Con captura.md", img.json.path, "Captura") });
    await s.j.waitForAttachmentIndexing();
    assert.equal(calls.length, 2);
    assert.equal(calls[1]!.kind, "image");
    assert.ok(s.j.index.search("texto reconocido captura").some((h) => h.path === "Notas/Con captura.md"));

    // La caché sobrevive al reinicio/reapertura: no se vuelve a extraer.
    await s.srv.close();
    let restarted = 0;
    const j2 = await Kioku.open({ root: s.root, extractAttachment: async () => { restarted++; return { text: "otro" }; } });
    try {
      await j2.waitForAttachmentIndexing();
      assert.equal(restarted, 0);
      assert.ok(j2.index.search("presupuesto secreto").some((h) => h.path === "Notas/Con PDF.md"));
    } finally { j2.close(); }
  } finally { await s.done(); }
});

test("búsqueda: adjunto ya existente en la bóveda y sin OCR (Linux) no falla, solo no hay texto", async () => {
  const note = "Notas/Con PDF.md";
  const files = {
    "Notas/Con PDF.md": "![Presupuesto](../Adjuntos/viejo.pdf)\n",
    "Notas/Texto.md": "Contenido propio buscable\n",
  };
  const { root, cleanup } = tmpVault(files);
  mkdirSync(path.join(root, "Adjuntos"), { recursive: true });
  writeFileSync(path.join(root, "Adjuntos/viejo.pdf"), PDF);
  try {
    await (async () => { const { promises: fs } = await import("node:fs"); await fs.mkdir(path.join(root, ".kioku"), { recursive: true }); })();
    const j = await Kioku.open({ root, extractAttachment: null });
    try {
      await j.waitForAttachmentIndexing();
      assert.equal(j.index.search("contenido propio")[0]?.path, "Notas/Texto.md");
      assert.equal(j.index.search("hiperbólico").length, 0);
      assert.equal(j.index.getNote(note)?.path, note);
    } finally { j.close(); }
  } finally { cleanup(); }
});

test("búsqueda: extrae también adjuntos enlazados por una nota de Obsidian al abrir", async () => {
  const calls: string[] = [];
  const extract: Extractor = async (_f, kind) => { calls.push(kind); return { text: "Acta antigua de la reunión" }; };
  const s = await setup({
    files: { "Notas/Obsidiana.md": "![Acta](../Adjuntos/acta.pdf)\n" },
    rootFiles: { "Adjuntos/acta.pdf": PDF },
    extract,
  });
  try {
    await s.j.waitForAttachmentIndexing();
    assert.deepEqual(calls, ["pdf"]);
    assert.ok(s.j.index.search("acta antigua").some((h) => h.path === "Notas/Obsidiana.md"));
  } finally { await s.done(); }
});

test("extracción con KIOKU_EXTRACTOR (mismo contrato que la app de Mac) y fallo no fatal", async () => {
  const scriptDir = mkdtempSync(path.join(tmpdir(), "kioku-extractor-"));
  const script = path.join(scriptDir, "extractor.sh");
  writeFileSync(script, `#!/bin/sh\nif [ "$3" = "pdf" ]; then printf '%s' '{"text":"Extraído por el binario externo"}'; else exit 1; fi\n`);
  (await import("node:fs")).chmodSync(script, 0o755);
  const prev = process.env.KIOKU_EXTRACTOR;
  process.env.KIOKU_EXTRACTOR = script;
  const { root, cleanup } = tmpVault();
  try {
    await (async () => { const { promises: fs } = await import("node:fs"); await fs.mkdir(path.join(root, ".kioku"), { recursive: true }); })();
    const j = await Kioku.open({ root });
    try {
      const pdf = await j.addAttachment(PDF, "externo.pdf");
      const img = await j.addAttachment(PNG, "rota.png");
      const n1 = await j.createNote({ title: "Externo", folder: "Notas", body: markdownAttachmentLink("Notas/Externo.md", pdf.path, "PDF") });
      const n2 = await j.createNote({ title: "Rota", folder: "Notas", body: markdownAttachmentLink("Notas/Rota.md", img.path, "Imagen") });
      await j.waitForAttachmentIndexing();
      assert.ok(j.index.search("extraído por el binario").some((h) => h.path === n1.path));
      assert.equal(j.index.getNote(n2.path)?.title, "Rota", "un fallo de extracción no rompe la nota");
      assert.equal(j.index.attachmentText(j.index.attachmentMeta(img.path)!.hash) === "", false, "un fallo no guarda texto vacío para siempre");
    } finally { j.close(); }
  } finally {
    if (prev === undefined) delete process.env.KIOKU_EXTRACTOR; else process.env.KIOKU_EXTRACTOR = prev;
    cleanup();
    rmSync(scriptDir, { recursive: true, force: true });
  }
});

test("subida y borrado simultáneos no dejan estados rotos (prueba básica de concurrencia)", async () => {
  const s = await setup();
  try {
    const up = await Promise.all([s.upload(PNG, "misma.png"), s.upload(PNG, "misma.png"), s.upload(PNG, "misma.png")]);
    const paths = up.map((u) => u.json.path).sort();
    assert.deepEqual(paths, ["Adjuntos/misma-2.png", "Adjuntos/misma-3.png", "Adjuntos/misma.png"]);
    const all = readdirSync(path.join(s.root, "Adjuntos")).filter((f) => f.startsWith("misma"));
    assert.equal(all.length, 3);
  } finally { await s.done(); }
});
