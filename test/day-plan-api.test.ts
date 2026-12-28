import { test } from "node:test";
import assert from "node:assert/strict";
import { Kioku } from "../src/core/kioku.ts";
import { UndoStore } from "../src/assistant/undo.ts";
import { AssistantTools } from "../src/assistant/tools.ts";
import { SessionRegistry } from "../src/assistant/session.ts";
import { groupsFor } from "../src/assistant/tool-groups.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { tmpVault } from "./helpers.ts";

const NOW = new Date("2026-11-10T08:30:00");
const task = (title: string, fm = "") => `---\ntype: task\ntitle: ${title}\nstatus: todo\n${fm}---\n`;

async function fixture(files: Record<string, string> = {}) {
  const v = tmpVault({
    "Tareas/Banco.md": task("Banco", "due: 2026-11-09\nestimate: 45\n"),
    "Tareas/Informe.md": task("Informe", "due: 2026-11-10\n"),
    "Tareas/En curso.md": task("En curso", "").replace("status: todo", "status: doing"),
    "Tareas/Futura.md": task("Futura", "due: 2026-12-01\n"),
    ...files,
  });
  const j = await Kioku.open({ root: v.root, now: () => NOW });
  return { j, done: () => { j.close(); v.cleanup(); } };
}
const pick = (p: Awaited<ReturnType<Kioku["dayPlan"]>>) => p.slots.map(({ taskPath, start, end }) => ({ taskPath, start, end }));
const blocks = (j: Kioku) => j.calendar.range("2026-11-10", "2026-11-10").items;

test("plan del día: vencidas, de hoy y en curso; guarda bloques enlazados y se deshace de una vez", async () => {
  const f = await fixture();
  try {
    const plan = await f.j.dayPlan();
    assert.deepEqual(plan.slots.map((s) => s.title).sort(), ["Banco", "En curso", "Informe"]);
    assert.equal(plan.slots.find((s) => s.title === "Banco")!.minutes, 45);
    assert.equal(blocks(f.j).length, 0, "proponer no escribe");
    const r = await f.j.applyDayPlan(plan.date, pick(plan));
    assert.equal(r.created.length, 3);
    assert.deepEqual(blocks(f.j).map((b) => [b.kind, b.taskPath]).sort(), [["block", "Tareas/Banco.md"], ["block", "Tareas/En curso.md"], ["block", "Tareas/Informe.md"]]);
    assert.equal((await f.j.dayPlan()).slots.length, 0, "lo ya programado no se vuelve a proponer");
    await new UndoStore(f.j).undo(r.undoId);
    assert.equal(blocks(f.j).length, 0);
  } finally { f.done(); }
});

test("plan del día: si la agenda o las tareas cambian entre medias no escribe nada", async () => {
  const f = await fixture();
  try {
    const plan = await f.j.dayPlan(), slots = pick(plan);
    const last = slots.at(-1)!;
    const cita = await f.j.calendar.create({ id: "cita-nueva-1", title: "Cita", kind: "event", start: last.start, end: last.end });
    await assert.rejects(f.j.applyDayPlan(plan.date, slots), /ya está ocupada/);
    assert.equal(blocks(f.j).length, 1);
    await f.j.calendar.remove(cita.path, cita.hash);
    await f.j.setTaskStatus(slots[0].taskPath, "done");
    await assert.rejects(f.j.applyDayPlan(plan.date, slots), /ya no está pendiente/);
    await assert.rejects(f.j.applyDayPlan("2026-11-09", slots), /otro día/);
    await assert.rejects(f.j.applyDayPlan(plan.date, []), /no es válido/);
    assert.equal(blocks(f.j).length, 0);
  } finally { f.done(); }
});

test("plan del día: `skip` deja fuera tareas y proyectos ocultos", async () => {
  const f = await fixture();
  try {
    const plan = await f.j.dayPlan({ skip: (p) => p === "Tareas/Banco.md" });
    assert.ok(!JSON.stringify(plan).includes("Banco"));
  } finally { f.done(); }
});

test("API del plan: propone, guarda, avisa del conflicto con 409 y no está en el móvil", async () => {
  const f = await fixture();
  const key = "a".repeat(64);
  const srv = await startServer(f.j, { port: 0, key, webDir: f.j.vault.root });
  const call = async (method: string, p: string, body?: unknown, k = key) => {
    const r = await fetch(srv.url + p, { method, headers: { authorization: `Bearer ${k}`, "x-kioku-key": k, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json() as any };
  };
  try {
    const plan = await call("GET", "/api/day-plan");
    assert.equal(plan.status, 200);
    const req = { date: plan.body.date, slots: pick(plan.body) };
    assert.equal((await call("POST", "/api/day-plan/apply", { date: plan.body.date })).status, 400);
    const ok = await call("POST", "/api/day-plan/apply", req);
    assert.equal(ok.status, 200);
    assert.equal(blocks(f.j).length, 3);
    assert.equal((await call("POST", "/api/day-plan/apply", req)).status, 409, "guardar dos veces no duplica");
    assert.equal(blocks(f.j).length, 3);
    assert.equal((await call("POST", "/api/assistant/undo", { id: ok.body.undoId })).status, 200);
    assert.equal(blocks(f.j).length, 0);
    const mobile = loadOrCreateMobileKey(f.j.vault.root);
    assert.equal((await call("GET", "/api/day-plan", undefined, mobile)).status, 403);
    assert.equal((await call("POST", "/api/day-plan/apply", req, mobile)).status, 403);
  } finally { await srv.close(); f.done(); }
});

test("plan del día: usa el horario y el máximo del perfil; dayOff y anyDay", async () => {
  const f = await fixture();
  try {
    await f.j.setProfile({ schedule: { days: [2], start: "16:00", end: "20:00" }, maxTasks: 2 });
    const plan = await f.j.dayPlan();
    assert.deepEqual(plan.window, { start: "16:00", end: "20:00" });
    assert.equal(plan.limit, 2);
    assert.equal(plan.dayOff, undefined);
    assert.equal(plan.slots.length, 2);
    assert.equal(plan.slots[0]!.start, "2026-11-10T16:00");
    assert.equal(plan.unplaced[0]!.reason, "limit");

    await f.j.setProfile({ schedule: { days: [4], start: "16:00", end: "20:00" }, maxTasks: 2 });
    const off = await f.j.dayPlan();
    assert.equal(off.dayOff, true);
    assert.deepEqual(off.slots, []);
    assert.deepEqual(off.unplaced, []);
    const anyDay = await f.j.dayPlan({ anyDay: true });
    assert.equal(anyDay.dayOff, undefined);
    assert.equal(anyDay.slots.length, 2);
    assert.equal(anyDay.slots[0]!.start, "2026-11-10T16:00");
    assert.deepEqual(anyDay.window, { start: "16:00", end: "20:00" });
  } finally { f.done(); }
});

test("API del plan: el perfil guardado llega a /api/day-plan", async () => {
  const f = await fixture();
  const key = "b".repeat(64);
  const srv = await startServer(f.j, { port: 0, key, webDir: f.j.vault.root });
  const headers = { authorization: `Bearer ${key}`, "x-kioku-key": key };
  try {
    await f.j.setProfile({ schedule: { days: [2], start: "16:00", end: "20:00" }, maxTasks: 2 });
    const r = await fetch(srv.url + "/api/day-plan", { headers });
    assert.equal(r.status, 200);
    const plan = await r.json() as { window: { start: string; end: string }; limit: number; slots: unknown[]; dayOff?: true };
    assert.deepEqual(plan.window, { start: "16:00", end: "20:00" });
    assert.equal(plan.limit, 2);
    assert.equal(plan.slots.length, 2);
    assert.equal(plan.dayOff, undefined);

    await f.j.setProfile({ schedule: { days: [4], start: "16:00", end: "20:00" } });
    const off = await (await fetch(srv.url + "/api/day-plan", { headers })).json() as { dayOff?: true; slots: unknown[] };
    assert.equal(off.dayOff, true);
    assert.deepEqual(off.slots, []);
  } finally { await srv.close(); f.done(); }
});

test("Kio: plan_day propone sin lo excluido y create_event enlaza la tarea del bloque", async () => {
  const f = await fixture();
  try {
    const tools = new AssistantTools(f.j, new UndoStore(f.j), { exclude: ["Tareas/Banco.md"] });
    const s = new SessionRegistry().open();
    const plan = JSON.parse((await tools.call(s, "plan_day", {})).text);
    assert.equal(plan.slots.length, 2);
    assert.ok(!JSON.stringify(plan).includes("Banco"));
    const { taskPath, title, start, end } = plan.slots[0];
    const r = await tools.call(s, "create_event", { title, start, end, kind: "block", task: taskPath });
    assert.ok(!r.isError, r.text);
    assert.equal(blocks(f.j)[0].taskPath, taskPath);
    assert.equal((await tools.call(s, "create_event", { title, start, end, task: "Tareas/Banco.md" })).isError, true);
    assert.ok(groupsFor({ message: "planifica mi día" }).includes("agenda"));
  } finally { f.done(); }
});
