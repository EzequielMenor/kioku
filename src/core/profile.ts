// Cómo se organiza el usuario, contado por él en la entrevista con Kio. Vive en `.kioku/profile.json` y lo cumple el
// código (plan del día, capturas), no la memoria del modelo. Un campo ausente significa «no lo sé»: se usa el
// comportamiento de siempre y nadie lo supone. Módulo puro: sin disco ni reloj.
import { VaultError } from "./vault.ts";

export const PROFILE_FILE = "profile.json";

export interface ProfileSchedule {
  /** 1 = lunes … 7 = domingo, ordenados y sin repetir. */
  days: number[];
  /** Horas locales «HH:MM»; el fin es posterior al inicio (no cruza la medianoche). */
  start: string;
  end: string;
}

export interface Profile {
  /** Para qué usa Kioku. */
  uses?: string;
  /** Partes de su vida que quiere separar. Solo se recuerdan: no crean notas de área. */
  areas?: string[];
  schedule?: ProfileSchedule;
  /** Tareas que le caben en un día normal. */
  maxTasks?: number;
  /** `auto`: Kio ordena las capturas; `off`: se quedan como las escribió. */
  captures?: "auto" | "off";
  /** Ante una duda: `ask` pregunta; `leave` lo deja sin tocar y lo dice. */
  doubts?: "ask" | "leave";
}

export const PROFILE_FIELDS = ["uses", "areas", "schedule", "maxTasks", "captures", "doubts"] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];

export const MAX_USES = 300;
export const MAX_AREAS = 12;
export const MAX_AREA_NAME = 60;
export const MAX_DAY_TASKS = 20;

const DAY_NAMES = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];

const bad = (message: string): never => { throw new VaultError("invalid", message); };

function line(raw: unknown, max: number, what: string): string {
  const text = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (!text) return bad(`Falta ${what}`);
  if (text.length > max) return bad(`${what[0]!.toUpperCase()}${what.slice(1)} admite hasta ${max} caracteres`);
  return text;
}

function hour(raw: unknown): string {
  const m = typeof raw === "string" ? /^(\d{1,2}):(\d{2})$/.exec(raw.trim()) : null;
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return bad("Las horas del horario deben ser HH:MM");
  return `${m[1]!.padStart(2, "0")}:${m[2]}`;
}

/** Valida un campo suelto (así llega cada respuesta de la entrevista). Lanza con un mensaje claro si no vale. */
export function parseProfileField<F extends ProfileField>(field: F, raw: unknown): NonNullable<Profile[F]>;
export function parseProfileField(field: ProfileField, raw: unknown): unknown {
  switch (field) {
    case "uses": return line(raw, MAX_USES, "el uso de Kioku");
    case "areas": {
      if (!Array.isArray(raw) || !raw.length) return bad("Indica al menos un área");
      const seen = new Set<string>();
      const areas = raw.map((a) => line(a, MAX_AREA_NAME, "el nombre del área")).filter((a) => {
        const key = a.normalize("NFC").toLowerCase();
        return !seen.has(key) && !!seen.add(key);
      });
      return areas.length > MAX_AREAS ? bad(`Como mucho ${MAX_AREAS} áreas`) : areas;
    }
    case "schedule": {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return bad("El horario no es válido");
      const o = raw as Record<string, unknown>;
      if (!Array.isArray(o.days) || !o.days.length || o.days.some((d) => !Number.isInteger(d) || (d as number) < 1 || (d as number) > 7)) {
        return bad("Los días del horario van de 1 (lunes) a 7 (domingo)");
      }
      const start = hour(o.start), end = hour(o.end);
      if (end <= start) return bad("El horario debe terminar después de empezar, dentro del mismo día");
      return { days: [...new Set(o.days as number[])].sort((a, b) => a - b), start, end };
    }
    case "maxTasks":
      return Number.isInteger(raw) && (raw as number) >= 1 && (raw as number) <= MAX_DAY_TASKS ? raw : bad(`Las tareas al día van de 1 a ${MAX_DAY_TASKS}`);
    case "captures": return raw === "auto" || raw === "off" ? raw : bad("Las capturas deben ser «auto» u «off»");
    case "doubts": return raw === "ask" || raw === "leave" ? raw : bad("Las dudas deben ser «ask» o «leave»");
  }
}

/** Perfil completo enviado por la interfaz. `null` o ausente = «no lo sé». Un campo mal escrito rechaza el perfil entero. */
export function validateProfile(raw: unknown): Profile {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return bad("El perfil no es válido");
  const o = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const f of PROFILE_FIELDS) if (o[f] !== undefined && o[f] !== null) out[f] = parseProfileField(f, o[f]);
  return out as Profile;
}

/** Lee `.kioku/profile.json`. Un fichero roto o un campo inválido (editado a mano) equivale a «no lo sé» en lo que falle. */
export function parseProfile(text: string | null): Profile {
  if (!text) return {};
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return {}; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const f of PROFILE_FIELDS) {
    const v = (raw as Record<string, unknown>)[f];
    if (v === undefined || v === null) continue;
    try { out[f] = parseProfileField(f, v); } catch { /* ese campo queda como «no lo sé» */ }
  }
  return out as Profile;
}

export const profileIsEmpty = (p: Profile): boolean => PROFILE_FIELDS.every((f) => p[f] === undefined);

/** «lunes a viernes», «sábado y domingo», «lunes, miércoles y viernes», «todos los días». */
export function daysText(days: number[]): string {
  if (days.length === 7) return "todos los días";
  const names = days.map((d) => DAY_NAMES[d - 1]!);
  if (days.length > 2 && days.at(-1)! - days[0]! === days.length - 1) return `${names[0]} a ${names.at(-1)}`;
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} y ${names.at(-1)}` : names[0]!;
}

const UNKNOWN: Record<ProfileField, string> = {
  uses: "para qué usa Kioku", areas: "sus áreas", schedule: "sus días y horas",
  maxTasks: "cuántas tareas le caben al día", captures: "si quiere que ordenes sus capturas", doubts: "qué hacer si dudas",
};

/** Texto fijo para el modelo: va entero, sin depender de que el mensaje coincida en palabras. Vacío si no hay perfil. */
export function profileText(p: Profile): string {
  if (profileIsEmpty(p)) return "";
  const lines = [
    p.uses && `Usa Kioku para: ${p.uses}`,
    p.areas && `Separa su vida en: ${p.areas.join(", ")}`,
    p.schedule && `Planifica: ${daysText(p.schedule.days)}, de ${p.schedule.start} a ${p.schedule.end}`,
    p.maxTasks && `En un día normal le caben ${p.maxTasks} ${p.maxTasks === 1 ? "tarea" : "tareas"}`,
    p.captures && (p.captures === "auto" ? "Quiere que ordenes sus capturas" : "No quiere que ordenes sus capturas por tu cuenta"),
    p.doubts && (p.doubts === "ask" ? "Si dudas, pregúntale antes de hacer nada" : "Si dudas, déjalo sin tocar y díselo"),
  ].filter(Boolean);
  const unknown = PROFILE_FIELDS.filter((f) => p[f] === undefined).map((f) => UNKNOWN[f]);
  if (unknown.length) lines.push(`No lo sabes (no lo supongas; pregúntalo si el encargo depende de ello): ${unknown.join(", ")}`);
  return lines.map((l) => `- ${l}`).join("\n");
}
