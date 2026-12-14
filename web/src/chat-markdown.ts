// Markdown mínimo para las respuestas de Kio: solo lo que usan los modelos (párrafos, listas, títulos, código,
// negrita, cursiva, enlaces y [[notas]]). Devuelve una estructura de datos: se pinta con nodos, nunca con innerHTML.

export type Inline =
  | { t: "text"; text: string }
  | { t: "strong"; text: string }
  | { t: "em"; text: string }
  | { t: "code"; text: string }
  | { t: "link"; href: string; text: string }
  | { t: "wiki"; target: string; text: string };

export type Block =
  | { t: "p"; lines: Inline[][] }
  | { t: "h"; level: number; text: Inline[] }
  | { t: "ul"; items: Inline[][] }
  | { t: "ol"; items: Inline[][] }
  | { t: "pre"; text: string };

const INLINE = /\*\*([^*]+)\*\*|`([^`]+)`|\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|\[([^\]]+)\]\(([^)\s]+)\)|(?<![\w*])[*_]([^*_\s][^*_]*?)[*_](?![\w*])/g;

export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  const text = (s: string) => {
    if (!s) return;
    const last = out.at(-1);
    if (last?.t === "text") last.text += s; else out.push({ t: "text", text: s });
  };
  let at = 0;
  for (const m of src.matchAll(INLINE)) {
    text(src.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[1] !== undefined) out.push({ t: "strong", text: m[1] });
    else if (m[2] !== undefined) out.push({ t: "code", text: m[2] });
    else if (m[3] !== undefined) out.push({ t: "wiki", target: m[3].trim(), text: (m[4] ?? m[3]).trim() });
    else if (m[5] !== undefined) {
      if (/^https?:\/\//i.test(m[6])) out.push({ t: "link", href: m[6], text: m[5] });
      else text(m[5]); // solo http(s): nada de javascript: ni rutas raras
    } else out.push({ t: "em", text: m[7] });
  }
  text(src.slice(at));
  return out;
}

export function parseChatMarkdown(src: string): Block[] {
  const blocks: Block[] = [];
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    if (line.trimStart().startsWith("```")) {
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].trimStart().startsWith("```"); i++) body.push(lines[i]);
      blocks.push({ t: "pre", text: body.join("\n") });
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) { blocks.push({ t: "h", level: h[1].length, text: parseInline(h[2]) }); continue; }
    const kind = /^\s*[-*•]\s+/.test(line) ? "ul" : /^\s*\d+[.)]\s+/.test(line) ? "ol" : null;
    if (kind) {
      const items: Inline[][] = [];
      const re = kind === "ul" ? /^\s*[-*•]\s+/ : /^\s*\d+[.)]\s+/;
      for (; i < lines.length && re.test(lines[i]); i++) items.push(parseInline(lines[i].replace(re, "")));
      i--;
      blocks.push({ t: kind, items });
      continue;
    }
    const para: Inline[][] = [];
    for (; i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\s*[-*•]\s|\s*\d+[.)]\s|\s*```)/.test(lines[i]); i++) para.push(parseInline(lines[i]));
    i--;
    blocks.push({ t: "p", lines: para });
  }
  return blocks;
}
