// JARV-87: las operaciones offline del móvil deben producir exactamente los mismos bytes que hoy.
// Cada esperado se capturó con la implementación anterior (yaml 2.9.1) para frontmatter variado.
import { test } from "node:test";
import assert from "node:assert/strict";
import { materializeTask, reconcileTaskAcknowledgement } from "../web/src/offline/mobile-editing.ts";
import type { TaskStatus } from "../web/src/offline/store.ts";

type Expected = { ok: string } | { error: string };

const materializeFixtures: {
  name: string;
  local: string;
  expected: Record<"done" | "doing" | "todo", Expected>;
}[] = [
  {
    name: "simple",
    local: "---\ntype: task\nstatus: todo\n---\nCuerpo\n",
    expected: {
      done: { ok: "---\ntype: task\nstatus: done\n---\nCuerpo\n" },
      doing: { ok: "---\ntype: task\nstatus: doing\n---\nCuerpo\n" },
      todo: { ok: "---\ntype: task\nstatus: todo\n---\nCuerpo\n" },
    },
  },
  {
    name: "comillas y comentarios",
    local: "---\n# comentario\ntype: task\nstatus: \"done\" # estado actual\ndone_at: '2025-01-02T03:04:05.000Z'\ntitle: \"Una tarea: con dos puntos\"\ntags: [a, \"b c\"]\n---\nCuerpo\n",
    expected: {
      done: { ok: "---\n# comentario\ntype: task\nstatus: \"done\" # estado actual\ndone_at: '2025-01-02T03:04:05.000Z'\ntitle: \"Una tarea: con dos puntos\"\ntags: [ a, \"b c\" ]\n---\nCuerpo\n" },
      doing: { ok: "---\n# comentario\ntype: task\nstatus: \"doing\" # estado actual\ntitle: \"Una tarea: con dos puntos\"\ntags: [ a, \"b c\" ]\n---\nCuerpo\n" },
      todo: { ok: "---\n# comentario\ntype: task\nstatus: \"todo\" # estado actual\ntitle: \"Una tarea: con dos puntos\"\ntags: [ a, \"b c\" ]\n---\nCuerpo\n" },
    },
  },
  {
    name: "listas, fechas y enlaces",
    local: "---\ntype: task\nstatus: todo\ndue: 2026-12-31\ncreated: 2025-01-02T03:04:05.000Z\ntags:\n  - uno\n  - 'dos'\nproject: \"[[Kioku]]\"\n---\n# Tarea\n\n- [ ] algo\n",
    expected: {
      done: { ok: "---\ntype: task\nstatus: done\ndue: 2026-12-31\ncreated: 2025-01-02T03:04:05.000Z\ntags:\n  - uno\n  - 'dos'\nproject: \"[[Kioku]]\"\n---\n# Tarea\n\n- [ ] algo\n" },
      doing: { ok: "---\ntype: task\nstatus: doing\ndue: 2026-12-31\ncreated: 2025-01-02T03:04:05.000Z\ntags:\n  - uno\n  - 'dos'\nproject: \"[[Kioku]]\"\n---\n# Tarea\n\n- [ ] algo\n" },
      todo: { ok: "---\ntype: task\nstatus: todo\ndue: 2026-12-31\ncreated: 2025-01-02T03:04:05.000Z\ntags:\n  - uno\n  - 'dos'\nproject: \"[[Kioku]]\"\n---\n# Tarea\n\n- [ ] algo\n" },
    },
  },
  {
    name: "claves repetidas",
    local: "---\ntype: task\nstatus: todo\nstatus: doing\ndone_at: old\ndone_at: older\ncustom: 42\n---\nCuerpo\n",
    expected: {
      done: { error: "Frontmatter YAML inválido: no se modifica" },
      doing: { error: "Frontmatter YAML inválido: no se modifica" },
      todo: { error: "Frontmatter YAML inválido: no se modifica" },
    },
  },
  {
    name: "CRLF sin BOM",
    local: "---\r\ntype: task\r\nstatus: todo\r\ncustom: 42\r\n---\r\nCuerpo\r\n",
    expected: {
      done: { ok: "---\ntype: task\nstatus: done\ncustom: 42\n---\nCuerpo\r\n" },
      doing: { ok: "---\ntype: task\nstatus: doing\ncustom: 42\n---\nCuerpo\r\n" },
      todo: { ok: "---\ntype: task\nstatus: todo\ncustom: 42\n---\nCuerpo\r\n" },
    },
  },
  {
    name: "BOM y CRLF",
    local: "\ufeff---\r\ntype: task\r\nstatus: todo\r\n---\r\nCuerpo\r\n",
    expected: {
      done: { ok: "---\ntype: task\nstatus: done\n---\nCuerpo\r\n" },
      doing: { ok: "---\ntype: task\nstatus: doing\n---\nCuerpo\r\n" },
      todo: { ok: "---\ntype: task\nstatus: todo\n---\nCuerpo\r\n" },
    },
  },
  {
    name: "YAML roto",
    local: "---\ntype: task\nstatus: [\n---\nCuerpo\n",
    expected: {
      done: { error: "Frontmatter YAML inválido: no se modifica" },
      doing: { error: "Frontmatter YAML inválido: no se modifica" },
      todo: { error: "Frontmatter YAML inválido: no se modifica" },
    },
  },
  {
    name: "sin frontmatter",
    local: "Solo cuerpo\n",
    expected: {
      done: { ok: "---\nstatus: done\n---\nSolo cuerpo\n" },
      doing: { ok: "---\nstatus: doing\n---\nSolo cuerpo\n" },
      todo: { ok: "---\nstatus: todo\n---\nSolo cuerpo\n" },
    },
  },
  {
    name: "frontmatter vacío",
    local: "---\n---\nCuerpo\n",
    expected: {
      done: { ok: "---\nstatus: done\n---\n---\n---\nCuerpo\n" },
      doing: { ok: "---\nstatus: doing\n---\n---\n---\nCuerpo\n" },
      todo: { ok: "---\nstatus: todo\n---\n---\n---\nCuerpo\n" },
    },
  },
  {
    name: "solo comentarios",
    local: "---\n# solo comentario\n---\nCuerpo\n",
    expected: {
      done: { ok: "---\n# solo comentario\n\nstatus: done\n---\nCuerpo\n" },
      doing: { ok: "---\n# solo comentario\n\nstatus: doing\n---\nCuerpo\n" },
      todo: { ok: "---\n# solo comentario\n\nstatus: todo\n---\nCuerpo\n" },
    },
  },
  {
    name: "fechas, números y yes",
    local: "---\ntype: task\nstatus: todo\ndone_at: \"2025-01-02T03:04:05.000Z\"\nlisted: yes\nnumber: 007\nempty:\n---\nCuerpo\n",
    expected: {
      done: { ok: "---\ntype: task\nstatus: done\ndone_at: \"2025-01-02T03:04:05.000Z\"\nlisted: yes\nnumber: 7\nempty:\n---\nCuerpo\n" },
      doing: { ok: "---\ntype: task\nstatus: doing\nlisted: yes\nnumber: 7\nempty:\n---\nCuerpo\n" },
      todo: { ok: "---\ntype: task\nstatus: todo\nlisted: yes\nnumber: 7\nempty:\n---\nCuerpo\n" },
    },
  },
];

test("offline: materializeTask conserva byte a byte frontmatter variado y el rechazo del YAML inválido", async () => {
  for (const f of materializeFixtures) {
    for (const status of ["done", "doing", "todo"] as const) {
      const expected = f.expected[status];
      if ("error" in expected) await assert.rejects(async () => await materializeTask(f.local, "Tareas/A.md", status), { message: expected.error }, `${f.name} → ${status}`);
      else assert.equal(await materializeTask(f.local, "Tareas/A.md", status), expected.ok, `${f.name} → ${status}`);
    }
  }
});

const reconcileFixtures: {
  name: string;
  local: string;
  remote: string;
  status: TaskStatus;
  expected: string;
}[] = [
  {
    name: "local pendiente no se toca",
    local: "---\ntype: task\nstatus: todo\n---\nCuerpo\n",
    remote: "---\ntype: task\nstatus: done\ndone_at: 2026-01-02T03:04:05.000Z\n---\nCuerpo\n",
    status: "done",
    expected: "---\ntype: task\nstatus: todo\n---\nCuerpo\n",
  },
  {
    name: "local hecho conserva su cuerpo y adopta done_at remoto",
    local: "---\ntype: task\nstatus: done\n---\nCuerpo local nuevo\n",
    remote: "---\ntype: task\nstatus: done\ndone_at: 2026-01-02T03:04:05.000Z\n---\nCuerpo remoto\n",
    status: "done",
    expected: "---\ntype: task\nstatus: done\ndone_at: 2026-01-02T03:04:05.000Z\n---\nCuerpo local nuevo\n",
  },
  {
    name: "comillas y comentarios locales",
    local: "---\n# comentario\ntype: task\nstatus: \"done\" # estado actual\ndone_at: '2025-01-02T03:04:05.000Z'\ntitle: \"Una tarea: con dos puntos\"\ntags: [a, \"b c\"]\n---\nCuerpo local\n",
    remote: "---\n# comentario\ntype: task\nstatus: \"done\" # remoto\ndone_at: '2026-02-03T04:05:06.000Z'\ntitle: \"Otra\"\n---\nRemoto\n",
    status: "done",
    expected: "---\n# comentario\ntype: task\nstatus: \"done\" # estado actual\ndone_at: '2026-02-03T04:05:06.000Z'\ntitle: \"Una tarea: con dos puntos\"\ntags: [ a, \"b c\" ]\n---\nCuerpo local\n",
  },
  {
    name: "CRLF local",
    local: "---\r\ntype: task\r\nstatus: done\r\ncustom: 42\r\n---\r\nCuerpo local\r\n",
    remote: "---\r\ntype: task\r\nstatus: done\r\ndone_at: 2026-01-02T03:04:05.000Z\r\n---\r\nRemoto\r\n",
    status: "done",
    expected: "---\ntype: task\nstatus: done\ncustom: 42\ndone_at: 2026-01-02T03:04:05.000Z\n---\nCuerpo local\r\n",
  },
  {
    name: "BOM y CRLF local",
    local: "\ufeff---\r\ntype: task\r\nstatus: done\r\n---\r\nCuerpo local\r\n",
    remote: "\ufeff---\r\ntype: task\r\nstatus: done\r\ndone_at: 2026-01-02T03:04:05.000Z\r\n---\r\nRemoto\r\n",
    status: "done",
    expected: "---\ntype: task\nstatus: done\ndone_at: 2026-01-02T03:04:05.000Z\n---\nCuerpo local\r\n",
  },
  {
    name: "local con YAML roto no se toca",
    local: "---\ntype: task\nstatus: done\nstatus: [\n---\nCuerpo\n",
    remote: "---\ntype: task\nstatus: done\ndone_at: 2026-01-02T03:04:05.000Z\n---\nRemoto\n",
    status: "done",
    expected: "---\ntype: task\nstatus: done\nstatus: [\n---\nCuerpo\n",
  },
  {
    name: "claves repetidas locales no se tocan",
    local: "---\ntype: task\nstatus: done\nstatus: doing\n---\nCuerpo\n",
    remote: "---\ntype: task\nstatus: done\ndone_at: 2026-01-02T03:04:05.000Z\n---\nRemoto\n",
    status: "done",
    expected: "---\ntype: task\nstatus: done\nstatus: doing\n---\nCuerpo\n",
  },
  {
    name: "remoto sin done_at",
    local: "---\ntype: task\nstatus: done\n---\nCuerpo\n",
    remote: "---\ntype: task\nstatus: done\n---\nRemoto\n",
    status: "done",
    expected: "---\ntype: task\nstatus: done\n---\nCuerpo\n",
  },
  {
    name: "remoto con done_at numérico",
    local: "---\ntype: task\nstatus: done\n---\nCuerpo\n",
    remote: "---\ntype: task\nstatus: done\ndone_at: 20260102\n---\nRemoto\n",
    status: "done",
    expected: "---\ntype: task\nstatus: done\n---\nCuerpo\n",
  },
];

test("offline: reconcileTaskAcknowledgement conserva byte a byte el texto y no pisa estados ni YAML inválidos", async () => {
  for (const f of reconcileFixtures) {
    assert.equal(await reconcileTaskAcknowledgement(f.local, f.remote, f.status), f.expected, f.name);
  }
});
