import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AssistantEngine } from "../src/assistant/engine.ts";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { tmpVault } from "./helpers.ts";

async function setup(engine: AssistantEngine, clock = () => new Date()) {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root, now: clock });
  const alerts: string[] = [];
  const server = await startServer(j, {
    port: 0, webDir: root, assistant: { engine }, routines: true,
    initiative: { now: clock, notify: async (text) => { alerts.push(text); } },
  });
  const call = async (path: string, body?: unknown) => {
    const r = await fetch(`${server.url}/api/${path}`, {
      method: body ? "POST" : "GET", headers: { "x-kioku-key": server.key, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: r.status, data: await r.json() as Record<string, unknown> };
  };
  return { j, server, call, alerts, close: async () => { await server.close(); j.close(); cleanup(); } };
}

test("captura libre: un único turno guarda la petición literal y distingue fallo previo de respuesta perdida", async () => {
  let ready = false;
  const message = "Todo esto me interesa\n@casa !viernes p2";
  const s = await setup({
    available: async () => ({ ok: ready }),
    ask: async (i) => {
      assert.equal(i.message, message);
      assert.match(i.context ?? "", /Captura rápida/);
      throw new Error("Se cortó después de actuar");
    },
  });
  try {
    const ask = () => s.call("assistant/ask", { surface: "capture", message });
    const unavailable = await ask();
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.data.code, "capture_unavailable");
    const { data } = await s.call("capture", { text: message, natural: true });
    assert.equal(data.kind, "capture");
    assert.ok((await s.j.readNote(String(data.path))).text.includes(message));
    ready = true;
    const interrupted = await ask();
    assert.equal(interrupted.status, 502);
    assert.match(String(interrupted.data.error), /Se cortó/);
    assert.equal(interrupted.data.code, undefined);
    const chat = await s.server.companion.conversation();
    assert.equal(chat.messages[0].text, message);
    assert.equal(s.j.inbox().length, 1);
  } finally { await s.close(); }
});

test("iniciativa: solo al activarla, relaciona agenda y memoria, sin herramientas ni cambios y sin repetir", async () => {
  const now = new Date("2026-12-17T10:00");
  const calls: string[] = [];
  const s = await setup({
    available: async () => ({ ok: true }),
    ask: async (i) => {
      calls.push(i.message);
      const r = await fetch(`${i.daemonUrl}/api/assistant/tools/call`, {
        method: "POST", headers: { authorization: `Bearer ${i.session.token}`, "content-type": "application/json" },
        body: JSON.stringify({ name: "create_task", args: { title: "No autorizada" } }),
      });
      assert.equal((await r.json() as { isError?: boolean }).isError, true);
      return { answer: "A las 10:45 tienes fotografía. ¿Preparamos dos preguntas sobre retratos?" };
    },
  }, () => now);
  try {
    s.j.memory.remember({ section: "Objetivos", text: "Quiero practicar fotografía de retratos" });
    await s.j.calendar.create({ id: randomUUID(), title: "Clase de fotografía", kind: "event", start: "2026-12-17T10:45", end: "2026-12-17T11:30" });
    await s.server.initiative.tick();
    assert.equal(calls.length, 0);
    assert.equal((await s.call("assistant/initiative", { enabled: true })).status, 200);
    await Promise.all([s.server.initiative.tick(), s.server.initiative.tick()]);
    await s.server.initiative.tick();
    assert.equal(calls.length, 1);
    assert.match(calls[0], /Clase de fotografía/);
    assert.match(calls[0], /practicar fotografía/);
    assert.equal(s.j.index.tasks().length, 0);
    assert.equal(s.alerts.length, 1);
    assert.doesNotMatch(s.alerts[0], /fotografía|retratos/);
    const { data } = await s.call("assistant/initiative");
    assert.match(String(data.text), /dos preguntas/);
    const chat = await s.server.companion.conversation("kio-iniciativa");
    assert.deepEqual(chat.messages.map((m) => m.role), ["assistant"]);
    assert.notEqual((await s.server.companion.conversation()).id, chat.id);
    await s.call("assistant/initiative", { dismiss: data.id });
    assert.equal((await s.call("assistant/initiative")).data.text, undefined);
  } finally { await s.close(); }
});

test("iniciativa: retoma un interés del chat, omite móvil, carpetas excluidas y horas de descanso", async () => {
  let now = new Date("2026-12-17T06:00");
  const calls: string[] = [];
  const s = await setup({
    available: async () => ({ ok: true }),
    ask: async (i) => { calls.push(i.message); return { answer: "SILENCIO" }; },
  }, () => now);
  try {
    await s.call("assistant/initiative", { enabled: true });
    await s.j.vault.writeInternal("assistant.json", JSON.stringify({ exclude: ["Calendario/"] }));
    await s.j.calendar.create({ id: randomUUID(), title: "Evento privado", kind: "event", start: "2026-12-17T14:35", end: "2026-12-17T15:00" });
    for (const [id, text] of [["c-ejemplo", "Me interesa aprender italiano"], ["mobile:123456789012:x", "Me interesa un tema privado"]]) {
      await s.server.companion.conversations.append(id, { role: "user", text, ts: new Date("2026-12-15T10:00").toISOString() });
    }
    await s.server.initiative.tick();
    assert.equal(calls.length, 0);
    now = new Date("2026-12-17T14:00");
    await s.server.initiative.tick();
    await s.server.initiative.tick();
    assert.equal(calls.length, 1);
    assert.match(calls[0], /italiano/);
    assert.doesNotMatch(calls[0], /privado/);
    assert.equal(s.alerts.length, 0);
    assert.equal((await s.server.companion.conversation("kio-iniciativa")).messages.length, 0);
  } finally { await s.close(); }
});

test("iniciativa: con horario en el perfil solo sugiere en sus días y horas, al minuto", async () => {
  let now = new Date("2026-12-17T15:59");
  const calls: string[] = [];
  const s = await setup({
    available: async () => ({ ok: true }),
    ask: async (i) => { calls.push(i.message); return { answer: "¿Preparamos la clase?" }; },
  }, () => now);
  try {
    await s.call("assistant/initiative", { enabled: true });
    await s.j.setProfile({ schedule: { days: [4], start: "16:00", end: "20:00" } });
    await s.j.calendar.create({ id: randomUUID(), title: "Clase", kind: "event", start: "2026-12-17T16:45", end: "2026-12-17T17:30" });
    await s.server.initiative.tick();
    assert.equal(calls.length, 0, "un minuto antes de las 16:00 no sugiere");
    now = new Date("2026-12-18T16:30");
    await s.j.calendar.create({ id: randomUUID(), title: "Clase del viernes", kind: "event", start: "2026-12-18T16:45", end: "2026-12-18T17:30" });
    await s.server.initiative.tick();
    assert.equal(calls.length, 0, "en un día no elegido no sugiere aunque esté dentro de las horas");
    now = new Date("2026-12-17T16:00");
    await s.server.initiative.tick();
    assert.equal(calls.length, 1, "a las 16:00 en su día sí sugiere");
  } finally { await s.close(); }
});

test("iniciativa: incluso si decide guardar silencio, limita los intentos a dos por día separados por cuatro horas", async () => {
  let now = new Date("2026-12-17T08:00");
  const calls: string[] = [];
  const s = await setup({
    available: async () => ({ ok: true }),
    ask: async (i) => { calls.push(i.message); return { answer: "SILENCIO" }; },
  }, () => now);
  try {
    await s.call("assistant/initiative", { enabled: true });
    for (const hour of ["08", "11", "12", "17"]) {
      now = new Date(`2026-12-17T${hour}:00`);
      await s.j.calendar.create({ id: randomUUID(), title: `Cita ${hour}`, kind: "event", start: `2026-12-17T${hour}:30`, end: `2026-12-17T${hour}:55` });
      await s.server.initiative.tick();
    }
    assert.equal(calls.length, 2);
    assert.match(calls[0], /Cita 08/);
    assert.match(calls[1], /Cita 12/);
    assert.equal(s.alerts.length, 0);
  } finally { await s.close(); }
});

test("iniciativa: respeta concentración, la sesión de foco y una cita movida mientras Kio redacta", async () => {
  const now = new Date("2026-12-17T10:00");
  let calls = 0;
  const s = await setup({
    available: async () => ({ ok: true }),
    ask: async () => {
      calls++;
      const [item] = s.j.calendar.range("2026-12-17", "2026-12-17").items;
      await s.j.calendar.move(item.path, "2026-12-18T10:45", "2026-12-18T11:30", item.hash);
      return { answer: "¿Preparamos la reunión de hoy?" };
    },
  }, () => now);
  try {
    await s.call("assistant/initiative", { enabled: true });
    await s.j.calendar.create({ id: randomUUID(), title: "Reunión", kind: "event", start: "2026-12-17T10:45", end: "2026-12-17T11:30" });
    await s.server.companion.update({ mode: "focus" });
    await s.server.initiative.tick();
    await s.server.companion.update({ mode: "active" });
    const task = await s.j.capture("t Leer");
    await s.j.startFocus({ taskPath: task.path });
    await s.server.initiative.tick();
    assert.equal((await s.call("assistant/ask", { surface: "capture", message: "Comprar leche" })).data.code, "capture_unavailable");
    assert.equal(calls, 0);
    await s.j.endFocus({});
    await s.server.initiative.tick();
    assert.equal(calls, 1);
    assert.equal(s.alerts.length, 0);
    assert.equal((await s.call("assistant/initiative")).data.text, undefined);
  } finally { await s.close(); }
});
