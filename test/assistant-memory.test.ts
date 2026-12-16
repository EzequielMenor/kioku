// La memoria de Kio: una nota visible que sabe ampliar, corregir y olvidar, siempre con Deshacer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Kioku } from "../src/core/kioku.ts";
import { AssistantTools, KIO_MEMORY_PATH } from "../src/assistant/tools.ts";
import { SessionRegistry } from "../src/assistant/session.ts";
import { UndoStore } from "../src/assistant/undo.ts";
import { memoryEntries, withoutEntry } from "../web/src/kio-memory.ts";
import { tmpVault } from "./helpers.ts";

async function setup() {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const undo = new UndoStore(j), tools = new AssistantTools(j, undo), reg = new SessionRegistry(), s = reg.open();
  const call = (name: string, args: unknown, sess = s) => tools.call(sess, name, args);
  const text = async () => (await j.readNote(KIO_MEMORY_PATH)).text;
  return { j, undo, reg, s, call, text, cleanup: () => { j.close(); cleanup(); } };
}

test("corregir un recuerdo lo sustituye en su sitio; no deja el viejo y el nuevo a la vez", async () => {
  const t = await setup();
  try {
    await t.call("remember", { section: "Sobre ti", text: "Vive en Vigo" });
    await t.call("remember", { section: "Preferencias", text: "Le gusta el té" });
    const r = await t.call("remember", { section: "Sobre ti", text: "Vive en Lugo", replaces: "vive en vigo" });
    assert.ok(!r.isError, r.text);
    assert.match(await t.text(), /## Sobre ti\n\n- Vive en Lugo\n/);
    assert.doesNotMatch(await t.text(), /Vigo/);
    await t.undo.undo(r.undoId!);
    assert.match(await t.text(), /- Vive en Vigo/);
    assert.match((await t.call("remember", { text: "x", replaces: "no existe" })).text, /No encuentro/);
  } finally { t.cleanup(); }
});

test("olvidar quita solo esa línea, se puede deshacer y ante la duda no borra nada", async () => {
  const t = await setup();
  try {
    await t.call("remember", { section: "Contexto", text: "Trabaja en la tienda A" });
    await t.call("remember", { section: "Contexto", text: "Trabaja los sábados" });
    assert.match((await t.call("forget", { text: "Trabaja" })).text, /varios/);
    const r = await t.call("forget", { text: "los sábados" });
    assert.ok(!r.isError, r.text);
    assert.doesNotMatch(await t.text(), /sábados/);
    assert.match(await t.text(), /tienda A/);
    await t.undo.undo(r.undoId!);
    assert.match(await t.text(), /sábados/);
  } finally { t.cleanup(); }
});

test("no repite lo que ya sabe aunque cambien mayúsculas, tildes o el punto; llena, pide ordenar", async () => {
  const t = await setup();
  try {
    await t.call("remember", { text: "Prefiere el café sin azúcar" });
    assert.match((await t.call("remember", { text: "prefiere el cafe sin azucar." })).text, /Ya lo/);
    let last = "";
    for (let i = 0; i < 40; i++) last = (await t.call("remember", { text: `Dato ${i} ${"x".repeat(250)}` })).text;
    assert.match(last, /llena/);
    assert.ok((await t.text()).length <= 6000, "todo lo guardado cabe en lo que Kio lee");
  } finally { t.cleanup(); }
});

test("ni el móvil ni una petición que ha leído internet la tocan", async () => {
  const t = await setup();
  try {
    await t.call("remember", { text: "Le gusta el mar" });
    t.s.web = true;
    assert.equal((await t.call("forget", { text: "Le gusta el mar" })).isError, true);
    assert.equal((await t.call("remember", { text: "otra" })).isError, true);
    assert.match(await t.text(), /mar/);
  } finally { t.cleanup(); }
});

test("pantalla: separa los recuerdos por sección y quita solo el elegido", () => {
  const text = "---\ntitle: Memoria\n---\n# Memoria de Kio\n\nLo que sabe.\n\n## Sobre ti\n\n- A\n- B\n\n## Objetivos\n\n## Contexto\n\n- A\n";
  assert.deepEqual(memoryEntries(text).map((e) => [e.section, e.text]), [["Sobre ti", "A"], ["Sobre ti", "B"], ["Contexto", "A"]]);
  assert.equal(withoutEntry(text, memoryEntries(text)[2]), text.replace("## Contexto\n\n- A\n", "## Contexto\n\n"));
});
