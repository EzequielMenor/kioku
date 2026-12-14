// Pinta las respuestas de Kio con formato (listas, negrita, código, [[notas]]) a partir de chat-markdown.ts.
import type { ComponentChildren } from "preact";
import { api } from "./api.ts";
import { parseChatMarkdown, parseInline, type Inline } from "./chat-markdown.ts";

const notePath = (p: string) => `#/nota/${p.split("/").map(encodeURIComponent).join("/")}`;
const looksLikeNote = (s: string) => /^[^\s`][^`\n]*\.md$/.test(s);

/** [[Nota]] se resuelve al pulsar, como en el editor; si no existe, no navega. */
async function openWiki(target: string) {
  const r = await api<{ path: string | null }>("GET", `/api/resolve?q=${encodeURIComponent(target)}`).catch(() => ({ path: null }));
  if (r.path) location.hash = notePath(r.path).slice(1);
}

function Inlines({ parts }: { parts: Inline[] }) {
  return (
    <>
      {parts.map((p, i) => {
        switch (p.t) {
          case "strong": return <strong key={i}>{p.text}</strong>;
          case "em": return <em key={i}>{p.text}</em>;
          // Una ruta de nota entre comillas invertidas se vuelve enlace: es lo que más citan los modelos.
          case "code": return looksLikeNote(p.text) ? <a key={i} class="chat-note" href={notePath(p.text)}>{p.text.replace(/\.md$/, "").split("/").pop()}</a> : <code key={i}>{p.text}</code>;
          case "link": return <a key={i} href={p.href} target="_blank" rel="noopener noreferrer">{p.text}</a>;
          case "wiki": return <a key={i} class="chat-note" href="#" onClick={(e) => { e.preventDefault(); void openWiki(p.target); }}>{p.text}</a>;
          default: return p.text;
        }
      })}
    </>
  );
}

/** Texto plano de usuario: sin formato. Respuesta de Kio: markdown. */
export function ChatText({ text, markdown }: { text: string; markdown: boolean }) {
  if (!markdown) return <div class="btext">{text}</div>;
  const out: ComponentChildren[] = parseChatMarkdown(text).map((b, i) => {
    switch (b.t) {
      case "p": return <p key={i}>{b.lines.map((l, j) => <>{j > 0 && <br />}<Inlines parts={l} /></>)}</p>;
      case "h": return <p key={i} class="chat-h"><Inlines parts={b.text} /></p>;
      case "ul": return <ul key={i}>{b.items.map((it, j) => <li key={j}><Inlines parts={it} /></li>)}</ul>;
      case "ol": return <ol key={i}>{b.items.map((it, j) => <li key={j}><Inlines parts={it} /></li>)}</ol>;
      case "pre": return <pre key={i}><code>{b.text}</code></pre>;
    }
  });
  return <div class="btext md">{out}</div>;
}

export { parseInline };
