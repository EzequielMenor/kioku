import { test } from "node:test";
import assert from "node:assert/strict";
import { applyFormat, enterInMarkup, filterSlashCommands, matchSlashTrigger, SLASH_COMMANDS, toggleInlineWrap, toggleTaskInBody, type FormatEdit } from "../web/src/editor-commands.ts";
import { MOD } from "../web/src/keys.ts";

const applyEdit = (doc: string, e: FormatEdit): string => doc.slice(0, e.from) + e.insert + doc.slice(e.to);
const selected = (doc: string, e: FormatEdit): string => {
  const out = applyEdit(doc, e);
  const a = Math.min(e.anchor, e.head), b = Math.max(e.anchor, e.head);
  return out.slice(a, b);
};

test("SLASH_COMMANDS: las pistas de atajos usan la tecla del sistema (⌘ en Mac, Ctrl en el resto)", () => {
  const byId = Object.fromEntries(SLASH_COMMANDS.map((c) => [c.id, c]));
  const key = MOD === "⌘" ? "⌘" : "Ctrl+";
  assert.equal(byId.bold.hint, `**texto** · ${key}B`);
  assert.equal(byId.italic.hint, `*texto* · ${key}I`);
  assert.equal(byId.bold.hint.includes("Ctrl"), MOD !== "⌘");
});

test("matchSlashTrigger: activa tras inicio de línea o espacio e ignora URLs, código y [[enlaces]]", () => {
  assert.deepEqual(matchSlashTrigger("/", 10), { from: 10, query: "", linePrefix: "" });
  assert.deepEqual(matchSlashTrigger("Hola /neg", 0), { from: 5, query: "neg", linePrefix: "Hola " });
  assert.deepEqual(matchSlashTrigger("- /tar", 20), { from: 22, query: "tar", linePrefix: "- " });
  assert.deepEqual(matchSlashTrigger("> /cit", 0), { from: 2, query: "cit", linePrefix: "> " });

  // No debe dispararse en rutas, URLs, código en línea, ni dentro de [[...]] ni tras espacio
  assert.equal(matchSlashTrigger("https://kioku.app", 0), null);
  assert.equal(matchSlashTrigger("ruta/sub", 0), null);
  assert.equal(matchSlashTrigger("`/neg", 0), null);
  assert.equal(matchSlashTrigger("[[Notas/neg", 0), null);
  assert.equal(matchSlashTrigger("[[ /neg", 0), null);
  assert.equal(matchSlashTrigger("[[Ok]] /h1", 0)?.query, "h1");
  assert.equal(matchSlashTrigger("sí / no", 0), null);
});

test("filterSlashCommands: busca por etiqueta, markdown y sin tildes", () => {
  assert.equal(filterSlashCommands("").length, SLASH_COMMANDS.length);
  assert.equal(filterSlashCommands("titulo")[0]?.id, "h1");
  assert.equal(filterSlashCommands("h2")[0]?.id, "h2");
  assert.equal(filterSlashCommands("bold")[0]?.id, "bold");
  assert.equal(filterSlashCommands("neg")[0]?.id, "bold");
  assert.equal(filterSlashCommands("tar")[0]?.id, "todo");
  assert.equal(filterSlashCommands("enlace")[0]?.id, "link");
  assert.equal(filterSlashCommands("zzzzz").length, 0);
});

test("SLASH_COMMANDS: produce inserciones y posiciones de cursor correctas", () => {
  const byId = Object.fromEntries(SLASH_COMMANDS.map((c) => [c.id, c]));
  assert.deepEqual(byId.h1.applyText({ linePrefix: "" }), { insert: "# ", cursorOffset: 2 });
  assert.deepEqual(byId.bold.applyText({ linePrefix: "Hola " }), { insert: "****", cursorOffset: 2 });
  assert.deepEqual(byId.italic.applyText({ linePrefix: "" }), { insert: "**", cursorOffset: 1 });
  assert.deepEqual(byId.codeblock.applyText({ linePrefix: "" }), { insert: "```\n\n```", cursorOffset: 4 });
  assert.deepEqual(byId.link.applyText({ linePrefix: "" }), { insert: "[[", cursorOffset: 2, reopenLinks: true });
  assert.equal(byId.divider.applyText({ linePrefix: "" }).insert, "---\n");
  assert.equal(byId.divider.applyText({ linePrefix: "Texto " }).insert, "\n---\n");
});

test("toggleInlineWrap: envuelve y desenvuelve negrita (**) y cursiva (*) sin confundirse", () => {
  // Sin selección: inserta pares y sitúa el cursor en medio; segunda vez los quita
  const r1 = toggleInlineWrap("Hola ", 5, 5, "**");
  assert.equal(r1.insert, "****");
  assert.equal(r1.anchor, 7);
  const r1Undo = toggleInlineWrap("Hola ****", 7, 7, "**");
  assert.deepEqual(r1Undo, { from: 5, to: 9, insert: "", anchor: 5, head: 5 });

  // Con selección: envuelve texto
  const r2 = toggleInlineWrap("Hola mundo", 5, 10, "**");
  assert.deepEqual(r2, { from: 5, to: 10, insert: "**mundo**", anchor: 7, head: 12 });

  // Con selección ya envuelta fuera: desenvuelve
  const r3 = toggleInlineWrap("Hola **mundo**", 7, 12, "**");
  assert.deepEqual(r3, { from: 5, to: 14, insert: "mundo", anchor: 5, head: 10 });

  // Cursiva dentro de negrita (**mundo**): aplicar * no rompe ni desenvuelve **
  const r4 = toggleInlineWrap("Hola **mundo**", 7, 12, "*");
  assert.deepEqual(r4, { from: 7, to: 12, insert: "*mundo*", anchor: 8, head: 13 });

  // Quitar negrita cuando hay código u otro formato dentro: rodea la expresión aunque haya marcas internas
  const nested = "**`Marta`**";
  const r5 = applyFormat(nested, 3, 8, "bold");
  assert.equal(applyEdit(nested, r5), "`Marta`");
  assert.equal(selected(nested, r5), "Marta");
  // En ***Marta*** cada toque quita su formato sin duplicar ni romper el otro
  const triple = "***Marta***";
  assert.equal(applyEdit(triple, applyFormat(triple, 3, 8, "bold")), "*Marta*");
  assert.equal(applyEdit(triple, applyFormat(triple, 3, 8, "italic")), "**Marta**");
  // Enlace dentro de negrita: quitar enlace deja la negrita intacta
  assert.equal(applyEdit("**[[Marta]]**", applyFormat("**[[Marta]]**", 4, 9, "link")), "**Marta**");
  // Pulsar dos veces sin selección deja la línea como estaba (no acumula marcas)
  const first = applyFormat("Quedar", 0, 0, "bold");
  assert.equal(applyEdit("Quedar", first), "****Quedar");
  const second = applyFormat("****Quedar", first.anchor, first.head, "bold");
  assert.equal(applyEdit("****Quedar", second), "Quedar");
  assert.equal(second.anchor, 0);
});

test("applyFormat: títulos por nivel, sin acumular, y Texto normal quita el título", () => {
  assert.equal(applyEdit("Hola", applyFormat("Hola", 0, 4, "h1")), "# Hola");
  assert.equal(applyEdit("# Hola", applyFormat("# Hola", 2, 6, "h1")), "Hola", "otra vez el mismo nivel lo quita");
  assert.equal(applyEdit("# Hola", applyFormat("# Hola", 2, 6, "h2")), "## Hola");
  assert.equal(applyEdit("## Hola", applyFormat("## Hola", 3, 7, "plain")), "Hola");
  const multi = "Uno\nDos";
  const h = applyFormat(multi, 0, multi.length, "h2");
  assert.equal(applyEdit(multi, h), "## Uno\n## Dos");
  const h1 = applyFormat("## Uno\n## Dos", 0, "## Uno\n## Dos".length, "h1");
  assert.equal(applyEdit("## Uno\n## Dos", h1), "# Uno\n# Dos");
  const off = applyFormat("## Uno\n## Dos", 0, "## Uno\n## Dos".length, "h2");
  assert.equal(applyEdit("## Uno\n## Dos", off), "Uno\nDos");
});

test("applyFormat: Lista sobre una casilla da una viñeta limpia y nunca deja [ ] sueltos", () => {
  const cb = "- [ ] Leche";
  const bullet = applyFormat(cb, 0, cb.length, "bullet");
  assert.equal(applyEdit(cb, bullet), "- Leche");
  // Otra vez en la línea ya convertida: quita la viñeta
  assert.equal(applyEdit("- Leche", applyFormat("- Leche", 0, 6, "bullet")), "Leche");
  // Viñeta → casilla → quitar casilla deja texto normal
  assert.equal(applyEdit("- Leche", applyFormat("- Leche", 0, 6, "todo")), "- [ ] Leche");
  assert.equal(applyEdit("- [ ] Leche", applyFormat("- [ ] Leche", 0, 10, "todo")), "Leche");
  // Casilla marcada conserva su marca al convertir una selección mixta en casillas
  const mixed = "- [ ] Leche\n- Huevos";
  assert.equal(applyEdit(mixed, applyFormat(mixed, 0, mixed.length, "todo")), "- [ ] Leche\n- [ ] Huevos");
  const checkedMix = "- [x] Leche\n- Huevos";
  assert.equal(applyEdit(checkedMix, applyFormat(checkedMix, 0, checkedMix.length, "todo")), "- [x] Leche\n- [ ] Huevos");
  // Cita se pone y se quita en varias líneas
  const q = "Hola\nMundo";
  assert.equal(applyEdit(q, applyFormat(q, 0, q.length, "quote")), "> Hola\n> Mundo");
  assert.equal(applyEdit("> Hola\n> Mundo", applyFormat("> Hola\n> Mundo", 0, 14, "quote")), "Hola\nMundo");
});

test("enterInMarkup: Intro continúa lista, casilla, numerada y cita; sobre el elemento vacío sale", () => {
  assert.deepEqual(enterInMarkup("- [ ] Leche"), { exit: false, insert: "\n- [ ] " });
  assert.deepEqual(enterInMarkup("- [x] Pan"), { exit: false, insert: "\n- [ ] " });
  assert.deepEqual(enterInMarkup("- [ ] "), { exit: true });
  assert.deepEqual(enterInMarkup("  - [ ] Sal"), { exit: false, insert: "\n  - [ ] " });
  assert.deepEqual(enterInMarkup("- Leche"), { exit: false, insert: "\n- " });
  assert.deepEqual(enterInMarkup("- "), { exit: true });
  assert.deepEqual(enterInMarkup("1. Uno"), { exit: false, insert: "\n2. " });
  assert.deepEqual(enterInMarkup("3. "), { exit: true });
  assert.deepEqual(enterInMarkup("> Hola"), { exit: false, insert: "\n> " });
  assert.deepEqual(enterInMarkup("> "), { exit: true });
  assert.equal(enterInMarkup("Texto normal"), null);
});

test("toggleTaskInBody: marca y desmarca solo la casilla de esa línea", () => {
  const body = "Lista\n- [ ] Leche\n- [x] Pan\n\n- [ ] Sal";
  assert.equal(toggleTaskInBody(body, 1, true), "Lista\n- [x] Leche\n- [x] Pan\n\n- [ ] Sal");
  assert.equal(toggleTaskInBody(body, 2, false), "Lista\n- [ ] Leche\n- [ ] Pan\n\n- [ ] Sal");
  assert.equal(toggleTaskInBody(body, 4, true), "Lista\n- [ ] Leche\n- [x] Pan\n\n- [x] Sal");
  assert.equal(toggleTaskInBody(body, 0, true), body, "una línea normal no cambia");
  assert.equal(toggleTaskInBody("  - [ ] Sub", 0, true), "  - [x] Sub", "respeta la sangría");
});
