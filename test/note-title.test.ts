// El nombre de la nota sale de fm.title o del archivo: el primer H1 del cuerpo no lo sustituye y el buscador no enseña marcas.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Kioku } from "../src/core/kioku.ts";
import { tmpVault } from "./helpers.ts";

test("el H1 del cuerpo no cambia el nombre de la nota ni al guardar; se sigue encontrando por su nombre", async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  try {
    const note = await j.createNote({ title: "Receta de tortilla", body: "Huevos\nLeche\n" });
    assert.equal(note.title, "Receta de tortilla");

    const cur = await j.vault.read(note.path);
    const saved = await j.saveNote(note.path, cur.text.replace("Huevos\n", "# Ingredientes\n\nHuevos\n"), cur.hash);
    assert.equal(saved.note.title, "Receta de tortilla");

    const listed = j.index.listNotes({ limit: 100 });
    assert.equal(listed.find((n) => n.path === note.path)?.title, "Receta de tortilla");
    const byName = j.index.search("Receta tortilla");
    assert.equal(byName[0]?.path, note.path);
    assert.equal(byName[0]?.title, "Receta de tortilla");
    const byBody = j.index.search("Ingredientes");
    assert.equal(byBody.some((h) => h.path === note.path), true);
  } finally {
    j.close();
    cleanup();
  }
});

test("fm.title se conserva al editar el cuerpo y al renombrar no se pisa el H1 interno", async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  try {
    // El título lleva «:» que no vale en un nombre de archivo: se sanea el archivo y queda como fm.title
    const note = await j.createNote({ title: "Receta: tortilla", body: "Huevos\n" });
    assert.equal(note.title, "Receta: tortilla");
    assert.match(note.path, /Receta tortilla\.md$/, "el archivo se sanea distinto del título");
    const raw = await j.vault.read(note.path);
    assert.match(raw.text, /title: "?Receta: tortilla"?/);

    const edited = await j.saveNote(note.path, raw.text + "\n# Ingredientes\n\nHuevos\n", raw.hash);
    assert.equal(edited.note.title, "Receta: tortilla");

    const after = await j.vault.read(note.path);
    const renamed = await j.renameNote(note.path, { title: "Receta casera", fileName: "receta-casera" }, after.hash);
    assert.equal(renamed.title, "Receta casera");
    const finalText = (await j.vault.read(renamed.path)).text;
    assert.match(finalText, /title: .*Receta casera/);
    assert.match(finalText, /# Ingredientes/, "el título interno de la nota no es el nombre que se renombra");
    assert.equal(j.index.search("Receta casera")[0]?.path, renamed.path);
  } finally {
    j.close();
    cleanup();
  }
});

test("lista y buscador: los fragmentos nunca enseñan #, **, [[ ]] ni - [ ]", async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  try {
    const note = await j.createNote({
      title: "Apuntes de historia",
      body: "# Historia de España\n## Los **romanos** llegaron\n- [ ] Leer [[Pan]]\n- [x] **Repasar**\n",
    });
    const listed = j.index.listNotes({ limit: 100, excerpt: true }).find((n) => n.path === note.path);
    const excerpt = listed?.excerpt ?? "";
    assert.equal(excerpt.includes("#"), false, excerpt);
    assert.equal(/[*\[\]]/.test(excerpt), false, excerpt);
    assert.equal(excerpt.includes("Historia de España"), true);

    for (const q of ["romanos", "Leer", "Repasar"]) {
      const hit = j.index.search(q).find((h) => h.path === note.path);
      assert.ok(hit, `encuentra ${q}`);
      assert.equal(/[#*]|\[\[|\]\]|- \[[ xX]\]/.test(hit.snippet), false, `fragmento limpio de ${q}: ${hit.snippet}`);
    }
  } finally {
    j.close();
    cleanup();
  }
});
