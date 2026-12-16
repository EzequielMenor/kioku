// Texto de la ficha: un vistazo a la nota, no la nota entera.
const MAX = 900;

/** Quita el título repetido, pinta las casillas como ☐/☑ y corta por un salto de línea si es larga. */
export function previewText(body: string, title: string): string {
  let text = body.trim();
  const first = /^#{1,6}\s+(.+?)\s*(?:\n|$)/.exec(text);
  if (first && first[1].trim().toLowerCase() === title.trim().toLowerCase()) text = text.slice(first[0].length).trim();
  text = text.replace(/^(\s*)[-*+]\s+\[( |x|X)\]\s+/gm, (_m, pad: string, mark: string) => `${pad}- ${mark === " " ? "☐" : "☑"} `);
  if (text.length <= MAX) return text;
  const cut = text.lastIndexOf("\n", MAX);
  return `${text.slice(0, cut > MAX / 2 ? cut : MAX).trimEnd()}\n\n…`;
}
