// Analizador ICS propio, pequeño y sin dependencias (D-32). Solo lectura: no toca disco ni red.
// Trata todo el contenido como externo no fiable y nunca lanza por un evento malo: el peor caso es saltarlo con aviso.
import { addDays, diffDays, validDate } from "./dates.ts";
import {
  expandOccurrences, formatRule, isValidTimeZone, parseIcsRecurrence, processMinute, shiftWall, wallInZone, wallRangeInstant, wallToInstant,
  type RRule,
} from "./calendar-recurrence.ts";

export const MAX_ICS_BYTES = 20 * 1024 * 1024;
export const MAX_ICS_EVENTS = 50_000;
export const MAX_ICS_OCCURRENCES = 10_000;
const MAX_TITLE = 300;
const MAX_DESCRIPTION = 4_000;
const MAX_WARNINGS = 40;

export type IcsErrorCode = "too-large" | "too-many" | "not-ics" | "truncated" | "empty";
export class IcsError extends Error {
  code: IcsErrorCode;
  constructor(code: IcsErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export type IcsZone =
  | { kind: "iana" | "utc"; id: string }
  | { kind: "custom"; id: string };

export interface IcsObservance {
  kind: "STANDARD" | "DAYLIGHT";
  startWall: string;
  offsetFrom: number; // minutos
  offsetTo: number; // minutos
  rrule?: string;
  rdates?: string[];
}

export interface IcsTimezone {
  id: string;
  observances: IcsObservance[];
}

export interface IcsOverride {
  /** Ocurrencia original en el marco de la serie (clave). */
  recurrence: string;
  start: string;
  end?: string;
  allDay: boolean;
  zone?: IcsZone;
  title?: string;
  description?: string;
  transparent?: boolean;
  cancelled?: boolean;
}

export interface IcsSeries {
  uid: string;
  title: string;
  description?: string;
  /** Inicio en el marco de la serie: fecha si allDay, hora de pared si no. */
  start: string;
  end: string;
  allDay: boolean;
  zone?: IcsZone;
  rrule?: string;
  rule?: RRule;
  ruleError?: string;
  rdates: string[];
  exdates: string[];
  overrides: IcsOverride[];
  transparent: boolean;
}

export interface IcsCalendar {
  version: 1;
  name?: string;
  series: IcsSeries[];
  timezones: Record<string, IcsTimezone>;
  warnings: string[];
}

export interface IcsOccurrence {
  uid: string;
  /** Clave de la ocurrencia original en el marco de la serie. */
  occurrence: string;
  title: string;
  description?: string;
  all_day?: boolean;
  tz?: string;
  transparent?: boolean;
  repeat?: string;
  repeatError?: string;
  /** Inicio y fin en hora local del proceso (AAAA-MM-DDTHH:mm). */
  start: string;
  end: string;
  startMs: number;
  endMs: number;
}

/* ───────── utilidades de bytes y texto ───────── */

/** Despliega líneas sobre bytes ANTES de decodificar UTF-8: un carácter partido por un plegado sigue siendo uno solo. */
function unfoldBytes(input: Uint8Array): Uint8Array {
  const out = new Uint8Array(input.length);
  let n = 0;
  for (let i = 0; i < input.length; i++) {
    const b = input[i];
    if (b === 0x0d) {
      const lf = input[i + 1] === 0x0a;
      const next = lf ? input[i + 2] : input[i + 1];
      if (next === 0x20 || next === 0x09) { i += lf ? 2 : 1; continue; }
    } else if (b === 0x0a) {
      const next = input[i + 1];
      if (next === 0x20 || next === 0x09) { i += 1; continue; }
    }
    out[n++] = b;
  }
  return out.subarray(0, n);
}

function splitLines(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i === text.length || text[i] === "\n" || text[i] === "\r") {
      if (i > start) out.push(text.slice(start, i));
      if (text[i] === "\r" && text[i + 1] === "\n") i++;
      start = i + 1;
    }
  }
  return out;
}

function unescapeText(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch !== "\\") { out += ch; continue; }
    const n = value[++i];
    if (n === "n" || n === "N") out += "\n";
    else if (n === "\\" || n === "," || n === ";") out += n;
    else if (n !== undefined) out += n;
  }
  return out;
}

function cleanText(value: string, max: number): string {
  // Los controles (salvo salto de línea en descripciones) se cambian por espacio; nunca se interpreta HTML.
  const clean = value.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").replace(/[ \t]+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

function parseLine(line: string): Prop | null {
  // Nombre y parámetros hasta el primer «:» fuera de comillas.
  let colon = -1, quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    else if (ch === ":" && !quoted) { colon = i; break; }
  }
  if (colon <= 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const parts: string[] = [];
  let cur = "", q = false;
  for (const ch of head) {
    if (ch === '"') { q = !q; cur += ch; }
    else if (ch === ";" && !q) { parts.push(cur); cur = ""; }
    else cur += ch;
  }
  parts.push(cur);
  const name = (parts.shift() ?? "").trim().toUpperCase();
  if (!name) return null;
  const params: Record<string, string> = {};
  for (const p of parts) {
    const i = p.indexOf("=");
    if (i <= 0) continue;
    const k = p.slice(0, i).trim().toUpperCase();
    let v = p.slice(i + 1).trim();
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1);
    params[k] = v;
  }
  return { name, params, value };
}

/* ───────── tiempo y zonas ───────── */

const WINDOWS_TZ: Record<string, string> = {
  "UTC": "UTC",
  "GMT Standard Time": "Europe/London",
  "Greenwich Standard Time": "Atlantic/Reykjavik",
  "W. Europe Standard Time": "Europe/Berlin",
  "Central Europe Standard Time": "Europe/Budapest",
  "Romance Standard Time": "Europe/Madrid",
  "Central European Standard Time": "Europe/Warsaw",
  "E. Europe Standard Time": "Europe/Chisinau",
  "FLE Standard Time": "Europe/Kyiv",
  "GTB Standard Time": "Europe/Bucharest",
  "Russian Standard Time": "Europe/Moscow",
  "Eastern Standard Time": "America/New_York",
  "Central Standard Time": "America/Chicago",
  "Mountain Standard Time": "America/Denver",
  "Pacific Standard Time": "America/Los_Angeles",
  "Alaskan Standard Time": "America/Anchorage",
  "Hawaiian Standard Time": "Pacific/Honolulu",
  "Atlantic Standard Time": "America/Halifax",
  "Newfoundland Standard Time": "America/St_Johns",
  "SA Eastern Standard Time": "America/Cayenne",
  "SA Pacific Standard Time": "America/Bogota",
  "SA Western Standard Time": "America/La_Paz",
  "Central America Standard Time": "America/Guatemala",
  "Argentina Standard Time": "America/Argentina/Buenos_Aires",
  "E. South America Standard Time": "America/Sao_Paulo",
  "China Standard Time": "Asia/Shanghai",
  "Tokyo Standard Time": "Asia/Tokyo",
  "Korea Standard Time": "Asia/Seoul",
  "India Standard Time": "Asia/Kolkata",
  "Singapore Standard Time": "Asia/Singapore",
  "AUS Eastern Standard Time": "Australia/Sydney",
  "New Zealand Standard Time": "Pacific/Auckland",
  "South Africa Standard Time": "Africa/Johannesburg",
  "Egypt Standard Time": "Africa/Cairo",
  "Israel Standard Time": "Asia/Jerusalem",
  "Turkey Standard Time": "Europe/Istanbul",
  "Arabian Standard Time": "Asia/Dubai",
};

function ianaFor(tzid: string): { kind: "iana" | "utc"; id: string } | null {
  const mapped = WINDOWS_TZ[tzid] ?? WINDOWS_TZ[tzid.replace(/\s+(Standard|Daylight) Time$/i, " Standard Time")];
  if (mapped && isValidTimeZone(mapped)) return mapped === "UTC" ? { kind: "utc", id: "UTC" } : { kind: "iana", id: mapped };
  if (isValidTimeZone(tzid)) return tzid === "UTC" || tzid === "Etc/UTC" ? { kind: "utc", id: "UTC" } : { kind: "iana", id: tzid };
  return null;
}

function parseWall(value: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?$/.exec(value.trim());
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]), h = Number(m[4]), mi = Number(m[5]);
  if (!validDate(y, mo, d) || h > 23 || mi > 59) return null;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}`;
}

function parseDateOnly(value: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  return validDate(y, mo, d) === `${m[1]}-${m[2]}-${m[3]}` ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

interface ParsedTime {
  allDay: boolean;
  date?: string;
  wall?: string;
  zone?: IcsZone;
}

function parseTimeValue(raw: string, params: Record<string, string>, timezones: Record<string, IcsTimezone>, warnings: string[]): ParsedTime | null {
  const value = raw.trim();
  const isDate = params.VALUE?.toUpperCase() === "DATE" || /^\d{8}$/.test(value);
  if (isDate) {
    const date = parseDateOnly(value);
    return date ? { allDay: true, date } : null;
  }
  const utc = /Z$/i.test(value);
  const wall = parseWall(value.replace(/Z$/i, ""));
  if (!wall) return null;
  if (utc) return { allDay: false, wall, zone: { kind: "utc", id: "UTC" } };
  const tzid = params.TZID?.trim();
  if (tzid) {
    const iana = ianaFor(tzid);
    if (iana) return { allDay: false, wall, zone: iana };
    if (timezones[tzid]) return { allDay: false, wall, zone: { kind: "custom", id: tzid } };
    if (warnings.length < MAX_WARNINGS) warnings.push(`Zona horaria «${tzid.slice(0, 80)}» desconocida: se interpreta como hora local`);
    return { allDay: false, wall };
  }
  return { allDay: false, wall };
}

function parseDuration(value: string): number | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim().toUpperCase());
  if (!m || m[1] === "-") return null;
  const weeks = Number(m[2] ?? 0), days = Number(m[3] ?? 0), hours = Number(m[4] ?? 0), mins = Number(m[5] ?? 0), secs = Number(m[6] ?? 0);
  if (!weeks && !days && !hours && !mins && !secs) return null;
  return ((weeks * 7 + days) * 86_400 + hours * 3_600 + mins * 60 + secs) * 1000;
}

function parseOffset(value: string): number | null {
  const m = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec(value.trim());
  if (!m) return null;
  const mins = Number(m[2]) * 60 + Number(m[3]) + (m[4] ? Number(m[4]) / 60 : 0);
  return (m[1] === "-" ? -1 : 1) * Math.round(mins);
}

function wallUtcMs(wall: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(wall)!;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
}

function dateUtcMs(date: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)!;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function msToWall(ms: number): string {
  const d = new Date(ms);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

/* ───────── VTIMEZONE propio ───────── */

interface ZoneTransition { at: number; from: number; to: number }

function buildZoneTransitions(zone: IcsTimezone, fromYear: number, toYear: number): ZoneTransition[] {
  const out: ZoneTransition[] = [];
  for (const obs of zone.observances) {
    const walls = new Set<string>();
    const ruleParsed = obs.rrule ? parseIcsRecurrence(obs.rrule) : null;
    if (ruleParsed?.ok) {
      const expanded = expandOccurrences({
        start: obs.startWall, end: shiftWall(obs.startWall, 60 * 60_000), allDay: false,
        rule: ruleParsed.rule, from: `${String(fromYear).padStart(4, "0")}-01-01`, to: `${String(toYear).padStart(4, "0")}-12-31`, invalidDate: "skip",
      });
      for (const o of expanded) walls.add(o.start);
    } else if (!obs.rrule) walls.add(obs.startWall);
    for (const r of obs.rdates ?? []) walls.add(r);
    for (const wall of walls) {
      const at = wallUtcMs(wall) - obs.offsetFrom * 60_000;
      out.push({ at, from: obs.offsetFrom * 60_000, to: obs.offsetTo * 60_000 });
    }
  }
  out.sort((a, b) => a.at - b.at);
  return out;
}

function zoneOffsetAt(ms: number, transitions: ZoneTransition[]): number {
  let offset = transitions[0]?.from ?? 0;
  for (const t of transitions) {
    if (t.at <= ms) offset = t.to;
    else break;
  }
  return offset;
}

function customWallToInstant(wall: string, transitions: ZoneTransition[]): number {
  const target = wallUtcMs(wall);
  const offsets = new Set<number>();
  for (const t of transitions) { offsets.add(t.from); offsets.add(t.to); }
  if (!offsets.size) offsets.add(0);
  const hits: number[] = [];
  for (const off of offsets) {
    const candidate = target - off;
    if (zoneOffsetAt(candidate, transitions) === off) hits.push(candidate);
  }
  if (hits.length) return Math.min(...hits);
  // Hueco de primavera: el siguiente instante válido (igual que Intl en Kioku).
  let best: { ms: number; ahead: number } | null = null;
  for (const off of offsets) {
    const candidate = target - off;
    const local = candidate + zoneOffsetAt(candidate, transitions);
    const ahead = local - target;
    if (ahead > 0 && (!best || ahead < best.ahead)) best = { ms: candidate, ahead };
  }
  return best?.ms ?? target;
}

function customInstantToWall(ms: number, transitions: ZoneTransition[]): string {
  return msToWall(ms + zoneOffsetAt(ms, transitions));
}

function customDateInZone(ms: number, transitions: ZoneTransition[]): string {
  return customInstantToWall(ms, transitions).slice(0, 10);
}

/* ───────── parseo de componentes ───────── */

interface RawComponent { props: Prop[] }

function propList(comp: RawComponent, name: string): Prop[] {
  return comp.props.filter((p) => p.name === name);
}
function propOne(comp: RawComponent, name: string): Prop | undefined {
  return comp.props.find((p) => p.name === name);
}
function propValue(comp: RawComponent, name: string): string | undefined {
  return propOne(comp, name)?.value;
}

function parseZoneBlock(comp: RawComponent, warnings: string[]): IcsTimezone | null {
  const id = propValue(comp, "TZID")?.trim();
  if (!id) return null;
  const observances: IcsObservance[] = [];
  const children = (comp as RawComponent & { children?: RawComponent[] }).children ?? [];
  for (const child of children) {
    const kind = propValue(child, "STANDARD") !== undefined ? "STANDARD" : propValue(child, "DAYLIGHT") !== undefined ? "DAYLIGHT" : null;
    // El marcador del subtipo no es una propiedad; se guarda en props como pseudo-propiedad.
    const marker = propOne(child, "BEGIN")?.value?.toUpperCase();
    const actual = kind ?? (marker === "STANDARD" ? "STANDARD" : marker === "DAYLIGHT" ? "DAYLIGHT" : null);
    if (!actual) continue;
    const dt = propValue(child, "DTSTART");
    const from = propValue(child, "TZOFFSETFROM");
    const to = propValue(child, "TZOFFSETTO");
    const startWall = dt ? parseWall(dt.replace(/Z$/i, "")) : null;
    const offsetFrom = from ? parseOffset(from) : null;
    const offsetTo = to ? parseOffset(to) : null;
    if (!startWall || offsetFrom === null || offsetTo === null) {
      if (warnings.length < MAX_WARNINGS) warnings.push(`VTIMEZONE «${id.slice(0, 60)}»: una regla horaria está incompleta`);
      continue;
    }
    const rrule = propValue(child, "RRULE")?.trim();
    const rdates: string[] = [];
    for (const p of propList(child, "RDATE")) for (const raw of p.value.split(",")) {
      const wall = parseWall(raw.trim().replace(/Z$/i, ""));
      if (wall) rdates.push(wall);
    }
    observances.push({ kind: actual, startWall, offsetFrom, offsetTo, ...(rrule ? { rrule: rrule.replace(/^RRULE:/i, "") } : {}), ...(rdates.length ? { rdates } : {}) });
  }
  return observances.length ? { id, observances } : null;
}

interface ParsedComponent {
  uid: string;
  sequence: number;
  status?: string;
  transparent: boolean;
  title: string;
  description?: string;
  start: ParsedTime;
  end?: ParsedTime;
  durationMs?: number;
  zone?: IcsZone;
  recurrenceProp?: Prop;
  rruleRaw?: string;
  rule?: RRule;
  ruleError?: string;
  rdates: ParsedTime[];
  exdates: ParsedTime[];
  index: number;
}

function componentToParsed(comp: RawComponent, index: number, timezones: Record<string, IcsTimezone>, warnings: string[]): ParsedComponent | null {
  const uid = (propValue(comp, "UID") ?? "").trim().slice(0, 500) || `sin-uid-${index}`;
  const dtStartProp = propOne(comp, "DTSTART");
  if (!dtStartProp) return null;
  const start = parseTimeValue(dtStartProp.value, dtStartProp.params, timezones, warnings);
  if (!start) return null;
  const endProp = propOne(comp, "DTEND");
  const end = endProp ? parseTimeValue(endProp.value, endProp.params, timezones, warnings) : undefined;
  const durationProp = propValue(comp, "DURATION");
  const durationMs = durationProp ? parseDuration(durationProp) : null;
  if (start.allDay) {
    // Todos los eventos de este componente deben ser de todo el día si el inicio lo es.
    if (end && !end.allDay) { /* se normaliza a su fecha */ }
  } else if (start.zone && endProp && end && end.zone) {
    // mismo marco preferente; si difiere, se convierte al expandir
  }
  const titleRaw = propValue(comp, "SUMMARY");
  const title = cleanText(titleRaw !== undefined ? unescapeText(titleRaw) : "", MAX_TITLE) || "Sin título";
  const descRaw = propValue(comp, "DESCRIPTION");
  const description = descRaw !== undefined ? cleanText(unescapeText(descRaw), MAX_DESCRIPTION) : undefined;
  const sequence = Number(propValue(comp, "SEQUENCE") ?? 0);
  const status = propValue(comp, "STATUS")?.trim().toUpperCase();
  const transparent = propValue(comp, "TRANSP")?.trim().toUpperCase() === "TRANSPARENT";
  const recurrenceProp = propOne(comp, "RECURRENCE-ID");
  const ruleP = propOne(comp, "RRULE");
  const rruleRaw = ruleP?.value?.trim().replace(/^RRULE:/i, "");
  let rule: RRule | undefined, ruleError: string | undefined;
  if (rruleRaw) {
    const parsed = parseIcsRecurrence(rruleRaw);
    if (parsed.ok) rule = parsed.rule;
    else ruleError = parsed.error;
  }
  const rdates: ParsedTime[] = [];
  for (const p of propList(comp, "RDATE")) {
    for (const raw of p.value.split(",")) {
      const part = raw.trim().split("/")[0]; // PERIOD: se usa el inicio
      const t = parseTimeValue(part, p.params, timezones, warnings);
      if (t) rdates.push(t);
    }
  }
  const exdates: ParsedTime[] = [];
  for (const p of propList(comp, "EXDATE")) {
    for (const raw of p.value.split(",")) {
      const t = parseTimeValue(raw.trim(), p.params, timezones, warnings);
      if (t) exdates.push(t);
    }
  }
  return {
    uid, sequence: Number.isFinite(sequence) ? sequence : 0, status, transparent, title, ...(description ? { description } : {}),
    start, ...(end ? { end } : {}), ...(durationMs ? { durationMs } : {}), ...(start.zone ? { zone: start.zone } : {}),
    ...(recurrenceProp ? { recurrenceProp } : {}), ...(rruleRaw ? { rruleRaw } : {}), ...(rule ? { rule } : {}), ...(ruleError ? { ruleError } : {}),
    rdates, exdates, index,
  };
}

/* ───────── normalización al marco de una serie ───────── */

interface Frame {
  allDay: boolean;
  zone?: IcsZone;
  start: string;
}

function frameOf(series: Pick<IcsSeries, "allDay" | "zone" | "start">): Frame {
  return { allDay: series.allDay, ...(series.zone ? { zone: series.zone } : {}), start: series.start };
}

function zoneWallToMs(wall: string, zone: IcsZone | undefined, transitions: Map<string, ZoneTransition[]>): number {
  if (!zone) {
    const d = new Date(wall);
    return d.getTime();
  }
  if (zone.kind === "utc") return wallUtcMs(wall);
  if (zone.kind === "iana") return wallToInstant(wall, zone.id);
  return customWallToInstant(wall, transitions.get(zone.id) ?? []);
}

function zoneWallIn(wall: string, zone: IcsZone | undefined, timezones: Record<string, IcsTimezone>, transitions: Map<string, ZoneTransition[]>): string {
  if (!zone) return wall;
  if (zone.kind === "utc") return wall;
  if (zone.kind === "iana") return wall;
  const z = timezones[zone.id];
  if (!z) return wall;
  const ms = customWallToInstant(wall, transitions.get(zone.id) ?? []);
  return customInstantToWall(ms, transitions.get(zone.id) ?? []);
}

function timeToKey(time: ParsedTime, frame: Frame, timezones: Record<string, IcsTimezone>, transitions: Map<string, ZoneTransition[]>): string {
  if (frame.allDay) {
    if (time.allDay) return time.date!;
    // Fecha en el marco de la serie
    if (frame.zone && (frame.zone.kind === "iana" || frame.zone.kind === "custom")) {
      const ms = zoneWallToMs(time.wall!, time.zone, transitions);
      return frame.zone.kind === "custom"
        ? customDateInZone(ms, transitions.get(frame.zone.id) ?? [])
        : dateInZoneSafe(ms, frame.zone.id);
    }
    return time.wall!.slice(0, 10);
  }
  if (time.allDay) return `${time.date}T00:00`;
  if (!time.zone || (frame.zone && time.zone.kind === frame.zone.kind && time.zone.id === frame.zone.id)) {
    if (!time.zone || !frame.zone) return time.wall!;
    if (time.zone.id === frame.zone.id) return time.wall!;
  }
  if (!frame.zone) return time.wall!;
  if (frame.zone.kind === "custom") {
    if (!time.zone) return zoneWallIn(time.wall!, frame.zone, timezones, transitions);
    const ms = zoneWallToMs(time.wall!, time.zone, transitions);
    return customInstantToWall(ms, transitions.get(frame.zone.id) ?? []);
  }
  if (frame.zone.kind === "iana") {
    const ms = zoneWallToMs(time.wall!, time.zone, transitions);
    return wallInZone(ms, frame.zone.id);
  }
  // UTC
  const ms = zoneWallToMs(time.wall!, time.zone, transitions);
  return msToWall(ms);
}

function dateInZoneSafe(ms: number, tz: string): string {
  return wallInZone(ms, tz).slice(0, 10);
}

function addWallMs(wall: string, ms: number): string {
  return shiftWall(wall, ms);
}

function parseEnd(comp: ParsedComponent, masterFrame: Frame, masterDurationMs: number, timezones: Record<string, IcsTimezone>, transitions: Map<string, ZoneTransition[]>): string | null {
  if (comp.end) {
    if (comp.start.allDay) {
      if (comp.end.allDay) return comp.end.date!;
      return comp.end.wall!.slice(0, 10);
    }
    if (comp.end.allDay) return `${comp.end.date}T00:00`;
    // Convertir DTEND al marco del propio inicio del componente si tiene zona
    const ownFrame: Frame = { allDay: false, ...(comp.zone ? { zone: comp.zone } : {}), start: comp.start.wall! };
    return timeToKey(comp.end, ownFrame, timezones, transitions);
  }
  if (comp.durationMs !== undefined) {
    if (comp.start.allDay) {
      const days = Math.max(1, Math.round(comp.durationMs / 86_400_000));
      return addDays(comp.start.date!, days);
    }
    return addWallMs(comp.start.wall!, comp.durationMs);
  }
  if (comp.start.allDay) {
    if (masterFrame.allDay && masterDurationMs > 0) return addDays(comp.start.date!, Math.round(masterDurationMs / 86_400_000) || 1);
    return addDays(comp.start.date!, 1);
  }
  if (masterDurationMs > 0) return addWallMs(comp.start.wall!, masterDurationMs);
  return comp.start.wall!;
}

/* ───────── parse ICS ───────── */

export function parseIcs(input: Uint8Array | string): IcsCalendar {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  if (bytes.byteLength > MAX_ICS_BYTES) throw new IcsError("too-large", "El calendario es demasiado grande (máximo 20 MB)");
  if (!bytes.byteLength) throw new IcsError("empty", "El calendario llegó vacío");
  const text = new TextDecoder("utf-8").decode(unfoldBytes(bytes));
  if (looksLikeHtml(text)) throw new IcsError("not-ics", "El enlace no devuelve un calendario ICS (¿es una página web o un error?)");
  if (!/BEGIN:VCALENDAR/i.test(text)) throw new IcsError("not-ics", "El enlace no devuelve un calendario ICS (¿es una página web o un error?)");
  if (!/END:VCALENDAR/i.test(text)) throw new IcsError("truncated", "El archivo ICS está truncado o incompleto");
  const warnings: string[] = [];
  let calendarName: string | undefined;
  const rawEvents: RawComponent[] = [];
  const timezones: Record<string, IcsTimezone> = {};
  type StackItem = { name: string; props: Prop[]; children: RawComponent[] };
  const stack: StackItem[] = [];
  let eventCount = 0;
  let sawEnd = false;
  for (const line of splitLines(text)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const upper = trimmed.toUpperCase();
    if (upper.startsWith("BEGIN:")) {
      const name = trimmed.slice(6).trim().toUpperCase();
      stack.push({ name, props: [], children: [] });
      continue;
    }
    if (upper.startsWith("END:")) {
      const name = trimmed.slice(4).trim().toUpperCase();
      let popped: StackItem | undefined;
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].name === name) { popped = stack.splice(i, 1)[0]; break; }
      }
      if (!popped) continue;
      if (name === "VCALENDAR") sawEnd = true;
      if (name === "VEVENT") {
        eventCount++;
        if (eventCount > MAX_ICS_EVENTS) throw new IcsError("too-many", "El calendario tiene demasiados eventos (máximo 50 000)");
        rawEvents.push({ props: popped.props });
      } else if (name === "STANDARD" || name === "DAYLIGHT") {
        popped.props.push({ name: "BEGIN", params: {}, value: name });
        const parent = stack[stack.length - 1];
        if (parent?.name === "VTIMEZONE") parent.children.push({ props: popped.props });
      } else if (name === "VTIMEZONE") {
        const zone = parseZoneBlock({ props: popped.props, children: popped.children } as RawComponent, warnings);
        if (zone && Object.keys(timezones).length < 200) timezones[zone.id] = zone;
        else if (zone && warnings.length < MAX_WARNINGS) warnings.push("El archivo tiene demasiadas zonas horarias propias; las sobrantes se ignoran");
      }
      continue;
    }
    const prop = parseLine(line);
    if (!prop) continue;
    const top = stack[stack.length - 1];
    if (!top) continue;
    const attached = prop.name === "X-WR-CALNAME" && calendarName === undefined;
    if (attached) calendarName = cleanText(unescapeText(prop.value), 120) || undefined;
    if (top.name === "VEVENT" || top.name === "VTIMEZONE" || top.name === "STANDARD" || top.name === "DAYLIGHT") top.props.push(prop);
  }
  if (!sawEnd) throw new IcsError("truncated", "El archivo ICS está truncado o incompleto");
  const components: ParsedComponent[] = [];
  let idx = 0;
  for (const raw of rawEvents) {
    try {
      const c = componentToParsed(raw, idx++, timezones, warnings);
      if (!c) {
        if (warnings.length < MAX_WARNINGS) warnings.push("Un evento sin DTSTART válido se ha omitido");
        continue;
      }
      components.push(c);
    } catch {
      if (warnings.length < MAX_WARNINGS) warnings.push("Un evento con datos inválidos se ha omitido");
    }
  }

  if (!components.length) throw new IcsError("empty", "El calendario no tiene eventos válidos");
  // Zonas propias del archivo: hacen falta ya aquí para casar EXDATE, RDATE y RECURRENCE-ID escritos en otra zona.
  const transitions = new Map<string, ZoneTransition[]>();
  if (Object.keys(timezones).length) {
    let min = 9999, max = 0;
    const seen = (t: ParsedTime | null | undefined) => {
      const y = Number((t?.wall ?? t?.date ?? "").slice(0, 4));
      if (y >= 1900 && y <= 2200) { min = Math.min(min, y); max = Math.max(max, y); }
    };
    for (const c of components) {
      seen(c.start); seen(c.end);
      c.exdates.forEach(seen); c.rdates.forEach(seen);
    }
    if (max) for (const [id, zone] of Object.entries(timezones)) transitions.set(id, buildZoneTransitions(zone, min - 1, max + 2));
  }

  const grouped = new Map<string, { masters: ParsedComponent[]; overrides: ParsedComponent[] }>();
  for (const c of components) {
    const g = grouped.get(c.uid) ?? { masters: [], overrides: [] };
    if (c.recurrenceProp) g.overrides.push(c); else g.masters.push(c);
    grouped.set(c.uid, g);
  }
  const series: IcsSeries[] = [];
  for (const [, g] of grouped) {
    let master = g.masters.slice().sort((a, b) => a.sequence - b.sequence || a.index - b.index).at(-1);
    if (master?.status === "CANCELLED") continue;
    if (!master) {
      // Solo hay ocurrencias modificadas sin maestro: se muestran como eventos sueltos en su día.
      for (const o of g.overrides) {
        if (o.status === "CANCELLED") continue;
        const allDay = o.start.allDay;
        const start = allDay ? o.start.date! : o.start.wall!;
        const durationMs = o.durationMs ?? 0;
        const end = allDay ? (o.end?.allDay ? o.end.date! : o.durationMs ? addDays(start, Math.max(1, Math.round(durationMs / 86_400_000))) : addDays(start, 1)) : o.end ? (o.end.allDay ? `${o.end.date}T00:00` : o.end.wall!) : addWallMs(start, durationMs);
        series.push({
          uid: o.uid, title: o.title, ...(o.description ? { description: o.description } : {}), start, end, allDay,
          ...(o.start.zone ? { zone: o.start.zone } : {}), rdates: [], exdates: [], overrides: [], transparent: o.transparent,
        });
      }
      continue;
    }
    const masterAllDay = master.start.allDay;
    const masterStart = masterAllDay ? master.start.date! : master.start.wall!;
    const masterZone = master.start.zone;
    const masterFrame: Frame = { allDay: masterAllDay, ...(masterZone ? { zone: masterZone } : {}), start: masterStart };
    const durationMs = master.durationMs ?? (master.end && !masterAllDay && master.end.wall && master.end.zone?.id === masterZone?.id
      ? wallUtcMs(master.end.wall) - wallUtcMs(masterStart)
      : master.end && !masterAllDay && !master.end.allDay
        ? wallUtcMs(master.end.wall!) - wallUtcMs(masterStart)
        : master.end?.allDay && masterAllDay
          ? diffDays(masterStart, master.end.date!) * 86_400_000
          : 0);
    let masterEnd = parseEnd(master, masterFrame, 0, timezones, transitions);
    if (!masterEnd) masterEnd = masterAllDay ? addDays(masterStart, 1) : masterStart;
    if (masterAllDay && masterEnd <= masterStart) masterEnd = addDays(masterStart, 1);
    if (!masterAllDay && wallUtcMs(masterEnd) < wallUtcMs(masterStart)) {
      if (warnings.length < MAX_WARNINGS) warnings.push(`Evento «${master.title.slice(0, 40)}»: el fin es anterior al inicio; se omite`);
      continue;
    }
    const masterDuration = masterAllDay ? diffDays(masterStart, masterEnd) * 86_400_000 : Math.max(0, wallUtcMs(masterEnd) - wallUtcMs(masterStart));
    const exdates: string[] = [];
    for (const ex of master.exdates) exdates.push(timeToKey(ex, masterFrame, timezones, transitions));
    const rdates: string[] = [];
    for (const rd of master.rdates) {
      const key = timeToKey(rd, masterFrame, timezones, transitions);
      if (!exdates.includes(key)) rdates.push(key);
    }
    const overrides: IcsOverride[] = [];
    const picked = new Map<string, ParsedComponent>();
    for (const o of g.overrides) {
      if (!o.recurrenceProp) continue;
      const rid = parseTimeValue(o.recurrenceProp.value, o.recurrenceProp.params, timezones, warnings);
      if (!rid) continue;
      const key = timeToKey(rid, masterFrame, timezones, transitions);
      const prev = picked.get(key);
      if (!prev || o.sequence >= prev.sequence || (o.sequence === prev.sequence && o.index > prev.index)) picked.set(key, o);
    }
    for (const [key, o] of picked) {
      if (o.status === "CANCELLED") { overrides.push({ recurrence: key, start: key, allDay: masterAllDay, cancelled: true }); continue; }
      const oAllDay = o.start.allDay;
      const oStart = oAllDay ? o.start.date! : o.start.wall!;
      const oFrame: Frame = { allDay: oAllDay, ...(o.start.zone ? { zone: o.start.zone } : {}), start: key };
      const oEnd = parseEnd(o, masterFrame, masterDuration, timezones, transitions) ?? oStart;
      overrides.push({
        recurrence: key, start: oStart, end: oEnd, allDay: oAllDay,
        ...(o.start.zone ? { zone: o.start.zone } : {}),
        ...(o.title !== master.title ? { title: o.title } : {}),
        ...(o.description !== undefined && o.description !== master.description ? { description: o.description } : {}),
        ...(o.transparent ? { transparent: true } : {}),
      });
    }
    series.push({
      uid: master.uid, title: master.title, ...(master.description ? { description: master.description } : {}),
      start: masterStart, end: masterEnd, allDay: masterAllDay, ...(masterZone ? { zone: masterZone } : {}),
      ...(master.rruleRaw ? { rrule: master.rruleRaw } : {}), ...(master.rule ? { rule: master.rule } : {}), ...(master.ruleError ? { ruleError: master.ruleError } : {}),
      rdates, exdates, overrides, transparent: master.transparent,
    });
  }
  return { version: 1, ...(calendarName ? { name: calendarName } : {}), series, timezones, warnings };
}

/* ───────── expansión a un rango ───────── */

export interface IcsExpandResult { occurrences: IcsOccurrence[]; warnings: string[]; truncated: boolean }

function externalZones(calendar: IcsCalendar, from: string, to: string): Map<string, ZoneTransition[]> {
  const y1 = Number(from.slice(0, 4)) - 1, y2 = Number(to.slice(0, 4)) + 1;
  const out = new Map<string, ZoneTransition[]>();
  const used = new Set<string>();
  for (const s of calendar.series) {
    if (s.zone?.kind === "custom") used.add(s.zone.id);
    for (const o of s.overrides) if (o.zone?.kind === "custom") used.add(o.zone.id);
  }
  for (const id of used) {
    const zone = calendar.timezones[id];
    if (zone) out.set(id, buildZoneTransitions(zone, y1, y2));
  }
  return out;
}

function overlapMs(startMs: number, endMs: number, rangeStartMs: number, rangeEndMs: number): boolean {
  return startMs < rangeEndMs && (endMs > rangeStartMs || (endMs === startMs && startMs >= rangeStartMs));
}

function apiFor(allDay: boolean, start: string, end: string, zone: IcsZone | undefined, timezones: Record<string, IcsTimezone>, transitions: Map<string, ZoneTransition[]>): { start: string; end: string; startMs: number; endMs: number; tz?: string } {
  if (allDay) {
    const apiStart = `${start}T00:00`, apiEnd = `${end}T00:00`;
    return { start: apiStart, end: apiEnd, startMs: new Date(apiStart).getTime(), endMs: new Date(apiEnd).getTime() };
  }
  if (!zone) {
    return { start, end, startMs: new Date(start).getTime(), endMs: new Date(end).getTime() };
  }
  if (zone.kind === "iana" || zone.kind === "utc") {
    const r = wallRangeInstant(start, end, zone.id);
    return { start: processMinute(r.startMs), end: processMinute(r.endMs), startMs: r.startMs, endMs: r.endMs, tz: zone.kind === "iana" ? zone.id : undefined };
  }
  const tr = transitions.get(zone.id) ?? [];
  const startMs = customWallToInstant(start, tr);
  let endMs = customWallToInstant(end, tr);
  if (endMs <= startMs) {
    const nominal = wallUtcMs(end) - wallUtcMs(start);
    if (nominal > 0) endMs = startMs + nominal;
  }
  return { start: processMinute(startMs), end: processMinute(endMs), startMs, endMs };
}

function wallRangeMs(start: string, end: string, allDay: boolean, zone: IcsZone | undefined, timezones: Record<string, IcsTimezone>, transitions: Map<string, ZoneTransition[]>): { startMs: number; endMs: number } {
  if (allDay) return { startMs: new Date(`${start}T00:00`).getTime(), endMs: new Date(`${end}T00:00`).getTime() };
  if (!zone) return { startMs: new Date(start).getTime(), endMs: new Date(end).getTime() };
  if (zone.kind === "iana" || zone.kind === "utc") return wallRangeInstant(start, end, zone.id);
  const tr = transitions.get(zone.id) ?? [];
  let startMs = customWallToInstant(start, tr);
  let endMs = customWallToInstant(end, tr);
  if (endMs <= startMs) {
    const nominal = wallUtcMs(end) - wallUtcMs(start);
    if (nominal > 0) endMs = startMs + nominal;
  }
  return { startMs, endMs };
}

/** Expande las ocurrencias que solapan [from, to] (fechas locales del proceso). No toca disco ni red. */
export function expandIcs(calendar: IcsCalendar, from: string, to: string): IcsExpandResult {
  const rangeStartMs = new Date(`${from}T00:00`).getTime();
  const rangeEndMs = new Date(`${addDays(to, 1)}T00:00`).getTime();
  const transitions = externalZones(calendar, from, to);
  const occurrences = new Map<string, IcsOccurrence>();
  const warnings: string[] = [];
  let truncated = false;
  const add = (o: IcsOccurrence) => {
    const key = `${o.uid}|${o.occurrence}`;
    if (!occurrences.has(key)) {
      if (occurrences.size >= MAX_ICS_OCCURRENCES) { truncated = true; return; }
      occurrences.set(key, o);
    }
  };
  const deadline = Date.now() + 1_500;
  for (const s of calendar.series) {
    if (truncated || Date.now() > deadline) { truncated = true; break; }
    const durationAllDayDays = s.allDay ? Math.max(1, diffDays(s.start, s.end)) : 0;
    const durationWallMs = s.allDay ? 0 : Math.max(0, wallUtcMs(s.end) - wallUtcMs(s.start));
    const masterDuration = s.allDay ? durationAllDayDays * 86_400_000 : durationWallMs;
    const exdates = new Set(s.exdates);
    const overrides = new Map(s.overrides.map((o) => [o.recurrence, o]));
    const emit = (key: string, start: string, end: string, allDay: boolean, zone: IcsZone | undefined, title: string, description: string | undefined, transparent: boolean, extra: { repeat?: string; repeatError?: string } = {}) => {
      const api = apiFor(allDay, start, end, zone, calendar.timezones, transitions);
      if (allDay) {
        if (!(start < addDays(to, 1) && end > from)) return;
      } else if (!overlapMs(api.startMs, api.endMs, rangeStartMs, rangeEndMs)) return;
      add({
        uid: s.uid, occurrence: key, title, ...(description ? { description } : {}),
        ...(allDay ? { all_day: true } : {}), ...(api.tz ? { tz: api.tz } : {}),
        ...(transparent ? { transparent: true } : {}), ...extra,
        start: api.start, end: api.end, startMs: api.startMs, endMs: api.endMs,
      });
    };
    const frame: Frame = { allDay: s.allDay, ...(s.zone ? { zone: s.zone } : {}), start: s.start };
    // 1) maestras (con regla o una sola)
    if (s.rule) {
      const wideFrom = addDays(from, -3), wideTo = addDays(to, 3);
      let generated: { occurrence: string; start: string; end: string }[] = [];
      if (s.zone?.kind === "custom") {
        // El motor genera en hora de pared sin zona; después se traduce con el VTIMEZONE propio.
        const raw = expandOccurrences({
          start: s.start, end: s.end, allDay: s.allDay, rule: s.rule, from: wideFrom, to: wideTo, invalidDate: "skip",
        });
        generated = raw.map((o) => ({ occurrence: o.occurrence, start: o.start, end: o.end }));
      } else {
        const tz = s.zone?.kind === "iana" || s.zone?.kind === "utc" ? s.zone.id : undefined;
        const raw = expandOccurrences({
          start: s.start, end: s.end, allDay: s.allDay, ...(tz ? { tz } : {}), rule: s.rule, from: wideFrom, to: wideTo, invalidDate: "skip",
        });
        generated = raw.map((o) => ({ occurrence: o.occurrence, start: o.start, end: o.end }));
      }
      // DTSTART siempre forma parte del conjunto de recurrencia, aunque la regla no lo genere.
      if (!generated.some((g) => g.occurrence === s.start)) generated.push({ occurrence: s.start, start: s.start, end: s.end });
      for (const g of generated) {
        if (exdates.has(g.occurrence)) continue;
        const ov = overrides.get(g.occurrence);
        if (ov) {
          if (ov.cancelled) continue;
          const start = ov.start, end = ov.end ?? (ov.allDay ? addDays(start, durationAllDayDays || 1) : addWallMs(start, durationWallMs));
          emit(g.occurrence, start, end, ov.allDay, ov.zone ?? s.zone, ov.title ?? s.title, ov.description ?? s.description, ov.transparent ?? s.transparent, { ...(s.rrule ? { repeat: s.rrule } : {}) });
        } else {
          emit(g.occurrence, g.start, g.end, s.allDay, s.zone, s.title, s.description, s.transparent, { ...(s.rrule ? { repeat: s.rrule } : {}) });
        }
      }
    } else if (s.ruleError) {
      // Regla no admitida: se muestra la primera cita con aviso; nunca fechas inventadas.
      if (!exdates.has(s.start)) emit(s.start, s.start, s.end, s.allDay, s.zone, s.title, s.description, s.transparent, {
        repeatError: `Repetición no admitida en el calendario externo (${s.ruleError}). Se muestra solo la primera cita.`,
      });
    } else if (!exdates.has(s.start)) {
      const ov = overrides.get(s.start);
      if (ov?.cancelled) { /* cancelada */ }
      else if (ov) {
        const start = ov.start, end = ov.end ?? (ov.allDay ? addDays(start, durationAllDayDays || 1) : addWallMs(start, durationWallMs));
        emit(s.start, start, end, ov.allDay, ov.zone ?? s.zone, ov.title ?? s.title, ov.description ?? s.description, ov.transparent ?? s.transparent);
      } else emit(s.start, s.start, s.end, s.allDay, s.zone, s.title, s.description, s.transparent);
    }
    // 2) RDATE (adicionales)
    for (const rd of s.rdates) {
      if (exdates.has(rd)) continue;
      const ov = overrides.get(rd);
      if (ov?.cancelled) continue;
      if (ov) {
        const start = ov.start, end = ov.end ?? (ov.allDay ? addDays(start, durationAllDayDays || 1) : addWallMs(start, durationWallMs));
        emit(rd, start, end, ov.allDay, ov.zone ?? s.zone, ov.title ?? s.title, ov.description ?? s.description, ov.transparent ?? s.transparent);
      } else {
        const end = s.allDay ? addDays(rd, durationAllDayDays || 1) : addWallMs(rd, durationWallMs);
        emit(rd, rd, end, s.allDay, s.zone, s.title, s.description, s.transparent, { ...(s.rrule ? { repeat: s.rrule } : {}) });
      }
    }
    // 3) Ocurrencias movidas cuyo RECURRENCE-ID original queda fuera del rango: su nueva hora sí puede entrar.
    for (const [key, ov] of overrides) {
      if (ov.cancelled || !ov.start) continue;
      if (occurrences.has(`${s.uid}|${key}`)) continue;
      if (exdates.has(key)) continue;
      // Si el original estaba dentro del rango y ya se generó, se sustituye; si no, se añade solo si su nueva hora solapa.
      const start = ov.start, end = ov.end ?? (ov.allDay ? addDays(start, durationAllDayDays || 1) : addWallMs(start, durationWallMs));
      emit(key, start, end, ov.allDay, ov.zone ?? s.zone, ov.title ?? s.title, ov.description ?? s.description, ov.transparent ?? s.transparent, { ...(s.rrule ? { repeat: s.rrule } : {}) });
    }
  }
  if (truncated) warnings.push(`Se han limitado las ocurrencias externas mostradas a ${MAX_ICS_OCCURRENCES}`);
  return { occurrences: [...occurrences.values()].sort((a, b) => a.startMs - b.startMs || a.uid.localeCompare(b.uid) || a.occurrence.localeCompare(b.occurrence)), warnings, truncated };
}

/** Nombre sugerido de un ICS: X-WR-CALNAME o el dominio (nunca la URL completa). */
export function calendarDisplayName(cal: IcsCalendar, host: string): string {
  return (cal.name && cal.name.trim()) || host;
}

/** Forma legible de la regla para mostrar sin promover a formato de nota. */
export function describeIcsRule(rule: RRule): string {
  return formatRule(rule);
}

/** ¿Hay algún DTSTART con fecha/hora válida en los primeros bytes? Utilidad para mensajes de error de pruebas. */
export function looksLikeHtml(body: string): boolean {
  const head = body.trimStart().slice(0, 200).toLowerCase();
  return head.startsWith("<!doctype html") || head.startsWith("<html") || head.startsWith("<head") || head.startsWith("<body");
}

// Exportaciones para pruebas de series (sin red ni disco).
export type { RRule };
