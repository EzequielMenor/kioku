// Reuniones: notas en `Meetings/` con fecha, hora y participantes en el frontmatter (`date`, `time`, `participants`).
import type { Index } from "./index.ts";

export const MEETINGS_FOLDER = "Meetings";

export interface MeetingInput { title: string; date: string; time: string; participants: string[] }
export interface MeetingItem { path: string; title: string; date: string | null; time: string | null; participants: string[]; mtime: number }

export class MeetingInputError extends Error {}

const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Descarta fechas con buena forma que no existen, como el 30 de febrero. */
const realDate = (d: string): boolean => new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

/** Participantes limpios: sin «@» delante, sin espacios sobrantes, sin repetidos (sin distinguir mayúsculas). Acepta lista o texto separado por comas. */
export function normalizeParticipants(raw: unknown): string[] {
  const parts = Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? raw.split(/[,;\n]/) : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const name = p.replace(/^\s*@/, "").replace(/\s+/g, " ").trim();
    if (!name || name.length > 80) continue;
    const key = name.toLocaleLowerCase("es");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out.slice(0, 50);
}

/** Valida lo que llega de la API. El título es opcional: sin él, «Reunión AAAA-MM-DD». */
export function parseMeetingInput(body: Record<string, unknown>): MeetingInput {
  const date = typeof body.date === "string" ? body.date.trim() : "";
  const time = typeof body.time === "string" ? body.time.trim() : "";
  if (!DATE.test(date) || !realDate(date)) throw new MeetingInputError("La fecha debe ser AAAA-MM-DD");
  if (!TIME.test(time)) throw new MeetingInputError("La hora debe ser HH:MM");
  const title = (typeof body.title === "string" ? body.title.trim() : "") || `Reunión ${date}`;
  if (title.length > 120) throw new MeetingInputError("El título es demasiado largo");
  return { title, date, time, participants: normalizeParticipants(body.participants) };
}

export function meetingFrontmatter(m: MeetingInput): Record<string, unknown> {
  return { date: m.date, time: m.time, participants: m.participants };
}

export const MEETING_BODY = "## Orden del día\n\n- \n\n## Notas\n\n\n## Acuerdos y tareas\n\n- [ ] \n";

const asDate = (v: unknown): string | null => {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  const s = typeof v === "string" ? v.trim() : "";
  return DATE.test(s.slice(0, 10)) ? s.slice(0, 10) : null;
};
const asTime = (v: unknown): string | null => {
  const s = typeof v === "number" ? `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}` : typeof v === "string" ? v.trim() : "";
  const m = /^(\d{1,2}):(\d{2})/.exec(s);
  return m && TIME.test(`${m[1]!.padStart(2, "0")}:${m[2]}`) ? `${m[1]!.padStart(2, "0")}:${m[2]}` : null;
};

/** Las reuniones de `Meetings/` (y subcarpetas), de la más reciente a la más antigua. Sin fecha en el frontmatter, cuenta la del archivo. */
export function listMeetings(index: Pick<Index, "listNotes" | "getNote">, skip?: (path: string) => boolean): MeetingItem[] {
  const out: MeetingItem[] = [];
  for (const n of index.listNotes({ prefix: `${MEETINGS_FOLDER}/`, limit: 1_000_000 })) {
    if (skip?.(n.path)) continue;
    const fm = index.getNote(n.path)?.fm ?? {};
    out.push({ path: n.path, title: n.title, date: asDate(fm.date), time: asTime(fm.time), participants: normalizeParticipants(fm.participants), mtime: n.mtime });
  }
  const key = (m: MeetingItem) => `${m.date ?? new Date(m.mtime).toISOString().slice(0, 10)} ${m.time ?? "00:00"}`;
  return out.sort((a, b) => key(b).localeCompare(key(a)) || b.mtime - a.mtime);
}
