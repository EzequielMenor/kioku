// Reglas de repetición de tareas y casillas de una nota (D-25, docs/design/09-repeating-tasks.md). Puro: sin disco ni reloj.
import { addDays, diffDays, validDate, WEEKDAY_NAMES } from "./dates.ts";

export type Repeat =
  | { kind: "daily" }
  /** `days`: 0 = domingo. Vacío: el mismo día de la semana que el vencimiento. */
  | { kind: "weekly"; days: number[] }
  /** `day`: día del mes; null = el del vencimiento. */
  | { kind: "monthly"; day: number | null }
  /** Tantos días después de completarla. */
  | { kind: "after"; days: number };

export const REPEAT_HELP = "Formas entendidas: «cada día», «cada semana», «cada lunes y jueves», «cada mes», «cada mes el día 5» y «cada 3 días después de hacerla».";

const DAY_LABELS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

export function formatRepeat(r: Repeat): string {
  if (r.kind === "daily") return "cada día";
  if (r.kind === "after") return `${r.days === 1 ? "cada día" : `cada ${r.days} días`} después de hacerla`;
  if (r.kind === "monthly") return r.day === null ? "cada mes" : `cada mes el día ${r.day}`;
  if (!r.days.length) return "cada semana";
  const names = WEEK_ORDER.filter((d) => r.days.includes(d)).map((d) => DAY_LABELS[d]);
  return `cada ${names.length > 1 ? `${names.slice(0, -1).join(", ")} y ${names.at(-1)}` : names[0]}`;
}

/* ---------------- lectura ---------------- */

/** Sin acentos ni mayúsculas, carácter a carácter: los índices valen para el texto original. */
const plain = (s: string) => s.replace(/[^\x00-\x7f]/g, (c) => {
  const p = c.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  return p.length === 1 ? p : c;
}).toLowerCase();

const L = "(?<![\\p{L}\\p{N}])", R = "(?![\\p{L}\\p{N}])";
const WD = "(?:domingos?|lunes|martes|miercoles|jueves|viernes|sabados?)";
const AFTER = "(?:despues\\s+de|tras)\\s+(?:hacerl[ao]|completarl[ao]|terminarl[ao])";

const RULES: [string, (m: RegExpExecArray) => Repeat | null][] = [
  [`(?:cada\\s+)?(\\d{1,3}|una?)\\s+dias?\\s+${AFTER}`, (m) => {
    const n = m[1].startsWith("u") ? 1 : Number(m[1]);
    return n >= 1 ? { kind: "after", days: n } : null;
  }],
  [`cada\\s+dia\\s+${AFTER}`, () => ({ kind: "after", days: 1 })],
  [`el\\s+(?:dia\\s+)?(\\d{1,2})\\s+de\\s+cada\\s+mes`, (m) => monthly(m[1])],
  [`(?:cada\\s+mes|todos\\s+los\\s+meses)(?:\\s+el\\s+(?:dia\\s+)?(\\d{1,2})(?!\\d))?`, (m) => monthly(m[1])],
  [`(?:cada|todos\\s+los)\\s+(${WD}(?:(?:\\s*,\\s*|\\s+[ye]\\s+)${WD})*)`, (m) => ({
    kind: "weekly",
    days: [...new Set([...m[1].matchAll(new RegExp(WD, "g"))].map((d) => WEEKDAY_NAMES.indexOf(d[0].replace(/^(sabado|domingo)s$/, "$1"))))].sort(),
  })],
  [`(?:cada\\s+semana|todas\\s+las\\s+semanas)`, () => ({ kind: "weekly", days: [] })],
  [`(?:cada\\s+dia|todos\\s+los\\s+dias)`, () => ({ kind: "daily" })],
];

function monthly(raw: string | undefined): Repeat | null {
  if (raw === undefined) return { kind: "monthly", day: null };
  const day = Number(raw);
  return day >= 1 && day <= 31 ? { kind: "monthly", day } : null;
}

/** Detrás de una regla, lo que la cambia: «por medio», «y el jueves», «el día 500», «cada día 15». */
const MODIFIED = new RegExp(`^(?:\\s+(?:por\\s+medio|y\\s+medi[oa]|alterno|cada${R}|el\\s+(?:dia\\s+)?\\d|\\d)|\\s*(?:,|\\s[ye]\\s)\\s*(?:el\\s+|cada\\s+)${WD})`, "u");
/** Delante, lo que la convierte en otra cosa: «el primer lunes de cada mes», «dos veces cada semana». */
const QUALIFIED = new RegExp(`(?:\\sde|(?:^|\\s)veces|(?:^|\\s)(?:primer|primero|segundo|tercer|tercero|cuarto|ultimo)\\s+(?:${WD}|dia)(?:\\s+habil)?)\\s+$`, "u");
/** Parece una repetición, pero no es ninguna de las entendidas. */
const UNKNOWN = new RegExp(
  `${L}(?:(?:cada|todos\\s+los|todas\\s+las)\\s+(?:(?:\\d+|un[ao]?|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|quince|veinte|treinta|otr[oa]s?|primer[oa]?|segundo|ultimo)\\s+)?`
  + `(?:dias?|semanas?|mes(?:es)?|anos?|horas?|minutos?|quincenas?|trimestres?|semestres?|bimestres?|fin(?:es)?\\s+de\\s+semana|findes?|${WD}|mananas?|tardes?|noches?|madrugadas?|mediodia)`
  + `|diariamente|semanalmente|quincenalmente|mensualmente|anualmente|a\\s+diario)${R}(?:\\s+(?:por\\s+medio|y\\s+medi[oa]|el\\s+(?:dia\\s+)?\\d+))?`, "u");

/** Busca una regla dentro de una línea. `rest`: la línea sin ella. `unparsed`: lo que parecía una regla y no se entiende. */
export function extractRepeat(line: string): { rest: string; rule: Repeat | null; unparsed: string | null } {
  const text = line.normalize("NFC");
  const low = plain(text);
  const none = { rest: text, rule: null };
  for (const [src, make] of RULES) {
    const m = new RegExp(`${L}${src}${R}`, "u").exec(low);
    if (!m) continue;
    const rule = make(m);
    const end = m.index + m[0].length;
    const before = low.slice(0, m.index), after = low.slice(end);
    if (!rule || MODIFIED.test(after) || QUALIFIED.test(before)) {
      return { ...none, unparsed: text.slice(m.index, end + (MODIFIED.exec(after)?.[0].length ?? 0)).trim() };
    }
    const rest = `${text.slice(0, m.index)} ${text.slice(end)}`.replace(/\s+/g, " ").replace(/\s+([,.;:])/g, "$1")
      .replace(/^[\s,;:-]+|[\s,;:-]+$/g, "");
    return { rest, rule, unparsed: null };
  }
  const odd = UNKNOWN.exec(low);
  return { ...none, unparsed: odd ? text.slice(odd.index, odd.index + odd[0].length).trim() : null };
}

/** Un valor de `repeat`: tiene que ser la regla entera, sin nada más. */
export function parseRepeat(value: unknown): Repeat | null {
  if (typeof value !== "string") return null;
  const found = extractRepeat(value.trim());
  return found.rule && !found.rest.replace(/[.\s]/g, "") ? found.rule : null;
}

/* ---------------- fechas ---------------- */

const weekday = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d).getDay();
};
const dayOfMonth = (date: string) => Number(date.slice(8, 10));

/** El día `day` de ese mes, o el último si el mes no llega. */
function inMonth(year: number, month: number, day: number): string {
  for (let d = day; ; d--) {
    const date = validDate(year, month, d);
    if (date) return date;
  }
}

/** Primera fecha de «día `day` de cada mes» desde el mes de `from` que cumple `ok`. */
function monthFrom(from: string, day: number, ok: (date: string) => boolean): string {
  let [y, m] = from.split("-").map(Number);
  for (;;) {
    const date = inMonth(y, m, day);
    if (ok(date)) return date;
    if (++m > 12) { m = 1; y++; }
  }
}

/** Vencimiento de la primera tarea de una serie nueva sin fecha dicha (hoy incluido). Las de «después de hacerla» empiezan sin fecha. */
export function firstDue(r: Repeat, today: string): string | null {
  if (r.kind === "after") return null;
  if (r.kind === "monthly" && r.day !== null) return monthFrom(today, r.day, (d) => d >= today);
  if (r.kind === "weekly" && r.days.length) {
    let date = today;
    while (!r.days.includes(weekday(date))) date = addDays(date, 1);
    return date;
  }
  return today;
}

/** Vencimiento de la siguiente: posterior al que tenía y al día `done` en que se completa. */
export function nextDue(r: Repeat, due: string | null, done: string): string {
  if (r.kind === "after") return addDays(done, r.days);
  const floor = due && due > done ? due : done;
  if (r.kind === "daily") return addDays(floor, 1);
  if (r.kind === "monthly") return monthFrom(floor, r.day ?? dayOfMonth(due ?? done), (d) => d > floor);
  if (!r.days.length) {
    const base = due ?? done;
    return addDays(base, (Math.floor(diffDays(base, floor) / 7) + 1) * 7);
  }
  let date = addDays(floor, 1);
  while (!r.days.includes(weekday(date))) date = addDays(date, 1);
  return date;
}

/** La regla que lleva la siguiente: un mensual del 29, 30 o 31 recuerda su día aunque un mes corto lo recorte. */
export function ruleForNext(r: Repeat, due: string | null, done: string): Repeat {
  if (r.kind !== "monthly" || r.day !== null) return r;
  const day = dayOfMonth(due ?? done);
  return day > 28 ? { kind: "monthly", day } : r;
}

/* ---------------- casillas (subtareas) ---------------- */

const CHECKBOX = /^([ \t]*(?:>[ \t]*)*(?:[-*+]|\d+[.)])[ \t]+\[)([ xX])(\](?=[ \t\r]|$))/;
const FENCE = /^[ \t]*(```+|~~~+)/;

/** Recorre las casillas del cuerpo, también las anidadas; las de un bloque de código son texto. */
function mapCheckboxes(body: string, fn: (mark: string) => string): string {
  let fence = "";
  return body.split("\n").map((line) => {
    const f = FENCE.exec(line)?.[1];
    if (fence) { if (f && f.startsWith(fence)) fence = ""; return line; }
    if (f) { fence = f; return line; }
    return line.replace(CHECKBOX, (_m, open: string, mark: string, close: string) => open + fn(mark) + close);
  }).join("\n");
}

export function checklistProgress(body: string): { done: number; total: number } | null {
  let done = 0, total = 0;
  mapCheckboxes(body, (mark) => { total++; if (mark !== " ") done++; return mark; });
  return total ? { done, total } : null;
}

export const resetChecklist = (body: string): string => mapCheckboxes(body, () => " ");
