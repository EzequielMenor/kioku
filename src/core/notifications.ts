// Planificador puro de avisos: decide qué toca avisar ahora; no envía nada ni toca el disco.
// Cada canal (escritorio, push) lleva su propio registro `fired` y su filtro `visible`.
import { addDays, localDate, localTime, validDate } from "./dates.ts";
import { parseLocal } from "./calendar.ts";

export interface NotifyConfig { desktop: boolean; eventLeadMinutes: number; digestHour: number }
export const DEFAULT_NOTIFY_CONFIG: NotifyConfig = { desktop: true, eventLeadMinutes: 10, digestHour: 9 };

export interface NotifyEvent { path: string; title: string; kind: "block" | "event"; start: string; end: string; state: string; all_day?: boolean; occurrence?: string; seriesPath?: string; external?: boolean; calendarId?: string; externalNotify?: boolean }
/** `remind`: hora local HH:MM del aviso, relativa a `due` (D-27). */
export interface NotifyTask { path: string; title: string; due: string | null; status: string; remind?: string | null; /** id del frontmatter: identidad estable al renombrar/mover si es único. */ uid?: string | null }
export type PostponeAction = "1h" | "tomorrow" | "next-week" | "someday";
export interface NotificationAction { action: PostponeAction; title: string }
export interface Notification {
  id: string; kind: "event" | "digest" | "reminder"; title: string; body: string; paths: string[];
  /** Si se agrupan varios avisos en uno, los ids que quedan gastados en el registro. */
  ids?: string[];
  /** Acciones que un cliente (una versión futura de iOS o el push) puede ofrecer; el servidor las aplica con /api/task/postpone. */
  actions?: NotificationAction[];
}

export const POSTPONE_ACTIONS: readonly { action: PostponeAction; label: string }[] = [
  { action: "1h", label: "Posponer 1 h" },
  { action: "tomorrow", label: "Mañana" },
  { action: "next-week", label: "La semana que viene" },
  { action: "someday", label: "Algún día" },
];
const REMINDER_ACTIONS: NotificationAction[] = POSTPONE_ACTIONS.map(({ action, label }) => ({ action, title: label }));

/** Un atraso de hasta 5 min es el propio tick; más allá se considera recuperado tras dormir/reiniciar (y se agrupa). */
const REMINDER_ON_TIME_MS = 5 * 60_000;
/** Si el Mac estuvo apagado o dormido más de 24 h, el aviso caduca sin avisar: nunca una avalancha de días atrás. */
export const REMINDER_GRACE_MS = 24 * 60 * 60_000;

/** Hora local «HH:MM» (acepta 9:00 y la normaliza a 09:00); null si no es una hora válida. */
export function normalizeRemind(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  return m ? `${m[1].padStart(2, "0")}:${m[2]}` : null;
}
/** Hora de aviso guardada en el frontmatter: admite las mismas formas que al escribir (9:00 → 09:00). */
export function parseRemind(value: unknown): string | null {
  return normalizeRemind(value);
}

/**
 * Instante local del aviso (`due` + `remind`); null si la fecha o la hora no se entienden.
 * En el hueco de cambio de hora (p. ej. 02:30 en Madrid el día que salta a las 03:00) Date lo resuelve al siguiente
 * instante válido (03:30); en la hora repetida de octubre elige una ocurrencia y el id estable evita el segundo aviso.
 */
export function reminderInstant(due: unknown, remind: unknown): Date | null {
  const time = parseRemind(remind);
  if (typeof due !== "string" || !time) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(due);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (!validDate(y, mo, d)) return null;
  const [hh, mm] = time.split(":").map(Number);
  const date = new Date(y, mo - 1, d, hh, mm);
  if (!Number.isFinite(date.getTime()) || localDate(date) !== due) return null;
  return date;
}

export function parsePostponeAction(value: unknown): PostponeAction | null {
  if (typeof value !== "string") return null;
  const t = value.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase().replace(/[\s_]+/g, "-");
  if (t === "1h" || t === "1-h" || t === "1-hora" || t === "una-hora") return "1h";
  if (t === "tomorrow" || t === "manana") return "tomorrow";
  if (t === "next-week" || t === "semana-que-viene" || t === "la-semana-que-viene" || t === "semana") return "next-week";
  if (t === "someday" || t === "algun-dia") return "someday";
  return null;
}

export function postponeLabel(action: PostponeAction): string {
  return POSTPONE_ACTIONS.find((p) => p.action === action)?.label ?? action;
}

/**
 * Nueva fecha y hora de una tarea pospuesta. «1h» cuenta desde ahora o desde su aviso si aún no llegó (requiere aviso);
 * «mañana» y «la semana que viene» son mañana y dentro de 7 días a la misma hora (si no tiene aviso, solo cambia la fecha);
 * «algún día» quita fecha y aviso. Lanza Error si «1h» se pide sin hora de aviso.
 */
export function postponeTaskSchedule(due: string | null, remind: string | null, action: PostponeAction, now: Date): { due: string | null; remind?: string | null } {
  if (action === "someday") return { due: null, remind: null };
  // Mañana y la semana que viene solo cambian la fecha: el `remind` del frontmatter se queda tal cual (aunque sea inválido).
  if (action === "tomorrow") return { due: addDays(localDate(now), 1) };
  if (action === "next-week") return { due: addDays(localDate(now), 7) };
  const time = parseRemind(remind);
  if (!time) throw new Error("La tarea no tiene hora de aviso que posponer");
  const base = reminderInstant(due, time);
  const from = base && base.getTime() > now.getTime() ? base : now;
  const target = new Date(from.getTime() + 60 * 60_000);
  return { due: localDate(target), remind: localTime(target) };
}

/** Lee `.kioku/notifications.json`; cada campo inválido o ausente toma su valor por defecto. */
export function parseNotifyConfig(raw: string | null): NotifyConfig {
  let o: Record<string, unknown> = {};
  try { const v = raw ? JSON.parse(raw) : {}; if (v && typeof v === "object" && !Array.isArray(v)) o = v as Record<string, unknown>; } catch { /* config rota: valores por defecto */ }
  const d = DEFAULT_NOTIFY_CONFIG;
  return {
    desktop: typeof o.desktop === "boolean" ? o.desktop : d.desktop,
    eventLeadMinutes: Number.isInteger(o.eventLeadMinutes) && (o.eventLeadMinutes as number) >= 0 && (o.eventLeadMinutes as number) <= 1440 ? (o.eventLeadMinutes as number) : d.eventLeadMinutes,
    digestHour: Number.isInteger(o.digestHour) && (o.digestHour as number) >= 0 && (o.digestHour as number) <= 23 ? (o.digestHour as number) : d.digestHour,
  };
}

export function dueNotifications(input: {
  now: Date; events: NotifyEvent[]; tasks: NotifyTask[]; fired: ReadonlySet<string>; config: NotifyConfig; visible?: (path: string) => boolean;
}): Notification[] {
  const { now, config, fired } = input;
  const visible = input.visible ?? (() => true);
  const out: Notification[] = [];
  for (const e of input.events) {
    // Los calendarios externos no avisan de serie (para no duplicar los de Google/iCloud); solo si su suscripción lo activa.
    if (e.external && !e.externalNotify) continue;
    if (e.state === "done" || e.all_day || !visible(e.seriesPath ?? e.path)) continue;
    // Cada ocurrencia avisa una vez: identidad estable serie + ocurrencia original (aunque se haya movido con una excepción).
    const id = e.occurrence && e.seriesPath ? `event:${e.seriesPath}:${e.occurrence}` : `event:${e.path}:${e.start}`;
    if (fired.has(id)) continue;
    let start: Date;
    try { start = parseLocal(e.start); } catch { continue; }
    const until = start.getTime() - now.getTime();
    if (until <= 0 || until > config.eventLeadMinutes * 60_000) continue;
    out.push({ id, kind: "event", title: e.title, body: `${e.kind === "event" ? "Evento" : "Bloque"} a las ${e.start.slice(11)}`, paths: [e.path] });
  }

  // Avisos por tarea (D-27): identidad estable (id del frontmatter si es único; si no, la ruta) + fecha + hora.
  const uidCounts = new Map<string, number>();
  for (const t of input.tasks) if (typeof t.uid === "string" && t.uid) uidCounts.set(t.uid, (uidCounts.get(t.uid) ?? 0) + 1);
  const reminders: { id: string; title: string; path: string; due: string; remind: string; at: Date; late: boolean }[] = [];
  for (const t of input.tasks) {
    if (t.status !== "todo" && t.status !== "doing") continue;
    if (!t.due) continue;
    const remind = parseRemind(t.remind);
    if (!remind || !visible(t.path)) continue;
    const instant = reminderInstant(t.due, remind);
    if (!instant) continue;
    const identity = typeof t.uid === "string" && t.uid && uidCounts.get(t.uid) === 1 ? t.uid : t.path;
    const id = `task:${identity}:${t.due}T${remind}`;
    if (fired.has(id)) continue;
    const lateMs = now.getTime() - instant.getTime();
    if (lateMs < 0 || lateMs > REMINDER_GRACE_MS) continue;
    reminders.push({ id, title: t.title, path: t.path, due: t.due, remind, at: instant, late: lateMs > REMINDER_ON_TIME_MS });
  }
  const onTime = reminders.filter((r) => !r.late);
  const late = reminders.filter((r) => r.late);
  for (const r of onTime) {
    out.push({ id: r.id, kind: "reminder", title: r.title, body: `Recordatorio de tarea · ${r.due} a las ${r.remind}`, paths: [r.path], actions: REMINDER_ACTIONS });
  }
  if (late.length === 1) {
    const r = late[0];
    out.push({ id: r.id, kind: "reminder", title: r.title, body: `Recordatorio atrasado de tarea · era para ${r.due} a las ${r.remind}`, paths: [r.path], actions: REMINDER_ACTIONS });
  } else if (late.length > 1) {
    const shown = late.slice(0, 5).map((r) => `• ${r.title} (${r.due} ${r.remind})`);
    if (late.length > 5) shown.push(`… y ${late.length - 5} más`);
    out.push({
      id: `late-reminders:${late.map((r) => r.id).sort().join("|")}`,
      ids: late.map((r) => r.id),
      kind: "reminder",
      title: `Recordatorios atrasados (${late.length})`,
      body: shown.join("\n"),
      paths: late.map((r) => r.path),
    });
  }

  const today = localDate(now), id = `digest:${today}`;
  if (!fired.has(id) && now.getHours() >= config.digestHour) {
    const open = input.tasks.filter((t) => (t.status === "todo" || t.status === "doing") && t.due && t.due <= today && visible(t.path))
      .sort((a, b) => a.due!.localeCompare(b.due!) || a.title.localeCompare(b.title));
    if (open.length) {
      const shown = open.slice(0, 5).map((t) => `• ${t.title}${t.due! < today ? ` (vencida ${t.due})` : ""}`);
      if (open.length > 5) shown.push(`… y ${open.length - 5} más`);
      out.push({ id, kind: "digest", title: `Hoy: ${open.length} ${open.length === 1 ? "tarea" : "tareas"}`, body: shown.join("\n"), paths: open.map((t) => t.path) });
    }
  }
  return out;
}
