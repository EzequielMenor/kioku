// Plantillas de nota y de diario (D-30). Módulo puro: configuración en `.kioku/templates.json` y sustitución de texto
// compatible con las plantillas básicas de Obsidian. Nada de código ni expresiones; solo variables simples.
import YAML from "yaml";
import { splitFrontmatter } from "./markdown.ts";

export const DEFAULT_TEMPLATES_FOLDER = "Plantillas";
export const TEMPLATES_CONFIG_FILE = "templates.json";

export interface TemplatesConfig {
  enabled: boolean;
  folder: string;
  /** Claves: `journal`, `meeting`, `project`, `project:<tipo>` o un tipo de nota; valor: ruta/nombre o `null` (sin plantilla). */
  defaults: Record<string, string | null>;
}

export interface TemplateVars {
  title: string;
  date: string;
  time: string;
  project?: string | null;
}

export interface ParsedTemplate {
  fm: Record<string, unknown>;
  body: string;
  /** La plantilla traía frontmatter, pero no era YAML válido: se conserva como texto y no se copia ninguna propiedad. */
  fmError: boolean;
}

/** Carpetas propias de Kioku: como carpeta de plantillas esconderían de golpe todo su contenido. Una subcarpeta sí vale. */
const KIOKU_FOLDERS: ReadonlySet<string> = new Set([
  "bandeja", "tareas", "proyectos", "notas", "diario", "recursos", "bases", "calendario", "areas", "meetings", "adjuntos",
]);

/** Normaliza una carpeta de plantillas; `null` si no es una ruta de usuario válida (vacía, oculta, `..`, absoluta). */
export function validTemplateFolder(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").replace(/\/+/g, "/");
  if (!clean) return null;
  const segs = clean.split("/");
  if (segs.some((s) => !s || s === "." || s === ".." || s.startsWith("."))) return null;
  if (segs.length === 1 && KIOKU_FOLDERS.has(normName(clean))) return null;
  return clean;
}

/** Lee `.kioku/templates.json`. Desactivado por defecto; un fichero roto o una carpeta inválida no esconden nada. */
export function parseTemplatesConfig(text: string | null): TemplatesConfig {
  const off: TemplatesConfig = { enabled: false, folder: DEFAULT_TEMPLATES_FOLDER, defaults: {} };
  if (!text) return off;
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return off; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return off;
  const o = raw as Record<string, unknown>;
  if (o.enabled !== true) return { ...off, ...(typeof o.folder === "string" ? { folder: validTemplateFolder(o.folder) ?? off.folder } : {}) };
  const folder = validTemplateFolder(o.folder ?? DEFAULT_TEMPLATES_FOLDER);
  if (!folder) return off;
  const defaults: Record<string, string | null> = {};
  const add = (key: unknown, value: unknown, prefix = "") => {
    if (typeof key !== "string" || !key.trim()) return;
    const k = `${prefix}${key.trim()}`;
    if (value === null) { defaults[k] = null; return; }
    if (typeof value !== "string") return;
    const v = value.trim();
    if (v) defaults[k] = v;
  };
  if (o.defaults && typeof o.defaults === "object" && !Array.isArray(o.defaults)) {
    for (const [k, v] of Object.entries(o.defaults as Record<string, unknown>)) {
      if (k === "projectTypes" && v && typeof v === "object" && !Array.isArray(v)) {
        for (const [type, ref] of Object.entries(v as Record<string, unknown>)) add(type, ref, "project:");
      } else add(k, v);
    }
  }
  return { enabled: true, folder, defaults };
}

export function serializeTemplatesConfig(cfg: TemplatesConfig): string {
  return JSON.stringify({ enabled: cfg.enabled, folder: cfg.folder, defaults: cfg.defaults }, null, 2) + "\n";
}

/** Cambios parciales desde la API o la UI sobre la configuración vigente. Lanza con valores inválidos. */
export function patchTemplatesConfig(current: TemplatesConfig, patch: unknown): TemplatesConfig {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("Configuración de plantillas inválida");
  const p = patch as Record<string, unknown>;
  const next: TemplatesConfig = { enabled: current.enabled, folder: current.folder, defaults: { ...current.defaults } };
  if (p.enabled !== undefined) {
    if (typeof p.enabled !== "boolean") throw new Error("«enabled» debe ser verdadero o falso");
    next.enabled = p.enabled;
  }
  if (p.folder !== undefined) {
    const folder = validTemplateFolder(p.folder);
    if (!folder) throw new Error("Esa carpeta no vale para las plantillas: elige una propia, como «Plantillas» o «Notas/Plantillas»");
    next.folder = folder;
  }
  if (p.defaults !== undefined) {
    if (!p.defaults || typeof p.defaults !== "object" || Array.isArray(p.defaults)) throw new Error("«defaults» debe ser un objeto");
    for (const [key, value] of Object.entries(p.defaults as Record<string, unknown>)) {
      if (!key.trim() || /[\u0000-\u001f\u007f]/.test(key)) throw new Error("Clave de plantilla por defecto no válida");
      if (value === null || value === undefined || value === "") { next.defaults[key] = null; continue; }
      if (typeof value !== "string") throw new Error("La plantilla por defecto debe ser una ruta o un nombre");
      if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error("La plantilla por defecto no es válida");
      next.defaults[key] = value.trim() || null;
    }
  }
  return next;
}

const normName = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();

/** Formatea una fecha AAAA-MM-DD o una hora HH:MM con los tokens numéricos básicos de Obsidian (YYYY, MM, DD, HH, mm, ss). */
function formatNumeric(value: string, kind: "date" | "time", format: string): string {
  const m = kind === "date" ? /^(\d{4})-(\d{2})-(\d{2})/.exec(value) : /^(\d{2}):(\d{2})(?::(\d{2}))?/.exec(value);
  if (!m) return value;
  const n = m.slice(1).map((x) => (x === undefined ? 0 : Number(x)));
  const [a, b, c = 0] = n;
  const dateParts = kind === "date" ? { YYYY: String(a).padStart(4, "0"), YY: String(a).slice(-2), MM: String(b).padStart(2, "0"), M: String(b), DD: String(c).padStart(2, "0"), D: String(c) } : {};
  const timeParts = kind === "time" ? { HH: String(a).padStart(2, "0"), H: String(a), mm: String(b).padStart(2, "0"), m: String(b), ss: String(c).padStart(2, "0"), s: String(c) } : {};
  const parts = { ...dateParts, ...timeParts } as Record<string, string>;
  return format.replace(/YYYY|YY|MM|M|DD|D|HH|H|mm|m|ss|s/g, (t) => parts[t] ?? t);
}

/**
 * Sustitución de una sola pasada sobre el texto original: el valor insertado (p. ej. un título con «{{date}}») no se
 * vuelve a interpretar. Las variables desconocidas se conservan tal cual.
 */
export function renderTemplateText(text: string, vars: TemplateVars): string {
  return text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (whole, raw: string) => {
    const colon = raw.indexOf(":");
    const rawName = colon >= 0 ? raw.slice(0, colon) : raw;
    const format = colon >= 0 ? raw.slice(colon + 1).trim() : null;
    const name = normName(rawName);
    if (name === "title" || name === "titulo") return format === null ? vars.title : whole;
    if (name === "project" || name === "proyecto") return format === null ? (vars.project ?? "") : whole;
    if (name === "date" || name === "fecha") return format === null || format === "" ? vars.date : formatNumeric(vars.date, "date", format);
    if (name === "time" || name === "hora") return format === null || format === "" ? vars.time : formatNumeric(vars.time, "time", format);
    return whole;
  });
}

function fillValue(v: unknown, fill: (s: string) => string): unknown {
  if (typeof v === "string") return fill(v);
  if (Array.isArray(v)) return v.map((x) => fillValue(x, fill));
  if (v && typeof v === "object" && !(v instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[fill(k)] = fillValue(x, fill);
    return out;
  }
  return v;
}

/**
 * Separa y sustituye una plantilla Markdown. El frontmatter se interpreta con YAML y se sustituyen solo sus valores:
 * así un título con comillas, dos puntos o saltos nunca rompe el YAML al volver a escribirse.
 */
export function parseTemplate(text: string, vars: TemplateVars): ParsedTemplate {
  const fill = (s: string) => renderTemplateText(s, vars);
  const { fmText, body } = splitFrontmatter(text);
  if (fmText === null) return { fm: {}, body: fill(body), fmError: false };
  let parsed: unknown;
  // En Obsidian es normal `fecha: {{date}}` sin comillas, que en YAML sería un mapa: cada variable viaja como una marca
  // de texto mientras se interpreta y vuelve a ser ella misma antes de sustituirse.
  let mark = "kiokuvar";
  while (text.includes(mark)) mark += "x";
  const held: string[] = [];
  const safe = fmText.replace(/\{\{[^{}\n]+\}\}/g, (v) => `${mark}${held.push(v) - 1}z`);
  const marks = new RegExp(`${mark}(\\d+)z`, "g");
  const fillProp = (s: string) => fill(s.replace(marks, (_, i: string) => held[Number(i)]!));
  try { parsed = YAML.parse(safe); } catch { return { fm: {}, body: fill(text), fmError: true }; }
  if (parsed === null || parsed === undefined) return { fm: {}, body: fill(body), fmError: false };
  if (typeof parsed !== "object" || Array.isArray(parsed)) return { fm: {}, body: fill(text), fmError: true };
  const fm = fillValue(parsed, fillProp);
  return { fm: fm as Record<string, unknown>, body: fill(body), fmError: false };
}

/** Claves del sistema que una plantilla nunca aporta a la nota nueva. Kioku las fija siempre. */
export const TEMPLATE_FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  "id", "created", "type", "title", "parked", "done_at", "repeat_next", "mobile_capture",
]);

/** Quita de las propiedades de la plantilla lo que es del sistema; el resto se conserva. */
export function templateProps(fm: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fm)) {
    if (TEMPLATE_FORBIDDEN_KEYS.has(k)) continue;
    out[k] = v;
  }
  return out;
}
