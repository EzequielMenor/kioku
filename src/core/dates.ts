// Fechas locales (YYYY-MM-DD) y lenguaje natural mínimo en español.

export function localDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function localTime(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(y, m - 1, d + n);
  return localDate(dt);
}

/** Días entre dos fechas YYYY-MM-DD (b - a). */
export function diffDays(a: string, b: string): number {
  const [ya, ma, da] = a.split("-").map(Number);
  const [yb, mb, db] = b.split("-").map(Number);
  return Math.round((Date.UTC(yb, mb - 1, db) - Date.UTC(ya, ma - 1, da)) / 86_400_000);
}

/** Sin acentos y en el orden de `Date.getDay()`. */
export const WEEKDAY_NAMES = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];

/** La fecha YYYY-MM-DD si existe (31/02 no existe), o `null`. */
export function validDate(y: number, m: number, d: number): string | null {
  const t = new Date(y, m - 1, d);
  return t.getFullYear() === y && t.getMonth() === m - 1 && t.getDate() === d ? localDate(t) : null;
}

/** Próximo día/mes desde `today` (incluido): este año o, si ya pasó, el primero que lo tenga (29/02 espera al bisiesto). */
export function nextDayMonth(today: string, d: number, m: number): string | null {
  const year = Number(today.slice(0, 4));
  for (let y = year; y <= year + 8; y++) { const date = validDate(y, m, d); if (date && date >= today) return date; }
  return null;
}

/** Próximo día de la semana (0 = domingo); si hoy es ese día, el de la semana que viene. */
export function nextWeekday(today: string, weekday: number): string {
  const [y, m, d] = today.split("-").map(Number);
  return addDays(today, ((weekday - new Date(y, m - 1, d).getDay() + 6) % 7) + 1);
}

function strip(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/**
 * Interpreta "hoy", "mañana", "pasado mañana", "lunes".. (próxima ocurrencia, nunca hoy),
 * "+3d", "+2s", "D/M", "D/M/AAAA" y "YYYY-MM-DD". Devuelve null si no entiende.
 */
export function parseWhen(token: string, today: string): string | null {
  const t = strip(token.trim());
  if (!t) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) {
    const [y, m, d] = t.split("-").map(Number);
    return validDate(y, m, d);
  }
  const dm = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/.exec(t);
  if (dm) return dm[3] ? validDate(Number(dm[3]), Number(dm[2]), Number(dm[1])) : nextDayMonth(today, Number(dm[1]), Number(dm[2]));
  if (t === "hoy") return today;
  if (t === "manana") return addDays(today, 1);
  if (/^pasado\s*manana$/.test(t)) return addDays(today, 2);
  const rel = /^\+(\d{1,3})([ds])$/.exec(t);
  if (rel) return addDays(today, Number(rel[1]) * (rel[2] === "s" ? 7 : 1));
  const weekday = WEEKDAY_NAMES.indexOf(t);
  return weekday >= 0 ? nextWeekday(today, weekday) : null;
}
