// JARV-101 (bloque servidor): alta de notas desde el móvil sin conexión.
// Bóvedas temporales y claves de prueba; nunca datos reales.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, stat, symlink, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey, revokeMobileKey } from "../src/server/key.ts";
import { credentialDigest } from "../src/server/devices.ts";
import { hashText } from "../src/core/vault.ts";
import { parseNote } from "../src/core/markdown.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "a".repeat(64);
const ROUTE = "/api/mobile/note/create";

const receiptPathOf = (root: string, key: string, op: string) =>
  path.join(root, ".kioku", "mobile-note-create", credentialDigest(key), `${op}.json`);
const stagePathOf = (root: string, key: string, op: string) =>
  path.join(root, ".kioku", "mobile-operations", `${createHash("sha256").update(`mobile-note-create:${credentialDigest(key)}:${op}`).digest("hex")}.stage`);

async function setup(files: Record<string, string> = {}) {
  const v = tmpVault(files);
  const j = await Kioku.open({ root: v.root });
  let srv = await startServer(j, { port: 0, webDir: v.root, key: KEY });
  const mk = loadOrCreateMobileKey(v.root);
  const call = async (
    body: unknown,
    opts: { key?: string | null; op?: string | null; method?: string; route?: string } = {},
  ) => {
    const headers: Record<string, string> = {};
    if (opts.key !== null) headers["x-kioku-key"] = opts.key ?? mk;
    if (opts.op !== null) headers["x-kioku-op"] = opts.op ?? randomUUID();
    if (body !== undefined) headers["content-type"] = "application/json";
    const r = await fetch(srv.url + (opts.route ?? ROUTE), {
      method: opts.method ?? "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* respuesta no JSON */ }
    return { status: r.status, text, json };
  };
  const create = (title: string, body: string, op: string = randomUUID(), key?: string | null) =>
    call({ title, body }, { op, key });
  const config = (exclude: string[]) => j.vault.writeInternal("mobile.json", JSON.stringify({ exclude }));
  const pair = async () => {
    const invite = (await call({}, { key: KEY, op: null, route: "/api/devices/enrollments" })).json;
    const r = await fetch(srv.url + "/api/devices/redeem", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: invite.token, name: "Otro iPhone" }),
    });
    const key = /kioku_key=([0-9a-f]{64})/.exec(r.headers.get("set-cookie") ?? "")?.[1];
    assert.ok(key, "el segundo iPhone recibe su clave");
    return key;
  };
  return {
    j, root: v.root, mk, call, create, config, pair,
    restart: async () => { await srv.close(); srv = await startServer(j, { port: 0, webDir: v.root, key: KEY }); },
    done: async () => { await srv.close(); j.close(); v.cleanup(); },
  };
}

test("alta móvil: contrato exacto, texto Markdown canónico, cuerpo intacto y type note en Notas", async () => {
  const s = await setup();
  try {
    const body = "  primera línea\n\nsegunda con espacios  \n";
    const r = await s.create("Mi nota", body);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(Object.keys(r.json).sort(), ["hash", "outcome", "path", "text"]);
    assert.equal(r.json.outcome, "applied");
    assert.equal(r.json.path, "Notas/Mi nota.md");
    const disk = await s.j.vault.read("Notas/Mi nota.md");
    assert.equal(r.json.text, disk.text);
    assert.equal(r.json.hash, disk.hash);
    assert.equal(r.json.hash, hashText(r.json.text));
    const parsed = parseNote(disk.text, r.json.path);
    assert.equal(parsed.frontmatter.type, "note");
    assert.equal(parsed.body, body, "el cuerpo se conserva byte a byte");

    // Campos extra no cambian tipo ni carpeta: siempre nota normal en Notas.
    const extra = await s.call({ title: "Normal", body: "x", type: "task", folder: "Otras", template: "Privada/Secreta.md" });
    assert.equal(extra.status, 200, extra.text);
    assert.equal(extra.json.path, "Notas/Normal.md");
    assert.equal(parseNote(extra.json.text, extra.json.path).frontmatter.type, "note");
  } finally { await s.done(); }
});

test("alta móvil: dos notas con el mismo título no se pisan, ni en paralelo", async () => {
  const s = await setup();
  try {
    const [a, b] = await Promise.all([
      s.create("Repetida", "cuerpo A"),
      s.create("Repetida", "cuerpo B"),
    ]);
    assert.equal(a.status, 200, a.text);
    assert.equal(b.status, 200, b.text);
    assert.deepEqual(new Set([a.json.path, b.json.path]), new Set(["Notas/Repetida.md", "Notas/Repetida-2.md"]));
    const bodies = await Promise.all([a.json.path, b.json.path].map(async (p) => parseNote((await s.j.vault.read(p)).text, p).body));
    assert.deepEqual(new Set(bodies), new Set(["cuerpo A", "cuerpo B"]));
    assert.equal(s.j.index.listNotes({ limit: 100 }).length, 2);
  } finally { await s.done(); }
});

test("alta móvil: idempotente por dispositivo, rechaza datos distintos y sobrevive a reiniciar", async () => {
  const s = await setup();
  try {
    const op = randomUUID();
    const first = await s.create("Hola", "cuerpo", op);
    assert.equal(first.status, 200, first.text);
    assert.deepEqual(await s.create("Hola", "cuerpo", op), first);
    assert.deepEqual(await s.create("Hola", "cuerpo", op.toUpperCase()), first, "UUID en mayúsculas es el mismo id");
    await s.restart();
    assert.deepEqual(await s.create("Hola", "cuerpo", op), first);
    assert.equal(s.j.index.listNotes({ limit: 100 }).length, 1);

    assert.equal((await s.create("Hola", "otro cuerpo", op)).status, 400);
    assert.equal((await s.create("Otro título", "cuerpo", op)).status, 400);
    assert.equal(s.j.index.listNotes({ limit: 100 }).length, 1);
    assert.equal((await s.j.vault.read(first.json.path)).text, first.json.text);
  } finally { await s.done(); }
});

test("alta móvil: caída tras publicar la nota o antes de publicarla no duplica ni pierde", async () => {
  const s = await setup();
  try {
    // Caída entre la publicación y el acuse (segunda escritura del recibo).
    const op = randomUUID();
    const real = s.j.vault.writeInternal.bind(s.j.vault);
    let receiptWrites = 0;
    s.j.vault.writeInternal = async (name, text) => {
      if (name.startsWith("mobile-note-create/") && ++receiptWrites === 2) throw new Error("fallo simulado tras publicar");
      return real(name, text);
    };
    assert.equal((await s.create("Caída", "texto", op)).status, 500);
    s.j.vault.writeInternal = real;
    const beforeRetry = await s.j.vault.read("Notas/Caída.md");
    await s.restart();
    const retry = await s.create("Caída", "texto", op);
    assert.equal(retry.status, 200, retry.text);
    assert.equal(retry.json.path, "Notas/Caída.md");
    assert.equal(retry.json.text, beforeRetry.text);
    assert.equal(retry.json.hash, beforeRetry.hash);
    assert.equal(s.j.index.listNotes({ limit: 100 }).length, 1);

    // Caída antes de publicar: el reintento publica una sola vez.
    const op2 = randomUUID();
    const publish = s.j.vault.writeExclusive.bind(s.j.vault);
    s.j.vault.writeExclusive = async () => { throw new Error("fallo simulado antes de publicar"); };
    assert.equal((await s.create("Previa", "uno", op2)).status, 500);
    assert.equal(s.j.vault.exists("Notas/Previa.md"), false);
    s.j.vault.writeExclusive = publish;
    await s.restart();
    const retry2 = await s.create("Previa", "uno", op2);
    assert.equal(retry2.status, 200, retry2.text);
    assert.equal(retry2.json.path, "Notas/Previa.md");
    assert.equal(s.j.index.listNotes({ limit: 100 }).length, 2);
  } finally { await s.done(); }
});

test("alta móvil: no recrea tras borrar o mover ni sobrescribe cambios externos", async () => {
  const s = await setup();
  try {
    const opDeleted = randomUUID();
    const deleted = await s.call({ title: "Borrada", body: "se borra" }, { op: opDeleted });
    assert.equal(deleted.status, 200, deleted.text);
    await s.j.deleteNote(deleted.json.path);
    assert.equal(s.j.vault.exists(deleted.json.path), false);
    assert.deepEqual(await s.call({ title: "Borrada", body: "se borra" }, { op: opDeleted }), deleted);
    assert.equal(s.j.vault.exists(deleted.json.path), false, "no se recrea la nota borrada");

    const opMove = randomUUID();
    const moved = await s.create("Movida", "se mueve", opMove);
    const movedTarget = "Notas/Nombre nuevo.md";
    await s.j.vault.write(movedTarget, moved.json.text, null);
    await s.j.deleteNote(moved.json.path);
    const movedRetry = await s.call({ title: "Movida", body: "se mueve" }, { op: opMove });
    assert.deepEqual(movedRetry.json, moved.json);
    assert.equal(s.j.vault.exists(moved.json.path), false);
    assert.equal((await s.j.vault.read(movedTarget)).text, moved.json.text);

    const opEdit = randomUUID();
    const edited = await s.create("Editada", "versión móvil\n", opEdit);
    const external = `${edited.json.text}Cambio externo\n`;
    await s.j.vault.write(edited.json.path, external, edited.json.hash);
    const editedRetry = await s.call({ title: "Editada", body: "versión móvil\n" }, { op: opEdit });
    assert.deepEqual(editedRetry.json, edited.json);
    assert.equal((await s.j.vault.read(edited.json.path)).text, external, "no se pisa el cambio externo");
  } finally { await s.done(); }
});

test("alta móvil: caída tras publicar y borrar o sustituir atómicamente el destino da 409 sin recrear ni escribir", async () => {
  for (const mode of ["unlink", "replace"] as const) {
    const s = await setup();
    try {
      const op = randomUUID();
      const title = mode === "unlink" ? "BorradaCaida" : "SustituidaCaida";
      const real = s.j.vault.writeInternal.bind(s.j.vault);
      let n = 0;
      s.j.vault.writeInternal = async (name, text) => {
        if (name.startsWith("mobile-note-create/") && ++n === 2) throw new Error("fallo simulado tras publicar");
        return real(name, text);
      };
      assert.equal((await s.create(title, "texto móvil", op)).status, 500);
      s.j.vault.writeInternal = real;

      const target = `Notas/${title}.md`;
      const receiptFile = receiptPathOf(s.root, s.mk, op);
      const stageFile = stagePathOf(s.root, s.mk, op);
      assert.equal((await lstat(stageFile)).nlink, 2, "la publicación dejó el enlace preparado compartido");
      const receiptBefore = await readFile(receiptFile, "utf8");
      if (mode === "unlink") {
        await unlink(s.j.vault.abs(target));
      } else {
        const cur = await s.j.vault.read(target);
        await s.j.vault.write(target, `${cur.text}externo\n`, cur.hash);
      }
      assert.equal((await lstat(stageFile)).nlink, 1, "ya no queda evidencia de publicación enlazada");
      const filesBefore = (await readdir(path.join(s.root, "Notas"))).sort();

      const retry = await s.call({ title, body: "texto móvil" }, { op });
      assert.equal(retry.status, 409, retry.text);
      assert.match(retry.text, /confirmar/i);
      assert.equal(retry.json.outcome, undefined, "no se devuelve un alta confirmada");
      assert.equal(await readFile(receiptFile, "utf8"), receiptBefore, "no se escribe el recibo");
      assert.deepEqual((await readdir(path.join(s.root, "Notas"))).sort(), filesBefore, "no se crea otra nota");
      assert.equal((await lstat(stageFile)).nlink, 1, "el enlace preparado se conserva");
      if (mode === "unlink") assert.equal(s.j.vault.exists(target), false);
      else assert.match((await s.j.vault.read(target)).text, /externo/);

      const again = await s.call({ title, body: "texto móvil" }, { op });
      assert.equal(again.status, 409);
      assert.deepEqual((await readdir(path.join(s.root, "Notas"))).sort(), filesBefore);
    } finally { await s.done(); }
  }
});

test("alta móvil: tras el acuse durable no quedan .stage innecesarios", async () => {
  const s = await setup();
  try {
    const op = randomUUID();
    const first = await s.create("Limpia", "x", op);
    assert.equal(first.status, 200, first.text);
    const stageFile = stagePathOf(s.root, s.mk, op);
    await assert.rejects(lstat(stageFile), { code: "ENOENT" });
    const receiptFile = receiptPathOf(s.root, s.mk, op);
    const receiptBefore = await readFile(receiptFile, "utf8");
    assert.deepEqual(await s.call({ title: "Limpia", body: "x" }, { op }), first);
    assert.equal(await readFile(receiptFile, "utf8"), receiptBefore, "un recibo completo no se reescribe");
    await assert.rejects(lstat(stageFile), { code: "ENOENT" });

    const op2 = randomUUID();
    const real = s.j.vault.writeInternal.bind(s.j.vault);
    let n = 0;
    s.j.vault.writeInternal = async (name, text) => {
      if (name.startsWith("mobile-note-create/") && ++n === 2) throw new Error("fallo simulado tras publicar");
      return real(name, text);
    };
    assert.equal((await s.create("LimpiadaCaida", "y", op2)).status, 500);
    s.j.vault.writeInternal = real;
    const retry = await s.create("LimpiadaCaida", "y", op2);
    assert.equal(retry.status, 200, retry.text);
    await assert.rejects(lstat(stagePathOf(s.root, s.mk, op2)), { code: "ENOENT" });
  } finally { await s.done(); }
});

test("alta móvil: no lee ni devuelve recibos por symlinks internos ni escribe a través de ellos", async () => {
  // Archivo de recibo enlazado a otro sitio: no se lee ni se devuelve su contenido.
  const a = await setup();
  try {
    const op = randomUUID();
    const title = "Enlazada";
    const body = "cuerpo";
    const fingerprint = createHash("sha256").update(JSON.stringify(["mobile-note-create", title, body])).digest("hex");
    const ownerDir = path.join(a.root, ".kioku", "mobile-note-create", credentialDigest(a.mk));
    await mkdir(ownerDir, { recursive: true });
    const outside = path.join(a.root, "recibo-ajeno.json");
    await writeFile(outside, JSON.stringify({
      fingerprint, base: `Notas/${title}.md`, target: `Notas/${title}.md`,
      text: "SECRETO", hash: hashText("SECRETO"), complete: true,
    }));
    await symlink(outside, path.join(ownerDir, `${op}.json`));
    const r = await a.call({ title, body }, { op });
    assert.equal(r.status, 400, r.text);
    assert.doesNotMatch(r.text, /SECRETO/);
    assert.equal(a.j.vault.exists(`Notas/${title}.md`), false);
  } finally { await a.done(); }

  // Carpeta interna enlazada: no se escribe fuera de .kioku.
  const b = await setup();
  try {
    const outsideDir = path.join(b.root, "fuera-kioku");
    await mkdir(outsideDir);
    await symlink(outsideDir, path.join(b.root, ".kioku", "mobile-note-create"));
    const r = await b.create("Nueva", "x");
    assert.equal(r.status, 400, r.text);
    assert.deepEqual(await readdir(outsideDir), []);
    assert.equal(b.j.vault.exists("Notas/Nueva.md"), false);
  } finally { await b.done(); }

  // Enlace preparado simbólico: no se sigue ni se borra el destino.
  const c = await setup();
  try {
    const op = randomUUID();
    const publishOwner = createHash("sha256").update(`mobile-note-create:${credentialDigest(c.mk)}:${op}`).digest("hex");
    const dir = path.join(c.root, ".kioku", "mobile-operations");
    await mkdir(dir, { recursive: true });
    const outside = path.join(c.root, "stage-ajeno.txt");
    await writeFile(outside, "no tocar");
    const link = path.join(dir, `${publishOwner}.stage`);
    await symlink(outside, link);
    const r = await c.call({ title: "StageEnlazado", body: "x" }, { op });
    assert.equal(r.status, 400, r.text);
    assert.equal(c.j.vault.exists("Notas/StageEnlazado.md"), false);
    assert.equal(await readFile(outside, "utf8"), "no tocar");
    assert.ok((await lstat(link)).isSymbolicLink());
  } finally { await c.done(); }
});

test("alta móvil: borrar tras una caída no hace que el reintento recree la nota", async () => {
  const s = await setup();
  try {
    const op = randomUUID();
    const real = s.j.vault.writeInternal.bind(s.j.vault);
    let n = 0;
    s.j.vault.writeInternal = async (name, text) => {
      if (name.startsWith("mobile-note-create/") && ++n === 2) throw new Error("fallo simulado tras publicar");
      return real(name, text);
    };
    assert.equal((await s.create("CaídaBorrada", "texto", op)).status, 500);
    s.j.vault.writeInternal = real;
    await s.j.deleteNote("Notas/CaídaBorrada.md");
    await s.restart();
    const retry = await s.create("CaídaBorrada", "texto", op);
    assert.equal(retry.status, 200, retry.text);
    assert.equal(retry.json.path, "Notas/CaídaBorrada.md");
    assert.equal(s.j.vault.exists("Notas/CaídaBorrada.md"), false, "no se recrea la nota borrada");
    assert.equal((await s.j.vault.listTrash()).filter((e) => e.path === "Notas/CaídaBorrada.md").length, 1);
  } finally { await s.done(); }
});

test("alta móvil: una nota ajena creada tras preparar la operación no se pisa ni se atribuye", async () => {
  const s = await setup();
  try {
    const op = randomUUID();
    const publish = s.j.vault.writeExclusive.bind(s.j.vault);
    s.j.vault.writeExclusive = async () => { throw new Error("fallo simulado antes de publicar"); };
    assert.equal((await s.call({ title: "Choca", body: "mía" }, { op })).status, 500);
    await s.j.vault.write("Notas/Choca.md", "nota ajena\n", null);
    s.j.vault.writeExclusive = publish;
    await s.restart();
    const retry = await s.call({ title: "Choca", body: "mía" }, { op });
    assert.equal(retry.status, 200, retry.text);
    assert.equal(retry.json.path, "Notas/Choca-2.md");
    assert.equal((await s.j.vault.read("Notas/Choca.md")).text, "nota ajena\n");
    assert.equal(parseNote((await s.j.vault.read(retry.json.path)).text, retry.json.path).body, "mía");
  } finally { await s.done(); }
});

test("alta móvil: id aislado por dispositivo y solo para móviles vinculados", async () => {
  const s = await setup();
  try {
    const op = randomUUID();
    const a = await s.call({ title: "Aislada", body: "de A" }, { op });
    assert.equal(a.status, 200, a.text);
    const other = await s.pair();
    const b = await s.call({ title: "Aislada", body: "de A" }, { op, key: other });
    assert.equal(b.status, 200, b.text);
    assert.notEqual(a.json.path, b.json.path);
    assert.deepEqual(await s.call({ title: "Aislada", body: "de A" }, { op }), a);
    assert.deepEqual(await s.call({ title: "Aislada", body: "de A" }, { op, key: other }), b);

    assert.equal((await s.call({ title: "No", body: "x" }, { key: KEY })).status, 403, "el escritorio no usa el alta móvil");
    assert.equal((await s.call({ title: "No", body: "x" }, { key: null })).status, 401, "sin credencial");
    revokeMobileKey(s.root);
    assert.equal((await s.call({ title: "No", body: "x" }, { key: s.mk })).status, 401, "móvil revocado");
  } finally { await s.done(); }
});

test("alta móvil: valida UUID, título de 300 y cuerpo, y aplica la privacidad también al reintentar", async () => {
  const s = await setup();
  try {
    for (const badOp of [null, "../x", "aaaaaaaa-0001"]) {
      assert.equal((await s.call({ title: "Nota", body: "x" }, { op: badOp })).status, 400, String(badOp));
    }
    for (const bad of [
      { title: "", body: "x" }, { title: "   ", body: "x" }, { title: "a".repeat(301), body: "x" },
      { title: "a\nb", body: "x" }, { title: "a\u0000b", body: "x" }, { title: "Nota" },
      { title: "Nota", body: 7 },
    ]) {
      assert.equal((await s.call(bad, { op: randomUUID() })).status, 400, JSON.stringify(bad));
    }
    const longTitle = "a".repeat(300);
    const ok = await s.call({ title: longTitle, body: "" }, { op: randomUUID() });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(parseNote(ok.json.text, ok.json.path).title, longTitle);

    await s.config(["Notas/"]);
    const blocked = await s.call({ title: "Privada", body: "x" }, { op: randomUUID() });
    assert.equal(blocked.status, 403);
    assert.ok(!(await readdir(path.join(s.root, "Notas"))).includes("Privada.md"));

    await s.config([]);
    const op = randomUUID();
    const visible = await s.call({ title: "Visible", body: "ok" }, { op });
    assert.equal(visible.status, 200, visible.text);
    await s.config(["Notas/Visible.md"]);
    assert.equal((await s.call({ title: "Visible", body: "ok" }, { op })).status, 403, "la privacidad nueva se aplica al reintento");
    await s.config([]);
    assert.deepEqual(await s.call({ title: "Visible", body: "ok" }, { op }), visible);
  } finally { await s.done(); }
});

test("alta móvil: no escribe a través de enlaces simbólicos", async () => {
  const s = await setup();
  try {
    await mkdir(path.join(s.root, "Privado"));
    await symlink(path.join(s.root, "Privado"), path.join(s.root, "Notas"));
    const r = await s.create("Secreta", "x");
    assert.equal(r.status, 400);
    assert.deepEqual(await readdir(path.join(s.root, "Privado")), []);
  } finally { await s.done(); }
});

test("alta móvil: el recibo interno queda con permisos 0600", async () => {
  const s = await setup();
  try {
    assert.equal((await s.create("Permisos", "x", randomUUID())).status, 200);
    const ownerDir = (await readdir(path.join(s.root, ".kioku", "mobile-note-create")))[0];
    const files = await readdir(path.join(s.root, ".kioku", "mobile-note-create", ownerDir));
    assert.equal(files.length, 1);
    const receipt = path.join(s.root, ".kioku", "mobile-note-create", ownerDir, files[0]);
    assert.equal((await stat(receipt)).mode & 0o777, 0o600);
  } finally { await s.done(); }
});
