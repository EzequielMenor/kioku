import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import { Kioku } from "../src/core/kioku.ts";
import type { VaultError } from "../src/core/vault.ts";
import type { NoteListItem } from "../web/src/types.ts";
import { tmpVault } from "./helpers.ts";

async function loadPins(): Promise<{
  pinnedNotes(notes: readonly NoteListItem[]): NoteListItem[];
  pinRoute(n: { path: string; type: string }): string;
}> {
  const r = await build({
    entryPoints: [new URL("../web/src/pins.tsx", import.meta.url).pathname],
    bundle: true, write: false, format: "esm", platform: "node", target: "node24",
    jsx: "automatic", jsxImportSource: "preact", loader: { ".css": "empty" }, logLevel: "silent",
  });
  const js = r.outputFiles[0]!.text;
  return await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`) as never;
}

const pins = await loadPins();
const refused = (e: VaultError) => e.code === "invalid" && /UTF-8/.test(e.message);

test("pinnedNotes: solo fijadas, orden alfabético español y desempate por ruta", () => {
  const notes: NoteListItem[] = [
    { path: "Notas/Z.md", title: "Zorro", type: "note", mtime: 1, pinned: true },
    { path: "Notas/A2.md", title: "árbol", type: "note", mtime: 2, pinned: true },
    { path: "Notas/B.md", title: "Banco", type: "note", mtime: 3 },
    { path: "Notas/A1.md", title: "Arbol", type: "note", mtime: 4, pinned: true },
    { path: "Proyectos/P.md", title: "Casa", type: "project", mtime: 5, pinned: true },
  ];
  assert.deepEqual(pins.pinnedNotes(notes).map((n) => n.path), [
    "Notas/A1.md", "Notas/A2.md", "Proyectos/P.md", "Notas/Z.md",
  ]);
});

test("pinRoute: proyecto, base y nota con la ruta codificada por segmentos", () => {
  assert.equal(pins.pinRoute({ path: "Proyectos/Mi proyecto #1.md", type: "project" }), "/proyecto/Proyectos/Mi%20proyecto%20%231.md");
  assert.equal(pins.pinRoute({ path: "Bases/Libros.md", type: "database" }), "/bases/Bases/Libros.md");
  assert.equal(pins.pinRoute({ path: "Notas/Guía.md", type: "note" }), "/nota/Notas/Gu%C3%ADa.md");
});

test("fijar con setProps se ve en listNotes; quitar borra la línea pinned y deja el resto igual", async () => {
  const original = "---\ntitle: Nota\ntype: note\n---\nCuerpo de la nota.\n";
  const { root, cleanup } = tmpVault({ "Notas/Nota.md": original });
  const j = await Kioku.open({ root });
  try {
    await j.setProps("Notas/Nota.md", { pinned: true });
    const row = j.index.listNotes().find((n) => n.path === "Notas/Nota.md");
    assert.equal(row?.pinned, true);
    assert.equal(readFileSync(path.join(root, "Notas/Nota.md"), "utf8").includes("pinned: true"), true);

    await j.setProps("Notas/Nota.md", { pinned: null });
    assert.equal(j.index.listNotes().find((n) => n.path === "Notas/Nota.md")?.pinned, undefined);
    assert.equal(readFileSync(path.join(root, "Notas/Nota.md"), "utf8"), original);
  } finally { j.close(); cleanup(); }
});

test("renombrar una nota fijada conserva pinned; los valores que no son booleano true no cuentan", async () => {
  const { root, cleanup } = tmpVault({
    "Notas/Original.md": "---\ntype: note\n---\ncuerpo\n",
    "Notas/Texto no.md": '---\npinned: "no"\n---\nA\n',
    "Notas/Texto true.md": '---\npinned: "true"\n---\nB\n',
    "Notas/Falso.md": "---\npinned: false\n---\nC\n",
    "Notas/Uno.md": "---\npinned: 1\n---\nD\n",
  });
  const j = await Kioku.open({ root });
  try {
    for (const p of ["Notas/Texto no.md", "Notas/Texto true.md", "Notas/Falso.md", "Notas/Uno.md"]) {
      assert.equal(j.index.listNotes().find((n) => n.path === p)?.pinned, undefined, p);
    }
    await j.setProps("Notas/Original.md", { pinned: true });
    const cur = await j.vault.read("Notas/Original.md");
    const moved = await j.renameNote("Notas/Original.md", { title: "Renombrada" }, cur.hash);
    assert.notEqual(moved.path, "Notas/Original.md");
    assert.equal(j.index.listNotes().find((n) => n.path === moved.path)?.pinned, true);
  } finally { j.close(); cleanup(); }
});

test("sin UTF-8: setProps se rechaza y el archivo no cambia", async () => {
  const { root, cleanup } = tmpVault({ "Notas/Destino.md": "destino\n" });
  const raw = Buffer.from("---\ntitle: Vieja\n---\nNiño\n", "latin1");
  mkdirSync(path.join(root, "Notas"), { recursive: true });
  writeFileSync(path.join(root, "Notas/Vieja.md"), raw);
  const j = await Kioku.open({ root });
  try {
    await assert.rejects(j.setProps("Notas/Vieja.md", { pinned: true }), refused);
    assert.deepEqual(readFileSync(path.join(root, "Notas/Vieja.md")), raw);
  } finally { j.close(); cleanup(); }
});
