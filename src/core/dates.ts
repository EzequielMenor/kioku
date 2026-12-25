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

/** Días `AAAA-MM-DD` de una lista (p. ej. la propiedad de hábitos). */
export const daysOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x)) : []);

/** Días entre dos fechas YYYY-MM-DD (b - a). */
export function diffDays(a: string, b: string): number {
  const [ya, ma, da] = a.split("-").map(Number);
  const [yb, mb, db] = b.split("-").map(Number);
  return Math.round((Date.UTC(yb, mb - 1, db) - Date.UTC(ya, ma - 1, da)) / 86_400_000);
}

/**
 * Fecha local (AAAA-MM-DD) de una nota: `created` si existe y, si no, la modificación local (`mtime`).
 * Si `created` es solo una fecha (AAAA, AAAA-MM o AAAA-MM-DD) se respeta tal cual; si trae hora y zona (Z u offset)
 * se convierte a la fecha local del proceso, respetando el cambio de hora. Pura: sin disco ni red.
 */
export function noteDate(created: unknown, mtime: number): string {
  if (created instanceof Date && !Number.isNaN(created.getTime())) return localDate(created);
  if (typeof created === "string") {
    const s = created.trim();
    if (s) {
      const norm = (yText: string, mText: string | undefined, dText: string | undefined): string | null => {
        const y = Number(yText);
        if (y < 1000 || y > 9999) return null;
        if (mText === undefined) return `${yText}-01-01`;
        const mo = Number(mText);
        if (mo < 1 || mo > 12) return null;
        if (dText === undefined) return validDate(y, mo, 1);
        return validDate(y, mo, Number(dText));
      };
      // Solo fecha (o año/mes): no se desplaza por zona horaria.
      const onlyDate = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(s);
      if (onlyDate) {
        const d = norm(onlyDate[1]!, onlyDate[2], onlyDate[3]);
        if (d) return d;
      }
      // Fecha con hora y zona explícita: se convierte al día local del proceso (incluye cambios de hora).
      const withZone = /^(\d{4})-(\d{2})-(\d{2})[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:Z|[+-]\d{2}:?\d{2})$/i.exec(s);
      if (withZone) {
        const d = norm(withZone[1]!, withZone[2], withZone[3]);
        if (d) {
          const iso = s
            .replace(/^(\d{4}-\d{2}-\d{2})[T ]/, "$1T")
            .replace(/([+-]\d{2})(\d{2})$/, "$1:$2")
            .replace(/z$/i, "Z");
          const ms = Date.parse(iso);
          if (Number.isFinite(ms)) return localDate(new Date(ms));
        }
      }
      // Fecha con hora sin zona (o texto con fecha inicial): se usa su parte de fecha tal cual, si es válida.
      const prefix = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(s);
      if (prefix) {
        const d = norm(prefix[1]!, prefix[2], prefix[3]);
        if (d) return d;
      }
    }
  }
  const ms = typeof mtime === "number" ? mtime : Number(mtime);
  return Number.isFinite(ms) ? localDate(new Date(ms)) : "";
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
