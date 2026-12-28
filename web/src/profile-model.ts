// Lógica pura y textos del perfil y la entrevista «Que Kio te conozca» (sin DOM ni peticiones).
import type { Profile, ProfileField, ProfileSchedule } from "../../src/core/profile.ts";

export type DraftField = ProfileField;
export type ProfileDraft = {
  uses: string;
  /** Áreas separadas por comas. */
  areas: string;
  /** 1 = lunes … 7 = domingo. */
  days: number[];
  start: string;
  end: string;
  maxTasks: string;
  captures: "" | "auto" | "off";
  doubts: "" | "ask" | "leave";
};

export type ProfilePayload = Record<ProfileField, string | string[] | ProfileSchedule | number | null>;

export const PROFILE_TEXT = {
  title: "Que Kio me conozca",
  intro: "Kio te hace unas preguntas para saber cómo te organizas; puedes saltar las que quieras.",
  start: "Que Kio me conozca",
  resume: "Seguir donde lo dejaste",
  summaryTitle: "Esto es lo que he entendido",
  summaryNotice: "Todavía no se ha guardado nada. Pulsa «Guardar» para guardarlo.",
  factsNote: "Se guardan como recuerdos privados en este ordenador",
  capturesOff: "La captura rápida se guardará sin pasar por Kio. Podrás ordenarla con «Ordenar ahora».",
  sectionTitle: "Cómo te organizas",
  repeatInterview: "Repetir la entrevista",
  doInterview: "Hacer la entrevista",
  save: "Guardar",
  saving: "Guardando…",
  viewSummary: "Ver resumen ya",
  leaveInterview: "Dejar la entrevista",
  leaveTitle: "¿Dejar la entrevista?",
  leaveBody: "Lo que has contestado se pierde y no cambia nada de lo que ya está guardado.",
} as const;

export const DAY_LETTERS = ["L", "M", "X", "J", "V", "S", "D"] as const;
export const DAY_LABELS = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"] as const;

export const remainingQuestionsText = (n: number): string => (n === 1 ? "Te queda 1 pregunta" : `Te quedan ${n} preguntas`);

export function profileIsEmpty(p?: Profile | null): boolean {
  if (!p) return true;
  return p.uses === undefined && p.areas === undefined && p.schedule === undefined
    && p.maxTasks === undefined && p.captures === undefined && p.doubts === undefined;
}

export function emptyDraft(): ProfileDraft {
  return { uses: "", areas: "", days: [], start: "", end: "", maxTasks: "", captures: "", doubts: "" };
}

export function draftFromProfile(p?: Profile | null): ProfileDraft {
  return {
    uses: p?.uses ?? "",
    areas: (p?.areas ?? []).join(", "),
    days: [...(p?.schedule?.days ?? [])].sort((a, b) => a - b),
    start: p?.schedule?.start ?? "",
    end: p?.schedule?.end ?? "",
    maxTasks: p?.maxTasks === undefined ? "" : String(p.maxTasks),
    captures: p?.captures ?? "",
    doubts: p?.doubts ?? "",
  };
}

/** Conserva los campos que el usuario ha editado a mano y actualiza el resto con lo que llega del servidor. */
export function mergeDraft(current: ProfileDraft, incoming: ProfileDraft, edited: Iterable<DraftField>): ProfileDraft {
  const keep = new Set(edited);
  return {
    uses: keep.has("uses") ? current.uses : incoming.uses,
    areas: keep.has("areas") ? current.areas : incoming.areas,
    days: keep.has("schedule") ? current.days : incoming.days,
    start: keep.has("schedule") ? current.start : incoming.start,
    end: keep.has("schedule") ? current.end : incoming.end,
    maxTasks: keep.has("maxTasks") ? current.maxTasks : incoming.maxTasks,
    captures: keep.has("captures") ? current.captures : incoming.captures,
    doubts: keep.has("doubts") ? current.doubts : incoming.doubts,
  };
}

export function toggleDay(days: number[], day: number): number[] {
  return days.includes(day) ? days.filter((d) => d !== day) : [...days, day].sort((a, b) => a - b);
}

export function parseAreas(text: string): string[] | null {
  const areas = text.split(",").map((a) => a.trim()).filter(Boolean);
  return areas.length ? areas : null;
}

export function normalizeTime(raw: string): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${m[2]}`;
}

/** Aviso si el horario está a medias o termina antes de empezar; `null` si está vacío o es válido. */
export function scheduleProblem(draft: Pick<ProfileDraft, "days" | "start" | "end">): string | null {
  const days = draft.days.length > 0;
  const start = draft.start.trim(), end = draft.end.trim();
  if (!days && !start && !end) return null;
  if (!days) return "Elige los días del horario.";
  if (!start || !end) return "Elige las horas de inicio y fin del horario.";
  const s = normalizeTime(start), e = normalizeTime(end);
  if (!s || !e) return "Las horas del horario deben ser HH:MM.";
  if (e <= s) return "El horario debe terminar después de empezar, dentro del mismo día.";
  return null;
}

export type BuiltProfile = { payload: ProfilePayload; error: null } | { payload: null; error: string };

/** Construye el perfil que se envía: lo vacío va como `null` («no lo sé»). */
export function buildProfile(draft: ProfileDraft): BuiltProfile {
  const scheduleErr = scheduleProblem(draft);
  if (scheduleErr) return { payload: null, error: scheduleErr };
  const maxRaw = draft.maxTasks.trim();
  let maxTasks: number | null = null;
  if (maxRaw) {
    const n = /^\d+$/.test(maxRaw) ? Number(maxRaw) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > 20) return { payload: null, error: "Las tareas al día van de 1 a 20." };
    maxTasks = n;
  }
  const uses = draft.uses.trim();
  const schedule: ProfileSchedule | null = draft.days.length
    ? { days: [...new Set(draft.days)].sort((a, b) => a - b), start: normalizeTime(draft.start)!, end: normalizeTime(draft.end)! }
    : null;
  return {
    payload: {
      uses: uses || null,
      areas: parseAreas(draft.areas),
      schedule,
      maxTasks,
      captures: draft.captures || null,
      doubts: draft.doubts || null,
    },
    error: null,
  };
}

/** Datos de la memoria al guardar la entrevista: sin vacíos y con espacios colapsados. */
export function cleanFacts(facts: string[]): string[] {
  return facts.map((f) => f.replace(/\s+/g, " ").trim()).filter(Boolean);
}
