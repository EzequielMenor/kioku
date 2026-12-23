import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { parseBlockInfo } from "../src/core/calendar.ts";
import {
  describeRecurrence, expandOccurrences, formatRule, isSeriesOccurrence, parseRecurrence, wallToInstant,
} from "../src/core/calendar-recurrence.ts";
import { DEFAULT_NOTIFY_CONFIG, dueNotifications } from "../src/core/notifications.ts";
import { Notifier, type Channel } from "../src/server/notifier.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "c".repeat(64);
const FM = (extra: string) => `---\ntype: block\nkind: event\n${extra}---\n`;

test("RRULE: subconjunto, español de repeat.ts, reglas inválidas preservadas y descripción legible", () => {
  const r = parseRecurrence("FREQ=WEEKLY;BYDAY=TU");
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.deepEqual(r.rule.byday, [2]);
    assert.equal(r.canonical, "FREQ=WEEKLY;BYDAY=TU");
    assert.match(describeRecurrence(r.rule), /cada martes/);
  }
  const es = parseRecurrence("cada mes el día 31");
  assert.equal(es.ok, true);
  if (es.ok) assert.equal(es.canonical, "FREQ=MONTHLY;BYMONTHDAY=31");
  const annual = parseRecurrence("FREQ=YEARLY;BYMONTH=5;BYMONTHDAY=3");
  assert.equal(annual.ok, true);
  if (annual.ok) assert.equal(parseRecurrence(formatRule(annual.rule)).ok, true);
  for (const bad of ["FREQ=HOURLY", "FREQ=WEEKLY;BYDAY=XX", "FREQ=MONTHLY;BYDAY=MO", "FREQ=WEEKLY;COUNT=2;UNTIL=2026-01-01", "cada 3 días después de hacerla", ""]) {
    assert.equal(parseRecurrence(bad).ok, false, bad);
  }
  const note = { type: "block", kind: "event", title: "Mala", start: "2026-03-03T10:00", end: "2026-03-03T11:00", repeat: "FREQ=NOPE" };
  const info = parseBlockInfo(note);
  assert.equal(info.data.repeat, "FREQ=NOPE", "la regla ilegible no se borra");
  assert.ok(info.repeatError);
  assert.equal(info.rule, undefined);
});

test("repetición semanal: todas las semanas, reglas mensuales con fin de mes y COUNT/UNTIL", () => {
  const rule = parseRecurrence("FREQ=WEEKLY;BYDAY=TU") as { ok: true; rule: any };
  const occ = expandOccurrences({
    start: "2026-03-03T10:00", end: "2026-03-03T11:00", allDay: false,
    rule: rule.rule, from: "2026-03-01", to: "2026-03-31",
  });
  assert.deepEqual(occ.map((o) => o.start), ["2026-03-03T10:00", "2026-03-10T10:00", "2026-03-17T10:00", "2026-03-24T10:00", "2026-03-31T10:00"]);
  const monthly = parseRecurrence("FREQ=MONTHLY;BYMONTHDAY=31");
  assert.equal(monthly.ok, true);
  if (monthly.ok) {
    const dates = expandOccurrences({ start: "2026-01-31T09:00", end: "2026-01-31T10:00", allDay: false, rule: monthly.rule, from: "2026-01-01", to: "2026-04-30" }).map((o) => o.start);
    assert.deepEqual(dates, ["2026-01-31T09:00", "2026-02-28T09:00", "2026-03-31T09:00", "2026-04-30T09:00"], "mes corto → último día, como repeat.ts");
    assert.ok(!dates.includes("2026-02-31T09:00"));
  }
  const until = parseRecurrence("FREQ=DAILY;UNTIL=2026-03-05");
  assert.equal(until.ok, true);
  if (until.ok) {
    const dates = expandOccurrences({ start: "2026-03-01T08:00", end: "2026-03-01T09:00", allDay: false, rule: until.rule, from: "2026-03-01", to: "2026-03-10" }).map((o) => o.start.slice(0, 10));
    assert.deepEqual(dates, ["2026-03-01", "2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05"]);
  }
  const count = parseRecurrence("FREQ=WEEKLY;BYDAY=TU;COUNT=3");
  assert.equal(count.ok, true);
  if (count.ok) {
    assert.equal(isSeriesOccurrence({ start: "2026-03-03T10:00", end: "2026-03-03T11:00", allDay: false, rule: count.rule }, "2026-03-17T10:00"), true);
    assert.equal(isSeriesOccurrence({ start: "2026-03-03T10:00", end: "2026-03-03T11:00", allDay: false, rule: count.rule }, "2026-03-24T10:00"), false);
  }
});

test("todo el día: por fechas, varios días y anual; no se mueve con la zona del proceso", () => {
  const old = process.env.TZ;
  try {
    process.env.TZ = "Europe/Madrid";
    const annual = parseRecurrence("FREQ=YEARLY;BYMONTH=5;BYMONTHDAY=3") as { ok: true; rule: any };
    const occ = expandOccurrences({ start: "2026-05-03", end: "2026-05-04", allDay: true, rule: annual.rule, from: "2027-05-01", to: "2027-05-10" });
    assert.deepEqual(occ.map((o) => [o.apiStart, o.apiEnd]), [["2027-05-03T00:00", "2027-05-04T00:00"]]);
    process.env.TZ = "America/New_York";
    const again = expandOccurrences({ start: "2026-05-03", end: "2026-05-04", allDay: true, rule: annual.rule, from: "2027-05-01", to: "2027-05-10" });
    assert.deepEqual(again.map((o) => [o.apiStart, o.apiEnd]), [["2027-05-03T00:00", "2027-05-04T00:00"]]);
    const vacations = { start: "2026-08-01", end: "2026-08-08", allDay: true, rule: parseRecurrence("FREQ=YEARLY") as { ok: true; rule: any } };
    const days = expandOccurrences({ ...vacations, rule: vacations.rule.rule, from: "2027-08-07", to: "2027-08-07" });
    assert.equal(days.length, 1);
    assert.equal(days[0].apiStart, "2027-08-01T00:00");
    assert.equal(days[0].apiEnd, "2027-08-08T00:00");
  } finally { process.env.TZ = old; }
});

test("zonas IANA: Madrid 9:00 sigue a las 9:00 en Madrid en el cambio de hora; hueco y hora doble; cruzar medianoche", () => {
  const old = process.env.TZ;
  try {
    process.env.TZ = "Europe/Madrid";
    const rule = parseRecurrence("FREQ=WEEKLY;BYDAY=SU") as { ok: true; rule: any };
    const occ = expandOccurrences({
      start: "2026-03-22T09:00", end: "2026-03-22T10:00", allDay: false, tz: "Europe/Madrid", rule: rule.rule,
      from: "2026-03-20", to: "2026-03-31",
    });
    assert.deepEqual(occ.map((o) => o.start), ["2026-03-22T09:00", "2026-03-29T09:00"]);
    assert.deepEqual(occ.map((o) => o.apiStart), ["2026-03-22T09:00", "2026-03-29T09:00"], "hora de pared estable en Madrid");
    assert.equal(new Date(wallToInstant("2026-03-22T09:00", "Europe/Madrid")).toISOString(), "2026-03-22T08:00:00.000Z");
    assert.equal(new Date(wallToInstant("2026-03-29T09:00", "Europe/Madrid")).toISOString(), "2026-03-29T07:00:00.000Z");

    // Cambiar la zona del proceso no mueve el instante: solo cambia su hora local mostrada.
    process.env.TZ = "America/New_York";
    const ny = expandOccurrences({
      start: "2026-03-22T09:00", end: "2026-03-22T10:00", allDay: false, tz: "Europe/Madrid", rule: rule.rule,
      from: "2026-03-20", to: "2026-03-31",
    });
    assert.deepEqual(ny.map((o) => o.apiStart), ["2026-03-22T04:00", "2026-03-29T03:00"]);
    assert.equal(new Date(ny[0].startMs).toISOString(), "2026-03-22T08:00:00.000Z");
    assert.equal(new Date(ny[1].startMs).toISOString(), "2026-03-29T07:00:00.000Z");

    // Hueco de marzo: 02:30 inexistente se resuelve al siguiente instante válido (03:30).
    process.env.TZ = "Europe/Madrid";
    const gap = expandOccurrences({ start: "2026-03-29T02:30", end: "2026-03-29T03:30", allDay: false, tz: "Europe/Madrid", from: "2026-03-29", to: "2026-03-29" });
    assert.equal(gap.length, 1);
    assert.equal(gap[0].apiStart, "2026-03-29T03:30", "02:30 → 03:30");
    assert.ok(gap[0].endMs > gap[0].startMs);
    // Hora doble de octubre: una sola ocurrencia (la primera).
    const doubled = expandOccurrences({ start: "2026-10-25T02:30", end: "2026-10-25T03:30", allDay: false, tz: "Europe/Madrid", from: "2026-10-25", to: "2026-10-25" });
    assert.equal(doubled.length, 1);
    assert.equal(new Date(doubled[0].startMs).toISOString(), "2026-10-25T00:30:00.000Z");
    // Un evento que cruza medianoche cambia de día al mostrarse en otra zona.
    process.env.TZ = "Asia/Tokyo";
    const cross = expandOccurrences({ start: "2026-11-06T23:30", end: "2026-11-07T00:30", allDay: false, tz: "Europe/Madrid", from: "2026-11-07", to: "2026-11-07" });
    assert.equal(cross.length, 1);
    assert.equal(cross[0].apiStart, "2026-11-07T07:30");
    assert.equal(cross[0].apiEnd, "2026-11-07T08:30");
    assert.equal(cross[0].endMs - cross[0].startMs, 60 * 60_000);
  } finally { process.env.TZ = old; }
});

async function apiSetup(seed: Record<string, string> = {}, exclude: string[] = ["Privado/"]) {
  const { root, cleanup } = tmpVault(seed);
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  writeFileSync(path.join(root, ".kioku", "mobile.json"), JSON.stringify({ exclude }));
  const j = await Kioku.open({ root, now: () => new Date("2026-03-03T09:00:00") });
  const srv = await startServer(j, { port: 0, webDir: web, key: KEY });
  const mk = loadOrCreateMobileKey(root);
  const call = async (method: string, p: string, body?: unknown, key: string | null = KEY) => {
    const r = await fetch(srv.url + p, { method, headers: { ...(key ? { "x-kioku-key": key } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, text: await r.text(), get json() { try { return JSON.parse(this.text); } catch { return null; } } };
  };
  const mobile = (method: string, p: string, body?: unknown) => call(method, p, body, mk);
  return { j, root, call, mobile, srv, done: async () => { await srv.close(); j.close(); cleanup(); } };
}

test("API: serie semanal en una sola nota, excepciones en la misma nota y cliente antiguo rechazado", async () => {
  const t = await apiSetup();
  try {
    const created = await t.call("POST", "/api/calendar/create", {
      id: "reunion-semanal-1", title: "Reunión", kind: "event",
      start: "2026-03-03T10:00", end: "2026-03-03T11:00", repeat: "FREQ=WEEKLY;BYDAY=TU",
    });
    assert.equal(created.status, 200, created.text);
    assert.equal(created.json.path, "Calendario/reunion-semanal-1.md");
    assert.equal(created.json.repeat, "FREQ=WEEKLY;BYDAY=TU");
    const notePath = created.json.path;
    const noteBefore = (await t.j.readNote(notePath)).text;
    const files = readdirSync(path.join(t.root, "Calendario"));
    assert.deepEqual(files, ["reunion-semanal-1.md"], "una serie es una sola nota");

    const day = "from=2026-03-10&to=2026-03-10";
    const got = await t.call("GET", "/api/calendar?" + day);
    assert.equal(got.json.items.length, 1);
    const occ = got.json.items[0];
    assert.equal(occ.start, "2026-03-10T10:00");
    assert.equal(occ.occurrence, "2026-03-10T10:00");
    assert.equal(occ.seriesPath, notePath);
    assert.equal(occ.path, `${notePath}/2026-03-10T10-00.md`);
    assert.equal(occ.repeat, "FREQ=WEEKLY;BYDAY=TU");

    // Cliente antiguo con solo ruta y hash: no cambia toda la serie y responde claro.
    const oldMove = await t.call("POST", "/api/calendar/move", { path: notePath, start: "2026-03-11T10:00", end: "2026-03-11T11:00", hash: occ.hash });
    assert.equal(oldMove.status, 400, oldMove.text);
    assert.match(oldMove.json.error, /se repite|solo esta|occurrence|series/i);
    assert.equal((await t.j.readNote(notePath)).text, noteBefore, "nada cambió");
    const oldDelete = await t.call("POST", "/api/calendar/delete", { path: notePath, hash: occ.hash });
    assert.equal(oldDelete.status, 400);

    // Mover solo la ocurrencia del 10: excepción en la misma nota; las demás no se mueven.
    const moved = await t.call("POST", "/api/calendar/move", {
      path: occ.path, occurrence: occ.occurrence, scope: "occurrence",
      start: "2026-03-11T11:00", end: "2026-03-11T12:00", hash: occ.hash,
    });
    assert.equal(moved.status, 200, moved.text);
    assert.equal(moved.json.start, "2026-03-11T11:00");
    assert.equal(moved.json.occurrence, occ.occurrence);
    assert.equal(readdirSync(path.join(t.root, "Calendario")).length, 1, "sin notas nuevas");
    const noteText = (await t.j.readNote(notePath)).text;
    assert.match(noteText, /exceptions:/);
    assert.match(noteText, /occurrence: 2026-03-10T10:00/);
    assert.match(noteText, /start: '?2026-03-11T11:00/);
    // El 10 ya no está, el 11 sí, y el 17 sigue a su hora.
    assert.equal((await t.call("GET", "/api/calendar?from=2026-03-10&to=2026-03-10")).json.items.length, 0);
    const movedDay = await t.call("GET", "/api/calendar?from=2026-03-11&to=2026-03-11");
    assert.equal(movedDay.json.items.length, 1);
    assert.equal(movedDay.json.items[0].start, "2026-03-11T11:00");
    assert.equal(movedDay.json.items[0].occurrence, "2026-03-10T10:00");
    const nextWeek = await t.call("GET", "/api/calendar?from=2026-03-17&to=2026-03-17");
    assert.equal(nextWeek.json.items[0].start, "2026-03-17T10:00");

    // Cancelar solo la ocurrencia del 17; el 24 sigue.
    const hash = moved.json.hash;
    const del = await t.call("POST", "/api/calendar/delete", { path: `${notePath}#2026-03-17T10:00`, scope: "occurrence", hash });
    assert.equal(del.status, 200, del.text);
    assert.equal((await t.call("GET", "/api/calendar?from=2026-03-17&to=2026-03-17")).json.items.length, 0);
    const after24 = await t.call("GET", "/api/calendar?from=2026-03-24&to=2026-03-24");
    assert.equal(after24.json.items.length, 1);
    assert.equal(after24.json.items[0].start, "2026-03-24T10:00");
    assert.equal(readdirSync(path.join(t.root, "Calendario")).length, 1);

    // Editar solo una ocurrencia cambia su título sin tocar a las demás.
    const upd = await t.call("POST", "/api/calendar/update", { path: `${notePath}#2026-03-24T10:00`, scope: "occurrence", title: "Reunión especial", hash: after24.json.items[0].hash });
    assert.equal(upd.status, 200, upd.text);
    assert.equal(upd.json.title, "Reunión especial");
    const later = await t.call("GET", "/api/calendar?from=2026-03-31&to=2026-03-31");
    assert.equal(later.json.items[0].title, "Reunión");

    // Toda la serie sí cambia con scope series.
    const seriesUpd = await t.call("POST", "/api/calendar/update", { path: notePath, scope: "series", title: "Reunión semanal", hash: upd.json.hash });
    assert.equal(seriesUpd.status, 200, seriesUpd.text);
    assert.equal(seriesUpd.json.title, "Reunión semanal");
    const check = await t.call("GET", "/api/calendar?from=2026-03-31&to=2026-03-31");
    assert.equal(check.json.items[0].title, "Reunión semanal");
  } finally { await t.done(); }
});

test("API: todo el día, zona horaria, repetición ilegible y compatibilidad de campos", async () => {
  const t = await apiSetup({
    "Calendario/mala-0011.md": FM("title: Mala\nstart: 2026-03-03T10:00\nend: 2026-03-03T11:00\nrepeat: FREQ=NOPE\n") + "\n",
  });
  try {
    const allDay = await t.call("POST", "/api/calendar/create", {
      id: "vacaciones-01", title: "Vacaciones", kind: "event", all_day: true, start: "2026-08-01", end: "2026-08-08",
    });
    assert.equal(allDay.status, 200, allDay.text);
    assert.equal(allDay.json.all_day, true);
    assert.equal(allDay.json.start, "2026-08-01T00:00");
    assert.equal(allDay.json.end, "2026-08-08T00:00");
    const mid = await t.call("GET", "/api/calendar?from=2026-08-04&to=2026-08-04");
    assert.equal(mid.json.items.filter((i: { all_day?: boolean }) => i.all_day).length, 1);
    assert.equal((await t.call("GET", "/api/calendar?from=2026-08-08&to=2026-08-08")).json.items.some((i: { title: string }) => i.title === "Vacaciones"), false, "el fin es exclusivo");

    const zoned = await t.call("POST", "/api/calendar/create", {
      id: "madrid-0001", title: "Semanal Madrid", kind: "event", start: "2026-03-29T09:00", end: "2026-03-29T10:00",
      timezone: "Europe/Madrid", repeat: "FREQ=WEEKLY;BYDAY=SU;COUNT=2",
    });
    assert.equal(zoned.status, 200, zoned.text);
    assert.equal(zoned.json.tz, "Europe/Madrid");
    assert.equal((await t.call("POST", "/api/calendar/create", { id: "mala-zona-1", title: "X", kind: "event", start: "2026-03-03T10:00", end: "2026-03-03T11:00", timezone: "Marte/Olimpo" })).status, 400);
    assert.equal((await t.call("POST", "/api/calendar/create", { id: "mala-regla-1", title: "X", kind: "event", start: "2026-03-03T10:00", end: "2026-03-03T11:00", repeat: "FREQ=NOPE" })).status, 400);

    // Evento actual sin campos nuevos: no se añaden claves extra.
    const plain = await t.call("POST", "/api/calendar/create", { id: "plano-00001", title: "Plano", kind: "event", start: "2026-03-03T12:00", end: "2026-03-03T13:00" });
    assert.equal(plain.json.all_day, undefined);
    assert.equal(plain.json.tz, undefined);
    assert.equal(plain.json.repeat, undefined);
    assert.equal(plain.json.occurrence, undefined);
    assert.equal(plain.json.seriesPath, undefined);

    const bad = await t.call("GET", "/api/calendar?from=2026-03-03&to=2026-03-03");
    const badItem = bad.json.items.find((i: { path: string }) => i.path === "Calendario/mala-0011.md");
    assert.ok(badItem, "la repetición ilegible se muestra una vez");
    assert.equal(badItem.repeat, "FREQ=NOPE");
    assert.match(badItem.repeatError, /Repetición no válida/);
  } finally { await t.done(); }
});

test("API: privacidad móvil de ocurrencias y excepciones de una serie privada o ligada a proyecto privado", async () => {
  const seed: Record<string, string> = {
    "Privado/Oculto.md": "---\ntype: project\nstatus: active\n---\nsecreto\n",
    "Calendario/serie-oculta.md": FM('title: SECRETO serie\nstart: 2026-03-03T10:00\nend: 2026-03-03T11:00\nrepeat: FREQ=WEEKLY;BYDAY=TU\nproject: "[[Privado/Oculto]]"\n') + "\n",
    "Calendario/serie-visible.md": FM("title: Visible\nstart: 2026-03-03T10:00\nend: 2026-03-03T11:00\nrepeat: FREQ=WEEKLY;BYDAY=TU\n") + "\n",
  };
  const t = await apiSetup(seed, ["Privado/"]);
  try {
    const full = await t.call("GET", "/api/calendar?from=2026-03-03&to=2026-03-10");
    assert.equal(full.json.items.length, 4, "dos series × dos semanas en el escritorio");
    const roleMobile = await t.mobile("GET", "/api/calendar?from=2026-03-03&to=2026-03-10");
    assert.equal(roleMobile.status, 200, roleMobile.text);
    assert.equal(roleMobile.json.items.length, 2);
    assert.ok(roleMobile.json.items.every((i: { path: string; seriesPath?: string }) => !String(i.seriesPath ?? i.path).includes("oculta")));
    assert.ok(!roleMobile.text.includes("SECRETO"));
    assert.ok(!roleMobile.text.includes("Oculto"));

    // Excepción movida con título secreto en la serie oculta: tampoco se cuela.
    const hidden = full.json.items.find((i: { path: string; seriesPath?: string; occurrence?: string; hash: string }) => i.seriesPath?.includes("oculta"))!;
    const moved = await t.call("POST", "/api/calendar/move", { path: hidden.path, occurrence: hidden.occurrence, scope: "occurrence", start: "2026-03-04T12:00", end: "2026-03-04T13:00", hash: hidden.hash });
    assert.equal(moved.status, 200, moved.text);
    const upd = await t.call("POST", "/api/calendar/update", { path: moved.json.path, occurrence: moved.json.occurrence, scope: "occurrence", title: "SECRETO movido", hash: moved.json.hash });
    assert.equal(upd.status, 200, upd.text);
    const mobile2 = await t.mobile("GET", "/api/calendar?from=2026-03-04&to=2026-03-04");
    assert.equal(mobile2.json.items.some((i: { title: string }) => i.title.startsWith("SECRETO")), false);
    assert.ok(!mobile2.text.includes("SECRETO"));
    // El móvil no puede mover una ocurrencia oculta.
    const hiddenMoved = await t.mobile("POST", "/api/calendar/move", { path: hidden.path, occurrence: hidden.occurrence, scope: "occurrence", start: "2026-03-05T12:00", end: "2026-03-05T13:00", hash: upd.json.hash });
    assert.equal(hiddenMoved.status, 404);
  } finally { await t.done(); }
});

test("avisos: cada ocurrencia una vez, la movida avisa a su hora nueva y la cancelada no avisa", () => {
  const rule = parseRecurrence("FREQ=WEEKLY;BYDAY=TU") as { ok: true; rule: any };
  const exceptions = [{ occurrence: "2026-03-17T10:00", start: "2026-03-18T12:00", end: "2026-03-18T13:00" }, { occurrence: "2026-03-24T10:00", cancelled: true }];
  const events = expandOccurrences({ start: "2026-03-03T10:00", end: "2026-03-03T11:00", allDay: false, rule: rule.rule, exceptions, from: "2026-03-10", to: "2026-03-18" });
  const items = events.map((o) => ({ path: `Calendario/s.md#${o.occurrence}`, seriesPath: "Calendario/s.md", occurrence: o.occurrence, title: "Reunión", kind: "event" as const, start: o.apiStart, end: o.apiEnd, state: "pending" }));
  assert.equal(items.length, 2, "10 y 17 movida al 18");
  const run = (now: string, fired: string[] = []) => dueNotifications({ now: new Date(now), events: items, tasks: [], fired: new Set(fired), config: DEFAULT_NOTIFY_CONFIG });
  assert.equal(run("2026-03-10T09:50:00").length, 1, "avisa 10 min antes");
  const first = run("2026-03-10T09:50:00")[0];
  assert.equal(run("2026-03-10T09:55:00", [first.id]).length, 0, "una vez");
  assert.equal(run("2026-03-17T09:55:00").length, 0, "la movida no avisa en su hora vieja");
  const moved = run("2026-03-18T11:50:00");
  assert.equal(moved.length, 1, "avisa en su hora nueva");
  assert.equal(moved[0].id, "event:Calendario/s.md:2026-03-17T10:00");
  assert.equal(run("2026-03-24T09:55:00").length, 0, "la cancelada no avisa");
  // Todo el día no genera aviso de minutos.
  assert.equal(dueNotifications({ now: new Date("2026-03-10T00:00:00"), events: [{ path: "Calendario/v.md", seriesPath: "x", occurrence: "a", title: "Vacaciones", kind: "event", start: "2026-03-10T00:00", end: "2026-03-11T00:00", state: "pending", all_day: true }], tasks: [], fired: new Set(), config: DEFAULT_NOTIFY_CONFIG }).length, 0);
});

test("notificador: la ocurrencia de una serie privada no llega al canal del móvil", async () => {
  const { root, cleanup } = tmpVault({ "Proyectos/Oculto.md": "---\ntype: project\nstatus: active\n---\n", "Calendario/s.md": FM('title: SECRETA\nstart: 2026-03-10T10:00\nend: 2026-03-10T11:00\nrepeat: FREQ=WEEKLY;BYDAY=TU\nproject: "[[Proyectos/Oculto]]"\n') + "\n" });
  let now = new Date("2026-03-10T09:40:00");
  const j = await Kioku.open({ root, now: () => now });
  const sent: unknown[] = [];
  const ch: Channel = { name: "movil", enabled: () => true, visible: (p) => p !== "Calendario/s.md", send: async (n) => { sent.push(n); } };
  try {
    await new Notifier(j, [ch], () => now).tick();
    now = new Date("2026-03-10T09:55:00");
    await new Notifier(j, [ch], () => now).tick();
    assert.equal(sent.length, 0);
  } finally { j.close(); cleanup(); }
});

test("rendimiento: un mes con 200 series y 5 años de historia se consulta en menos de 50 ms", async () => {
  const files: Record<string, string> = {};
  const start = new Date(Date.UTC(2021, 2, 2));
  for (let i = 0; i < 200; i++) {
    const id = `serie-${String(i).padStart(4, "0")}`;
    const d = new Date(start.getTime() + i * 86_400_000);
    const date = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
    files[`Calendario/${id}.md`] = FM(`title: Serie ${i}\nstart: ${date}T09:00\nend: ${date}T10:00\nrepeat: FREQ=WEEKLY;BYDAY=MO,WE,FR\n`) + "\n";
  }
  const { root, cleanup } = tmpVault(files);
  const j = await Kioku.open({ root, now: () => new Date("2026-03-10T09:00:00") });
  try {
    j.calendar.range("2026-03-01", "2026-03-01"); // calienta el índice y los formateadores
    const cpuTimes: number[] = [];
    const wallTimes: number[] = [];
    for (let i = 0; i < 5; i++) {
      const cpu0 = process.cpuUsage();
      const t0 = performance.now();
      const r = j.calendar.range("2026-03-01", "2026-03-31");
      wallTimes.push(performance.now() - t0);
      const cpu = process.cpuUsage(cpu0);
      cpuTimes.push((cpu.user + cpu.system) / 1000);
      assert.ok(r.items.length > 2000, `ocurrencias del mes: ${r.items.length}`);
    }
    // El tiempo de CPU de la consulta no depende de la carga paralela de la suite; el reloj de pared se anota para el informe.
    const best = Math.min(...cpuTimes);
    assert.ok(best < 50, `consulta del mes (CPU): ${best.toFixed(1)} ms; pared: ${wallTimes.map((x) => x.toFixed(1)).join(", ")}`);
  } finally { j.close(); cleanup(); }
});
