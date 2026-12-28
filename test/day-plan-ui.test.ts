import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyPlanText, planDraft, savedText, slotRange, todayPlanText, unplacedText } from "../web/src/day-plan-ui.ts";
import { draftWith, takeDraft } from "../web/src/kio-draft.ts";

const slot = (title: string, start = "09:00", end = "09:30") => ({
  taskPath: `Tareas/${title}.md`, title, start: `2026-12-23T${start}`, end: `2026-12-23T${end}`,
});

test("plan del día: textos de la tarjeta con singular, plural y resumen de no colocadas", () => {
  assert.equal(todayPlanText(1), "Tienes 1 tarea para hoy y hueco en la agenda.");
  assert.equal(todayPlanText(3), "Tienes 3 tareas para hoy y hueco en la agenda.");
  assert.equal(savedText(1), "Plan guardado: 1 bloque.");
  assert.equal(savedText(4), "Plan guardado: 4 bloques.");
  assert.equal(slotRange(slot("A", "09:00", "09:45")), "09:00–09:45");

  const item = (title: string) => ({ taskPath: `Tareas/${title}.md`, title, minutes: 30, reason: "no-gap" as const });
  assert.equal(unplacedText([]), null);
  assert.equal(unplacedText([item("A"), item("B")]), "No entran hoy: A, B");
  assert.equal(unplacedText(["A", "B", "C", "D", "E"].map(item)), "No entran hoy: A, B, C y 2 más");
  const extra = { ...item("Z"), reason: "limit" as const };
  assert.equal(unplacedText([extra]), "Para no llenar el día quedan fuera: Z", "el máximo de cinco no es falta de hueco");
  assert.equal(unplacedText([item("A"), extra]), "No entran hoy: A. Para no llenar el día quedan fuera: Z");
  assert.match(emptyPlanText({ unplaced: [] }), /^Nada que planificar/);
  assert.equal(
    emptyPlanText({ unplaced: [item("A")], window: { start: "09:00", end: "21:00" } }),
    "El plan reparte entre las 9:00 y las 21:00, y ya no queda un hueco suficiente. No entran hoy: A.",
  );
  assert.equal(
    emptyPlanText({ unplaced: [item("A")], window: { start: "16:00", end: "20:00" } }),
    "El plan reparte entre las 16:00 y las 20:00, y ya no queda un hueco suficiente. No entran hoy: A.",
  );
  assert.equal(
    emptyPlanText({ unplaced: [item("A")] }),
    "El plan reparte entre las 9:00 y las 21:00, y ya no queda un hueco suficiente. No entran hoy: A.",
    "una respuesta antigua sin window vuelve a las horas de siempre",
  );
  assert.equal(
    emptyPlanText({ unplaced: [], dayOff: true }),
    "Hoy no es un día de los que planificas. Si quieres un plan para hoy, pídeselo a Kio.",
  );
  assert.equal(
    emptyPlanText({ unplaced: [], window: { start: "16:00", end: "20:00" }, dayOff: true }),
    "Hoy no es un día de los que planificas. Si quieres un plan para hoy, pídeselo a Kio.",
  );
});

test("plan del día: el borrador de Kio lleva las filas marcadas y la línea para escribir, sin enviarse", () => {
  const text = planDraft([slot("Preparar informe"), slot("Llamar al banco", "10:00", "10:45")]);
  assert.equal(text, "Ajusta mi plan de hoy antes de guardarlo:\n- 09:00–09:30 Preparar informe\n- 10:00–10:45 Llamar al banco\n\nCambio: ");
  draftWith(text);
  assert.equal(takeDraft(), text);
  assert.equal(takeDraft(), "", "se entrega una sola vez");
});
