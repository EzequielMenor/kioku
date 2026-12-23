// Parsing y edición de notas que necesita YAML: frontmatter, enlaces, etiquetas, secciones.
// Todo es puro (sin disco) para poder probarlo aislado. Las utilidades sin YAML están en markdown-text.ts.
import YAML, { type Scalar } from "yaml";
import { extractHeadings, extractLinks, extractTags, splitFrontmatter, type Frontmatter, type LinkRef, type ParsedNote } from "./markdown-text.ts";

export * from "./markdown-text.ts";

function parseYaml(fmText: string | null): { fm: Frontmatter; error: boolean } {
  if (fmText === null) return { fm: {}, error: false };
  try {
    const v = YAML.parse(fmText);
    if (v === null || v === undefined) return { fm: {}, error: false };
    if (typeof v !== "object" || Array.isArray(v)) return { fm: {}, error: true };
    return { fm: v as Frontmatter, error: false };
  } catch {
    return { fm: {}, error: true };
  }
}

function asStringList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x).replace(/^#/, "").trim()).filter(Boolean);
  if (typeof v === "string") return v.split(/[,\s]+/).map((x) => x.replace(/^#/, "").trim()).filter(Boolean);
  return [];
}

export function parseNote(text: string, fileName: string): ParsedNote {
  const { fmText, body } = splitFrontmatter(text);
  const { fm, error } = parseYaml(fmText);
  const headings = extractHeadings(body);
  const fmTitle = typeof fm.title === "string" && fm.title.trim() ? fm.title.trim() : null;
  const base = fileName.replace(/\.md$/i, "").split("/").pop() ?? fileName;
  const tags = [...new Set([...asStringList(fm.tags), ...extractTags(body)])];
  const fmLinks: LinkRef[] = [];
  // Relaciones en propiedades (project: "[[X]]") también son enlaces.
  const walk = (v: unknown) => {
    if (typeof v === "string") fmLinks.push(...extractLinks(v));
    else if (Array.isArray(v)) v.forEach(walk);
  };
  Object.values(fm).forEach(walk);
  return {
    frontmatter: fm,
    frontmatterError: error,
    body,
    // El nombre lo elige la persona (fm.title o nombre de archivo); un H1 del cuerpo no lo sustituye.
    title: fmTitle ?? base,
    links: [...extractLinks(body), ...fmLinks],
    tags,
    headings,
  };
}

/**
 * Reescribe el frontmatter conservando comentarios, orden y propiedades desconocidas.
 * Si el YAML existente es inválido lanza: nunca pisamos lo que no entendemos.
 */
export function setFrontmatter(text: string, patch: Record<string, unknown>): string {
  const { fmText, body } = splitFrontmatter(text);
  const doc = fmText === null ? new YAML.Document({}) : YAML.parseDocument(fmText);
  if (doc.errors.length) throw new Error("Frontmatter YAML inválido: no se modifica");
  if (doc.contents === null) doc.contents = doc.createNode({}) as never;
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || v === null) doc.delete(k);
    else doc.set(k, v);
  }
  const yaml = String(doc).trimEnd();
  return `---\n${yaml}\n---\n${body}`;
}

/**
 * Renombra una clave del frontmatter tocando solo el texto de la clave: valor, comentarios,
 * orden y el resto del fichero quedan byte a byte (no se re-serializa el documento).
 * Si `from` no existe, o no hay frontmatter, devuelve el texto idéntico.
 * Lanza si el YAML es inválido o si `to` ya existe.
 */
export function renameFrontmatterKey(text: string, from: string, to: string): string {
  const { fmText } = splitFrontmatter(text);
  if (fmText === null) return text;
  const doc = YAML.parseDocument(fmText);
  if (doc.errors.length) throw new Error("Frontmatter YAML inválido: no se renombra la clave");
  const map = doc.contents;
  if (!YAML.isMap(map)) return text;
  const keyNamed = (name: string) =>
    map.items.map((p) => p.key).find((k): k is Scalar.Parsed => YAML.isScalar(k) && String(k.value) === name);
  const key = keyNamed(from);
  if (!key || from === to) return text;
  if (keyNamed(to)) throw new Error(`La clave "${to}" ya existe en el frontmatter`);
  const range = key.range;
  if (!range) throw new Error("Frontmatter YAML inválido: no se renombra la clave");
  // Solo cambia el texto de la clave; el BOM, la línea "---" y el resto se copian tal cual.
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const bom = text.slice(0, text.length - src.length);
  const open = src.indexOf("\n") + 1;
  const renamed = fmText.slice(0, range[0]) + renderKey(to, key.type) + fmText.slice(range[1]);
  return bom + src.slice(0, open) + renamed + src.slice(open + fmText.length);
}

/** Clave YAML con el mismo estilo de comillas que la original; plana si era plana y es válida. */
function renderKey(name: string, original: string | undefined): string {
  const sc = new YAML.Scalar(name);
  if (/[\r\n]/.test(name) || original === "QUOTE_DOUBLE") sc.type = "QUOTE_DOUBLE";
  else if (original === "QUOTE_SINGLE") sc.type = "QUOTE_SINGLE";
  else sc.type = "PLAIN";
  return new YAML.Document(sc).toString({ lineWidth: 0 }).trimEnd();
}

export function renderNote(frontmatter: Frontmatter, body: string): string {
  const keys = Object.keys(frontmatter).filter((k) => frontmatter[k] !== undefined && frontmatter[k] !== null);
  if (!keys.length) return body;
  const clean = Object.fromEntries(keys.map((k) => [k, frontmatter[k]]));
  return `---\n${YAML.stringify(clean).trimEnd()}\n---\n${body}`;
}
