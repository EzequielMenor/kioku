// Rutinas de Kio: encargos que se repiten solos («cada mañana a las 8, resúmeme el día»). Viven en `.kioku/routines.json`
// (texto plano, visible y editable) y las lanza el planificador del daemon cuando tocan, con los mismos permisos que una
// petición del usuario. Una rutina en curso no puede crear ni cambiar rutinas: así no se multiplican ni las programa una nota.
import { urlsIn } from "./web.ts";
import { ulid } from "../core/ids.ts";
import type { Vault } from "../core/vault.ts";
import { AssistantError } from "./policy.ts";

export type Schedule =
  | { every: "day"; time: string }
  | { every: "week"; time: string; days: number[] }
  | { every: "hours"; hours: number };

export interface Routine {
  id: string;
  title: string;
  prompt: string;
  schedule: Schedule;
  enabled: boolean;
  createdBy: "user" | "kio";
  created: string;
  /** Solo en las de Kio: direcciones del encargo que ya eran legítimas al escribirlo. Las demás no se abren. */
  links?: string[];
  lastRun: string | null;
  lastStatus?: "ok" | "error" | "skipped";
  lastError?: string;
}

const FILE = "routines.json";
export const MAX_ROUTINES = 30;
/** Si el ordenador estuvo apagado, una rutina atrasada se lanza al volver solo si no han pasado más de estas horas. */
export const CATCH_UP_MS = 12 * 3_600_000;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const DAY_NAMES = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];

/** Valida un horario llegado de fuera (API o modelo). Días: 1 = lunes … 7 = domingo. */
export function parseSchedule(raw: unknown): Schedule {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (r.every === "hours") {
    const h = Number(r.hours);
    if (!Number.isInteger(h) || h < 1 || h > 168) throw new AssistantError("invalid", "«hours» debe ser un número entero de 1 a 168");
    return { every: "hours", hours: h };
  }
  const time = typeof r.time === "string" ? r.time.trim() : "";
  if (!TIME_RE.test(time)) throw new AssistantError("invalid", "«time» debe ser HH:MM (24 h), p. ej. 08:00");
  if (r.every === "day") return { every: "day", time };
  if (r.every === "week") {
    const days = Array.isArray(r.days) ? [...new Set(r.days.map(Number))].filter((d) => Number.isInteger(d) && d >= 1 && d <= 7).sort() : [];
    if (!days.length) throw new AssistantError("invalid", "«days» debe ser una lista de días de 1 (lunes) a 7 (domingo)");
    return { every: "week", time, days };
  }
  throw new AssistantError("invalid", "«every» debe ser day, week o hours");
}

export function describeSchedule(s: Schedule): string {
  if (s.every === "hours") return s.hours === 1 ? "cada hora" : `cada ${s.hours} horas`;
  if (s.every === "day") return `cada día a las ${s.time}`;
  return `${s.days.length === 7 ? "cada día" : s.days.map((d) => DAY_NAMES[d - 1]).join(", ")} a las ${s.time}`;
}

/** Última hora programada en o antes de `now` (hora local). Null para «cada N horas», que no tiene horas fijas. */
export function lastOccurrence(s: Schedule, now: Date): Date | null {
  if (s.every === "hours") return null;
  const [h, m] = s.time.split(":").map(Number);
  for (let back = 0; back <= 7; back++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, h, m);
    if (d > now) continue;
    const dow = ((d.getDay() + 6) % 7) + 1; // 1 = lunes
    if (s.every === "day" || s.days.includes(dow)) return d;
  }
  return null;
}

/** ¿Toca ahora? `run`: lanzarla; `skip`: se perdió hace demasiado (se marca y espera a la siguiente). */
export function dueState(r: Routine, now: Date): "run" | "skip" | null {
  if (!r.enabled) return null;
  const since = Date.parse(r.lastRun ?? r.created);
  if (r.schedule.every === "hours") return now.getTime() - since >= r.schedule.hours * 3_600_000 ? "run" : null;
  const occ = lastOccurrence(r.schedule, now);
  if (!occ || occ.getTime() <= since) return null;
  return now.getTime() - occ.getTime() > CATCH_UP_MS ? "skip" : "run";
}

function cleanText(v: unknown, k: string, max: number): string {
  if (typeof v !== "string" || !v.trim()) throw new AssistantError("invalid", `Falta «${k}»`);
  return v.trim().slice(0, max);
}

export class RoutineStore {
  private vault: Vault;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(vault: Vault) { this.vault = vault; }

  async list(): Promise<Routine[]> {
    const text = await this.vault.readInternal(FILE);
    if (!text) return [];
    try {
      const v = JSON.parse(text) as { routines?: unknown };
      return Array.isArray(v.routines) ? (v.routines as Routine[]).filter((r) => r && typeof r.id === "string") : [];
    } catch {
      return [];
    }
  }

  /** Cambios de uno en uno: el planificador y la interfaz pueden escribir a la vez. */
  private mutate<T>(fn: (all: Routine[]) => T | Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const all = await this.list();
      const out = await fn(all);
      await this.vault.writeInternal(FILE, JSON.stringify({ routines: all }, null, 2) + "\n");
      return out;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  create(input: { title: unknown; prompt: unknown; schedule: unknown; enabled?: unknown; links?: string[] }, createdBy: "user" | "kio", now = new Date()): Promise<Routine> {
    const r: Routine = {
      id: ulid(now.getTime()), title: cleanText(input.title, "title", 120), prompt: cleanText(input.prompt, "prompt", 4000),
      schedule: parseSchedule(input.schedule), enabled: input.enabled !== false, createdBy, created: now.toISOString(), lastRun: null, ...(createdBy === "kio" ? { links: input.links ?? [] } : {}),
    };
    return this.mutate((all) => {
      if (all.length >= MAX_ROUTINES) throw new AssistantError("invalid", `Ya hay ${MAX_ROUTINES} rutinas: quita alguna antes de crear otra`);
      all.push(r);
      return r;
    });
  }

  update(id: string, patch: { title?: unknown; prompt?: unknown; schedule?: unknown; enabled?: unknown; links?: string[] }): Promise<Routine> {
    return this.mutate((all) => {
      const r = all.find((x) => x.id === id);
      if (!r) throw new AssistantError("invalid", "Rutina no encontrada");
      if (patch.title !== undefined) r.title = cleanText(patch.title, "title", 120);
      if (patch.prompt !== undefined && patch.prompt !== r.prompt) {
        r.prompt = cleanText(patch.prompt, "prompt", 4000);
        if (r.createdBy === "kio") r.links = patch.links ?? urlsIn(r.prompt); // sin `links`, lo ha escrito el usuario
      }
      if (patch.schedule !== undefined) r.schedule = parseSchedule(patch.schedule);
      if (patch.enabled !== undefined) r.enabled = patch.enabled === true;
      return { ...r };
    });
  }

  remove(id: string): Promise<Routine> {
    return this.mutate((all) => {
      const i = all.findIndex((x) => x.id === id);
      if (i < 0) throw new AssistantError("invalid", "Rutina no encontrada");
      return all.splice(i, 1)[0];
    });
  }

  mark(id: string, at: Date, status: "ok" | "error" | "skipped", error?: string): Promise<void> {
    return this.mutate((all) => {
      const r = all.find((x) => x.id === id);
      if (!r) return;
      r.lastRun = at.toISOString();
      r.lastStatus = status;
      if (error) r.lastError = error.slice(0, 300); else delete r.lastError;
    });
  }
}

export interface RoutineRunnerDeps {
  store: RoutineStore;
  /** ¿Hay modelo que responda ahora? */
  ready(): Promise<boolean>;
  /** ¿Kio está libre? Las rutinas esperan a que termine lo que el usuario le pidió. */
  idle(): boolean;
  /** Lanza la rutina (una petición a Kio). Lo que falle lo cuenta el propio turno en la conversación. */
  run(r: Routine): Promise<void>;
  now(): Date;
}

/** Planificador: cada minuto mira qué rutinas tocan y lanza la primera (una a la vez). */
export class RoutineRunner {
  private d: RoutineRunnerDeps;
  private running = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(d: RoutineRunnerDeps) { this.d = d; }

  /** Una pasada. `id`: «Ejecutar ahora» de una rutina concreta, aunque no toque. Devuelve la rutina lanzada. */
  async tick(o: { id?: string } = {}): Promise<Routine | null> {
    if (this.running) return null;
    const now = this.d.now();
    const all = await this.d.store.list();
    if (!o.id) for (const r of all) if (dueState(r, now) === "skip") await this.d.store.mark(r.id, now, "skipped");
    const next = o.id ? all.find((r) => r.id === o.id) : all.find((r) => dueState(r, now) === "run");
    if (!next) return null;
    if (!o.id && !this.d.idle()) return null;
    this.running = true;
    try {
      if (!(await this.d.ready())) return null;
      await this.d.store.mark(next.id, now, "ok"); // se marca antes: si algo falla, no se relanza en bucle
      try { await this.d.run(next); }
      catch (e) { await this.d.store.mark(next.id, now, "error", e instanceof Error ? e.message : String(e)); }
      return next;
    } finally {
      this.running = false;
    }
  }

  start(everyMs = 60_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick().catch(() => undefined); }, everyMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** Texto que recibe Kio cuando se lanza una rutina. */
export function routinePrompt(r: Routine, now: Date): string {
  return `[Rutina programada «${r.title}» (${describeSchedule(r.schedule)}), lanzada el ${now.toLocaleString("sv")}. El usuario no está mirando: haz el encargo completo y deja el resultado claro y breve.]\n\n${r.prompt}`;
}

/** Direcciones que una rutina puede abrir al correr. */
export const routineLinks = (r: Routine): string[] => (r.createdBy === "kio" ? r.links ?? [] : urlsIn(`${r.title}\n${r.prompt}`));
