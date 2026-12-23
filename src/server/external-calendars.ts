// Calendarios externos de solo lectura por URL ICS privada (D-32).
// La URL es una credencial: se guarda (y solo se usa para descargar) en un almacén fuera de la bóveda, 0700/0600, junto
// con la caché parseada. Ni la URL ni las cabeceras de autorización salen en respuestas, errores o registro.
import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import https from "node:https";
import path from "node:path";
import zlib from "node:zlib";
import { kiokuCredentialsPath } from "../assistant/model-config.ts";
import { checkWebUrl, publicLookup } from "../assistant/web.ts";
import type { CalendarItem } from "../core/calendar.ts";
import { addDays, localDate } from "../core/dates.ts";
import { IcsError, MAX_ICS_BYTES, expandIcs, parseIcs, type IcsCalendar, type IcsOccurrence } from "../core/ics.ts";

export type ExternalCalendarErrorCode = "invalid" | "parse" | "failed" | "not-found" | "storage";

export class ExternalCalendarError extends Error {
  status: number;
  code: ExternalCalendarErrorCode;
  constructor(status: number, message: string, code: ExternalCalendarErrorCode = "failed") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface CalendarHttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}
/** Transporte inyectable: en producción usa https con resolución pública fijada; en pruebas nunca sale a la red. */
export type CalendarFetchPage = (url: URL, headers: Record<string, string>, signal: AbortSignal) => Promise<CalendarHttpResponse>;

export interface ExternalCalendarSummary {
  id: string;
  name: string;
  domain: string;
  color: string;
  /** Privacidad móvil: apagado por defecto; solo los encendidos llegan al móvil. */
  mobile: boolean;
  /** Avisos: apagados por defecto para no duplicar los de Google/iCloud. */
  notify: boolean;
  createdAt: string;
  lastChecked: string | null;
  lastSuccess: string | null;
  status: "ok" | "error";
  error?: string;
  errorCode?: "invalid" | "parse" | "failed";
}

interface SubscriptionRecord {
  id: string;
  name: string;
  url: string;
  domain: string;
  color: string;
  mobile: boolean;
  notify: boolean;
  createdAt: string;
  lastChecked?: string;
  lastSuccess?: string;
  etag?: string;
  lastModified?: string;
  failures?: number;
  lastError?: string;
  lastErrorCode?: "invalid" | "parse" | "failed";
}

interface StoreFile { version: 1; subscriptions: SubscriptionRecord[] }

export interface ExternalCalendarOptions {
  /** Home del usuario (para derivar el almacén fuera de la bóveda, igual que las credenciales de Kioku). */
  userHome?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** Carpeta explícita del almacén (pruebas); si se da, tiene prioridad. */
  storeDir?: string;
  now?: () => Date;
  fetchPage?: CalendarFetchPage;
  onChange?: () => void;
  refreshMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  schedulerIntervalMs?: number;
}

const STORE_VERSION = 1;
const SUBSCRIPTIONS_FILE = "subscriptions.json";
const CACHE_DIR = "cache";
const MAX_STORE_BYTES = 2 * 1024 * 1024;
const MAX_CACHE_BYTES = 80 * 1024 * 1024;
const MAX_SUBSCRIPTIONS = 50;
const MAX_REDIRECTS = 5;
const READ_TIMEOUT_MS = 20_000;
const MAX_URL_LENGTH = 4096;
const SUB_ID = /^[a-f0-9]{16}$/;
const COLORS = ["#2563eb", "#0891b2", "#7c3aed", "#db2777", "#ea580c", "#16a34a", "#b45309", "#475569"];

const DEFAULT_REFRESH_MS = 15 * 60_000;
const DEFAULT_RETRY_BASE_MS = 60_000;
const DEFAULT_RETRY_MAX_MS = 60 * 60_000;

/** Espera creciente ante fallos: 1×, 2×, 4×… hasta el máximo. */
export function retryDelayMs(failures: number, base: number, max: number): number {
  return Math.min(base * 2 ** Math.min(Math.max(0, failures - 1), 10), max);
}

function cleanName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}

function cleanUrl(raw: unknown): { url: URL; canonical: string; domain: string } {
  if (typeof raw !== "string") throw new ExternalCalendarError(400, "Pega el enlace secreto del calendario (https:// o webcal://)", "invalid");
  if (raw.length > MAX_URL_LENGTH || /[\u0000-\u001f\u007f\u2028\u2029]/.test(raw)) throw new ExternalCalendarError(400, "El enlace del calendario no es válido", "invalid");
  let text = raw.trim();
  if (/^webcal:\/\//i.test(text)) text = `https://${text.slice(9)}`;
  else if (/^webcals:\/\//i.test(text)) text = `https://${text.slice(10)}`;
  if (!/^https:\/\//i.test(text)) throw new ExternalCalendarError(400, "El enlace debe empezar por https:// o webcal://", "invalid");
  let parsed: URL;
  try { parsed = new URL(text); } catch { throw new ExternalCalendarError(400, "El enlace del calendario no es válido", "invalid"); }
  if (parsed.username || parsed.password) throw new ExternalCalendarError(400, "Quita el usuario y la contraseña de la dirección: usa el enlace privado tal cual", "invalid");
  let checked: URL;
  try { checked = checkWebUrl(parsed.href); }
  catch (e) { throw new ExternalCalendarError(400, e instanceof Error && /privada|público|https/i.test(e.message) ? "El enlace debe ser una dirección https pública (no una red privada ni local)" : "El enlace del calendario no es válido", "invalid"); }
  if (checked.protocol !== "https:") throw new ExternalCalendarError(400, "Solo se admiten enlaces https:// (o webcal://, que se convierte en https://)", "invalid");
  checked.hash = "";
  return { url: checked, canonical: checked.href, domain: checked.hostname };
}

function checkRedirectUrl(u: URL): URL {
  if (u.protocol !== "https:") throw new ExternalCalendarError(400, "El calendario redirige a una dirección no segura", "invalid");
  if (u.username || u.password) throw new ExternalCalendarError(400, "El calendario redirige a una dirección con credenciales", "invalid");
  let checked: URL;
  try { checked = checkWebUrl(u.href); }
  catch { throw new ExternalCalendarError(400, "El calendario redirige a una dirección privada o no permitida", "invalid"); }
  if (checked.protocol !== "https:") throw new ExternalCalendarError(400, "El calendario redirige a una dirección no segura", "invalid");
  checked.hash = "";
  return checked;
}

/* ───────── red: https público, cada salto comprobado, límites y ETag/Last-Modified ───────── */

const defaultFetchPage: CalendarFetchPage = (u, headers, signal) => new Promise((resolve, reject) => {
  if (u.protocol !== "https:") { reject(new ExternalCalendarError(400, "Solo se admiten enlaces https://", "invalid")); return; }
  const req = https.get(u, { lookup: publicLookup(), signal, agent: false, headers }, (res) => {
    const chunks: Buffer[] = [];
    let size = 0;
    res.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_ICS_BYTES) { req.destroy(new ExternalCalendarError(400, "El calendario es demasiado grande (máximo 20 MB)", "parse")); return; }
      chunks.push(c);
    });
    res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    res.on("error", reject);
  });
  req.on("error", (e: unknown) => {
    if (e instanceof ExternalCalendarError) { reject(e); return; }
    const code = (e as { code?: string }).code;
    if (code === "EPRIVATE") reject(new ExternalCalendarError(400, "Esa dirección lleva a una red privada: el calendario debe ser público", "failed"));
    else if (signal.aborted) reject(new ExternalCalendarError(400, "El servidor del calendario tarda demasiado en responder", "failed"));
    else reject(new ExternalCalendarError(400, "No se pudo conectar con el calendario externo", "failed"));
  });
});

function decodeIcsBody(p: CalendarHttpResponse): Uint8Array {
  const enc = String(p.headers["content-encoding"] ?? "").trim().toLowerCase();
  let b = p.body;
  try {
    if (enc === "gzip" || enc === "x-gzip") b = zlib.gunzipSync(b, { maxOutputLength: MAX_ICS_BYTES });
    else if (enc === "br") b = zlib.brotliDecompressSync(b, { maxOutputLength: MAX_ICS_BYTES });
    else if (enc === "deflate") b = zlib.inflateSync(b, { maxOutputLength: MAX_ICS_BYTES });
  } catch {
    throw new ExternalCalendarError(400, "El calendario es demasiado grande o está dañado", "parse");
  }
  if (b.length > MAX_ICS_BYTES) throw new ExternalCalendarError(400, "El calendario es demasiado grande (máximo 20 MB)", "parse");
  return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
}

function parseCalendarBytes(bytes: Uint8Array): IcsCalendar {
  try {
    const cal = parseIcs(bytes);
    if (!cal.series.length) throw new ExternalCalendarError(400, "El calendario llegó vacío o incompleto; se conserva la última copia", "parse");
    return cal;
  } catch (e) {
    if (e instanceof ExternalCalendarError) throw e;
    if (e instanceof IcsError) {
      const message = e.code === "empty" || e.code === "truncated"
        ? "El calendario llegó vacío o incompleto; se conserva la última copia"
        : e.code === "too-large" || e.code === "too-many"
          ? e.message
          : "El enlace no devuelve un calendario ICS (¿es una página web o un error?)";
      throw new ExternalCalendarError(400, message, "parse");
    }
    throw new ExternalCalendarError(400, "No se pudo entender el calendario ICS", "parse");
  }
}

interface FetchedCalendar {
  notModified?: true;
  calendar?: IcsCalendar;
  etag?: string;
  lastModified?: string;
}

function headerString(h: string | string[] | undefined): string | undefined {
  if (typeof h === "string") return h;
  if (Array.isArray(h)) return h[0];
  return undefined;
}

function fetchCalendarUrl(url: URL, conditional: { etag?: string; lastModified?: string }, fetchPage: CalendarFetchPage): Promise<FetchedCalendar> {
  const timeout = AbortSignal.timeout(READ_TIMEOUT_MS);
  const baseHeaders: Record<string, string> = {
    "user-agent": "Mozilla/5.0 (compatible; Kioku)",
    accept: "text/calendar,text/plain;q=0.8,*/*;q=0.1",
    "accept-encoding": "gzip, br, deflate",
  };
  const conditionalHeaders: Record<string, string> = { ...baseHeaders };
  if (conditional.etag) conditionalHeaders["if-none-match"] = conditional.etag;
  if (conditional.lastModified) conditionalHeaders["if-modified-since"] = conditional.lastModified;
  let current = url;
  let headers = conditionalHeaders;
  let firstOrigin = url.origin;
  return (async () => {
    for (let hop = 0; ; hop++) {
      const res = await fetchPage(current, headers, timeout).catch((e: unknown) => {
        if (e instanceof ExternalCalendarError) throw e;
        if (timeout.aborted) throw new ExternalCalendarError(400, "El servidor del calendario tarda demasiado en responder", "failed");
        throw new ExternalCalendarError(400, "No se pudo conectar con el calendario externo", "failed");
      });
      if (res.status === 304) return { notModified: true };
      if (res.status >= 300 && res.status < 400) {
        const location = headerString(res.headers.location);
        if (!location) throw new ExternalCalendarError(400, "El calendario redirige a una dirección vacía", "invalid");
        if (hop >= MAX_REDIRECTS) throw new ExternalCalendarError(400, "El calendario redirige demasiadas veces", "invalid");
        let next: URL;
        try { next = new URL(location, current); } catch { throw new ExternalCalendarError(400, "El calendario redirige a una dirección no válida", "invalid"); }
        const checked = checkRedirectUrl(next);
        // Si cambia el dominio no se arrastra nada: ni ETag/Last-Modified ni parámetros de la URL original.
        if (checked.origin !== current.origin) headers = { ...baseHeaders };
        if (checked.origin !== firstOrigin) headers = { ...baseHeaders };
        current = checked;
        continue;
      }
      if ([401, 403, 404, 410].includes(res.status)) throw new ExternalCalendarError(400, "El enlace ya no vale (puede que lo hayas regenerado o dejado de compartir)", "invalid");
      if (res.status >= 400) throw new ExternalCalendarError(400, `El servidor del calendario respondió ${res.status}`, "failed");
      if (res.status !== 200) throw new ExternalCalendarError(400, `El servidor del calendario respondió ${res.status}`, "failed");
      const type = String(headerString(res.headers["content-type"]) ?? "").split(";")[0].trim().toLowerCase();
      if (type === "text/html" || type === "application/xhtml+xml") throw new ExternalCalendarError(400, "El enlace no devuelve un calendario ICS (¿es una página web o un error?)", "parse");
      const bytes = decodeIcsBody(res);
      const calendar = parseCalendarBytes(bytes);
      return {
        calendar,
        ...(headerString(res.headers.etag) ? { etag: headerString(res.headers.etag) } : {}),
        ...(headerString(res.headers["last-modified"]) ? { lastModified: headerString(res.headers["last-modified"]) } : {}),
      };
    }
  })();
}

/* ───────── almacén fuera de la bóveda, solo el usuario ───────── */

function storeDirectory(o: ExternalCalendarOptions): string {
  if (o.storeDir) return o.storeDir;
  const env = o.env ?? process.env;
  const platform = o.platform ?? process.platform;
  const userHome = o.userHome ?? "";
  const credentials = kiokuCredentialsPath(userHome, env, platform);
  return path.join(path.dirname(credentials), "external-calendars");
}

async function ensurePrivateDir(dir: string): Promise<void> {
  try {
    const st = await fs.lstat(dir);
    if (!st.isDirectory()) throw new ExternalCalendarError(503, "El almacén de calendarios externos no es una carpeta válida", "storage");
  } catch (e) {
    if (e instanceof ExternalCalendarError) throw e;
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new ExternalCalendarError(503, "No se pudo acceder al almacén de calendarios externos", "storage");
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  }
  await fs.chmod(dir, 0o700).catch(() => undefined);
}

async function assertRegularFile(file: string): Promise<void> {
  try {
    const st = await fs.lstat(file);
    if (!st.isFile()) throw new ExternalCalendarError(503, "El almacén de calendarios externos contiene un enlace o carpeta donde debería haber un archivo", "storage");
  } catch (e) {
    if (e instanceof ExternalCalendarError) throw e;
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}

async function writePrivateFile(dir: string, file: string, text: string): Promise<void> {
  await ensurePrivateDir(dir);
  await assertRegularFile(file);
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    await fs.writeFile(tmp, text, { mode: 0o600, flag: "wx" });
    await fs.chmod(tmp, 0o600);
    await fs.rename(tmp, file);
  } catch {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw new ExternalCalendarError(503, "No se pudo guardar el almacén de calendarios externos", "storage");
  }
}

function defaultColor(id: string): string {
  const n = createHash("sha256").update(id).digest()[0] ?? 0;
  return COLORS[n % COLORS.length];
}

function validStoredRecord(raw: unknown): raw is SubscriptionRecord {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== "string" || !SUB_ID.test(o.id)) return false;
  if (typeof o.name !== "string" || !o.name.trim() || o.name.length > 80) return false;
  if (typeof o.url !== "string" || !o.url || o.url.length > MAX_URL_LENGTH || typeof o.domain !== "string" || !o.domain) return false;
  if (typeof o.color !== "string" || !/^#[0-9a-f]{6}$/i.test(o.color)) return false;
  if (typeof o.mobile !== "boolean" || typeof o.notify !== "boolean" || typeof o.createdAt !== "string") return false;
  if (o.lastChecked !== undefined && typeof o.lastChecked !== "string") return false;
  if (o.lastSuccess !== undefined && typeof o.lastSuccess !== "string") return false;
  if (o.etag !== undefined && typeof o.etag !== "string") return false;
  if (o.lastModified !== undefined && typeof o.lastModified !== "string") return false;
  if (o.failures !== undefined && (typeof o.failures !== "number" || !Number.isFinite(o.failures))) return false;
  if (o.lastError !== undefined && typeof o.lastError !== "string") return false;
  if (o.lastErrorCode !== undefined && !["invalid", "parse", "failed"].includes(String(o.lastErrorCode))) return false;
  return true;
}

function summaryOf(r: SubscriptionRecord): ExternalCalendarSummary {
  return {
    id: r.id, name: r.name, domain: r.domain, color: r.color, mobile: r.mobile, notify: r.notify, createdAt: r.createdAt,
    lastChecked: r.lastChecked ?? null, lastSuccess: r.lastSuccess ?? null,
    status: r.lastError ? "error" : "ok",
    ...(r.lastError ? { error: r.lastError, ...(r.lastErrorCode ? { errorCode: r.lastErrorCode } : {}) } : {}),
  };
}

function visibleName(raw: unknown, fallback: string): string {
  const name = cleanName(raw);
  return name || fallback;
}

function visibleColor(raw: unknown, id: string): string {
  if (typeof raw === "string" && /^#[0-9a-fA-F]{6}$/.test(raw)) return raw.toLowerCase();
  return defaultColor(id);
}

function externalPath(calendarId: string, occurrence: IcsOccurrence): string {
  const hash = createHash("sha256").update(`${occurrence.uid}\0${occurrence.occurrence}`).digest("hex").slice(0, 32);
  return `Calendario externo/${calendarId}/${hash}.md`;
}

function externalState(occ: IcsOccurrence, now: Date): CalendarItem["state"] {
  if (occ.all_day) {
    const today = localDate(now);
    const start = occ.start.slice(0, 10), end = occ.end.slice(0, 10);
    if (today < start) return "pending";
    if (today < end) return "active";
    return "past";
  }
  const t = now.getTime();
  if (t < occ.startMs) return "pending";
  if (t < occ.endMs) return "active";
  return "past";
}

export class ExternalCalendars {
  private readonly o: ExternalCalendarOptions;
  private readonly dir: string;
  private readonly cacheDir: string;
  private readonly fetchPage: CalendarFetchPage;
  private readonly now: () => Date;
  private readonly calendars = new Map<string, IcsCalendar>();
  private subscriptions: SubscriptionRecord[] | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private refreshing = new Set<string>();
  private timer: NodeJS.Timeout | null = null;

  constructor(o: ExternalCalendarOptions = {}) {
    this.o = o;
    this.dir = storeDirectory(o);
    this.cacheDir = path.join(this.dir, CACHE_DIR);
    this.fetchPage = o.fetchPage ?? defaultFetchPage;
    this.now = o.now ?? (() => new Date());
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Carga la lista y las cachés a memoria: las lecturas del calendario son síncronas como las de las notas. */
  async init(): Promise<void> {
    await this.exclusive(async () => {
      if (this.subscriptions !== null) return;
      const list = await this.readDiskSubscriptions();
      this.subscriptions = list;
      for (const r of list) await this.readCache(r.id, false);
    });
  }

  private async readDiskSubscriptions(): Promise<SubscriptionRecord[]> {
    await assertRegularFile(path.join(this.dir, SUBSCRIPTIONS_FILE));
    let text: string;
    try { text = await fs.readFile(path.join(this.dir, SUBSCRIPTIONS_FILE), "utf8"); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw new ExternalCalendarError(503, "No se pudo leer la lista de calendarios externos", "storage");
    }
    if (text.length > MAX_STORE_BYTES) throw new ExternalCalendarError(503, "La lista de calendarios externos es demasiado grande", "storage");
    try {
      const parsed = JSON.parse(text) as unknown;
      const list = parsed && typeof parsed === "object" && !Array.isArray(parsed) && (parsed as { version?: unknown }).version === STORE_VERSION
        ? (parsed as StoreFile).subscriptions : null;
      if (!Array.isArray(list) || list.length > MAX_SUBSCRIPTIONS || !list.every(validStoredRecord)) throw new Error();
      return list;
    } catch {
      throw new ExternalCalendarError(503, "La lista de calendarios externos no es válida; no se modifica", "storage");
    }
  }

  private async readSubscriptions(): Promise<SubscriptionRecord[]> {
    const list = await this.readDiskSubscriptions();
    this.subscriptions = list;
    return list;
  }

  private async writeSubscriptions(list: SubscriptionRecord[]): Promise<void> {
    if (!list.length) {
      await fs.rm(path.join(this.dir, SUBSCRIPTIONS_FILE), { force: true });
      this.subscriptions = list;
      return;
    }
    await writePrivateFile(this.dir, path.join(this.dir, SUBSCRIPTIONS_FILE), JSON.stringify({ version: STORE_VERSION, subscriptions: list }));
    this.subscriptions = list;
  }

  private cacheFile(id: string): string {
    if (!SUB_ID.test(id)) throw new ExternalCalendarError(400, "Identificador de calendario externo inválido", "invalid");
    return path.join(this.cacheDir, `${id}.json`);
  }

  private async readCache(id: string, disk: boolean): Promise<IcsCalendar | null> {
    if (!disk && this.calendars.has(id)) return this.calendars.get(id)!;
    const file = this.cacheFile(id);
    try {
      const st = await fs.lstat(file);
      if (!st.isFile() || st.size > MAX_CACHE_BYTES) return null;
      const parsed = JSON.parse(await fs.readFile(file, "utf8")) as unknown;
      if (!parsed || typeof parsed !== "object" || (parsed as { version?: unknown }).version !== 1 || !Array.isArray((parsed as { series?: unknown }).series)) return null;
      const cal = parsed as IcsCalendar;
      this.calendars.set(id, cal);
      return cal;
    } catch {
      return null;
    }
  }

  private async writeCache(id: string, cal: IcsCalendar): Promise<void> {
    await ensurePrivateDir(this.dir);
    await ensurePrivateDir(this.cacheDir);
    const file = this.cacheFile(id);
    await assertRegularFile(file);
    await writePrivateFile(this.cacheDir, file, JSON.stringify(cal));
    this.calendars.set(id, cal);
  }

  /* ───────── API interna: prueba y descarga ───────── */

  private async fetchAndParse(rawUrl: unknown, conditional: { etag?: string; lastModified?: string } = {}) {
    const normalized = cleanUrl(rawUrl);
    const fetched = await fetchCalendarUrl(normalized.url, conditional, this.fetchPage);
    return { ...normalized, fetched };
  }

  /** Prueba un enlace antes de guardarlo: nunca devuelve la URL ni la persiste. */
  async test(rawUrl: unknown): Promise<{ name: string; domain: string; events: number; warnings: string[] }> {
    const { fetched, domain } = await this.fetchAndParse(rawUrl);
    const cal = fetched.calendar;
    if (!cal) throw new ExternalCalendarError(400, "El enlace no devolvió un calendario", "parse");
    return { name: visibleName(cal.name, domain), domain, events: cal.series.length, warnings: cal.warnings.slice(0, 5) };
  }

  async add(body: Record<string, unknown>): Promise<ExternalCalendarSummary> {
    const normalized = cleanUrl(body.url);
    if (body.name !== undefined && typeof body.name !== "string") throw new ExternalCalendarError(400, "El nombre del calendario debe ser texto", "invalid");
    if (body.mobile !== undefined && typeof body.mobile !== "boolean") throw new ExternalCalendarError(400, "«Mostrar en el móvil» debe ser verdadero o falso", "invalid");
    if (body.notify !== undefined && typeof body.notify !== "boolean") throw new ExternalCalendarError(400, "«Avisar» debe ser verdadero o falso", "invalid");
    if (body.color !== undefined && body.color !== null && (typeof body.color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(body.color))) {
      throw new ExternalCalendarError(400, "El color debe ser un hex como #2563eb", "invalid");
    }
    const fetched = await fetchCalendarUrl(normalized.url, {}, this.fetchPage);
    const cal = fetched.calendar;
    if (!cal) throw new ExternalCalendarError(400, "El enlace no devolvió un calendario", "parse");
    return this.exclusive(async () => {
      const list = await this.readSubscriptions();
      if (list.length >= MAX_SUBSCRIPTIONS) throw new ExternalCalendarError(409, `Máximo ${MAX_SUBSCRIPTIONS} calendarios externos`, "invalid");
      const id = randomBytes(8).toString("hex");
      const nowIso = this.now().toISOString();
      const name = visibleName(body.name, visibleName(cal.name, normalized.domain)).slice(0, 80);
      const record: SubscriptionRecord = {
        id, name, url: normalized.canonical, domain: normalized.domain,
        color: visibleColor(body.color, id), mobile: body.mobile === true, notify: body.notify === true, createdAt: nowIso,
        lastChecked: nowIso, lastSuccess: nowIso, failures: 0,
        ...(fetched.etag ? { etag: fetched.etag } : {}), ...(fetched.lastModified ? { lastModified: fetched.lastModified } : {}),
      };
      await this.writeCache(id, cal);
      try { await this.writeSubscriptions([...list, record]); }
      catch (e) { await fs.rm(this.cacheFile(id), { force: true }).catch(() => undefined); this.calendars.delete(id); throw e; }
      return summaryOf(record);
    }).then((s) => { this.o.onChange?.(); return s; });
  }

  async update(body: Record<string, unknown>): Promise<ExternalCalendarSummary> {
    if (typeof body.id !== "string" || !SUB_ID.test(body.id)) throw new ExternalCalendarError(400, "Identificador de calendario externo inválido", "invalid");
    if (body.url !== undefined) throw new ExternalCalendarError(400, "Para cambiar el enlace, quita la suscripción y añádela de nuevo", "invalid");
    if (body.name !== undefined && typeof body.name !== "string") throw new ExternalCalendarError(400, "El nombre del calendario debe ser texto", "invalid");
    if (body.mobile !== undefined && typeof body.mobile !== "boolean") throw new ExternalCalendarError(400, "«Mostrar en el móvil» debe ser verdadero o falso", "invalid");
    if (body.notify !== undefined && typeof body.notify !== "boolean") throw new ExternalCalendarError(400, "«Avisar» debe ser verdadero o falso", "invalid");
    if (body.color !== undefined && body.color !== null && (typeof body.color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(body.color))) {
      throw new ExternalCalendarError(400, "El color debe ser un hex como #2563eb", "invalid");
    }
    const result = await this.exclusive(async () => {
      const list = await this.readSubscriptions();
      const index = list.findIndex((r) => r.id === body.id);
      if (index < 0) throw new ExternalCalendarError(404, "Ese calendario externo no existe", "not-found");
      const cur = list[index];
      const next: SubscriptionRecord = {
        ...cur,
        ...(body.name !== undefined ? { name: visibleName(body.name, cur.domain) } : {}),
        ...(body.color !== undefined ? { color: visibleColor(body.color, cur.id) } : {}),
        ...(body.mobile !== undefined ? { mobile: body.mobile === true } : {}),
        ...(body.notify !== undefined ? { notify: body.notify === true } : {}),
      };
      list[index] = next;
      await this.writeSubscriptions(list);
      return summaryOf(next);
    });
    this.o.onChange?.();
    return result;
  }

  async remove(id: unknown): Promise<void> {
    if (typeof id !== "string" || !SUB_ID.test(id)) throw new ExternalCalendarError(400, "Identificador de calendario externo inválido", "invalid");
    await this.exclusive(async () => {
      const list = await this.readSubscriptions();
      await this.writeSubscriptions(list.filter((r) => r.id !== id));
      await fs.rm(this.cacheFile(id), { force: true });
      this.calendars.delete(id);
    });
    this.o.onChange?.();
  }

  /** Actualiza una o todas las suscripciones; un fallo conserva la caché y el estado para la interfaz. */
  async refresh(id?: unknown): Promise<ExternalCalendarSummary | ExternalCalendarSummary[]> {
    if (id !== undefined && id !== null && id !== "") {
      if (typeof id !== "string" || !SUB_ID.test(id)) throw new ExternalCalendarError(400, "Identificador de calendario externo inválido", "invalid");
      return this.refreshOne(id);
    }
    const list = await this.readSubscriptions();
    const out: ExternalCalendarSummary[] = [];
    for (const r of list) out.push(await this.refreshOne(r.id));
    return out;
  }

  private async refreshOne(id: string): Promise<ExternalCalendarSummary> {
    if (this.refreshing.has(id)) {
      const list = await this.readSubscriptions();
      const cur = list.find((r) => r.id === id);
      if (!cur) throw new ExternalCalendarError(404, "Ese calendario externo no existe", "not-found");
      return summaryOf(cur);
    }
    const list = await this.readSubscriptions();
    const rec = list.find((r) => r.id === id);
    if (!rec) throw new ExternalCalendarError(404, "Ese calendario externo no existe", "not-found");
    this.refreshing.add(id);
    let changed = false;
    try {
      // Sin copia legible no se pregunta «¿ha cambiado?»: un 304 dejaría el calendario vacío para siempre.
      const have = (await this.readCache(id, false)) !== null;
      const fetched = await fetchCalendarUrl(new URL(rec.url), !have ? {} : { ...(rec.etag ? { etag: rec.etag } : {}), ...(rec.lastModified ? { lastModified: rec.lastModified } : {}) }, this.fetchPage);
      const nowIso = this.now().toISOString();
      const summary = await this.exclusive(async () => {
        const curList = await this.readSubscriptions();
        const index = curList.findIndex((r) => r.id === id && r.url === rec.url);
        if (index < 0) return null; // quitaron la suscripción mientras descargaba
        const cur = curList[index];
        if (fetched.notModified) {
          const next: SubscriptionRecord = { ...cur, lastChecked: nowIso, lastSuccess: nowIso, failures: 0 };
          delete next.lastError; delete next.lastErrorCode;
          curList[index] = next;
          await this.writeSubscriptions(curList);
          return summaryOf(next);
        }
        const cal = fetched.calendar!;
        await this.writeCache(id, cal);
        const next: SubscriptionRecord = {
          ...cur, lastChecked: nowIso, lastSuccess: nowIso, failures: 0,
          ...(fetched.etag ? { etag: fetched.etag } : {}),
          ...(fetched.lastModified ? { lastModified: fetched.lastModified } : {}),
        };
        if (!fetched.etag) delete next.etag;
        if (!fetched.lastModified) delete next.lastModified;
        delete next.lastError; delete next.lastErrorCode;
        curList[index] = next;
        await this.writeSubscriptions(curList);
        return summaryOf(next);
      });
      if (summary) { changed = true; return summary; }
      // Si la quitaron entretanto, devolver algo coherente sin resucitarla.
      throw new ExternalCalendarError(404, "Ese calendario externo no existe", "not-found");
    } catch (e) {
      if (e instanceof ExternalCalendarError && (e.code === "not-found" || e.code === "storage")) throw e;
      const nowIso = this.now().toISOString();
      const message = e instanceof ExternalCalendarError ? e.message : "No se pudo actualizar el calendario externo";
      const code = e instanceof ExternalCalendarError ? (e.code === "invalid" ? "invalid" : e.code === "parse" ? "parse" : "failed") : "failed";
      const summary = await this.exclusive(async () => {
        const curList = await this.readSubscriptions();
        const index = curList.findIndex((r) => r.id === id);
        if (index < 0) return null;
        const cur = curList[index];
        const failures = Math.min((cur.failures ?? 0) + 1, 20);
        // Si falla el enlace (401/404) el mensaje debe ser el claro de «ya no vale»; un error temporal no revela nada.
        const next: SubscriptionRecord = { ...cur, lastChecked: nowIso, failures, lastError: message, lastErrorCode: code };
        curList[index] = next;
        await this.writeSubscriptions(curList);
        return summaryOf(next);
      });
      if (!summary) throw new ExternalCalendarError(404, "Ese calendario externo no existe", "not-found");
      changed = true;
      return summary;
    } finally {
      this.refreshing.delete(id);
      if (changed) this.o.onChange?.();
    }
  }

  /* ───────── lectura para Calendario, Hoy, Kio y avisos ───────── */

  async list(): Promise<ExternalCalendarSummary[]> {
    await this.init();
    return (this.subscriptions ?? []).map(summaryOf);
  }

  /** Lee las suscripciones ya cargadas en memoria: la usa Calendar.range, que es síncrono. */
  range(from: string, to: string, now: Date): CalendarItem[] {
    const subscriptions = this.subscriptions ?? [];
    const items: CalendarItem[] = [];
    const MAX_TOTAL = 20_000;
    const deadline = Date.now() + 1_500;
    for (const sub of subscriptions) {
      if (items.length >= MAX_TOTAL || Date.now() > deadline) break;
      const cal = this.calendars.get(sub.id);
      if (!cal) continue;
      let result;
      try { result = expandIcs(cal, from, to); } catch { continue; }
      for (const occ of result.occurrences) {
        if (items.length >= MAX_TOTAL) break;
        items.push({
          path: externalPath(sub.id, occ), title: occ.title, kind: "event", hash: "",
          taskPath: null, projectPath: null, projectTitle: null, areaPath: null, areaTitle: null, areaColor: null,
          start: occ.start, end: occ.end,
          ...(occ.all_day ? { all_day: true } : {}),
          ...(occ.tz ? { tz: occ.tz } : {}),
          ...(occ.repeat ? { repeat: occ.repeat } : {}),
          ...(occ.repeatError ? { repeatError: occ.repeatError } : {}),
          state: externalState(occ, now),
          external: true, calendarId: sub.id, calendarName: sub.name, calendarColor: sub.color,
          ...(occ.description ? { description: occ.description } : {}),
          ...(occ.transparent ? { transparent: true } : {}),
          ...(sub.notify ? { externalNotify: true } : {}),
        });
      }
    }
    return items;
  }

  mobileVisibleSync(calendarId: string): boolean {
    return (this.subscriptions ?? []).find((r) => r.id === calendarId)?.mobile === true;
  }

  async mobileVisible(calendarId: string): Promise<boolean> {
    await this.init();
    return this.mobileVisibleSync(calendarId);
  }

  start(): void {
    if (this.timer) return;
    const interval = this.o.schedulerIntervalMs ?? 30_000;
    this.timer = setInterval(() => { void this.tick(); }, interval);
    this.timer.unref();
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async tick(): Promise<void> {
    let list: SubscriptionRecord[];
    try { list = await this.readSubscriptions(); } catch { return; }
    const nowMs = this.now().getTime();
    const refreshMs = this.o.refreshMs ?? DEFAULT_REFRESH_MS;
    const retryBase = this.o.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
    const retryMax = this.o.retryMaxMs ?? DEFAULT_RETRY_MAX_MS;
    const due: string[] = [];
    for (const r of list) {
      if (this.refreshing.has(r.id)) continue;
      const failures = r.failures ?? 0;
      let nextMs: number;
      if (failures > 0 && r.lastChecked) nextMs = Date.parse(r.lastChecked) + retryDelayMs(failures, retryBase, retryMax);
      else nextMs = Date.parse(r.lastSuccess ?? r.lastChecked ?? r.createdAt) + refreshMs;
      if (!Number.isFinite(nextMs) || nowMs >= nextMs) due.push(r.id);
    }
    for (const id of due) await this.refreshOne(id).catch(() => undefined);
  }

  /** Todas las suscripciones tienen que haberse leído del almacén; método para pruebas. */
  async ready(): Promise<void> { await this.init(); }
}

/** Resumen seguro para /api/calendar (sin URL ni credenciales). */
export function publicSummary(s: ExternalCalendarSummary): ExternalCalendarSummary {
  return { ...s };
}

/** Expande un ICS guardado para pruebas y utilidades. */
export function expandCachedIcs(cal: IcsCalendar, from: string, to: string) {
  return expandIcs(cal, from, to);
}
