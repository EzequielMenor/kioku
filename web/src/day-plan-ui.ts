// Textos y formato del plan del día: lógica pura para poder probarla sin navegador.
import type { DayPlan, PlanSlot } from "../../src/core/day-plan.ts";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const slotRange = (slot: Pick<PlanSlot, "start" | "end">): string =>
  `${slot.start.slice(11, 16)}–${slot.end.slice(11, 16)}`;

export const todayPlanText = (n: number): string => `Tienes ${plural(n, "tarea", "tareas")} para hoy y hueco en la agenda.`;

/** Una tarea se queda fuera porque no hay hueco o porque el plan ya tiene su máximo: no es lo mismo y se dice. */
export function unplacedText(unplaced: DayPlan["unplaced"]): string | null {
  const line = (label: string, reason: DayPlan["unplaced"][number]["reason"]) => {
    const list = unplaced.filter((u) => u.reason === reason), rest = list.length - 3;
    return list.length ? `${label}: ${list.slice(0, 3).map((u) => u.title).join(", ")}${rest > 0 ? ` y ${rest} más` : ""}` : null;
  };
  return [line("No entran hoy", "no-gap"), line("Para no llenar el día quedan fuera", "limit")].filter(Boolean).join(". ") || null;
}

const hourText = (time: string): string => time.replace(/^0(\d:)/, "$1");

/** Cuando no hay nada que repartir, el Calendario dice por qué. Acepta planes antiguos sin ventana ni dayOff. */
export const emptyPlanText = (plan: Partial<Pick<DayPlan, "window" | "dayOff" | "unplaced">>): string => {
  if (plan.dayOff) return "Hoy no es un día de los que planificas. Si quieres un plan para hoy, pídeselo a Kio.";
  const unplaced = plan.unplaced ?? [];
  if (!unplaced.length) return "Nada que planificar: no hay tareas en curso, vencidas o de hoy sin hora.";
  const w = plan.window ?? { start: "09:00", end: "21:00" };
  return `El plan reparte entre las ${hourText(w.start)} y las ${hourText(w.end)}, y ya no queda un hueco suficiente. ${unplacedText(unplaced)}.`;
};

export function planDraft(slots: Pick<PlanSlot, "start" | "end" | "title">[]): string {
  const lines = slots.map((s) => `- ${slotRange(s)} ${s.title}`);
  return ["Ajusta mi plan de hoy antes de guardarlo:", ...lines, "", "Cambio: "].join("\n");
}

export const savedText = (n: number): string => `Plan guardado: ${plural(n, "bloque", "bloques")}.`;
