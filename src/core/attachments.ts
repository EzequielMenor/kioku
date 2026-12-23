// Adjuntos dentro de la bóveda (imágenes y PDF en `Adjuntos/`): guardar con nombre único y escritura
// atómica, listar/resolver archivos existentes sin seguir enlaces simbólicos y detectar quién enlaza a quién.
import { createHash } from "node:crypto";
import { lstatSync, promises as fs, readdirSync } from "node:fs";
import path from "node:path";
import {
  ATTACHMENTS_FOLDER, attachmentBaseName, attachmentKindFromName, basenameOf, decodeMarkdownDestination,
  detectAttachmentType, encodeMarkdownDestination, extractAttachmentLinks, isAttachmentExtension, isKiokuAttachmentPath,
  MAX_NOTE_ATTACHMENT_BYTES, resolveRelativeNotePath, resolveRootNotePath, resolveWikiAttachment,
  type AttachmentKind, type AttachmentType,
} from "./attachment-links.ts";
import { Vault, VaultError } from "./vault.ts";

export interface SavedAttachment {
  path: string;
  name: string;
  kind: AttachmentKind;
  type: AttachmentType;
  hash: string;
  mtimeMs: number;
  size: number;
}

/** Valida contenido y nombre, y guarda en `Adjuntos/` sin pisar nunca un archivo existente. */
export async function saveAttachment(vault: Vault, data: Buffer, rawName: string): Promise<SavedAttachment> {
  if (!data.length) throw new VaultError("invalid", "El archivo está vacío");
  if (data.length > MAX_NOTE_ATTACHMENT_BYTES) throw new VaultError("invalid", "El archivo es demasiado grande (máximo 20 MB)");
  const type = detectAttachmentType(data);
  if (!type) throw new VaultError("invalid", "El archivo no es una imagen ni un PDF válido; SVG no se admite");
  const base = attachmentBaseName(rawName);
  const hash = createHash("sha256").update(data).digest("hex");
  return vault.exclusive(async () => {
    for (let i = 1; i < 10_000; i++) {
      const name = `${base}${i === 1 ? "" : `-${i}`}.${type.ext}`;
      const rel = `${ATTACHMENTS_FOLDER}/${name}`;
      try {
        await vault.writeBinaryExclusive(rel, data);
      } catch (e) {
        if (e instanceof VaultError && e.code === "exists") continue;
        throw e;
      }
      const st = await fs.stat(vault.abs(rel));
      return { path: rel, name, kind: type.kind, type, hash, mtimeMs: st.mtimeMs, size: st.size };
    }
    throw new VaultError("exists", "Sin nombre libre para el adjunto");
  });
}

const SAFE_SEGMENTS = (rel: string): string[] | null => {
  if (!rel || rel.includes("\\") || rel.includes("\0")) return null;
  const segs = rel.split("/");
  if (segs.some((s) => !s || s === "." || s === ".." || s.startsWith("."))) return null;
  return segs;
};

/** ¿Existe como archivo regular dentro de la bóveda sin atravesar un enlace simbólico? */
export function safeRegularFileSync(root: string, rel: string): boolean {
  const segs = SAFE_SEGMENTS(rel);
  if (!segs) return false;
  let cur = root;
  try {
    for (const [i, part] of segs.entries()) {
      cur = path.join(cur, part);
      const st = lstatSync(cur);
      if (st.isSymbolicLink()) return false;
      if (i < segs.length - 1 ? !st.isDirectory() : !st.isFile()) return false;
    }
    return true;
  } catch { return false; }
}

export async function safeRegularFile(root: string, rel: string): Promise<boolean> {
  return (await safeFileStat(root, rel)) !== null;
}

export async function safeFileStat(root: string, rel: string): Promise<{ mtimeMs: number; size: number } | null> {
  const segs = SAFE_SEGMENTS(rel);
  if (!segs) return null;
  let cur = root;
  try {
    let st;
    for (const [i, part] of segs.entries()) {
      cur = path.join(cur, part);
      st = await fs.lstat(cur);
      if (st.isSymbolicLink()) return null;
      if (i < segs.length - 1 ? !st.isDirectory() : !st.isFile()) return null;
    }
    return st ? { mtimeMs: st.mtimeMs, size: st.size } : null;
  } catch { return null; }
}

/** Archivos candidatos (imágenes/PDF) de toda la bóveda, sin ocultos ni enlaces simbólicos. */
export function listAttachmentFilesSync(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, prefix: string) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith(".") || e.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), rel);
      else if (e.isFile() && isAttachmentExtension(rel)) out.push(rel);
    }
  };
  walk(root, "");
  return out.sort();
}

export async function listAttachmentFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, prefix: string): Promise<void> => {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith(".") || e.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path.join(dir, e.name), rel);
      else if (e.isFile() && isAttachmentExtension(rel)) out.push(rel);
    }
  };
  await walk(root, "");
  return out.sort();
}

/** Resuelve un destino Markdown a un archivo existente: primero relativo a la nota y después desde la raíz. */
export function resolveExistingNoteAttachment(root: string, noteRel: string, raw: string): { path: string; source: "relative" | "root" } | null {
  const decoded = decodeMarkdownDestination(raw);
  if (!decoded) return null;
  const rootFirst = decoded.startsWith("/");
  const relative = rootFirst ? null : resolveRelativeNotePath(noteRel, raw);
  const rootRel = rootFirst ? resolveRelativeNotePath(noteRel, raw) : resolveRootNotePath(raw);
  for (const [candidate, source] of [[relative, "relative"], [rootRel, "root"]] as const) {
    if (!candidate || !isAttachmentExtension(candidate) || !safeRegularFileSync(root, candidate)) continue;
    return { path: candidate, source };
  }
  return null;
}

/** Archivos `.canvas` (Obsidian) de la bóveda, sin ocultos ni enlaces simbólicos. */
export async function listCanvasFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, prefix: string): Promise<void> => {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith(".") || e.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path.join(dir, e.name), rel);
      else if (e.isFile() && e.name.toLowerCase().endsWith(".canvas")) out.push(rel);
    }
  };
  await walk(root, "");
  return out.sort();
}

/** Variantes con las que puede aparecer un nombre de archivo en Markdown/Obsidian (tal cual o codificado). */
export function attachmentNameVariants(fileName: string): string[] {
  const out = new Set<string>();
  for (const v of [fileName, encodeURIComponent(fileName), encodeURI(fileName), encodeMarkdownDestination(fileName)]) {
    const normalized = v.normalize("NFC").toLowerCase();
    if (normalized) out.add(normalized);
  }
  return [...out];
}

function containsFileNameToken(text: string, needle: string): boolean {
  const nameChar = /[\p{L}\p{N}_.-]/u;
  let at = text.indexOf(needle);
  while (at >= 0) {
    const before = at > 0 ? text[at - 1]! : "";
    const after = text[at + needle.length] ?? "";
    const beforeBoundary = !nameChar.test(before) || /%(?:2f|5c)$/i.test(text.slice(0, at));
    if (beforeBoundary && !nameChar.test(after)) return true;
    at = text.indexOf(needle, at + 1);
  }
  return false;
}

/** ¿Alguno de estos textos (notas, .canvas) menciona el nombre de alguno de los adjuntos candidatos? */
export function attachmentsMentionedIn(texts: readonly string[], candidates: readonly string[]): Set<string> {
  const needles = new Map<string, string[]>();
  for (const c of candidates) needles.set(c, attachmentNameVariants(basenameOf(c)));
  const mentioned = new Set<string>();
  const haystack = texts.map((t) => t.normalize("NFC").toLowerCase());
  for (const [candidate, list] of needles) {
    if (list.some((needle) => haystack.some((text) => containsFileNameToken(text, needle)))) mentioned.add(candidate);
  }
  return mentioned;
}

/** Rutas de adjuntos existentes a los que enlaza una nota (Markdown relativo o desde la raíz, y `![[...]]`). */
export function linkedAttachments(root: string, noteRel: string, text: string, files: readonly string[]): string[] {
  const out = new Set<string>();
  for (const ref of extractAttachmentLinks(text, noteRel)) {
    if (ref.type === "path") {
      const found = resolveExistingNoteAttachment(root, noteRel, ref.raw);
      if (found) out.add(found.path);
    } else {
      for (const p of resolveWikiAttachment(ref.target, noteRel, files)) if (safeRegularFileSync(root, p)) out.add(p);
    }
  }
  return [...out];
}

/**
 * Resuelve el nombre pedido por `/api/attachment?name=…` (p. ej. `![[archivo.png]]`):
 * ruta exacta, sufijo o por nombre de archivo, prefiriendo `Adjuntos/` y luego la ruta más corta.
 */
export function resolveNamedAttachment(rawName: string, files: readonly string[], allow?: (rel: string) => boolean): string | null {
  const decoded = decodeMarkdownDestination(rawName).replace(/\\/g, "/").replace(/^\/+/, "");
  const segs = SAFE_SEGMENTS(decoded);
  if (!segs || !isAttachmentExtension(decoded)) return null;
  const key = (p: string) => p.normalize("NFC").toLowerCase();
  const target = key(decoded);
  const matches = (decoded.includes("/")
    ? files.filter((f) => key(f) === target || key(f).endsWith(`/${target}`))
    : files.filter((f) => key(basenameOf(f)) === target)
  ).filter((f) => !allow || allow(f));
  if (!matches.length) return null;
  const rank = (p: string) => (p.startsWith(`${ATTACHMENTS_FOLDER}/`) ? 0 : 1);
  return [...matches].sort((a, b) => rank(a) - rank(b) || a.length - b.length || a.localeCompare(b))[0]!;
}

/** Resuelve el `path` de un adjunto solicitado sin aceptar `..`, ocultos ni rutas fuera de la bóveda. */
export function safeAttachmentPath(rawPath: string): string | null {
  if (typeof rawPath !== "string") return null;
  const rel = rawPath.replace(/^\/+/, "");
  const segs = SAFE_SEGMENTS(rel);
  if (!segs || !isAttachmentExtension(rel)) return null;
  if (segs[0] === ".kioku") return null;
  return rel;
}

/** Tipo de adjunto por extensión candidata; el contenido real se comprueba al leerlo/extraerlo. */
export function attachmentKindByExtension(rel: string): "pdf" | "image" | null {
  return attachmentKindFromName(rel);
}
