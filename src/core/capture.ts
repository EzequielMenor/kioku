// Gramática de Quick: un solo campo de texto, el primer token decide el tipo.
//   texto libre              → captura en Bandeja
//   t Llamar !mañana @Proy   → tarea (fecha, proyecto, prioridad p1..p3)
//   d Usar SQLite            → decisión (proyecto en foco o @proyecto)
//   n Título                 → nota
import { parseWhen } from "./dates.ts";
import { extractRepeat, formatRepeat } from "./repeat.ts";

export type CaptureKind = "capture" | "task" | "decision" | "note";

export interface ParsedCapture {
  kind: CaptureKind;
  title: string;
  /** Texto completo sin prefijo (para el cuerpo cuando el título se trunca). */
  text: string;
  due: string | null;
  priority: 1 | 2 | 3 | null;
  projectQuery: string | null;
  /** Fragmentos con sintaxis de fecha que no se entendieron (se avisan, no se pierden). */
  unparsed: string[];
  /** Regla de repetición escrita en una tarea («cada lunes»), ya en su forma canónica. */
  repeat?: string;
  /** Lo que parecía una repetición y no se entiende: se avisa y se conserva en el título. */
  badRepeat?: string;
}

const PREFIXES: [RegExp, CaptureKind][] = [
  [/^(?:t|tarea|todo)\s+/i, "task"],
  [/^(?:d|decisi[oó]n|decision)\s+/i, "decision"],
  [/^(?:n|nota)\s+/i, "note"],
];

/** Reconoce también un prefijo recién escrito en el formulario, antes de añadir el título. */
export function splitCapturePrefix(input: string): { kind: CaptureKind; text: string } {
  const text = input.trimStart();
  for (const [pattern, kind] of PREFIXES) {
    const match = pattern.exec(text);
    if (match) return { kind, text: text.slice(match[0].length) };
  }
  return { kind: "capture", text };
}

/** Hay algo que guardar después del prefijo: Quick no debe crear una captura con solo «t ». */
export function hasCaptureContent(input: string): boolean {
  return splitCapturePrefix(input).text.trim().length > 0;
}

export function parseCapture(input: string, today: string, natural = false): ParsedCapture {
  // Texto aplazado para Kio: «Todo esto…» o «Nota que…» no son comandos de la CLI.
  const parsed = natural ? { kind: "capture" as const, text: input } : splitCapturePrefix(input);
  const kind = parsed.kind;
  let text = parsed.text.trim();

  let due: string | null = null;
  let priority: 1 | 2 | 3 | null = null;
  let projectQuery: string | null = null;
  const unparsed: string[] = [];
  let repeat: string | null = null, badRepeat: string | null = null;

  // Metadatos estructurados solo tienen sentido en tarea/decisión; en captura/nota se conserva el texto tal cual.
  if (kind === "task" || kind === "decision") {
    // Una «@» pegada a lo anterior es de un correo (ana@empresa.com), no un proyecto.
    text = text.replace(/(^|[^\p{L}\p{N}._%+-])(?:@\[([^\]]+)\]|@([\p{L}\p{N}_-]+))/gu, (_m, before: string, a: string, b: string) => {
      projectQuery = (a ?? b).replace(/-/g, " ").trim();
      return before;
    });
    if (kind === "task") {
      text = text.replace(/(?:^|\s)!(pasado\s+\S+?|\S+?)([.,;:)]*)(?=\s|$)/giu, (m, tok: string, after: string) => {
        const d = parseWhen(tok, today);
        if (d) due = d;
        else unparsed.push(`!${tok}`);
        return d ? `${after} ` : m;
      });
      text = text.replace(/(?:^|\s)p([123])(?=\s|$)/gi, (_m, n: string) => {
        priority = Number(n) as 1 | 2 | 3;
        return " ";
      });
      const found = extractRepeat(text);
      if (found.rule) { repeat = formatRepeat(found.rule); text = found.rest || text; }
      badRepeat = found.unparsed;
    }
    text = text.replace(/\s+/g, " ").trim();
  }

  const firstLine = text.split("\n")[0].trim();
  // Una idea o nota larga lleva su texto entero en el cuerpo: basta un título corto. Una tarea solo tiene el título, así que
  // se guarda completo (el nombre del fichero se recorta al escribirlo).
  const short = (kind === "capture" || kind === "note") && firstLine.length > 80;
  return { kind, title: short ? firstLine.slice(0, 77).trimEnd() + "…" : firstLine, text, due, priority, projectQuery, unparsed, ...(repeat ? { repeat } : {}), ...(badRepeat ? { badRepeat } : {}) };
}
