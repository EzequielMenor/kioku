// Crear una actividad desde una línea de texto natural en español: «gym mañana 18-19». Lógica pura, sin DOM ni red.
// Regla: lo que parece una fecha o una hora y no se entiende es un error; nunca se cambia por «hoy» en silencio.
import { addDays, localDate, nextDayMonth, nextWeekday, validDate, WEEKDAY_NAMES } from "./dates.ts";
import { extractRepeat } from "./repeat.ts";

export type QuickAdd = { ok: true; title: string; start: string; end: string } | { ok: false; error: string };

const L = "(?<![\\p{L}\\d])", R = "(?![\\p{L}\\d])";
const re = (src: string, flags = "iu") => new RegExp(src, flags);
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const NUMBERS = ["cero", "un", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez"];
const WEEKDAY = `(?:${WEEKDAY_NAMES.join("|")})`;
/** Detrás de un número, dicen que es una cantidad y no una hora ni una fecha. */
const UNIT = "(?!\\s*(?:%|€|(?:k|km|kms|m|cm|kg|kilos?|g|gramos?|l|litros?|ml|min|minutos?|horas?|dias?|semanas?|mes|meses|anos?|veces|personas?|euros?|paginas?|pags?|capitulos?|puntos?|series|vueltas?)(?![\\p{L}\\d])))";
/** Delante de «10-20», dicen que es una numeración. */
const NUMBERED = re(`${L}(?:paginas?|pags?|capitulos?|caps?|temas?|ejercicios?|ej|lecci(?:on|ones)|unidad(?:es)?|episodios?|preguntas?|versiculos?|articulos?|salas?|aulas?|numeros?)\\.?\\s*$`);

/** Sin acentos ni mayúsculas, carácter a carácter: conserva la longitud, así que los índices valen para el texto original. */
const plain = (s: string) => s.replace(/[^\x00-\x7f]/g, (c) => {
  const p = c.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  return p.length === 1 ? p : c;
}).toLowerCase();
const pad = (n: number) => String(n).padStart(2, "0");

/* ---------------- horas ---------------- */

// Una hora: «18», «18:30», «18h», «9 y media», «6 pm», «7 de la tarde». Grupos: hora, separador, minutos, h, fracción, parte del día.
const TIME = `(\\d{1,2})(?:([:h.])(\\d{2})(?!\\d))?(h)?(?:\\s+(y\\s+media|y\\s+cuarto|menos\\s+cuarto)${R})?(?:\\s*([ap]\\.?m)${R}\\.?|\\s+(?:de|por)\\s+la\\s+(manana|tarde|noche|madrugada)${R}|\\s+del\\s+(mediodia)${R})?`;
const TIME_GROUPS = 8;
const END = `(?![\\p{L}\\d]|[.:/-]\\d)`;
const RANGE = `${L}((?:de|desde)\\s+(?:las?\\s+)?|a\\s+las?\\s+)?${TIME}\\s*(?:-|–|a(?=\\s|\\d)|hasta)\\s*(las?\\s+)?${TIME}${END}${UNIT}`;

interface Clock { min: number; part: string | null; explicit: boolean }
interface Found { index: number; length: number; start: Clock; end: Clock | null }

/** Aplica la parte del día a una hora de 12 h: «7 de la tarde» son las 19. */
function withPart(min: number, part: string | null): number {
  const hour = Math.floor(min / 60);
  if (hour > 12 || part === null) return min;
  if (part === "manana" || part === "madrugada" || part === "am") return hour === 12 ? min - 720 : min;
  if (part === "noche") return hour >= 6 ? min + 720 : min;
  if (part === "mediodia") return hour < 6 ? min + 720 : min;
  return hour === 12 ? min : min + 720; // tarde, pm
}

/** La hora de los grupos que empiezan en `at`, o `null` si no existe («25», «10:75»). */
function clock(m: RegExpMatchArray, at: number): Clock | null {
  const [hour, sep, minutes, h, frac, ampm, part, noon] = m.slice(at, at + TIME_GROUPS) as (string | undefined)[];
  const mm = minutes === undefined ? 0 : Number(minutes);
  if (Number(hour) > 23 || mm > 59) return null;
  const extra = frac === undefined ? 0 : frac.startsWith("menos") ? -15 : frac.endsWith("media") ? 30 : 15;
  return {
    min: Number(hour) * 60 + mm + extra,
    part: ampm?.replace(".", "") ?? part ?? noon ?? null,
    explicit: sep === ":" || sep === "h" || h !== undefined,
  };
}

/**
 * Busca la hora de más a menos clara: rango señalado («de 9 a 10»), «a las 18», rango suelto («18-19») y hora suelta («17h»).
 * Así «leer 10-20 mañana a las 18» es a las 18. Si quedan dos igual de claras, no se elige por el usuario.
 */
function findTime(text: string): Found | "ambiguous" | null {
  const ranges: (Found & { strong: boolean })[] = [];
  for (const m of text.matchAll(re(RANGE, "giu"))) {
    const start = clock(m, 2), end = clock(m, 3 + TIME_GROUPS);
    const prefix = m[1], las = m[2 + TIME_GROUPS];
    if (!start || !end || NUMBERED.test(text.slice(0, m.index))) continue;
    if (las !== undefined && !/las?\s+$/.test(prefix ?? "")) continue; // «piso 5 a las 14» no va de 5 a 14
    ranges.push({ index: m.index, length: m[0].length, start, end, strong: prefix !== undefined || end.part !== null });
  }
  const singles = (src: string, at: number): Found[] => [...text.matchAll(re(src, "giu"))].flatMap((m) => {
    const start = clock(m, at);
    return start ? [{ index: m.index, length: m[0].length, start, end: null }] : [];
  });
  const marked = singles(`${L}(?:a|sobre)\\s+las?\\s+${TIME}(?:\\s+horas${R})?${END}`, 1);
  const loose = ranges.filter((r) => !r.strong);
  const tiers: Found[][] = [
    ranges.filter((r) => r.strong), marked,
    loose.filter((r) => r.start.explicit || r.end!.explicit), loose,
  ];
  for (const tier of tiers) {
    if (tier.length > 1) return "ambiguous";
    if (tier.length) return tier[0];
  }
  return singles(`${L}${TIME}${END}`, 1).find((s) => s.start.explicit || s.start.part !== null) ?? null;
}

/* ---------------- línea completa ---------------- */

export function parseQuickAdd(input: string, now: Date): QuickAdd {
  // Una repetición («reunión cada martes a las 10») no se convierte en un evento suelto con el título mutilado:
  // sin Kio no se interpreta aquí; la captura se guarda literal.
  const repetition = extractRepeat(input);
  if (repetition.rule || repetition.unparsed) return { ok: false, error: "Las citas que se repiten necesitan Kio: la captura se guarda literal sin interpretarla" };
  // Se reconoce sobre el texto sin acentos y se recorta el original, para que el título quede tal como se escribió.
  let text = input.normalize("NFC");
  const today = localDate(now);
  let day: string | null = null;
  const fail = (error: string): QuickAdd => ({ ok: false, error });

  const cut = (index: number, length: number) => { text = `${text.slice(0, index)} ${text.slice(index + length)}`; };
  /** Busca `src` y, si está, lo quita del texto. */
  const take = (src: string): RegExpExecArray | null => {
    const m = re(src).exec(plain(text));
    if (m) cut(m.index, m[0].length);
    return m;
  };

  // Fecha con número: ISO, d/m, d/m/aaaa, «5 de noviembre (de 2027)» o «el 20». Puede llevar delante el día de la semana.
  const lead = `${L}(?:el\\s+)?(?:${WEEKDAY},?\\s+)?(?:el\\s+)?(?:dia\\s+)?`;
  let m = take(`${lead}(\\d{4})-(\\d{1,2})-(\\d{1,2})${R}`);
  if (m) day = validDate(Number(m[1]), Number(m[2]), Number(m[3]));
  else if ((m = take(`${lead}(?:(\\d{1,2})/(\\d{1,2})/(\\d{4}|\\d{2})|(\\d{1,2})-(\\d{1,2})-(\\d{4}))${R}`))) {
    const [d, mo, y] = [m[1] ?? m[4], m[2] ?? m[5], m[3] ?? m[6]].map(Number);
    day = validDate(y < 100 ? 2000 + y : y, mo, d);
  } else if ((m = take(`${lead}(\\d{1,2})/(\\d{1,2})(?![\\p{L}\\d/])${UNIT}`))) day = nextDayMonth(today, Number(m[1]), Number(m[2]));
  else if ((m = take(`${lead}(\\d{1,2})\\s+de\\s+(${MONTHS.join("|")})(?:\\s+del?\\s+(\\d{4}))?${R}`))) {
    const d = Number(m[1]), mo = MONTHS.indexOf(m[2]) + 1;
    day = m[3] === undefined ? nextDayMonth(today, d, mo) : validDate(Number(m[3]), mo, d);
  } else {
    // «el 20» solo es una fecha si detrás viene la hora, una preposición o nada («el 3 inicial» es título).
    const after = "(?=\\s*(?:$|,)|\\s+(?:a\\s+las?|sobre|de(?:sde)?\\s+(?:las?\\s+)?\\d|por|con|en|y|\\d)(?![\\p{L}]))";
    m = take(`${L}(?:(?:el\\s+)?(?:${WEEKDAY}\\s+)?(?:el\\s+)?dia|el(?:\\s+${WEEKDAY})?|${WEEKDAY})\\s+(0?[1-9]|[12]\\d|3[01])${after}`);
    if (m) {
      const d = Number(m[1]);
      let [y, mo] = today.split("-").map(Number);
      for (let i = 0; i < 13 && (day === null || day < today); i++) { day = validDate(y, mo, d); if (++mo > 12) { mo = 1; y++; } }
    }
  }
  if (m && day === null) return fail(`La fecha «${m[0].trim()}» no existe`);

  // Hora: antes que las palabras de día, para que «a las 9 de la mañana» no se lea como el día de mañana.
  const time = findTime(plain(text));
  if (time === "ambiguous") return fail("Hay varias horas posibles: deja solo una, por ejemplo «mañana 18-19»");
  if (time) cut(time.index, time.length);
  const part = take(`${L}(?:(esta)|por\\s+la)\\s+(manana|tarde|noche)${R}`);

  if (day === null) {
    const word = take(`${L}(pasado\\s+manana|manana|hoy)(?:,?\\s+${WEEKDAY})?${R}`);
    const ahead = word ? null : take(`${L}(?:en|dentro\\s+de)\\s+(\\d{1,3}|una|${NUMBERS.join("|")})\\s+(dia|semana)s?${R}`);
    const named = word || ahead ? null : take(`${L}(?:(?:el|este)\\s+)?(?:proximo\\s+)?(${WEEKDAY})(?:\\s+proximo|\\s+que\\s+viene|\\s+de\\s+la\\s+(semana\\s+que\\s+viene|proxima\\s+semana))?${R}`);
    if (word) day = addDays(today, word[1] === "hoy" ? 0 : word[1] === "manana" ? 1 : 2);
    else if (ahead) {
      const n = /^\d/.test(ahead[1]) ? Number(ahead[1]) : ahead[1] === "una" ? 1 : NUMBERS.indexOf(ahead[1]);
      day = addDays(today, ahead[2] === "semana" ? n * 7 : n);
    } else if (named) {
      const dow = WEEKDAY_NAMES.indexOf(named[1]);
      // «de la semana que viene»: el de la semana que empieza el próximo lunes.
      day = named[2] ? addDays(nextWeekday(today, 1), (dow + 6) % 7) : nextWeekday(today, dow);
    } else if (re(`${L}(?:(?:semana|mes|ano)\\s+que\\s+viene|proxim[oa]\\s+(?:semana|mes|ano)|en\\s+\\S+\\s+(?:mes|meses|anos?))${R}`).test(plain(text))) {
      return fail("Falta el día exacto, por ejemplo «viernes» o «24/12»");
    }
  }

  let startMin: number | null = null, endMin = 0;
  if (time) {
    const { start, end } = time, fallback = part?.[2] ?? null;
    startMin = withPart(start.min, start.part ?? fallback);
    if (end) {
      endMin = withPart(end.min, end.part ?? fallback ?? start.part);
      // «de 5 a 7 de la tarde»: la parte del día vale también para el inicio, salvo que así quede detrás del fin («de 11 a 1 de la tarde»).
      if (start.part === null && end.part !== null) { const s = withPart(start.min, end.part); if (s < endMin) startMin = s; }
    } else {
      const dur = take(`${L}(?:(\\d+)h(\\d{2})?|(\\d+)\\s*(?:m|min|minutos?)|(\\d+|una)\\s*horas?(\\s+y\\s+media)?|(media)\\s+hora)${R}`);
      const minutes = !dur ? 60
        : dur[1] !== undefined ? Number(dur[1]) * 60 + Number(dur[2] ?? 0)
        : dur[3] !== undefined ? Number(dur[3])
        : dur[6] !== undefined ? 30
        : (dur[4] === "una" ? 1 : Number(dur[4])) * 60 + (dur[5] ? 30 : 0);
      endMin = startMin + minutes;
    }
  }

  const title = text.replace(/\s+/g, " ").trim()
    .replace(/^(?:(?:el|la|los|a|las|de|del|desde|para|hasta|,|-|–)\s+)+/i, "").replace(/(?:\s+(?:el|la|los|a|las|de|del|desde|para|hasta|,|-|–))+$/i, "").trim();
  if (startMin === null) return fail(title ? "Falta una hora válida, por ejemplo «mañana 18-19»" : "Falta el título y la hora, por ejemplo «gym mañana 18-19»");
  if (!title) return fail("Falta el título");
  if (endMin <= startMin) return fail("El fin debe ser posterior al inicio");
  if (endMin > 24 * 60) return fail("La actividad no puede pasar de medianoche");
  // «esta noche a las 2» ya es de madrugada: el día siguiente.
  const date = day ?? (part?.[1] && part[2] === "noche" && startMin < 6 * 60 ? addDays(today, 1) : today);
  const at = (min: number) => min === 24 * 60 ? `${addDays(date, 1)}T00:00` : `${date}T${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
  return { ok: true, title, start: at(startMin), end: at(endMin) };
}
