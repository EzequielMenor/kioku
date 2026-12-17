// Skills de Kio en la bóveda: `.kioku/skills/<id>/SKILL.md`, Markdown con front matter (`name`, `when`, `tools`).
// Las originales de Kioku se copian ahí la primera vez y no se pisan al arrancar después; el usuario puede editarlas o
// borrarlas y `restoreBuiltinSkills` las vuelve a copiar. Kio solo las lee (`skill_view`): nunca las crea ni las cambia.
import { promises as fs } from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { splitFrontmatter } from "../core/markdown.ts";
import { BUILTIN_SKILLS, type SkillDoc } from "./skill-originals.ts";

export type { SkillDoc };

export interface Skill extends SkillDoc {}

/** Tope de la línea `when` del índice del prompt (140 caracteres). */
export const SKILL_WHEN_MAX = 140;
/** Tope del cuerpo (~2.000 tokens): solo se carga cuando la tarea encaja, pero no debe desbordar el contexto. */
export const SKILL_BODY_MAX = 8000;
export const SKILL_ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

const skillsDir = (root: string) => path.join(root, ".kioku", "skills");
const skillFile = (root: string, id: string) => path.join(skillsDir(root), id, "SKILL.md");

/** Texto de una skill con su front matter, tal como se escribe en la bóveda. */
export function renderSkill(s: Pick<SkillDoc, "name" | "when" | "tools" | "body">): string {
  return `---\nname: ${JSON.stringify(s.name)}\nwhen: ${JSON.stringify(s.when)}\ntools: ${JSON.stringify(s.tools)}\n---\n\n${s.body.trim()}\n`;
}

/** Valida y separa una skill de su Markdown. Lanza con un motivo claro si está incompleta o se pasa de tamaño. */
export function parseSkill(id: string, text: string): Skill {
  if (!SKILL_ID_RE.test(id)) throw new Error("Id de skill no válido");
  const { fmText, body: rawBody } = splitFrontmatter(text);
  if (fmText === null) throw new Error("Falta el front matter (---)");
  let fm: unknown;
  try { fm = YAML.parse(fmText); } catch { throw new Error("El front matter no es YAML válido"); }
  if (!fm || typeof fm !== "object" || Array.isArray(fm)) throw new Error("El front matter debe ser un objeto");
  const doc = fm as Record<string, unknown>;
  const name = typeof doc.name === "string" ? doc.name.trim() : "";
  const when = typeof doc.when === "string" ? doc.when.trim() : "";
  const toolsRaw = doc.tools;
  const tools = Array.isArray(toolsRaw) ? toolsRaw.filter((t): t is string => typeof t === "string" && !!t.trim()) : [];
  const body = rawBody.replace(/^\n+/, "").trimEnd();
  if (!name) throw new Error("Falta «name»");
  if (!when || when.length > SKILL_WHEN_MAX) throw new Error(`«when» debe tener de 1 a ${SKILL_WHEN_MAX} caracteres`);
  if (!tools.length) throw new Error("Falta «tools» (lista de herramientas)");
  if (!body) throw new Error("El cuerpo está vacío");
  if (body.length > SKILL_BODY_MAX) throw new Error(`El cuerpo supera ${SKILL_BODY_MAX} caracteres (~2.000 tokens)`);
  return { id, name, when, tools, body };
}

/** Copia las skills originales a `.kioku/skills/` solo si aún no existen (no pisa lo que haya editado el usuario). */
export async function seedBuiltinSkills(root: string): Promise<void> {
  await fs.mkdir(skillsDir(root), { recursive: true });
  for (const s of BUILTIN_SKILLS) {
    const dir = path.join(skillsDir(root), s.id);
    await fs.mkdir(dir, { recursive: true });
    try {
      await fs.writeFile(path.join(dir, "SKILL.md"), renderSkill(s), { encoding: "utf8", flag: "wx" });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
}

/** Vuelve a copiar las originales encima de las que haya («Restaurar originales»). */
export async function restoreBuiltinSkills(root: string): Promise<void> {
  await fs.mkdir(skillsDir(root), { recursive: true });
  for (const s of BUILTIN_SKILLS) {
    await fs.mkdir(path.join(skillsDir(root), s.id), { recursive: true });
    await fs.writeFile(skillFile(root, s.id), renderSkill(s), "utf8");
  }
}

const builtinRank = new Map(BUILTIN_SKILLS.map((s, i) => [s.id, i]));

/** Skills válidas de la bóveda (las dañadas o inválidas se omiten para no romper el prompt). */
export async function readSkills(root: string): Promise<Skill[]> {
  let entries: string[];
  try { entries = await fs.readdir(skillsDir(root)); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; throw e; }
  const out: Skill[] = [];
  for (const id of entries) {
    if (!SKILL_ID_RE.test(id)) continue;
    let text: string;
    try { text = await fs.readFile(skillFile(root, id), "utf8"); } catch { continue; }
    try { out.push(parseSkill(id, text)); } catch { /* skill inválida: se omite */ }
  }
  return out.sort((a, b) => {
    const ra = builtinRank.get(a.id) ?? BUILTIN_SKILLS.length;
    const rb = builtinRank.get(b.id) ?? BUILTIN_SKILLS.length;
    return ra !== rb ? ra - rb : a.id.localeCompare(b.id);
  });
}

/** Una skill por id, o null si no existe. Los ids raros no salen del directorio de skills. */
export async function skillById(root: string, id: string): Promise<Skill | null> {
  if (!SKILL_ID_RE.test(id)) return null;
  try {
    return parseSkill(id, await fs.readFile(skillFile(root, id), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** Líneas del índice que va en el prompt: una por skill (`id — when`). */
export function skillsIndex(skills: { id: string; when: string }[]): string {
  return skills.map((s) => `- ${s.id} — ${s.when}`).join("\n");
}

/** Cuerpo del bloque de skills que comparten los dos motores. Vacío si no hay skills. */
export function skillsPrompt(skills: { id: string; when: string }[]): string {
  if (!skills.length) return "";
  return `## Skills (procedimientos por área)
Las skills son procedimientos para ejecutar encargos de varios pasos. Si el usuario pide uno que encaja en un área, carga su skill con skill_view(id) y síguela. No cargues ninguna para saludos, charla ni preguntas generales (una pregunta como «qué es la fotosíntesis» se contesta directamente). No repitas cargar una skill que ya tengas en esta conversación.
${skillsIndex(skills)}`;
}
