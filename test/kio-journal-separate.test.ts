import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { KioJournal, JOURNAL_INTRO } from "../src/assistant/journal.ts";
import { tmpVault } from "./helpers.ts";

test("grafo: el diario de Kio no entra (ni aislado ni enlazado); las notas normales siguen y el foco en el diario no rompe", async () => {
  const { root, cleanup } = tmpVault();
  try {
    const j = await Kioku.open({ root });
    await j.createNote({ title: "Viaje", folder: "Notas", body: "Plan del viaje." });
    await j.createNote({ title: "Idea", folder: "Notas", body: "Enlaza a [[Viaje]]." });
    await j.createNote({ title: "2026-12-19", folder: "Kio/Diario", body: "# Diario de Kio\n\n- Creó [[Viaje]]" });
    const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
    writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
    const srv = await startServer(j, { port: 0, webDir: web });
    try {
      const get = async (q: string) => (await (await fetch(`${srv.url}/api/graph?${q}`, { headers: { "x-kioku-key": srv.key } })).json()) as { nodes: { path: string }[]; missing?: string };
      for (const q of ["max=400", "max=400&isolated=1", "max=400&types=all"]) {
        const g = await get(q);
        assert.ok(g.nodes.some((n) => n.path === "Notas/Viaje.md"), q);
        assert.ok(!g.nodes.some((n) => n.path.startsWith("Kio/Diario/")), `${q}: ${g.nodes.map((n) => n.path).join(", ")}`);
      }
      const focused = await get(`focus=${encodeURIComponent("Kio/Diario/2026-12-19.md")}`);
      assert.deepEqual(focused.nodes, []);
      assert.equal(focused.missing, "not-in-graph");
      // La lista de notas del escritorio lo sigue dando: la web lo aparta y lo enseña como «Diario de Kio».
      const notes = (await (await fetch(`${srv.url}/api/notes`, { headers: { "x-kioku-key": srv.key } })).json()) as { path: string }[];
      assert.ok(notes.some((n) => n.path === "Kio/Diario/2026-12-19.md"));
    } finally { await srv.close(); j.close(); }
  } finally { cleanup(); }
});

test("diario de Kio: la nota nueva dice quién la escribe, que no es del usuario y cómo deshacer o borrar", async () => {
  assert.match(JOURNAL_INTRO, /lo escribe Kio/);
  assert.match(JOURNAL_INTRO, /no es una nota tuya/i);
  assert.match(JOURNAL_INTRO, /Lo que ha hecho Kio/);
  assert.match(JOURNAL_INTRO, /borrar/);
  const { root, cleanup } = tmpVault();
  try {
    const j = await Kioku.open({ root });
    const undo = { list: async () => [{ sessionId: "s", summary: "Creó la tarea «Pan»", files: [{ path: "Tareas/Pan.md" }] }] };
    const rel = await new KioJournal(j, undo as never).record({ sessionId: "s", request: "apunta pan", now: new Date("2026-12-19T10:00:00") });
    assert.equal(rel, "Kio/Diario/2026-12-19.md");
    const text = (await j.vault.read(rel!)).text;
    assert.ok(text.includes(JOURNAL_INTRO));
    assert.match(text, /Creó la tarea «Pan»/);
    j.close();
  } finally { cleanup(); }
});
