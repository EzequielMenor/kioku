// Textos y formato del plan del día: lógica pura para poder probarla sin navegador.
import type { DayPlan, PlanSlot } from "../../src/core/day-plan.ts";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const slotRange = (slot: Pick<PlanSlot, "start" | "end">): string =>
  `${slot.start.slice(11, 16)}–${slot.end.slice(11, 16)}`;

export const todayPlanText = (n: number): string => `Tienes ${plural(n, "tarea", "tareas")} para hoy y hueco en la agenda.`;

export function unplacedText(unplaced: DayPlan["unplaced"]): string | null {
  if (!unplaced.length) return null;
  const names = unplaced.slice(0, 3).map((u) => u.title).join(", ");
  const rest = unplaced.length - 3;
  return `No entran hoy: ${names}${rest > 0 ? ` y ${rest} más` : ""}`;
}

export function planDraft(slots: Pick<PlanSlot, "start" | "end" | "title">[]): string {
  const lines = slots.map((s) => `- ${slotRange(s)} ${s.title}`);
  return ["Ajusta mi plan de hoy antes de guardarlo:", ...lines, "", "Cambio: "].join("\n");
}

export const savedText = (n: number): string => `Plan guardado: ${plural(n, "bloque", "bloques")}.`;
