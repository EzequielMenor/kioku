// Comandos `/`, atajos y formato Markdown del editor (lógica pura, sin CodeMirror).
import { MOD } from "./keys.ts";

export interface SlashResult {
  insert: string;
  cursorOffset: number;
  reopenLinks?: boolean;
}

export interface SlashCommand {
  id: string;
  label: string;
  hint: string;
  keywords: string;
  applyText(ctx: { linePrefix: string }): SlashResult;
}

export interface FormatEdit {
  from: number;
  to: number;
  insert: string;
  anchor: number;
  head: number;
}

export type FormatKind = "bold" | "italic" | "code" | "link" | "h1" | "h2" | "h3" | "plain" | "bullet" | "todo" | "quote";

const norm = (s: string): string =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

const MODKEY = MOD === "⌘" ? "⌘" : "Ctrl+";

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  {
    id: "h1",
    label: "Título 1",
    hint: "# Encabezado",
    keywords: "h1 titulo encabezado heading #",
    applyText: () => ({ insert: "# ", cursorOffset: 2 }),
  },
  {
    id: "h2",
    label: "Título 2",
    hint: "## Subtítulo",
    keywords: "h2 titulo subtitulo heading ##",
    applyText: () => ({ insert: "## ", cursorOffset: 3 }),
  },
  {
    id: "h3",
    label: "Título 3",
    hint: "### Apartado",
    keywords: "h3 titulo apartado heading ###",
    applyText: () => ({ insert: "### ", cursorOffset: 4 }),
  },
  {
    id: "bold",
    label: "Negrita",
    hint: `**texto** · ${MODKEY}B`,
    keywords: "negrita bold fuerte b **",
    applyText: () => ({ insert: "****", cursorOffset: 2 }),
  },
  {
    id: "italic",
    label: "Cursiva",
    hint: `*texto* · ${MODKEY}I`,
    keywords: "cursiva italic enfasis i *",
    applyText: () => ({ insert: "**", cursorOffset: 1 }),
  },
  {
    id: "strike",
    label: "Tachado",
    hint: "~~texto~~",
    keywords: "tachado strike strikethrough ~~",
    applyText: () => ({ insert: "~~~~", cursorOffset: 2 }),
  },
  {
    id: "code",
    label: "Código en línea",
    hint: "`código`",
    keywords: "codigo inline code backtick `",
    applyText: () => ({ insert: "``", cursorOffset: 1 }),
  },
  {
    id: "todo",
    label: "Lista de tareas",
    hint: "- [ ] tarea",
    keywords: "tarea todo check checkbox lista pendiente []",
    applyText: () => ({ insert: "- [ ] ", cursorOffset: 6 }),
  },
  {
    id: "bullet",
    label: "Lista con viñetas",
    hint: "- elemento",
    keywords: "lista bullet vinetas puntos ul -",
    applyText: () => ({ insert: "- ", cursorOffset: 2 }),
  },
  {
    id: "ordered",
    label: "Lista numerada",
    hint: "1. elemento",
    keywords: "lista numerada ol pasos 1.",
    applyText: () => ({ insert: "1. ", cursorOffset: 3 }),
  },
  {
    id: "quote",
    label: "Cita",
    hint: "> texto",
    keywords: "cita quote blockquote >",
    applyText: () => ({ insert: "> ", cursorOffset: 2 }),
  },
  {
    id: "codeblock",
    label: "Bloque de código",
    hint: "```",
    keywords: "bloque codigo codeblock pre ```",
    applyText: () => ({ insert: "```\n\n```", cursorOffset: 4 }),
  },
  {
    id: "divider",
    label: "Separador",
    hint: "---",
    keywords: "separador linea divisor hr regla ---",
    applyText: ({ linePrefix }) => {
      const insert = linePrefix.trim() ? "\n---\n" : "---\n";
      return { insert, cursorOffset: insert.length };
    },
  },
  {
    id: "link",
    label: "Enlace a nota",
    hint: "[[nota]]",
    keywords: "enlace link wikilink nota referencia [[",
    applyText: () => ({ insert: "[[", cursorOffset: 2, reopenLinks: true }),
  },
];

/** Detecta si el cursor está escribiendo un comando `/` al inicio de línea o tras espacio. */
export function matchSlashTrigger(
  lineTextBeforeCursor: string,
  lineFromPos: number,
): { from: number; query: string; linePrefix: string } | null {
  const m = /(?:^|\s)\/([^\s/[\]`]*)$/.exec(lineTextBeforeCursor);
  if (!m) return null;
  const slashOffset = m.index + (m[0].startsWith("/") ? 0 : 1);
  const beforeSlash = lineTextBeforeCursor.slice(0, slashOffset);
  if (beforeSlash.lastIndexOf("[[") > beforeSlash.lastIndexOf("]]")) return null;
  let ticks = 0;
  for (let i = 0; i < beforeSlash.length; i++) if (beforeSlash[i] === "`") ticks++;
  if (ticks % 2 === 1) return null;
  return {
    from: lineFromPos + slashOffset,
    query: m[1],
    linePrefix: beforeSlash,
  };
}

/** Filtra y ordena los comandos `/` ignorando mayúsculas y tildes. */
export function filterSlashCommands(query: string): SlashCommand[] {
  const q = norm(query);
  if (!q) return [...SLASH_COMMANDS];
  const scored: { cmd: SlashCommand; rank: number }[] = [];
  for (const cmd of SLASH_COMMANDS) {
    const label = norm(cmd.label);
    const keywords = norm(cmd.keywords);
    const hint = norm(cmd.hint);
    if (label.startsWith(q)) scored.push({ cmd, rank: 0 });
    else if (label.includes(q)) scored.push({ cmd, rank: 1 });
    else if (keywords.includes(q) || hint.includes(q)) scored.push({ cmd, rank: 2 });
  }
  scored.sort((a, b) => a.rank - b.rank);
  return scored.map((s) => s.cmd);
}

const DELIMS = new Set(["*", "_", "~", "`", "[", "]"]);
interface DelimTok { text: string; s: number; e: number }

function runStartLeft(doc: string, pos: number): number {
  let i = pos;
  while (i > 0 && DELIMS.has(doc[i - 1])) i--;
  return i;
}

function runEndRight(doc: string, pos: number): number {
  let i = pos;
  while (i < doc.length && DELIMS.has(doc[i])) i++;
  return i;
}

/** Fichas de marcas justo a la izquierda de la selección, de la más cercana a la más lejana. */
function tokensLeft(doc: string, from: number): DelimTok[] {
  const start = runStartLeft(doc, from);
  const out: DelimTok[] = [];
  let i = from;
  while (i > start) {
    const ch = doc[i - 1];
    if (ch === "*" || ch === "_") {
      let j = i - 1;
      while (j > start && doc[j - 1] === ch) j--;
      const n = i - j;
      let pos = i;
      if (n % 2 === 1) { out.push({ text: ch, s: pos - 1, e: pos }); pos -= 1; }
      while (pos - 2 >= j) { out.push({ text: ch + ch, s: pos - 2, e: pos }); pos -= 2; }
      i = j;
    } else if (ch === "~") {
      let j = i - 1;
      while (j > start && doc[j - 1] === "~") j--;
      let pos = i;
      while (pos - 2 >= j) { out.push({ text: "~~", s: pos - 2, e: pos }); pos -= 2; }
      if (pos > j) out.push({ text: "~", s: j, e: j + 1 });
      i = j;
    } else if (ch === "`") {
      out.push({ text: "`", s: i - 1, e: i });
      i -= 1;
    } else if (ch === "[") {
      if (i - 2 >= start && doc[i - 2] === "[") { out.push({ text: "[[", s: i - 2, e: i }); i -= 2; } else i -= 1;
    } else if (ch === "]") {
      if (i - 2 >= start && doc[i - 2] === "]") { out.push({ text: "]]", s: i - 2, e: i }); i -= 2; } else i -= 1;
    } else i -= 1;
  }
  return out;
}

/** Fichas de marcas justo a la derecha de la selección, de la más cercana a la más lejana. */
function tokensRight(doc: string, to: number): DelimTok[] {
  const end = runEndRight(doc, to);
  const out: DelimTok[] = [];
  let i = to;
  while (i < end) {
    const ch = doc[i];
    if (ch === "*" || ch === "_") {
      let j = i;
      while (j < end && doc[j] === ch) j++;
      const n = j - i;
      let pos = i;
      if (n % 2 === 1) { out.push({ text: ch, s: pos, e: pos + 1 }); pos += 1; }
      while (pos + 2 <= j) { out.push({ text: ch + ch, s: pos, e: pos + 2 }); pos += 2; }
      i = j;
    } else if (ch === "~") {
      let j = i;
      while (j < end && doc[j] === "~") j++;
      let pos = i;
      while (pos + 2 <= j) { out.push({ text: "~~", s: pos, e: pos + 2 }); pos += 2; }
      if (pos < j) out.push({ text: "~", s: pos, e: pos + 1 });
      i = j;
    } else if (ch === "`") {
      out.push({ text: "`", s: i, e: i + 1 });
      i += 1;
    } else if (ch === "[") {
      if (i + 1 < end && doc[i + 1] === "[") { out.push({ text: "[[", s: i, e: i + 2 }); i += 2; } else i += 1;
    } else if (ch === "]") {
      if (i + 1 < end && doc[i + 1] === "]") { out.push({ text: "]]", s: i, e: i + 2 }); i += 2; } else i += 1;
    } else i += 1;
  }
  return out;
}

function countEdge(doc: string, pos: number, dir: -1 | 1, ch: string): number {
  let n = 0;
  while (pos >= 0 && pos < doc.length && doc[pos] === ch) {
    n++;
    pos += dir;
  }
  return n;
}

/** Envuelve o desenvuelve una selección (o el cursor) con marcas Markdown, incluso si hay otras dentro. */
function toggleInline(docText: string, selFrom: number, selTo: number, open: string, close: string): FormatEdit {
  const selected = docText.slice(selFrom, selTo);
  const openTok = tokensLeft(docText, selFrom).find((x) => x.text === open);
  const closeTok = tokensRight(docText, selTo).find((x) => x.text === close);
  if (openTok && closeTok) {
    const from = openTok.s;
    const to = closeTok.e;
    const inside = docText.slice(from, to);
    const insert = inside.slice(openTok.e - openTok.s, inside.length - (closeTok.e - closeTok.s));
    const delta = openTok.e - openTok.s;
    return { from, to, insert, anchor: selFrom - delta, head: selTo - delta };
  }
  if (
    selected.length >= open.length + close.length &&
    selected.startsWith(open) &&
    selected.endsWith(close) &&
    !(open === "*" && close === "*" && selected.startsWith("**") && selected.endsWith("**") && countEdge(selected, 0, 1, "*") % 2 === 0 && countEdge(selected, selected.length - 1, -1, "*") % 2 === 0)
  ) {
    const inner = selected.slice(open.length, selected.length - close.length);
    return { from: selFrom, to: selTo, insert: inner, anchor: selFrom, head: selFrom + inner.length };
  }
  return {
    from: selFrom,
    to: selTo,
    insert: `${open}${selected}${close}`,
    anchor: selFrom + open.length,
    head: selTo + open.length,
  };
}

/** Envuelve o desenvuelve una selección (o el cursor) con un marcador Markdown (`**` o `*`). */
export function toggleInlineWrap(
  docText: string,
  selFrom: number,
  selTo: number,
  marker: string,
): FormatEdit {
  return toggleInline(docText, selFrom, selTo, marker, marker);
}

/* ---------- formatos de línea ---------- */

function blockRange(doc: string, from: number, to: number): { start: number; end: number } {
  let probe = to;
  if (probe > from && doc[probe - 1] === "\n") probe -= 1;
  const prev = from > 0 ? doc.lastIndexOf("\n", from - 1) : -1;
  const start = prev < 0 ? 0 : prev + 1;
  const next = doc.indexOf("\n", probe);
  const end = next < 0 ? doc.length : next;
  return { start, end };
}

function lineEdit(doc: string, from: number, to: number, transform: (lines: string[]) => string[]): FormatEdit {
  const { start, end } = blockRange(doc, from, to);
  const oldText = doc.slice(start, end);
  const updated = transform(oldText.split("\n")).join("\n");
  const delta = updated.length - oldText.length;
  if (from === to) {
    return { from: start, to: end, insert: updated, anchor: from + delta, head: from + delta };
  }
  return { from: start, to: end, insert: updated, anchor: start, head: start + updated.length };
}

function headingLevel(line: string): number {
  const m = /^(#{1,6})(?:[ \t]|$)/.exec(line);
  return m ? m[1].length : 0;
}

function stripHeading(line: string): string {
  const level = headingLevel(line);
  if (!level) return line;
  return line.slice(level + (line[level] === " " || line[level] === "\t" ? 1 : 0));
}

function headingLines(doc: string, from: number, to: number, level: 0 | 1 | 2 | 3): FormatEdit {
  return lineEdit(doc, from, to, (lines) => {
    const allAt = level > 0 && lines.every((l) => headingLevel(l) === level);
    const target = level === 0 || allAt ? 0 : level;
    return lines.map((line) => {
      const rest = stripHeading(line);
      return target ? `${"#".repeat(target)} ${rest}` : rest;
    });
  });
}

interface TaskInfo { indent: string; checked: boolean; rest: string }
function parseTask(line: string): TaskInfo | null {
  const m = /^([ \t]*)[-*+][ \t]+\[([ xX])\](?:[ \t]+|$)/.exec(line);
  if (!m) return null;
  return { indent: m[1], checked: m[2].toLowerCase() === "x", rest: line.slice(m[0].length) };
}

interface BulletInfo { indent: string; rest: string }
function parseBullet(line: string): BulletInfo | null {
  const m = /^([ \t]*)[-*+][ \t]+(?=\S|$)/.exec(line);
  if (!m) return null;
  return { indent: m[1], rest: line.slice(m[0].length) };
}

function bulletLines(doc: string, from: number, to: number): FormatEdit {
  return lineEdit(doc, from, to, (lines) => {
    const allBullets = lines.every((l) => !parseTask(l) && parseBullet(l) !== null);
    return lines.map((line) => {
      const task = parseTask(line);
      const bullet = !task ? parseBullet(line) : null;
      if (allBullets && bullet) return `${bullet.indent}${bullet.rest}`;
      if (task) return `${task.indent}- ${task.rest}`;
      if (bullet) return `${bullet.indent}- ${bullet.rest}`;
      const indent = /^[ \t]*/.exec(line)?.[0] ?? "";
      return `${indent}- ${line.slice(indent.length)}`;
    });
  });
}

function todoLines(doc: string, from: number, to: number): FormatEdit {
  return lineEdit(doc, from, to, (lines) => {
    const allTasks = lines.every((l) => parseTask(l) !== null);
    return lines.map((line) => {
      const task = parseTask(line);
      if (allTasks && task) return `${task.indent}${task.rest}`;
      if (task) return `${task.indent}- [${task.checked ? "x" : " "}] ${task.rest}`;
      const bullet = parseBullet(line);
      if (bullet) return `${bullet.indent}- [ ] ${bullet.rest}`;
      const indent = /^[ \t]*/.exec(line)?.[0] ?? "";
      return `${indent}- [ ] ${line.slice(indent.length)}`;
    });
  });
}

function quotePrefix(line: string): { indent: string; rest: string } | null {
  const m = /^([ \t]*)>[ \t]?/.exec(line);
  if (!m) return null;
  return { indent: m[1], rest: line.slice(m[0].length) };
}

function quoteLines(doc: string, from: number, to: number): FormatEdit {
  return lineEdit(doc, from, to, (lines) => {
    const allQuoted = lines.every((l) => quotePrefix(l) !== null);
    return lines.map((line) => {
      const q = quotePrefix(line);
      if (allQuoted && q) return `${q.indent}${q.rest}`;
      if (q) return `${q.indent}> ${q.rest}`;
      const indent = /^[ \t]*/.exec(line)?.[0] ?? "";
      return `${indent}> ${line.slice(indent.length)}`;
    });
  });
}

/** Aplica un formato de la barra a la selección o línea actual y devuelve el cambio y la nueva selección. */
export function applyFormat(docText: string, selFrom: number, selTo: number, kind: FormatKind): FormatEdit {
  switch (kind) {
    case "bold": return toggleInlineWrap(docText, selFrom, selTo, "**");
    case "italic": return toggleInlineWrap(docText, selFrom, selTo, "*");
    case "code": return toggleInline(docText, selFrom, selTo, "`", "`");
    case "link": return toggleInline(docText, selFrom, selTo, "[[", "]]");
    case "h1": return headingLines(docText, selFrom, selTo, 1);
    case "h2": return headingLines(docText, selFrom, selTo, 2);
    case "h3": return headingLines(docText, selFrom, selTo, 3);
    case "plain": return headingLines(docText, selFrom, selTo, 0);
    case "bullet": return bulletLines(docText, selFrom, selTo);
    case "todo": return todoLines(docText, selFrom, selTo);
    case "quote": return quoteLines(docText, selFrom, selTo);
  }
}

/** Qué hace Intro en una línea con lista, casilla, numerada o cita: seguir con la marca o salir si está vacía. */
export function enterInMarkup(lineText: string): { exit: boolean; insert?: string } | null {
  const task = /^([ \t]*)([-*+])([ \t]+)\[[ xX]\](?:[ \t]+|$)/.exec(lineText);
  if (task) {
    if (lineText.slice(task[0].length).trim() === "") return { exit: true };
    return { exit: false, insert: `\n${task[1]}${task[2]} [ ] ` };
  }
  const bullet = /^([ \t]*)([-*+])([ \t]+)/.exec(lineText);
  if (bullet) {
    if (lineText.slice(bullet[0].length).trim() === "") return { exit: true };
    return { exit: false, insert: `\n${bullet[1]}${bullet[2]} ` };
  }
  const ordered = /^([ \t]*)(\d+)([.)])([ \t]+)/.exec(lineText);
  if (ordered) {
    if (lineText.slice(ordered[0].length).trim() === "") return { exit: true };
    return { exit: false, insert: `\n${ordered[1]}${Number(ordered[2]) + 1}${ordered[3]} ` };
  }
  const quote = /^([ \t]*)>[ \t]?/.exec(lineText);
  if (quote) {
    if (lineText.slice(quote[0].length).trim() === "") return { exit: true };
    return { exit: false, insert: `\n${quote[1]}> ` };
  }
  return null;
}

/** Marca o desmarca la casilla de una línea del cuerpo (lectura de notas). */
export function toggleTaskInBody(body: string, lineIndex: number, checked: boolean): string {
  const lines = body.split("\n");
  const line = lines[lineIndex];
  if (line === undefined) return body;
  const m = /^([ \t]*[-*+][ \t]+\[)( |x|X)(\])/.exec(line);
  if (!m) return body;
  lines[lineIndex] = line.slice(0, m[1].length) + (checked ? "x" : " ") + line.slice(m[1].length + m[2].length);
  return lines.join("\n");
}
