// Utilidades puras de los adjuntos de notas (imágenes y PDF): tipo por contenido, nombres legibles,
// enlaces Markdown relativos compatibles con Obsidian y lectura de incrustaciones `![[archivo]]`.
// Sin node:* para poder compartirlas con la web.
import { stripCode } from "./markdown-text.ts";

export const ATTACHMENTS_FOLDER = "Adjuntos";
export const MAX_NOTE_ATTACHMENT_BYTES = 20_000_000;
export const MAX_ATTACHMENT_TEXT_CHARS = 2_000_000;

export type AttachmentKind = "image" | "pdf";

export interface AttachmentType {
  kind: AttachmentKind;
  mime: string;
  /** Extensión canónica (sin punto). */
  ext: string;
}

const starts = (b: Uint8Array, hex: string, at = 0): boolean => {
  if (b.length < at + hex.length / 2) return false;
  for (let i = 0; i < hex.length / 2; i++) if (b[at + i] !== Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)) return false;
  return true;
};

const u32le = (b: Uint8Array, at: number): number => b[at]! + b[at + 1]! * 256 + b[at + 2]! * 65536 + b[at + 3]! * 16777216;

/** Qué es de verdad el archivo por su contenido. SVG y texto no cuentan como imagen. */
export function detectAttachmentType(data: Uint8Array): AttachmentType | null {
  if (starts(data, "255044462d")) return { kind: "pdf", mime: "application/pdf", ext: "pdf" }; // %PDF-
  if (starts(data, "89504e470d0a1a0a")) return { kind: "image", mime: "image/png", ext: "png" };
  if (starts(data, "ffd8ff")) return { kind: "image", mime: "image/jpeg", ext: "jpg" };
  if (starts(data, "474946383761") || starts(data, "474946383961")) return { kind: "image", mime: "image/gif", ext: "gif" };
  if (starts(data, "52494646") && starts(data, "57454250", 8)) return { kind: "image", mime: "image/webp", ext: "webp" };
  if (starts(data, "424d") && data.length >= 26) {
    const declared = u32le(data, 2);
    if (declared === 0 || declared >= 14) return { kind: "image", mime: "image/bmp", ext: "bmp" };
  }
  return null;
}

export function attachmentKindFromName(name: string): AttachmentKind | null {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "pdf") return "pdf";
  if (["png", "jpg", "jpeg", "gif", "webp", "bmp"].includes(ext)) return "image";
  return null;
}

/** Nombre de archivo legible, sin extensión (la extensión la decide el contenido), sin rutas ni controles. */
export function attachmentBaseName(raw: string): string {
  let base = (String(raw ?? "").split(/[/\\]/).pop() ?? "").trim();
  if (base.startsWith(".")) base = base.replace(/^\.+/, "");
  const dot = base.lastIndexOf(".");
  if (dot > 0) base = base.slice(0, dot);
  base = base
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}/\\:*?"<>|#^[\]%]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "");
  const short = [...base].slice(0, 80).join("").trim();
  return short || "Adjunto";
}

export function attachmentAltFromName(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? name;
  const noExt = base.replace(/\.[a-z0-9]{1,8}$/i, "");
  return (noExt || (base.startsWith(".") ? "" : base) || "Adjunto").replace(/[\r\n]+/g, " ").trim() || "Adjunto";
}

export function escapeMarkdownAlt(alt: string): string {
  return alt.replace(/[\r\n]+/g, " ").replace(/[\\[\]]/g, "\\$&").trim() || "Adjunto";
}

/** Codifica una ruta para usarla como destino Markdown sin romper espacios ni paréntesis. */
const needsEncoding = (ch: string): boolean =>
  ch === "%" || ch === "#" || ch === "?" || ch === "\\" || ch === "(" || ch === ")" || ch === "[" || ch === "]" || ch === "<" || ch === ">" || /\s/.test(ch);

export function encodeMarkdownDestination(rel: string): string {
  const encode = (ch: string): string => {
    if (ch === "(" || ch === ")") return `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`;
    return needsEncoding(ch) ? encodeURIComponent(ch) : ch;
  };
  return rel.split("/").map((segment) => [...segment].map(encode).join("")).join("/");
}

export function decodeMarkdownDestination(raw: string): string {
  let s = raw.trim();
  if (s.startsWith("<") && s.endsWith(">")) s = s.slice(1, -1);
  s = s.replace(/\\([\\()<> ])/g, "$1");
  try { return decodeURIComponent(s); } catch { return s; }
}

const dirOf = (rel: string): string => {
  const i = rel.lastIndexOf("/");
  return i < 0 ? "" : rel.slice(0, i);
};

export function basenameOf(rel: string): string {
  const i = rel.lastIndexOf("/");
  return i < 0 ? rel : rel.slice(i + 1);
}

/** Normaliza segmentos dentro de la bóveda; `null` si sale de la raíz o toca carpetas ocultas. */
function normalizeVaultPath(base: string[], raw: string): string | null {
  const stack = [...base];
  for (const part of raw.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!stack.length) return null;
      stack.pop();
      continue;
    }
    stack.push(part);
  }
  if (!stack.length || stack.some((s) => s.startsWith("."))) return null;
  return stack.join("/");
}

/** Resuelve un destino Markdown relativo a una nota (o / desde la raíz) sin salir de la bóveda. */
export function resolveRelativeNotePath(noteRel: string, rawDestination: string): string | null {
  const decoded = decodeMarkdownDestination(rawDestination);
  if (!decoded || /[\0\p{Cc}\p{Cf}]/u.test(decoded)) return null;
  if (/^[a-z][a-z\d+.-]*:/i.test(decoded) || decoded.startsWith("//") || decoded.startsWith("#")) return null;
  if (decoded.startsWith("/")) return normalizeVaultPath([], decoded.slice(1));
  return normalizeVaultPath(dirOf(noteRel) ? dirOf(noteRel).split("/") : [], decoded);
}

/** Resuelve un destino Markdown desde la raíz de la bóveda (estilo Obsidian `Adjuntos/x.png`). */
export function resolveRootNotePath(rawDestination: string): string | null {
  const decoded = decodeMarkdownDestination(rawDestination);
  if (!decoded || /[\0\p{Cc}\p{Cf}]/u.test(decoded)) return null;
  if (/^[a-z][a-z\d+.-]*:/i.test(decoded) || decoded.startsWith("//") || decoded.startsWith("#")) return null;
  return normalizeVaultPath([], decoded.replace(/^\/+/, ""));
}

export function isAttachmentExtension(rel: string): boolean {
  return /\.[a-z0-9]{1,8}$/i.test(rel) && attachmentKindFromName(rel) !== null;
}

/** Ruta relativa (con `/`) desde la carpeta de la nota hasta el adjunto. */
export function relativeAttachmentPath(noteRel: string, attachmentRel: string): string {
  const from = dirOf(noteRel) ? dirOf(noteRel).split("/") : [];
  const to = attachmentRel.split("/");
  let i = 0;
  while (i < from.length && i < to.length && from[i]! === to[i]!) i++;
  const up = Array.from({ length: from.length - i }, () => "..");
  return [...up, ...to.slice(i)].join("/");
}

export function attachmentLinkDestination(noteRel: string, attachmentRel: string): string {
  return encodeMarkdownDestination(relativeAttachmentPath(noteRel, attachmentRel));
}

export function markdownAttachmentLink(noteRel: string, attachmentRel: string, alt: string): string {
  return `![${escapeMarkdownAlt(alt)}](${attachmentLinkDestination(noteRel, attachmentRel)})`;
}

/** ¿Ruta dentro de la carpeta de adjuntos de Kioku (`Adjuntos/…`) y segura? */
export function isKiokuAttachmentPath(rel: string): boolean {
  if (!rel || rel.includes("\\") || rel.includes("\0")) return false;
  const segs = rel.split("/");
  return segs.length >= 2 && segs[0] === ATTACHMENTS_FOLDER && !segs.some((s) => !s || s === "." || s === ".." || s.startsWith("."));
}

export type AttachmentLinkRef =
  | { type: "path"; raw: string; path: string; start: number; end: number }
  | { type: "wiki"; raw: string; target: string; embed: boolean };

/** Prefiltro barato para no analizar notas sin ningún posible adjunto (importante en bóvedas grandes). */
export function mightHaveAttachmentLinks(text: string): boolean {
  if (text.includes("![")) return true; // ![](ruta) o ![[archivo]]
  if (text.includes("](")) return true;
  return /\.(?:png|jpe?g|gif|webp|bmp|pdf)(?=[^a-z0-9]|$)/i.test(text);
}

/** Destino de un enlace Markdown en `masked` a partir del índice de `](`. */
function parseDestination(masked: string, openParen: number): { start: number; end: number; close: number } | null {
  let j = openParen + 1;
  while (j < masked.length && (masked[j] === " " || masked[j] === "\t")) j++;
  let start: number, end: number;
  if (masked[j] === "<") {
    start = ++j;
    while (j < masked.length && masked[j] !== ">" && masked[j] !== "\n") j++;
    if (masked[j] !== ">") return null;
    end = j;
    j++;
  } else {
    start = j;
    let depth = 0;
    while (j < masked.length) {
      const c = masked[j]!;
      if (c === "\\") { j += 2; continue; }
      if (c === "\n") break;
      if (c === "(") { depth++; j++; continue; }
      if (c === ")") {
        if (depth === 0) break;
        depth--; j++; continue;
      }
      if (depth === 0 && (c === " " || c === "\t")) break;
      j++;
    }
    end = j;
    if (end === start) return null;
  }
  let k = j;
  while (k < masked.length && masked[k] !== "\n") {
    const c = masked[k]!;
    if (c === "\\") { k += 2; continue; }
    if (c === ")") return { start, end, close: k };
    k++;
  }
  return null;
}

export function extractAttachmentLinks(text: string, noteRel: string): AttachmentLinkRef[] {
  if (!mightHaveAttachmentLinks(text)) return [];
  const masked = stripCode(text);
  const out: AttachmentLinkRef[] = [];
  for (let at = masked.indexOf("]("); at >= 0; at = masked.indexOf("](", at + 2)) {
    const parsed = parseDestination(masked, at + 1);
    if (!parsed) continue;
    const raw = text.slice(parsed.start, parsed.end);
    const path = resolveRelativeNotePath(noteRel, raw);
    if (path && isAttachmentExtension(path)) out.push({ type: "path", raw, path, start: parsed.start, end: parsed.end });
    at = parsed.close;
  }
  for (const m of masked.matchAll(/(!?)\[\[([^\[\]\n]+?)\]\]/g)) {
    let target = m[2]!.split("|")[0]!.split("#")[0]!.trim();
    if (!target) continue;
    if (target.startsWith("/")) target = target.slice(1);
    let decoded = target;
    try { decoded = decodeURIComponent(target); } catch { /* ruta con % literal */ }
    if (/^[a-z][a-z\d+.-]*:/i.test(decoded) || decoded.includes("..") || decoded.split("/").some((s) => s.startsWith("."))) continue;
    if (!isAttachmentExtension(decoded)) continue;
    out.push({ type: "wiki", raw: m[0], target: decoded, embed: m[1] === "!" });
  }
  return out;
}

/** ¿Un enlace wiki (`![[archivo]]`) puede apuntar a esta ruta concreta? */
export function wikiTargetMatches(wikiTarget: string, candidateRel: string): boolean {
  const target = decodeMarkdownDestination(wikiTarget).replace(/^\/+/, "").replace(/^(?:\.\/)+/, "").normalize("NFC").toLowerCase();
  const candidate = candidateRel.normalize("NFC").toLowerCase();
  if (!target) return false;
  if (target.includes("/")) return candidate === target || candidate.endsWith(`/${target}`);
  return basenameOf(candidate) === target;
}

/** Archivos del inventario a los que resuelve un `![[...]]`. */
export function resolveWikiAttachment(wikiTarget: string, noteRel: string, files: readonly string[]): string[] {
  const target = wikiTarget.replace(/^\/+/, "").replace(/\\/g, "/");
  const out = new Set<string>();
  const rootCandidate = normalizeVaultPath([], target);
  const relCandidate = normalizeVaultPath(dirOf(noteRel) ? dirOf(noteRel).split("/") : [], target);
  for (const candidate of [rootCandidate, relCandidate]) {
    if (candidate) for (const f of files) if (f.normalize("NFC").toLowerCase() === candidate.normalize("NFC").toLowerCase()) out.add(f);
  }
  for (const f of files) if (wikiTargetMatches(wikiTarget, f)) out.add(f);
  return [...out];
}

export type AttachmentDestinationResolver = (noteRel: string, raw: string) => { path: string; source: "relative" | "root" } | null;

/**
 * Al mover una nota de carpeta, reescribe solo los destinos relativos que existen (con el `resolve`
 * de la bóveda); los que no existen o ya se resuelven desde la raíz quedan byte a byte. Los `![[...]]` no cambian.
 */
export function rewriteAttachmentRelativePaths(
  text: string,
  oldNoteRel: string,
  newNoteRel: string,
  resolve?: AttachmentDestinationResolver,
): string {
  if (dirOf(oldNoteRel) === dirOf(newNoteRel)) return text;
  const links = extractAttachmentLinks(text, oldNoteRel);
  const changes = links
    .filter((l): l is Extract<AttachmentLinkRef, { type: "path" }> => l.type === "path")
    .flatMap((l) => {
      if (resolve) {
        const target = resolve(oldNoteRel, l.raw);
        if (!target || target.source !== "relative") return [];
        const value = encodeMarkdownDestination(relativeAttachmentPath(newNoteRel, target.path));
        return value && text.slice(l.start, l.end) !== value ? [{ start: l.start, end: l.end, value }] : [];
      }
      return [];
    })
    .sort((a, b) => b.start - a.start);
  let out = text;
  for (const c of changes) out = out.slice(0, c.start) + c.value + out.slice(c.end);
  return out;
}
