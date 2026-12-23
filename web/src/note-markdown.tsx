import { GFM, parser as commonmark } from "@lezer/markdown";
import { Fragment, type ComponentChildren } from "preact";
import { useMemo, useRef } from "preact/hooks";
import { api } from "./api.ts";
import { attachmentNameUrl, noteAttachmentUrl } from "./attachment-ui.ts";
import { attachmentAltFromName, attachmentKindFromName, resolveRelativeNotePath } from "../../src/core/attachment-links.ts";
import { askConfirm } from "./dialogs.tsx";

const parser = commonmark.configure([GFM, {
  defineNodes: ["WikiLink"],
  parseInline: [{
    name: "WikiLink",
    before: "Link",
    parse(cx, next, pos) {
      const embed = next === 33; // !
      if (embed) {
        if (cx.char(pos + 1) !== 91 || cx.char(pos + 2) !== 91 || cx.hasOpenLink) return -1;
      } else if (next !== 91 || cx.char(pos + 1) !== 91 || cx.hasOpenLink) return -1;
      const match = /^(!?)\[\[([^\]\n]+)\]\]/.exec(cx.slice(pos, cx.end));
      return match ? cx.addElement(cx.elt("WikiLink", pos, pos + match[0].length)) : -1;
    },
  }],
}]);

type MarkdownNode = ReturnType<typeof parser.parse>["topNode"];

function childrenOf(node: MarkdownNode): MarkdownNode[] {
  const children: MarkdownNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) children.push(child);
  return children;
}

function decodeEntity(entity: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", copy: "©", hellip: "…" };
  if (entity[1] !== "#") return named[entity.slice(1, -1)] ?? entity;
  const hex = entity[2]?.toLowerCase() === "x";
  const code = Number.parseInt(entity.slice(hex ? 3 : 2, -1), hex ? 16 : 10);
  return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "�";
}

function safeUrl(url: string, image = false): string | undefined {
  try {
    const protocol = new URL(url).protocol;
    if (protocol === "https:" || protocol === "http:" || (!image && protocol === "mailto:")) return url;
  } catch { /* Enlaces relativos a la bóveda se resuelven por separado. */ }
}

function AttachmentPreview({ url, alt, kind }: { url: string; alt: string; kind: "image" | "pdf" }) {
  if (kind === "pdf") {
    return (
      <div class="note-attachment note-pdf">
        <iframe class="pdf-preview" src={url} title={alt} loading="lazy"></iframe>
        <a href={url} target="_blank" rel="noopener noreferrer"><span class="pdf-badge" aria-hidden="true">PDF</span>{alt}</a>
      </div>
    );
  }
  return <img class="note-image" src={url} alt={alt} loading="lazy" />;
}

function renderNote(body: string, notePath: string, follow: (target: string) => void, onToggleTask?: (line: number, checked: boolean) => void): ComponentChildren {
  const root = parser.parse(body).topNode;
  const text = (node: MarkdownNode) => body.slice(node.from, node.to);
  const labelKey = (label: string) => label.replace(/^\[|\]$/g, "").trim().replace(/\s+/g, " ").toLowerCase();
  const references = new Map<string, MarkdownNode>();
  const collectReferences = (node: MarkdownNode) => {
    if (node.name === "LinkReference") {
      const label = node.getChild("LinkLabel");
      if (label && !references.has(labelKey(text(label)))) references.set(labelKey(text(label)), node);
    } else childrenOf(node).forEach(collectReferences);
  };
  collectReferences(root);

  const blocks = (node: MarkdownNode) => childrenOf(node).map((child) => <Fragment key={child.from}>{render(child)}</Fragment>);
  const inline = (node: MarkdownNode, end = node.to, insideLink = false) => {
    const out: ComponentChildren[] = [];
    let pos = node.from;
    for (const child of childrenOf(node)) {
      if (child.from >= end) break;
      out.push(body.slice(pos, child.from), <Fragment key={child.from}>{render(child, insideLink)}</Fragment>);
      pos = child.to;
    }
    out.push(body.slice(pos, end));
    return out;
  };
  const noteLink = (target: string, label: ComponentChildren) => (
    <a href="#" onClick={(event) => { event.preventDefault(); if (target) follow(target); }}>{label}</a>
  );
  const link = (node: MarkdownNode, image = false) => {
    const marks = node.getChildren("LinkMark");
    const end = marks[1]?.from ?? node.to;
    const alt = body.slice(marks[0]?.to ?? node.from, end);
    const label = node.getChild("LinkLabel");
    const reference = references.get(labelKey(label ? text(label) : alt));
    const url = node.getChildren("URL").find((child) => child.from > end) ?? reference?.getChild("URL");
    if (!url) return text(node);
    const address = text(url).replace(/^<|>$/g, "");
    const href = safeUrl(address, image);
    if (image) {
      if (href) return <img src={href} alt={alt} loading="lazy" referrerPolicy="no-referrer" />;
      const path = resolveRelativeNotePath(notePath, address);
      const kind = path ? attachmentKindFromName(path) : null;
      if (path && kind) return <AttachmentPreview url={noteAttachmentUrl(notePath, address)} alt={alt.trim() || attachmentAltFromName(path)} kind={kind} />;
      return alt;
    }
    const contents = inline(node, end, true);
    if (href) return <a href={href} target="_blank" rel="noopener noreferrer">{contents}</a>;
    if (address.startsWith("#")) return noteLink(address, contents);
    if (/\.md(?:#.*)?$/i.test(address) && !/^[a-z][a-z\d+.-]*:|^\/\//i.test(address)) {
      let target = address.split("#")[0];
      try { target = decodeURIComponent(target); } catch { /* Ruta con % literal. */ }
      return noteLink(target, contents);
    }
    return contents;
  };
  function render(node: MarkdownNode, insideLink = false): ComponentChildren {
    const heading = /^(?:ATX|Setext)Heading([1-6])$/.exec(node.name);
    if (heading) {
      const Heading = `h${heading[1]}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
      return <Heading>{inline(node)}</Heading>;
    }
    switch (node.name) {
      case "Paragraph": return <p>{inline(node)}</p>;
      case "StrongEmphasis": return <strong>{inline(node, node.to, insideLink)}</strong>;
      case "Emphasis": return <em>{inline(node, node.to, insideLink)}</em>;
      case "Strikethrough": return <del>{inline(node, node.to, insideLink)}</del>;
      case "Blockquote": return <blockquote>{blocks(node)}</blockquote>;
      case "BulletList": return <ul>{blocks(node)}</ul>;
      case "OrderedList": return <ol start={Number.parseInt(text(node), 10)}>{blocks(node)}</ol>;
      case "ListItem": return <li>{blocks(node)}</li>;
      case "Task": return <span class="note-check">{inline(node)}</span>;
      case "TaskMarker": {
        const checked = /x/i.test(text(node));
        if (!onToggleTask) return <input type="checkbox" checked={checked} disabled aria-label="Casilla de la nota" />;
        const lineIndex = body.slice(0, node.from).split("\n").length - 1;
        return <input type="checkbox" checked={checked} onChange={(e) => onToggleTask(lineIndex, e.currentTarget.checked)} aria-label="Casilla de la nota" />;
      }
      case "FencedCode": case "CodeBlock": return <pre><code>{node.getChildren("CodeText").map(text).join("\n")}</code></pre>;
      case "InlineCode": {
        const [open, close] = node.getChildren("CodeMark");
        const code = body.slice(open.to, close.from).replace(/\r?\n/g, " ");
        return <code>{/^ .* $/.test(code) && code.trim() ? code.slice(1, -1) : code}</code>;
      }
      case "HorizontalRule": return <hr />;
      case "HardBreak": return <br />;
      case "Table": {
        const header = node.getChild("TableHeader");
        return <div class="note-table"><table>
          {header && <thead><tr>{header.getChildren("TableCell").map((cell) => <th key={cell.from} scope="col">{inline(cell)}</th>)}</tr></thead>}
          <tbody>{node.getChildren("TableRow").map((row) => <tr key={row.from}>{row.getChildren("TableCell").map((cell) => <td key={cell.from}>{inline(cell)}</td>)}</tr>)}</tbody>
        </table></div>;
      }
      case "Link": return link(node);
      case "Image": return link(node, true);
      case "Autolink": {
        const url = node.getChild("URL");
        return url ? render(url, insideLink) : text(node);
      }
      case "URL": {
        const address = text(node);
        const href = safeUrl(address);
        return href && !insideLink ? <a href={href} target="_blank" rel="noopener noreferrer">{address}</a> : address;
      }
      case "WikiLink": {
        const raw = text(node);
        const embed = raw.startsWith("!");
        const inner = raw.slice(embed ? 3 : 2, -2);
        const [target, alias] = inner.split("|");
        const destination = target.trim();
        const clean = destination.startsWith("#") ? destination : destination.split("#")[0].trim();
        const kind = embed ? attachmentKindFromName(clean) : null;
        if (embed && kind) {
          const cleanName = clean.replace(/^\/+/, "");
          const aliasText = alias?.trim();
          const alt = aliasText && !/^\d+(?:x\d+)?$/.test(aliasText) ? aliasText : attachmentAltFromName(clean);
          return <AttachmentPreview url={attachmentNameUrl(cleanName)} alt={alt} kind={kind} />;
        }
        if (embed) return <Fragment><span>!</span>{noteLink(clean, alias?.trim() || destination)}</Fragment>;
        return noteLink(clean, alias?.trim() || destination);
      }
      case "Escape": return text(node).slice(1);
      case "Entity": return decodeEntity(text(node));
      case "HeaderMark": case "ListMark": case "QuoteMark": case "EmphasisMark":
      case "StrikethroughMark": case "LinkMark": case "LinkReference": return null;
      default: return text(node);
    }
  }
  return blocks(root);
}

/** Sigue un enlace a nota: si existe la abre; si no, ofrece crearla como en el editor. */
export async function followNoteTarget(target: string, go: (route: string) => void): Promise<void> {
  const result = await api<{ path: string | null }>("GET", `/api/resolve?q=${encodeURIComponent(target)}`).catch(() => null);
  if (result?.path) { go(`/nota/${result.path}`); return; }
  if (result && await askConfirm({ title: `«${target}» no existe`, body: "¿Quieres crear esa nota?", confirm: "Crear" })) {
    const n = await api<{ path: string }>("POST", "/api/note/create", { title: target, type: "note" });
    go(`/nota/${n.path}`);
  }
}

export function NoteMarkdown({ body, notePath, go, onToggleTask }: { body: string; notePath: string; go(route: string): void; onToggleTask?(line: number, checked: boolean): void }) {
  const article = useRef<HTMLElement>(null);
  const rendered = useMemo(() => renderNote(body, notePath, async (target) => {
    if (target.startsWith("#")) {
      let label = target.slice(1);
      try { label = decodeURIComponent(label); } catch { /* Encabezado con % literal. */ }
      const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, "-");
      Array.from(article.current?.querySelectorAll("h1, h2, h3, h4, h5, h6") ?? [])
        .find((heading) => normalize(heading.textContent ?? "") === normalize(label))?.scrollIntoView();
      return;
    }
    await followNoteTarget(target, go);
  }, onToggleTask), [body, notePath, go, onToggleTask]);
  return <article ref={article} class="note-reading" aria-label="Contenido de la nota">{body.trim() ? rendered : <p class="muted">Nota vacía.</p>}</article>;
}
