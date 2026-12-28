import { test } from "node:test";
import assert from "node:assert/strict";
import { Kioku } from "../src/core/kioku.ts";
import { daysText, parseProfile, parseProfileField, profileText, validateProfile } from "../src/core/profile.ts";
import { tmpVault } from "./helpers.ts";

const FULL = {
  uses: "trabajo y oposición", areas: ["Trabajo", "Estudios"], schedule: { days: [1, 2, 3, 4, 5], start: "16:00", end: "20:00" },
  maxTasks: 3, captures: "auto", doubts: "ask",
} as const;

test("perfil: normaliza lo válido y rechaza lo que no lo es", () => {
  assert.deepEqual(parseProfileField("schedule", { days: [5, 1, 1], start: "8:00", end: "15:00" }), { days: [1, 5], start: "08:00", end: "15:00" });
  assert.deepEqual(parseProfileField("areas", [" Casa ", "casa", "Trabajo"]), ["Casa", "Trabajo"]);
  assert.throws(() => parseProfileField("schedule", { days: [1], start: "22:00", end: "06:00" }), /mismo día/);
  assert.throws(() => parseProfileField("schedule", { days: [0], start: "09:00", end: "10:00" }), /lunes/);
  assert.throws(() => parseProfileField("schedule", { days: [1], start: "25:00", end: "26:00" }), /HH:MM/);
  assert.throws(() => parseProfileField("maxTasks", 0), /1 a 20/);
  assert.throws(() => parseProfileField("maxTasks", "3"), /1 a 20/);
  assert.throws(() => parseProfileField("captures", "proponer"));
  assert.throws(() => validateProfile({ ...FULL, maxTasks: 99 }), "un campo malo rechaza el perfil entero");
  assert.deepEqual(validateProfile({ maxTasks: null, uses: "x", otra: 1 }), { uses: "x" }, "null es «no lo sé» y lo desconocido se ignora");
});

test("perfil: un fichero roto o un campo mal editado no inventan nada", () => {
  assert.deepEqual(parseProfile(null), {});
  assert.deepEqual(parseProfile("{roto"), {});
  assert.deepEqual(parseProfile("[]"), {});
  assert.deepEqual(parseProfile(JSON.stringify({ maxTasks: 3, schedule: { days: [1], start: "x", end: "y" } })), { maxTasks: 3 });
});

test("perfil: el texto para Kio dice lo que sabe y lo que no", () => {
  assert.equal(profileText({}), "", "sin perfil no se añade nada al mensaje");
  const full = profileText(validateProfile(FULL));
  assert.match(full, /lunes a viernes, de 16:00 a 20:00/);
  assert.doesNotMatch(full, /No lo sabes/);
  assert.match(profileText({ maxTasks: 1 }), /le caben 1 tarea\n- No lo sabes.*sus áreas/s);
  assert.equal(daysText([6, 7]), "sábado y domingo");
  assert.equal(daysText([1, 3, 5]), "lunes, miércoles y viernes");
  assert.equal(daysText([1, 2, 3, 4, 5, 6, 7]), "todos los días");
});

test("perfil: se guarda en .kioku/profile.json y sobrevive a reabrir la bóveda", async () => {
  const v = tmpVault({});
  let j = await Kioku.open({ root: v.root });
  try {
    assert.deepEqual(await j.profile(), {});
    const changes: unknown[] = [];
    j.bus.on("change", (c: { kind: string }) => { if (c.kind === "profile") changes.push(c); });
    await j.setProfile(FULL);
    assert.equal(changes.length, 1);
    await assert.rejects(j.setProfile({ maxTasks: 99 }), /1 a 20/);
    j.close();
    j = await Kioku.open({ root: v.root });
    assert.deepEqual(await j.profile(), FULL, "un perfil inválido no pisa el guardado");
  } finally { j.close(); v.cleanup(); }
});
