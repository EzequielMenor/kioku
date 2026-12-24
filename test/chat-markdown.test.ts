import { test } from "node:test";
import assert from "node:assert/strict";
import { parseChatMarkdown, parseInline } from "../web/src/chat-markdown.ts";

test("chat: negrita, cursiva, código y enlaces de nota en línea", () => {
  assert.deepEqual(parseInline("**Bandeja:** vacía, `Notas/Hola.md` y [[Idea]] o [[Notas/Otra|la otra]] *ya*"), [
    { t: "strong", text: "Bandeja:" }, { t: "text", text: " vacía, " }, { t: "code", text: "Notas/Hola.md" },
    { t: "text", text: " y " }, { t: "wiki", target: "Idea", text: "Idea" }, { t: "text", text: " o " },
    { t: "wiki", target: "Notas/Otra", text: "la otra" }, { t: "text", text: " " }, { t: "em", text: "ya" },
  ]);
  assert.deepEqual(parseInline("ver [web](https://example.com) y [mal](javascript:void)"), [
    { t: "text", text: "ver " }, { t: "link", href: "https://example.com", text: "web" }, { t: "text", text: " y mal" },
  ]);
});

test("chat: párrafos, listas, títulos y bloques de código", () => {
  const blocks = parseChatMarkdown("No hice cambios.\nResultado:\n\n- **Uno**\n- dos\n\n1. a\n2. b\n\n## Título\n```\ncódigo **no**\n```");
  assert.deepEqual(blocks.map((b) => b.t), ["p", "ul", "ol", "h", "pre"]);
  assert.equal(blocks[0].t === "p" && blocks[0].lines.length, 2);
  assert.equal(blocks[1].t === "ul" && blocks[1].items.length, 2);
  assert.equal(blocks[4].t === "pre" && blocks[4].text, "código **no**");
});

test("chat: tablas para comparar y citas legibles, con el contenido comprensible sin formato", () => {
  const src = "Comparación:\n\n| Día | Horario |\n|---|---|\n| Martes | 19:00–20:00 |\n| Jueves | 19:00–20:00 |\n\n> **Idea:** responde con el número o tus palabras.\n> Puedes cambiar de opción.";
  const blocks = parseChatMarkdown(src);
  assert.deepEqual(blocks.map((b) => b.t), ["p", "table", "quote"]);
  const table = blocks[1];
  assert.equal(table.t === "table" && table.header.length, 2);
  assert.deepEqual(table.t === "table" && table.rows.map((r) => r.map((c) => c.map((x) => x.t === "text" ? x.text : "").join(""))), [["Martes", "19:00–20:00"], ["Jueves", "19:00–20:00"]]);
  const quote = blocks[2];
  assert.equal(quote.t === "quote" && quote.blocks.length, 1);
  assert.equal(quote.t === "quote" && quote.blocks[0].t === "p" && quote.blocks[0].lines.length, 2);
  assert.deepEqual(parseChatMarkdown("Opciones:\n1. **A** — corta\n2. **B** — larga").map((b) => b.t), ["p", "ol"], "una lista numerada normal no se confunde con tabla");
});

test("chat: el enlace a otra conversación se abre; cualquier otra ruta interna sigue siendo texto", () => {
  assert.deepEqual(parseInline("Ver [La mudanza](#/asistente/chat/c-01abc)"), [
    { t: "text", text: "Ver " }, { t: "chat", id: "c-01abc", text: "La mudanza" },
  ]);
  for (const href of ["#/ajustes", "#/asistente/chat/", "#/asistente/chat/a/b", "#/asistente/chat/a%22b", "#/asistente/chat/mobile:abc:1"]) {
    assert.deepEqual(parseInline(`[x](${href})`), [{ t: "text", text: "x" }], href);
  }
});
