// Una nota que no está en UTF-8 (p. ej. Latin-1 de Windows) se lee, pero nunca se reescribe: perdería los acentos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import type { VaultError } from "../src/core/vault.ts";
import { tmpVault } from "./helpers.ts";

const refused = (e: VaultError) => e.code === "invalid" && /UTF-8/.test(e.message);

async function setup() {
  const { root, cleanup } = tmpVault({ "Notas/Destino.md": "destino\n" });
  const files = {
    "Notas/Enlaza.md": Buffer.from("Canción de mañana\nver [[Destino]]\n", "latin1"),
    "Tareas/Vieja.md": Buffer.from("---\ntype: task\ntitle: Vieja\nstatus: todo\n---\nNiño\n", "latin1"),
  };
  mkdirSync(path.join(root, "Tareas"), { recursive: true });
  for (const [rel, raw] of Object.entries(files)) writeFileSync(path.join(root, rel), raw);
  const j = await Kioku.open({ root });
  const intact = () => { for (const [rel, raw] of Object.entries(files)) assert.deepEqual(readFileSync(path.join(root, rel)), raw, `${rel} sigue igual`); };
  return { j, root, intact, done: () => { j.close(); cleanup(); } };
}

test("sin UTF-8: guardar con o sin hash se rechaza y el archivo no cambia", async () => {
  const s = await setup();
  try {
    const cur = await s.j.vault.read("Notas/Enlaza.md");
    assert.equal(cur.lossy, true);
    assert.equal((await s.j.vault.read("Notas/Destino.md")).lossy, undefined);
    await assert.rejects(s.j.vault.write("Notas/Enlaza.md", "x", cur.hash), refused);
    await assert.rejects(s.j.vault.write("Notas/Enlaza.md", "x"), refused);
    await assert.rejects(s.j.setTaskStatus("Tareas/Vieja.md", "done"), refused);
    s.intact();
  } finally { s.done(); }
});

test("sin UTF-8: renombrar otra nota a la que enlaza avisa antes de tocar nada", async () => {
  const s = await setup();
  try {
    const { hash } = await s.j.vault.read("Notas/Destino.md");
    await assert.rejects(s.j.renameNote("Notas/Destino.md", { title: "Otro" }, hash), refused);
    assert.equal(readFileSync(path.join(s.root, "Notas/Destino.md"), "utf8"), "destino\n");
    s.intact();
  } finally { s.done(); }
});

test("sin UTF-8: un cambio de Kio con varias notas no se aplica a medias", async () => {
  const s = await setup();
  try {
    const a = await s.j.vault.read("Notas/Destino.md"), b = await s.j.vault.read("Notas/Enlaza.md");
    const p = await s.j.createProposal({ title: "Varias", rationale: "", ops: [
      { op: "update", path: "Notas/Destino.md", before: a.hash, text: "nuevo" },
      { op: "trash", path: "Notas/Enlaza.md", before: b.hash },
    ] } as never);
    await assert.rejects(s.j.applyProposal(p.id), refused);
    assert.equal(readFileSync(path.join(s.root, "Notas/Destino.md"), "utf8"), "destino\n");
    s.intact();
  } finally { s.done(); }
});
