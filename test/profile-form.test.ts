import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PROFILE_TEXT, buildProfile, cleanFacts, draftFromProfile, emptyDraft, mergeDraft, parseAreas, remainingQuestionsText, scheduleProblem, toggleDay,
} from "../web/src/profile-model.ts";

test("perfil: todo vacío significa «no lo sé» y se envía null", () => {
  const built = buildProfile(emptyDraft());
  assert.equal(built.error, null);
  assert.deepEqual(built.payload, { uses: null, areas: null, schedule: null, maxTasks: null, captures: null, doubts: null });
});

test("perfil: borrador y perfil guardado ida y vuelta", () => {
  const profile = {
    uses: "Organizar mi trabajo",
    areas: ["Trabajo", "Casa"],
    schedule: { days: [5, 1, 3], start: "09:00", end: "18:00" },
    maxTasks: 5,
    captures: "off" as const,
    doubts: "ask" as const,
  };
  const draft = draftFromProfile(profile);
  assert.deepEqual(draft, {
    uses: "Organizar mi trabajo", areas: "Trabajo, Casa", days: [1, 3, 5], start: "09:00", end: "18:00",
    maxTasks: "5", captures: "off", doubts: "ask",
  });
  const built = buildProfile(draft);
  assert.equal(built.error, null);
  assert.deepEqual(built.payload, {
    uses: "Organizar mi trabajo", areas: ["Trabajo", "Casa"], schedule: { days: [1, 3, 5], start: "09:00", end: "18:00" },
    maxTasks: 5, captures: "off", doubts: "ask",
  });
});

test("perfil: actualizar con lo nuevo sin pisar los campos editados a mano", () => {
  const base = emptyDraft();
  const edited = { ...base, uses: "lo escrito por el usuario", days: [1], start: "09:00", end: "10:00" };
  const incoming = { ...base, uses: "lo que dijo en el chat", areas: "Trabajo, Casa", days: [2, 3], start: "08:00", end: "15:00", maxTasks: "4" };
  const merged = mergeDraft(edited, incoming, ["uses", "schedule"]);
  assert.equal(merged.uses, "lo escrito por el usuario");
  assert.deepEqual(merged.days, [1]);
  assert.equal(merged.start, "09:00");
  assert.equal(merged.end, "10:00");
  assert.equal(merged.areas, "Trabajo, Casa");
  assert.equal(merged.maxTasks, "4");
});

test("perfil: áreas separadas por comas y tareas al día con límites", () => {
  assert.deepEqual(parseAreas(" trabajo, casa ,  , estudios "), ["trabajo", "casa", "estudios"]);
  assert.equal(parseAreas(" , "), null);
  assert.deepEqual(toggleDay([3, 1], 2), [1, 2, 3]);
  assert.deepEqual(toggleDay([1, 2, 3], 2), [1, 3]);
  assert.match(buildProfile({ ...emptyDraft(), maxTasks: "21" }).error ?? "", /1 a 20/);
  assert.match(buildProfile({ ...emptyDraft(), maxTasks: "0" }).error ?? "", /1 a 20/);
  assert.equal(buildProfile({ ...emptyDraft(), maxTasks: "1" }).payload?.maxTasks, 1);
  assert.equal(buildProfile({ ...emptyDraft(), maxTasks: "20" }).payload?.maxTasks, 20);
});

test("perfil: horario a medias o con fin antes del inicio se avisa y no se guarda", () => {
  const halfDays = { ...emptyDraft(), days: [1, 2] };
  assert.match(scheduleProblem(halfDays) ?? "", /horas/i);
  assert.notEqual(buildProfile(halfDays).error, null);
  assert.equal(buildProfile(halfDays).payload, null);

  const halfHours = { ...emptyDraft(), start: "09:00", end: "18:00" };
  assert.match(scheduleProblem(halfHours) ?? "", /días/i);
  assert.notEqual(buildProfile(halfHours).error, null);

  const reversed = { ...emptyDraft(), days: [1], start: "18:00", end: "09:00" };
  assert.match(scheduleProblem(reversed) ?? "", /terminar después de empezar/i);
  assert.notEqual(buildProfile(reversed).error, null);

  const same = { ...emptyDraft(), days: [1], start: "09:00", end: "09:00" };
  assert.notEqual(scheduleProblem(same), null);

  const valid = { ...emptyDraft(), days: [1], start: "9:00", end: "18:30" };
  assert.equal(scheduleProblem(valid), null);
  assert.equal(buildProfile(valid).payload?.schedule && (buildProfile(valid).payload!.schedule as { start: string }).start, "09:00");
});

test("entrevista: textos, pregunta restante y datos de memoria limpios", () => {
  assert.equal(remainingQuestionsText(1), "Te queda 1 pregunta");
  assert.equal(remainingQuestionsText(3), "Te quedan 3 preguntas");
  assert.equal(PROFILE_TEXT.start, "Que Kio me conozca");
  assert.equal(PROFILE_TEXT.resume, "Seguir donde lo dejaste");
  assert.equal(PROFILE_TEXT.summaryTitle, "Esto es lo que he entendido");
  assert.equal(PROFILE_TEXT.capturesOff, "La captura rápida se guardará sin pasar por Kio. Podrás ordenarla con «Ordenar ahora».");
  assert.match(PROFILE_TEXT.intro, /puedes saltar las que quieras/);
  assert.deepEqual(cleanFacts(["  Me gustan   las mañanas ", "", "   "]), ["Me gustan las mañanas"]);
});
