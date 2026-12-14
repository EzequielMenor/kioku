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
