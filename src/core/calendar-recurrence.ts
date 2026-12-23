// Motor puro de repetición y zonas horarias del calendario (D-29). Sin disco ni red ni reloj:
// reutilizable por la API del calendario y por ICS (JARV-47).
import { addDays, diffDays, localDate, localTime, validDate, WEEKDAY_NAMES } from "./dates.ts";
import { formatRepeat, parseRepeat, type Repeat } from "./repeat.ts";

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const WALL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

export type Freq = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
export type UntilType = "date" | "local" | "utc";
export interface RRule {
  freq: Freq;
  interval: number;
  /** 0 = domingo … 6 = sábado. */
  byday?: number[];
  bymonthday?: number[];
  bymonth?: number[];
  count?: number;
  until?: string;
  untilType?: UntilType;
}

export interface CalendarException {
  occurrence: string;
  cancelled?: boolean;
  start?: string;
  end?: string;
  title?: string;
  kind?: "block" | "event";
  done_at?: string;
  /** Claves desconocidas de una excepción válida: se conservan al reescribir la nota. */
  extra?: Record<string, unknown>;
}

export type RuleParse = { ok: true; rule: RRule; canonical: string } | { ok: false; error: string };

const DAY_CODE: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
const CODE_BY_DAY = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
const MONTHS_ES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const pad = (n: number) => String(n).padStart(2, "0");

export function isDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m = DATE_RE.exec(value);
  if (!m) return false;
  return validDate(Number(m[1]), Number(m[2]), Number(m[3])) === value;
}

export function isWall(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m = WALL_RE.exec(value);
  if (!m) return false;
  const date = validDate(Number(m[1]), Number(m[2]), Number(m[3]));
  return date === `${m[1]}-${m[2]}-${m[3]}` && Number(m[4]) >= 0 && Number(m[4]) <= 23 && Number(m[5]) >= 0 && Number(m[5]) <= 59;
}

/* ---------------- zonas horarias (Intl, sin dependencias) ---------------- */

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    });
    formatters.set(tz, f);
  }
  return f;
}

export function isValidTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_./+-]+$/.test(value) || value.length > 80) return false;
  try { formatter(value).format(0); return true; } catch { return false; }
}

function zoneParts(ms: number, tz: string): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  const parts = formatter(tz).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { y: get("year"), mo: get("month"), d: get("day"), h: get("hour"), mi: get("minute"), s: get("second") };
}

/** Diferencia (hora de pared de `tz` − UTC) en ms en un instante dado. */
function offsetAt(ms: number, tz: string): number {
  const whole = Math.floor(ms / 1000) * 1000;
  const p = zoneParts(whole, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - whole;
}

const wallComponents = (wall: string) => {
  const m = WALL_RE.exec(wall)!;
  return { y: Number(m[1]), mo: Number(m[2]), d: Number(m[3]), h: Number(m[4]), mi: Number(m[5]) };
};

const instantCache = new Map<string, number>();

/** Instante (ms) de una hora de pared en una zona IANA. Hueco de primavera → siguiente instante válido; hora doble → la primera. */
export function wallToInstant(wall: string, tz: string, opts: { ambiguous?: "first" | "last" } = {}): number {
  const cacheKey = `${tz}|${wall}`;
  if (opts.ambiguous === undefined) {
    const hit = instantCache.get(cacheKey);
    if (hit !== undefined) return hit;
  }
  const p = wallComponents(wall);
  const target = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi);
  let result: number;
  const off0 = offsetAt(target, tz);
  const first = target - off0;
  const q = zoneParts(first, tz);
  if (q.y === p.y && q.mo === p.mo && q.d === p.d && q.h === p.h && q.mi === p.mi) {
    // Puede ser la hora repetida de otoño: si existe una ocurrencia anterior con la otra diferencia, se elige esa.
    result = first;
    const offPrev = offsetAt(first - 6 * 3600_000, tz);
    if (offPrev !== off0) {
      const other = target - offPrev;
      const q2 = zoneParts(other, tz);
      if (q2.y === p.y && q2.mo === p.mo && q2.d === p.d && q2.h === p.h && q2.mi === p.mi) {
        result = opts.ambiguous === "last" ? Math.max(first, other) : Math.min(first, other);
      }
    }
  } else {
    const offsets = new Set<number>([off0]);
    for (const probe of [target - 36 * 3600_000, target - 12 * 3600_000, target + 12 * 3600_000, target + 36 * 3600_000]) offsets.add(offsetAt(probe, tz));
    let best: { ms: number; ahead: number } | null = null;
    for (const off of offsets) {
      const c = target - off;
      const z = zoneParts(c, tz);
      const localAsUtc = Date.UTC(z.y, z.mo - 1, z.d, z.h, z.mi);
      const ahead = localAsUtc - target;
      if (ahead > 0 && (!best || ahead < best.ahead)) best = { ms: c, ahead };
    }
    result = best ? best.ms : target - off0;
  }
  if (opts.ambiguous === undefined) {
    if (instantCache.size >= 20_000) instantCache.clear();
    instantCache.set(cacheKey, result);
  }
  return result;
}

/** Fecha local de la zona `tz` (AAAA-MM-DD) en un instante. */
export function dateInZone(ms: number, tz: string): string {
  const p = zoneParts(ms, tz);
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}`;
}

/** Hora de pared en `tz` (AAAA-MM-DDTHH:mm) de un instante. */
export function wallInZone(ms: number, tz: string): string {
  const p = zoneParts(ms, tz);
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`;
}

/** Minutos locales del proceso para un instante (formato del resto del calendario). */
export function processMinute(ms: number): string {
  const d = new Date(ms);
  return `${localDate(d)}T${localTime(d)}`;
}

function processInstant(wall: string): number {
  const d = new Date(wall);
  return d.getTime();
}

/** Inicio y fin de una actividad en instantes (ms), interpretando la zona si existe. */
export function wallRangeInstant(start: string, end: string, tz?: string): { startMs: number; endMs: number } {
  if (tz) {
    let startMs = wallToInstant(start, tz);
    let endMs = wallToInstant(end, tz);
    if (endMs <= startMs) {
      const wallMs = nominalWallMs(end) - nominalWallMs(start);
      if (wallMs > 0) endMs = startMs + wallMs;
    }
    return { startMs, endMs };
  }
  return { startMs: processInstant(start), endMs: processInstant(end) };
}

function nominalWallMs(value: string): number {
  if (DATE_RE.test(value)) {
    const m = DATE_RE.exec(value)!;
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }
  const p = wallComponents(value);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi);
}

/* ---------------- RRULE (subconjunto) ---------------- */

function untilSpec(raw: string): { until: string; untilType: UntilType } | null {
  let s = raw.trim();
  const z = /^(?:(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?Z|(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?Z)$/.exec(s);
  if (z) {
    const y = Number(z[1] ?? z[7]), mo = Number(z[2] ?? z[8]), d = Number(z[3] ?? z[9]), h = Number(z[4] ?? z[10]), mi = Number(z[5] ?? z[11]), sec = Number(z[6] ?? z[12] ?? 0);
    if (!validDate(y, mo, d) || h > 23 || mi > 59 || sec > 59) return null;
    return { until: new Date(Date.UTC(y, mo - 1, d, h, mi, sec)).toISOString(), untilType: "utc" };
  }
  if ((s = raw.trim()).length === 8 && /^\d{8}$/.test(s)) s = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  if (isDate(s)) return { until: s, untilType: "date" };
  if (isWall(s)) return { until: s, untilType: "local" };
  const compact = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?$/.exec(raw.trim());
  if (compact) {
    const wall = `${compact[1]}-${compact[2]}-${compact[3]}T${compact[4]}:${compact[5]}`;
    if (isWall(wall)) return { until: wall, untilType: "local" };
  }
  return null;
}

export function formatRule(rule: RRule): string {
  const out: string[] = [`FREQ=${rule.freq}`];
  if (rule.interval !== 1) out.push(`INTERVAL=${rule.interval}`);
  if (rule.byday?.length) out.push(`BYDAY=${WEEK_ORDER.filter((d) => rule.byday!.includes(d)).map((d) => CODE_BY_DAY[d]).join(",")}`);
  if (rule.bymonth?.length) out.push(`BYMONTH=${[...new Set(rule.bymonth)].sort((a, b) => a - b).join(",")}`);
  if (rule.bymonthday?.length) out.push(`BYMONTHDAY=${[...new Set(rule.bymonthday)].sort((a, b) => a - b).join(",")}`);
  if (rule.count !== undefined) out.push(`COUNT=${rule.count}`);
  if (rule.until !== undefined) out.push(`UNTIL=${rule.untilType === "utc" ? rule.until.replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z").replace(/Z$/, "Z") : rule.until}`);
  return out.join(";");
}

/** La regla en español → RRULE; sirve para reutilizar la redacción y reglas de repeat.ts al crear. */
function fromSpanish(value: string): RuleParse {
  const r: Repeat | null = parseRepeat(value);
  if (!r) return { ok: false, error: `No entiendo la repetición «${value}»` };
  if (r.kind === "after") return { ok: false, error: "En el calendario no se admite «después de hacerla»: usa una regla con día y hora" };
  let rule: RRule;
  if (r.kind === "daily") rule = { freq: "DAILY", interval: 1 };
  else if (r.kind === "weekly") rule = { freq: "WEEKLY", interval: 1, ...(r.days.length ? { byday: [...r.days].sort((a, b) => a - b) } : {}) };
  else rule = { freq: "MONTHLY", interval: 1, ...(r.day !== null ? { bymonthday: [r.day] } : {}) };
  return { ok: true, rule, canonical: formatRule(rule) };
}

export function parseRecurrence(value: unknown): RuleParse {
  if (typeof value !== "string" || !value.trim()) return { ok: false, error: "La repetición está vacía" };
  const raw = value.trim();
  if (!raw.includes("=")) return fromSpanish(raw);
  let body = raw.replace(/^RRULE:/i, "").trim();
  if (!body) return { ok: false, error: "La repetición está vacía" };
  const fields = new Map<string, string>();
  for (const part of body.split(";")) {
    if (!part.trim()) return { ok: false, error: `Repetición inválida: «${raw}»` };
    const i = part.indexOf("=");
    if (i <= 0 || i === part.length - 1) return { ok: false, error: `Repetición inválida: «${raw}»` };
    const key = part.slice(0, i).trim().toUpperCase();
    const val = part.slice(i + 1).trim();
    if (fields.has(key)) return { ok: false, error: `Campo repetido en la repetición: ${key}` };
    fields.set(key, val);
  }
  const allowed = new Set(["FREQ", "INTERVAL", "COUNT", "UNTIL", "BYDAY", "BYMONTHDAY", "BYMONTH"]);
  for (const k of fields.keys()) if (!allowed.has(k)) return { ok: false, error: `Repetición no admitida (${k}): «${raw}»` };
  const freq = fields.get("FREQ")?.toUpperCase();
  if (freq !== "DAILY" && freq !== "WEEKLY" && freq !== "MONTHLY" && freq !== "YEARLY") return { ok: false, error: `FREQ inválido en «${raw}»` };
  if (fields.has("COUNT") && fields.has("UNTIL")) return { ok: false, error: "La repetición no puede llevar COUNT y UNTIL a la vez" };
  const rule: RRule = { freq, interval: 1 };
  if (fields.has("INTERVAL")) {
    const n = Number(fields.get("INTERVAL"));
    if (!Number.isInteger(n) || n < 1 || n > 10_000) return { ok: false, error: `INTERVAL inválido en «${raw}»` };
    rule.interval = n;
  }
  if (fields.has("COUNT")) {
    const n = Number(fields.get("COUNT"));
    if (!Number.isInteger(n) || n < 1 || n > 1_000_000) return { ok: false, error: `COUNT inválido en «${raw}»` };
    rule.count = n;
  }
  if (fields.has("UNTIL")) {
    const u = untilSpec(fields.get("UNTIL")!);
    if (!u) return { ok: false, error: `UNTIL inválido en «${raw}»` };
    rule.until = u.until; rule.untilType = u.untilType;
  }
  if (fields.has("BYDAY")) {
    const codes = fields.get("BYDAY")!.toUpperCase().split(",").map((x) => x.trim());
    if (!codes.length || codes.some((c) => !(c in DAY_CODE))) return { ok: false, error: `BYDAY inválido en «${raw}»` };
    rule.byday = [...new Set(codes.map((c) => DAY_CODE[c]))].sort((a, b) => a - b);
  }
  if (fields.has("BYMONTHDAY")) {
    const ns = fields.get("BYMONTHDAY")!.split(",").map(Number);
    if (!ns.length || ns.some((n) => !Number.isInteger(n) || n < 1 || n > 31)) return { ok: false, error: `BYMONTHDAY inválido en «${raw}»` };
    rule.bymonthday = [...new Set(ns)].sort((a, b) => a - b);
  }
  if (fields.has("BYMONTH")) {
    const ns = fields.get("BYMONTH")!.split(",").map(Number);
    if (!ns.length || ns.some((n) => !Number.isInteger(n) || n < 1 || n > 12)) return { ok: false, error: `BYMONTH inválido en «${raw}»` };
    rule.bymonth = [...new Set(ns)].sort((a, b) => a - b);
  }
  // Combinaciones admitidas: el subconjunto que sabe entender este motor; lo demás se avisa y no se simplifica.
  if (freq === "DAILY" && (rule.byday || rule.bymonthday || rule.bymonth)) return { ok: false, error: `La repetición diaria no admite BYDAY, BYMONTHDAY ni BYMONTH: «${raw}»` };
  if (freq === "WEEKLY" && (rule.bymonthday || rule.bymonth)) return { ok: false, error: `La repetición semanal no admite BYMONTHDAY ni BYMONTH: «${raw}»` };
  if (freq === "MONTHLY" && (rule.byday || rule.bymonth)) return { ok: false, error: `La repetición mensual solo admite BYMONTHDAY: «${raw}»` };
  if (freq === "YEARLY" && rule.byday) return { ok: false, error: `La repetición anual no admite BYDAY: «${raw}»` };
  return { ok: true, rule, canonical: formatRule(rule) };
}

/** Rue de la regla en español legible a partir de una regla ya válida (reutiliza la redacción de las tareas). */
export function describeRecurrence(rule: RRule): string {
  const n = rule.interval;
  let text: string;
  if (rule.freq === "DAILY") text = n === 1 ? "cada día" : `cada ${n} días`;
  else if (rule.freq === "WEEKLY") {
    const days = rule.byday ?? [];
    const base = days.length ? formatRepeat({ kind: "weekly", days: [...days].sort((a, b) => a - b) }) : "cada semana";
    text = n === 1 ? base : n === 2 ? `cada 2 semanas (${days.length ? formatWeekdays(days) : "el mismo día"})` : `cada ${n} semanas (${days.length ? formatWeekdays(days) : "el mismo día"})`;
  } else if (rule.freq === "MONTHLY") {
    const day = rule.bymonthday?.[0];
    const base = day === undefined ? "cada mes" : `cada mes el día ${rule.bymonthday!.join(" y ")}`;
    text = n === 1 ? base : `cada ${n} meses${day === undefined ? "" : ` el día ${rule.bymonthday!.join(" y ")}`}`;
  } else {
    const months = rule.bymonth ?? [];
    const day = rule.bymonthday?.[0];
    const when = months.length && day ? ` el ${day} de ${months.map((m) => MONTHS_ES[m - 1]).join(" y ")}` : "";
    text = n === 1 ? `cada año${when}` : `cada ${n} años${when}`;
  }
  if (rule.count !== undefined) text += ` (${rule.count} ${rule.count === 1 ? "vez" : "veces"})`;
  if (rule.until !== undefined) text += ` hasta el ${rule.untilType === "utc" ? rule.until.slice(0, 10) : rule.until.replace("T", " ")}`;
  return text;
}

function formatWeekdays(days: number[]): string {
  const names = WEEK_ORDER.filter((d) => days.includes(d)).map((d) => (WEEKDAY_NAMES[d] === "miercoles" ? "miércoles" : WEEKDAY_NAMES[d] === "sabado" ? "sábado" : WEEKDAY_NAMES[d]));
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} y ${names.at(-1)}` : names[0] ?? "";
}

/* ---------------- excepciones ---------------- */

const asObject = (x: unknown): Record<string, unknown> | null => (x && typeof x === "object" && !Array.isArray(x) ? x as Record<string, unknown> : null);

const EXCEPTION_KEYS = new Set(["occurrence", "on", "date", "key", "cancelled", "start", "end", "title", "kind", "done_at"]);

/** Interpreta `exceptions`: separa las válidas (con sus claves extra) de las entradas que no entiende para conservarlas tal cual. */
export function parseExceptionEntries(value: unknown): { valid: CalendarException[]; preserved: unknown[] } {
  if (!Array.isArray(value)) return { valid: [], preserved: [] };
  const valid: CalendarException[] = [];
  const preserved: unknown[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    const o = asObject(raw);
    if (!o) { preserved.push(raw); continue; }
    const keyRaw = o.occurrence ?? o.on ?? o.date ?? o.key;
    const occurrence = typeof keyRaw === "string" ? keyRaw.trim() : "";
    if (!occurrence || !(isDate(occurrence) || isWall(occurrence)) || seen.has(occurrence)) { preserved.push(raw); continue; }
    const e: CalendarException = { occurrence };
    if (o.cancelled === true) e.cancelled = true;
    if (typeof o.start === "string" && o.start.trim()) e.start = o.start.trim();
    if (typeof o.end === "string" && o.end.trim()) e.end = o.end.trim();
    if (typeof o.title === "string" && o.title.trim()) e.title = o.title.trim();
    if (o.kind === "block" || o.kind === "event") e.kind = o.kind;
    if (typeof o.done_at === "string" && Number.isFinite(Date.parse(o.done_at))) e.done_at = o.done_at;
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) if (!EXCEPTION_KEYS.has(k)) extra[k] = v;
    if (Object.keys(extra).length) e.extra = extra;
    const hasChange = !!(e.cancelled || e.start || e.end || e.title || e.kind || e.done_at);
    if (!hasChange && !e.extra) { preserved.push(raw); continue; }
    seen.add(occurrence);
    valid.push(e);
  }
  return { valid, preserved };
}

/** Interpreta `exceptions` del frontmatter de forma tolerante: devuelve las entradas válidas. */
export function parseExceptions(value: unknown): CalendarException[] {
  return parseExceptionEntries(value).valid;
}

/** Normaliza para YAML conservando las claves extra y las entradas preservadas tal cual. */
export function serializeExceptions(list: CalendarException[], preserved: readonly unknown[] = []): unknown[] {
  const out: unknown[] = list.map((e) => ({
    ...(e.extra ?? {}),
    occurrence: e.occurrence,
    ...(e.cancelled ? { cancelled: true } : {}),
    ...(e.start ? { start: e.start } : {}),
    ...(e.end ? { end: e.end } : {}),
    ...(e.title ? { title: e.title } : {}),
    ...(e.kind ? { kind: e.kind } : {}),
    ...(e.done_at ? { done_at: e.done_at } : {}),
  }));
  for (const raw of preserved) out.push(raw);
  return out;
}

/* ---------------- expansión ---------------- */

export interface OccurrenceSpec {
  start: string;
  end: string;
  allDay: boolean;
  tz?: string;
  rule?: RRule;
  exceptions?: CalendarException[];
  from: string;
  to: string;
  /** Día inexistente (31 de un mes corto, 29 de febrero anual): «clamp» (Kioku, al último día) o «skip» (estándar ICS). */
  invalidDate?: InvalidDatePolicy;
}
export type InvalidDatePolicy = "clamp" | "skip";

export interface ExpandedOccurrence {
  /** Clave de la ocurrencia original de la serie (fecha o AAAA-MM-DDTHH:mm en el marco de la serie). */
  occurrence: string;
  /** Inicio y fin en el marco de la serie (hora de pared, o fechas si es de todo el día). */
  start: string;
  end: string;
  /** Inicio y fin tal como los expone la API: minutos locales del proceso, o medianoche para todo el día. */
  apiStart: string;
  apiEnd: string;
  /** Instantes (ms) para estado y avisos. */
  startMs: number;
  endMs: number;
  title?: string;
  kind?: "block" | "event";
  done_at?: string;
}

interface StartHit { date: string; occurrence: string; index: number }

function weekdayOf(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d).getDay();
}

function daysInMonth(y: number, m: number): number {
  return new Date(y, m, 0).getDate();
}

function addMonths(y: number, m: number, n: number): { y: number; m: number } {
  const total = y * 12 + (m - 1) + n;
  return { y: Math.floor(total / 12), m: (total % 12 + 12) % 12 + 1 };
}

function monthIndex(date: string): number {
  const [y, m] = date.split("-").map(Number);
  return y * 12 + (m - 1);
}

/** Día `raw` del mes `y/m`; si no existe, último del mes (Kioku) o ninguno (ICS). */
function policyDate(y: number, m: number, raw: number, policy: InvalidDatePolicy): string | null {
  const dim = daysInMonth(y, m);
  if (raw > dim) return policy === "skip" ? null : validDate(y, m, dim);
  return validDate(y, m, raw);
}

/** Inicio de las ocurrencias generadas por la regla dentro del intervalo de fechas de inicio [lowerDate, upperDate]. */
function generateStarts(rule: RRule, startDate: string, time: string | null, lowerDate: string, upperDate: string, policy: InvalidDatePolicy = "clamp"): StartHit[] {
  const out: StartHit[] = [];
  const keyOf = (date: string) => (time ? `${date}T${time}` : date);
  const startParts = startDate.split("-").map(Number);
  const [sy, sm, sd] = startParts;
  const maxCount = rule.count ?? Number.POSITIVE_INFINITY;
  const untilMs = rule.until && rule.untilType === "utc" ? Date.parse(rule.until) : Number.NaN;
  const MAX_STARTS = 20_000;

  const accept = (date: string, index: number): boolean => {
    if (index >= maxCount) return false;
    if (date < startDate) return false;
    if (rule.until) {
      if (rule.untilType === "date") return date <= rule.until;
      if (rule.untilType === "local") return keyOf(date) <= rule.until;
      // UTC: se decide con el instante; el llamador tiene la zona, pero para generar basta con un margen de un día.
      // Se filtra definitivamente en `expandOccurrences` comparando el instante exacto.
      return !Number.isNaN(untilMs) && Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) <= untilMs + 36 * 3600_000;
    }
    return true;
  };

  if (rule.freq === "DAILY") {
    const step = rule.interval;
    let k = Math.max(0, Math.ceil(diffDays(startDate, lowerDate) / step));
    for (;;) {
      if (k >= maxCount) break;
      const date = addDays(startDate, k * step);
      if (date > upperDate) break;
      if (accept(date, k)) out.push({ date, occurrence: keyOf(date), index: k });
      k++;
    }
    return out;
  }

  if (rule.freq === "WEEKLY") {
    const days = (rule.byday ?? [weekdayOf(startDate)]).slice().sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
    const offsetOf = (dow: number) => (dow + 6) % 7; // lunes = 0 … domingo = 6
    const startDow = weekdayOf(startDate);
    const monday0 = addDays(startDate, -offsetOf(startDow));
    const firstWeekDays = days.map((d) => offsetOf(d)).map((off) => addDays(monday0, off)).filter((d) => d >= startDate).sort();
    const c0 = firstWeekDays.length;
    const totalCycleMs = 7 * rule.interval;
    let k = Math.max(0, Math.floor(diffDays(monday0, lowerDate) / totalCycleMs));
    for (;;) {
      const weekStart = addDays(monday0, k * totalCycleMs);
      if (weekStart > addDays(upperDate, 7)) break;
      const baseIndex = k === 0 ? 0 : c0 + (k - 1) * days.length;
      let i = 0, i0 = 0;
      for (const dow of days) {
        const date = addDays(weekStart, offsetOf(dow));
        const index = k === 0 ? i0 : baseIndex + i;
        i++;
        if (date < startDate) continue;
        if (k === 0) i0++;
        if (date < lowerDate) continue;
        if (date > upperDate) continue;
        if (accept(date, index)) out.push({ date, occurrence: keyOf(date), index });
      }
      if (baseIndex >= maxCount) break;
      k++;
    }
    return out;
  }

  if (rule.freq === "MONTHLY") {
    const m0 = monthIndex(startDate);
    const targetDays = rule.bymonthday ?? [sd];
    const lowerM = monthIndex(lowerDate);
    const upperM = monthIndex(upperDate);
    const startK = Math.max(0, Math.floor((lowerM - m0) / rule.interval));
    if (rule.count === undefined) {
      for (let k = startK; out.length < MAX_STARTS; k++) {
        const mi = m0 + k * rule.interval;
        if (mi > upperM) break;
        const y = Math.floor(mi / 12), m = (mi % 12) + 1;
        let idx = k * targetDays.length;
        for (const raw of targetDays) {
          const date = policyDate(y, m, raw, policy);
          const index = idx++;
          if (!date) continue;
          if (date < startDate || date < lowerDate || date > upperDate) continue;
          if (accept(date, index)) out.push({ date, occurrence: keyOf(date), index });
        }
      }
      return out;
    }
    // Con COUNT se cuenta desde la primera ocurrencia; el tope suele ser pequeño y evita saltos inexactos.
    let used = 0;
    for (let k = 0; used < maxCount && out.length < MAX_STARTS; k++) {
      const mi = m0 + k * rule.interval;
      if (mi > upperM) break;
      const y = Math.floor(mi / 12), m = (mi % 12) + 1;
      for (const raw of targetDays) {
        const date = policyDate(y, m, raw, policy);
        if (!date) continue;
        const index = used++;
        if (date < startDate) continue;
        if (date < lowerDate || date > upperDate) continue;
        if (accept(date, index)) out.push({ date, occurrence: keyOf(date), index });
        if (used >= maxCount) break;
      }
    }
    return out;
  }

  // YEARLY
  const months = (rule.bymonth ?? [sm]).slice().sort((a, b) => a - b);
  const targetDays = rule.bymonthday ?? [sd];
  const lowerY = Number(lowerDate.slice(0, 4)), upperY = Number(upperDate.slice(0, 4));
  if (rule.count === undefined) {
    const startK = Math.max(0, Math.floor((lowerY - sy) / rule.interval));
    for (let k = startK; out.length < MAX_STARTS; k++) {
      const y = sy + k * rule.interval;
      if (y > upperY) break;
      let idx = k * months.length * targetDays.length;
      for (const m of months) for (const d of targetDays) {
        const date = policyDate(y, m, d, policy);
        const index = idx++;
        if (!date) continue;
        if (date < startDate || date < lowerDate || date > upperDate) continue;
        if (accept(date, index)) out.push({ date, occurrence: keyOf(date), index });
      }
    }
    return out;
  }
  let used = 0;
  for (let k = 0; used < maxCount && out.length < MAX_STARTS; k++) {
    const y = sy + k * rule.interval;
    if (y > upperY) break;
    for (const m of months) for (const d of targetDays) {
      const date = policyDate(y, m, d, policy);
      if (!date) continue;
      const index = used++;
      if (date < startDate) continue;
      if (date < lowerDate || date > upperDate) continue;
      if (accept(date, index)) out.push({ date, occurrence: keyOf(date), index });
      if (used >= maxCount) break;
    }
  }
  return out;
}

function addNominalMs(wall: string, ms: number): string {
  const p = wallComponents(wall);
  const d = new Date(Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) + ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** Suma una diferencia nominal (en ms de reloj) a una hora de pared `AAAA-MM-DDTHH:mm`. */
export function shiftWall(wall: string, deltaMs: number): string {
  return addNominalMs(wall, deltaMs);
}

/** Fin original de una ocurrencia a partir del inicio/fin de la nota maestra (misma duración nominal). */
export function originalOccurrenceEnd(allDay: boolean, masterStart: string, masterEnd: string, occurrence: string): string {
  if (allDay) return addDays(occurrence, diffDays(masterStart, masterEnd));
  return addNominalMs(occurrence, nominalWallMs(masterEnd) - nominalWallMs(masterStart));
}

/** Diferencia nominal entre dos horas de pared (o fechas) en ms de reloj. */
export function wallDelta(from: string, to: string): number {
  return nominalWallMs(to) - nominalWallMs(from);
}

export interface RuleShiftOptions {
  /** Diferencia nominal de reloj entre el inicio viejo y el nuevo de la serie. */
  deltaMs: number;
  /** Días de calendario desplazados (diferencia de fechas del inicio). */
  deltaDays: number;
  startDate: string;
  newStartDate: string;
  allDay?: boolean;
  tz?: string;
  /** Diferencia de instantes del inicio (para UNTIL UTC sin zona). */
  instantDeltaMs?: number;
}
export type RuleShiftResult = { ok: true; rule: RRule; canonical: string } | { ok: false; error: string };

function stripLimits(rule: RRule): RRule {
  const { count: _c, until: _u, untilType: _t, ...rest } = rule;
  return rest;
}

function firstDates(rule: RRule, startDate: string, freq: Freq): string[] {
  const span = freq === "YEARLY" ? 30 * 366 : 6 * 366;
  const upper = addDays(startDate, span);
  return generateStarts(rule, startDate, null, startDate, upper, "clamp").map((h) => h.date);
}

/** Valida que la regla candidata reproduzca exactamente las primeras N ocurrencias viejas desplazadas. */
function exactShift(oldRule: RRule, newRule: RRule, opts: { startDate: string; newStartDate: string; deltaDays: number }): boolean {
  const N = 24;
  const oldDates = firstDates(stripLimits(oldRule), opts.startDate, oldRule.freq).slice(0, N).map((d) => addDays(d, opts.deltaDays));
  const newDates = firstDates(stripLimits(newRule), opts.newStartDate, newRule.freq).slice(0, N);
  if (oldDates.length !== newDates.length) return false;
  return oldDates.every((d, i) => d === newDates[i]);
}

export function shiftRuleForSeries(rule: RRule, opts: RuleShiftOptions): RuleShiftResult {
  if (!Number.isInteger(opts.deltaDays)) return { ok: false, error: "El desplazamiento de la serie no es de días enteros; no se puede ajustar la regla con exactitud" };
  const next: RRule = {
    ...rule,
    ...(rule.byday ? { byday: [...rule.byday] } : {}),
    ...(rule.bymonthday ? { bymonthday: [...rule.bymonthday] } : {}),
    ...(rule.bymonth ? { bymonth: [...rule.bymonth] } : {}),
  };
  const deltaDays = opts.deltaDays;
  if (rule.until) {
    if (rule.untilType === "date") {
      next.until = addDays(rule.until, deltaDays);
    } else if (rule.untilType === "local") {
      next.until = shiftWall(rule.until, opts.deltaMs);
    } else if (rule.untilType === "utc") {
      if (opts.tz && (deltaDays !== 0 || opts.deltaMs !== 0)) {
        return { ok: false, error: "No se puede desplazar con exactitud un UNTIL en UTC de una serie con zona horaria" };
      }
      const ms = Date.parse(rule.until);
      if (!Number.isFinite(ms)) return { ok: false, error: "UNTIL inválido: no se puede desplazar la serie" };
      next.until = new Date(ms + (opts.instantDeltaMs ?? opts.deltaMs)).toISOString();
    }
  }
  if (deltaDays !== 0) {
    if (rule.freq === "WEEKLY") {
      if (rule.byday) next.byday = [...new Set(rule.byday.map((d) => ((d + deltaDays) % 7 + 7) % 7))].sort((a, b) => a - b);
      // Con intervalo, un día que cruza a otra semana cambiaría de quincena: solo vale si las fechas salen iguales.
      if (!exactShift(rule, next, { startDate: opts.startDate, newStartDate: opts.newStartDate, deltaDays })) {
        return { ok: false, error: `Esta repetición semanal no se puede desplazar ${deltaDays} día(s) con exactitud` };
      }
    } else if (rule.freq === "MONTHLY") {
      const days = rule.bymonthday ?? [Number(opts.startDate.slice(8, 10))];
      if (days.length !== 1) return { ok: false, error: "No se puede desplazar con exactitud una regla mensual con varios días (BYMONTHDAY)" };
      const newDay = Number(opts.newStartDate.slice(8, 10));
      next.bymonthday = [newDay];
      if (!exactShift(rule, next, { startDate: opts.startDate, newStartDate: opts.newStartDate, deltaDays })) {
        return { ok: false, error: `La regla mensual (día ${days[0]}) no se puede desplazar ${deltaDays} día(s) con exactitud` };
      }
    } else if (rule.freq === "YEARLY") {
      const months = rule.bymonth ?? [Number(opts.startDate.slice(5, 7))];
      const days = rule.bymonthday ?? [Number(opts.startDate.slice(8, 10))];
      if (months.length !== 1 || days.length !== 1) return { ok: false, error: "No se puede desplazar con exactitud una regla anual con varios meses o días" };
      next.bymonth = [Number(opts.newStartDate.slice(5, 7))];
      next.bymonthday = [Number(opts.newStartDate.slice(8, 10))];
      if (!exactShift(rule, next, { startDate: opts.startDate, newStartDate: opts.newStartDate, deltaDays })) {
        return { ok: false, error: `La regla anual (${days[0]} de ${months[0]}) no se puede desplazar ${deltaDays} día(s) con exactitud` };
      }
    }
  }
  return { ok: true, rule: next, canonical: formatRule(next) };
}

/** Todas las ocurrencias de una serie que solapan el rango inclusivo [from, to] (fechas locales del proceso). */
export function expandOccurrences(spec: OccurrenceSpec): ExpandedOccurrence[] {
  const { start, end, allDay, tz, rule, from, to } = spec;
  const exceptions = new Map((spec.exceptions ?? []).map((e) => [e.occurrence, e]));
  const rangeStartMs = processInstant(`${from}T00:00`);
  const rangeEndMs = processInstant(`${addDays(to, 1)}T00:00`);
  const durationDays = allDay ? diffDays(start, end) : Math.max(0, Math.floor((nominalWallMs(end) - nominalWallMs(start)) / 86_400_000));
  const durationMs = allDay ? 0 : nominalWallMs(end) - nominalWallMs(start);
  const time = allDay ? null : start.slice(11);
  const startDate = allDay ? start : start.slice(0, 10);
  const lowerDate = tz && !allDay
    ? addDays(dateInZone(rangeStartMs, tz), -durationDays - 2)
    : addDays(from, -durationDays - 2);
  const upperDate = tz && !allDay
    ? addDays(dateInZone(rangeEndMs - 1, tz), durationDays + 2)
    : addDays(to, durationDays + 2);

  const build = (occurrence: string, wallStart: string, wallEnd: string): ExpandedOccurrence | null => {
    let apiStart: string, apiEnd: string, startMs: number, endMs: number;
    if (allDay) {
      apiStart = `${wallStart}T00:00`;
      apiEnd = `${wallEnd}T00:00`;
      startMs = processInstant(apiStart);
      endMs = processInstant(apiEnd);
      if (!(wallStart < addDays(to, 1) && wallEnd > from)) return null;
    } else if (tz) {
      const r = wallRangeInstant(wallStart, wallEnd, tz);
      startMs = r.startMs; endMs = r.endMs;
      apiStart = processMinute(startMs);
      apiEnd = processMinute(endMs);
      if (!(startMs < rangeEndMs && endMs > rangeStartMs)) return null;
    } else {
      apiStart = wallStart; apiEnd = wallEnd;
      startMs = processInstant(wallStart); endMs = processInstant(wallEnd);
      if (!(wallStart < `${addDays(to, 1)}T00:00` && wallEnd > `${from}T00:00`)) return null;
    }
    if (rule?.until && rule.untilType === "utc") {
      const until = Date.parse(rule.until);
      if (Number.isFinite(until) && startMs > until) return null;
    }
    const ex = exceptions.get(occurrence);
    if (ex?.cancelled) return null;
    return {
      occurrence, start: wallStart, end: wallEnd, apiStart, apiEnd, startMs, endMs,
      ...(ex?.title ? { title: ex.title } : {}),
      ...(ex?.kind ? { kind: ex.kind } : {}),
      ...(ex?.done_at ? { done_at: ex.done_at } : {}),
    };
  };

  const out = new Map<string, ExpandedOccurrence>();
  if (rule) {
    for (const hit of generateStarts(rule, startDate, time, lowerDate, upperDate, spec.invalidDate ?? "clamp")) {
      const ex = exceptions.get(hit.occurrence);
      const wallStart = ex?.start && (allDay ? isDate(ex.start) : isWall(ex.start)) ? ex.start : hit.occurrence;
      const wallEnd = ex?.end && (allDay ? isDate(ex.end) : isWall(ex.end))
        ? ex.end
        : allDay
          ? addDays(wallStart, durationDays)
          : addNominalMs(wallStart, durationMs);
      const item = build(hit.occurrence, wallStart, wallEnd);
      if (item) out.set(hit.occurrence, item);
    }
  } else {
    const item = build(start, start, end);
    if (item) out.set(start, item);
  }

  // Excepciones movidas cuya ocurrencia original queda fuera de la ventana generada pero cuyo nuevo horario sí solapa.
  for (const ex of exceptions.values()) {
    if (out.has(ex.occurrence) || ex.cancelled || !ex.start) continue;
    if (allDay ? !isDate(ex.start) : !isWall(ex.start)) continue;
    if (rule && !isSeriesOccurrence({ start, end, allDay, rule }, ex.occurrence)) continue;
    const wallEnd = ex.end && (allDay ? isDate(ex.end) : isWall(ex.end))
      ? ex.end
      : allDay
        ? addDays(ex.start, durationDays)
        : addNominalMs(ex.start, durationMs);
    const item = build(ex.occurrence, ex.start, wallEnd);
    if (item) out.set(ex.occurrence, item);
  }
  return [...out.values()].sort((a, b) => a.startMs - b.startMs || a.occurrence.localeCompare(b.occurrence));
}

/** ¿La clave es una ocurrencia real de la serie (según su regla, con COUNT/UNTIL)? Sirve para validar excepciones. */
export function isSeriesOccurrence(spec: Pick<OccurrenceSpec, "start" | "end" | "allDay" | "rule" | "invalidDate">, occurrence: string): boolean {
  const { start, allDay, rule } = spec;
  if (!rule) return occurrence === start;
  if (allDay ? !isDate(occurrence) : !isWall(occurrence)) return false;
  const date = allDay ? occurrence : occurrence.slice(0, 10);
  const time = allDay ? null : start.slice(11);
  const hits = generateStarts(rule, allDay ? start : start.slice(0, 10), time, date, date, spec.invalidDate ?? "clamp");
  return hits.some((h) => h.occurrence === occurrence);
}
