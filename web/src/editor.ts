// Editor Markdown (CodeMirror 6). Edita el CUERPO; el frontmatter se conserva intacto aparte.
import { acceptCompletion, autocompletion, closeBrackets, startCompletion, type CompletionContext } from "@codemirror/autocomplete";
import { applyFormat, enterInMarkup, filterSlashCommands, matchSlashTrigger, type FormatKind } from "./editor-commands.ts";
import { defaultKeymap, history, historyKeymap, indentWithTab, redo, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { Annotation, EditorState, Prec, RangeSetBuilder } from "@codemirror/state";
import { Decoration, type DecorationSet, drawSelection, EditorView, keymap, placeholder, ViewPlugin, WidgetType, type ViewUpdate } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import type { SyntaxNode } from "@lezer/common";
import { api, uploadNoteAttachment } from "./api.ts";
import { attachmentNameUrl, noteAttachmentUrl } from "./attachment-ui.ts";
import {
  attachmentAltFromName, attachmentKindFromName, markdownAttachmentLink, resolveRelativeNotePath, type AttachmentKind,
} from "../../src/core/attachment-links.ts";
import { clampCursor, type Cursor } from "./note-session.ts";

export { splitNote } from "./note-text.ts";

const highlight = HighlightStyle.define([
  { tag: t.heading1, class: "tok-h1" }, { tag: t.heading2, class: "tok-h2" }, { tag: t.heading3, class: "tok-h3" },
  { tag: [t.heading4, t.heading5, t.heading6], class: "tok-h4" },
  { tag: t.strong, fontWeight: "650" }, { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: t.link, class: "tok-link" }, { tag: t.url, class: "tok-url" },
  { tag: t.monospace, class: "tok-code" }, { tag: t.quote, class: "tok-quote" },
  { tag: [t.processingInstruction, t.contentSeparator], class: "tok-mark" },
]);

const wikiMark = Decoration.mark({ class: "cm-wikilink" });
const tagMark = Decoration.mark({ class: "cm-hashtag" });
const doneLine = Decoration.line({ class: "cm-task-done" });
const quoteLine = Decoration.line({ class: "cm-quote-line" });

const WIKI = /!?\[\[[^\]\n]+\]\]/g;
const TAG = /(?<![\p{L}\p{N}_/&#])#[\p{L}\p{N}_/-]*\p{L}[\p{L}\p{N}_/-]*/gu;

const decorate = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = this.build(view); }
    update(u: ViewUpdate) { if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view); }
    build(view: EditorView): DecorationSet {
      const b = new RangeSetBuilder<Decoration>();
      for (const { from, to } of view.visibleRanges) {
        const text = view.state.doc.sliceString(from, to);
        const found: { s: number; e: number; d: Decoration }[] = [];
        for (const m of text.matchAll(WIKI)) found.push({ s: from + m.index!, e: from + m.index! + m[0].length, d: wikiMark });
        for (const m of text.matchAll(TAG)) {
          // no marcar encabezados "# Título" (requieren espacio, ya excluido por la regex) ni dentro de enlaces
          const s = from + m.index!;
          if (!found.some((f) => s >= f.s && s < f.e)) found.push({ s, e: s + m[0].length, d: tagMark });
        }
        found.sort((a, c) => a.s - c.s);
        for (const f of found) b.add(f.s, f.e, f.d);
      }
      return b.finish();
    }
  },
  { decorations: (v) => v.decorations },
);

// Líneas de tarea completadas: tachadas y atenuadas (decoración de línea, rango aparte).
const doneLines = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = this.build(view); }
    update(u: ViewUpdate) { if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view); }
    build(view: EditorView): DecorationSet {
      const b = new RangeSetBuilder<Decoration>();
      for (const { from, to } of view.visibleRanges) {
        for (let pos = from; pos <= to; ) {
          const line = view.state.doc.lineAt(pos);
          if (/^\s*[-*+]\s+\[[xX]\]\s/.test(line.text)) b.add(line.from, line.from, doneLine);
          pos = line.to + 1;
        }
      }
      return b.finish();
    }
  },
  { decorations: (v) => v.decorations },
);

/** Casilla de la nota como casilla de verdad: un clic la marca o desmarca. */
class TaskWidget extends WidgetType {
  readonly pos: number;
  readonly checked: boolean;
  constructor(pos: number, checked: boolean) { super(); this.pos = pos; this.checked = checked; }
  eq(other: WidgetType): boolean {
    return other instanceof TaskWidget && other.pos === this.pos && other.checked === this.checked;
  }
  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "cm-task-widget";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "cm-task-box";
    input.checked = this.checked;
    input.setAttribute("aria-label", "Casilla de la nota");
    input.addEventListener("mousedown", (e) => e.preventDefault());
    input.addEventListener("click", (e) => {
      e.preventDefault();
      const next = !this.checked;
      input.checked = next;
      view.dispatch({ changes: { from: this.pos, to: this.pos + 3, insert: next ? "[x]" : "[ ]" } });
    });
    wrap.appendChild(input);
    return wrap;
  }
}

class BulletWidget extends WidgetType {
  eq(other: WidgetType): boolean { return other instanceof BulletWidget; }
  toDOM(): HTMLElement {
    const dot = document.createElement("span");
    dot.className = "cm-list-bullet";
    dot.textContent = "•";
    dot.setAttribute("aria-hidden", "true");
    return dot;
  }
}

/** Vista previa de una imagen o PDF enlazado dentro del editor (con texto alternativo). */
class AttachmentWidget extends WidgetType {
  readonly url: string;
  readonly alt: string;
  readonly kind: AttachmentKind;
  constructor(url: string, alt: string, kind: AttachmentKind) {
    super();
    this.url = url;
    this.alt = alt;
    this.kind = kind;
  }
  eq(other: WidgetType): boolean {
    return other instanceof AttachmentWidget && other.url === this.url && other.alt === this.alt && other.kind === this.kind;
  }
  toDOM(): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "cm-attachment-widget";
    wrap.setAttribute("data-kind", this.kind);
    if (this.kind === "pdf") {
      wrap.classList.add("cm-attachment-pdf");
      const link = document.createElement("a");
      link.href = this.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.title = this.alt;
      const badge = document.createElement("span");
      badge.className = "pdf-badge";
      badge.textContent = "PDF";
      badge.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.textContent = this.alt;
      link.append(badge, label);
      link.setAttribute("aria-label", `Abrir PDF: ${this.alt}`);
      wrap.append(link);
    } else {
      const img = document.createElement("img");
      img.src = this.url;
      img.alt = this.alt;
      img.title = this.alt;
      img.loading = "lazy";
      img.className = "cm-attachment-image";
      wrap.appendChild(img);
    }
    return wrap;
  }
}

/**
 * Opción «Sin símbolos»: las marcas se esconden con decoraciones de reemplazo y se ve la nota formateada;
 * en la línea del cursor se muestran en gris claro para poder editarlas.
 */
function buildPreview(view: EditorView, notePath = ""): DecorationSet {
  const state = view.state;
  const activeLines = new Set<number>();
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    const b = state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) activeLines.add(n);
    if (r.empty) activeLines.add(state.doc.lineAt(r.head).number);
  }
  const items: { from: number; to: number; value: Decoration }[] = [];
  const codeLines = new Set<number>();
  const tree = syntaxTree(state);
  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter(n) {
        if (n.name === "FencedCode" || n.name === "CodeBlock") {
          const a = state.doc.lineAt(n.from).number;
          const b = state.doc.lineAt(Math.max(n.from, n.to - 1)).number;
          for (let i = a; i <= b; i++) codeLines.add(i);
          return false;
        }
        if (activeLines.has(state.doc.lineAt(n.from).number)) return;
        if (n.name === "HeaderMark") {
          let end = n.to;
          while (end < state.doc.length) {
            const ch = state.doc.sliceString(end, end + 1);
            if (ch !== " " && ch !== "\t") break;
            end++;
          }
          if (end > n.from) items.push({ from: n.from, to: end, value: Decoration.replace({}) });
        } else if (n.name === "EmphasisMark" || n.name === "StrikethroughMark") {
          items.push({ from: n.from, to: n.to, value: Decoration.replace({}) });
        } else if (n.name === "CodeMark") {
          if (n.node.parent?.name === "InlineCode") items.push({ from: n.from, to: n.to, value: Decoration.replace({}) });
        }
      },
    });
  }
  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = state.doc.lineAt(pos);
      if (line.from > to) break;
      const inlineImages: { from: number; to: number; value: Decoration }[] = [];
      if (!codeLines.has(line.number) && !activeLines.has(line.number)) {
        for (const m of line.text.matchAll(/!\[([^\]\n]*)\]\(([^)\n]+)\)/g)) {
          const address = m[2]!.trim();
          const path = resolveRelativeNotePath(notePath, address);
          const kind = path ? attachmentKindFromName(path) : null;
          if (!path || !kind) continue;
          const start = line.from + m.index!;
          const end = start + m[0].length;
          const alt = m[1]!.trim() || attachmentAltFromName(path);
          inlineImages.push({ from: start, to: end, value: Decoration.replace({ widget: new AttachmentWidget(noteAttachmentUrl(notePath, address), alt, kind) }) });
        }
      }
      if (!codeLines.has(line.number)) {
        const quote = /^([ \t]*)>[ \t]?/.exec(line.text);
        if (quote) {
          items.push({ from: line.from, to: line.from, value: quoteLine });
          if (!activeLines.has(line.number)) {
            items.push({ from: line.from + quote[1].length, to: line.from + quote[0].length, value: Decoration.replace({}) });
          }
        }
        if (!activeLines.has(line.number)) {
          const task = /^([ \t]*)([-*+])([ \t]+)\[([ xX])\][ \t]*/.exec(line.text);
          if (task) {
            const start = line.from + task[1].length;
            const end = line.from + task[0].length;
            const markerPos = start + task[2].length + task[3].length;
            items.push({ from: start, to: end, value: Decoration.replace({ widget: new TaskWidget(markerPos, task[4].toLowerCase() === "x") }) });
          } else {
            const bullet = /^([ \t]*)([-*+])([ \t]+)/.exec(line.text);
            if (bullet) {
              items.push({
                from: line.from + bullet[1].length,
                to: line.from + bullet[0].length,
                value: Decoration.replace({ widget: new BulletWidget() }),
              });
            }
          }
        }
        for (const m of line.text.matchAll(WIKI)) {
          const start = line.from + m.index!;
          const end = start + m[0].length;
          const raw = m[0];
          const embed = raw.startsWith("!");
          const inner = raw.slice(embed ? 3 : 2, -2);
          const dest = inner.split("|")[0]!.trim();
          const kind = embed ? attachmentKindFromName(dest) : null;
          if (kind) {
            if (!activeLines.has(line.number)) {
              const alias = inner.split("|").slice(1).join("|").trim();
              const alt = alias && !/^\d+(?:x\d+)?$/.test(alias) ? alias : attachmentAltFromName(dest);
              inlineImages.push({ from: start, to: end, value: Decoration.replace({ widget: new AttachmentWidget(attachmentNameUrl(dest.replace(/^\/+/, "")), alt, kind) }) });
            }
            continue;
          }
          const openLen = embed ? 3 : 2;
          items.push({ from: start, to: start + openLen, value: Decoration.replace({}) });
          items.push({ from: end - 2, to: end, value: Decoration.replace({}) });
        }
      }
      items.push(...inlineImages);
      if (line.to >= state.doc.length) break;
      pos = line.to + 1;
    }
  }
  items.sort((a, b) => a.from - b.from || b.to - a.to);
  const kept: typeof items = [];
  let lastEnd = -1;
  for (const it of items) {
    if (it.to > it.from) {
      if (it.from < lastEnd) continue;
      lastEnd = it.to;
    }
    kept.push(it);
  }
  return Decoration.set(kept, true);
}

const livePreview = (notePath: string) => ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = buildPreview(view, notePath); }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || u.selectionSet) this.decorations = buildPreview(u.view, notePath);
    }
  },
  { decorations: (v) => v.decorations },
);

async function linkCompletions(ctx: CompletionContext) {
  const m = ctx.matchBefore(/\[\[[^\]\n]*/);
  if (!m || (m.from === m.to && !ctx.explicit)) return null;
  const q = m.text.slice(2);
  const items = await api<{ path: string; title: string; type: string }[]>("GET", `/api/suggest-links?q=${encodeURIComponent(q)}`);
  return {
    from: m.from + 2,
    filter: false,
    options: items.map((i) => ({
      label: i.title, detail: i.type === "note" ? "" : i.type, type: "text",
      apply: (view: EditorView, _c: unknown, from: number, to: number) => {
        const after = view.state.doc.sliceString(to, to + 2);
        const insert = i.title + (after === "]]" ? "" : "]]");
        view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length + (after === "]]" ? 2 : 0) } });
      },
    })),
  };
}

function slashCompletions(ctx: CompletionContext) {
  const line = ctx.state.doc.lineAt(ctx.pos);
  const trigger = matchSlashTrigger(line.text.slice(0, ctx.pos - line.from), line.from);
  if (!trigger) return null;
  const matches = filterSlashCommands(trigger.query);
  if (!matches.length) return null;
  return {
    from: trigger.from,
    filter: false,
    options: matches.map((cmd) => ({
      label: cmd.label,
      detail: cmd.hint,
      type: "keyword",
      apply: (view: EditorView, _c: unknown, from: number, to: number) => {
        const curLine = view.state.doc.lineAt(from);
        const linePrefix = curLine.text.slice(0, from - curLine.from);
        const { insert, cursorOffset, reopenLinks } = cmd.applyText({ linePrefix });
        view.dispatch({
          changes: { from, to, insert },
          selection: { anchor: from + cursorOffset },
        });
        if (reopenLinks) setTimeout(() => startCompletion(view), 0);
      },
    })),
  };
}

function formatCommand(kind: FormatKind) {
  return (view: EditorView): boolean => {
    const sel = view.state.selection.main;
    const res = applyFormat(view.state.doc.toString(), sel.from, sel.to, kind);
    view.dispatch({
      changes: { from: res.from, to: res.to, insert: res.insert },
      selection: { anchor: res.anchor, head: res.head },
      scrollIntoView: true,
    });
    return true;
  };
}

/** Intro sigue listas, casillas, numeradas y citas; en una vacía quita la marca y sale. */
function enterCommand(view: EditorView): boolean {
  const { head, empty } = view.state.selection.main;
  if (!empty) return false;
  let inCode = false;
  let node: SyntaxNode | null = syntaxTree(view.state).resolveInner(head, -1);
  while (node) {
    if (node.name === "FencedCode" || node.name === "CodeBlock") { inCode = true; break; }
    node = node.parent;
  }
  if (inCode) return false;
  const line = view.state.doc.lineAt(head);
  const res = enterInMarkup(line.text);
  if (!res) return false;
  const lead = /^[ \t]*(?:[-*+](?:[ \t]+\[[ xX]\])?|\d+[.)]|>)[ \t]*/.exec(line.text)?.[0].length ?? 0;
  if (head - line.from < lead) return false;
  if (res.exit) {
    view.dispatch({ changes: { from: line.from, to: line.to, insert: "" }, selection: { anchor: line.from }, userEvent: "input" });
    return true;
  }
  const insert = res.insert ?? "\n";
  view.dispatch({
    changes: { from: head, to: head, insert },
    selection: { anchor: head + insert.length },
    scrollIntoView: true,
    userEvent: "input",
  });
  return true;
}

export interface EditorHandle {
  getBody(): string;
  setBody(body: string): void;
  focus(): void;
  /** Selección actual (posiciones en el cuerpo). */
  getCursor(): Cursor;
  /** Vuelve a un punto (ajustado si el texto es más corto), lo enseña y pone el foco. */
  setCursor(c: Cursor): void;
  destroy(): void;
  format(kind: FormatKind): void;
  undo(): void;
  redo(): void;
}

const diskUpdate = Annotation.define<boolean>();

function filesFrom(data: DataTransfer | null): File[] {
  if (!data) return [];
  const direct = [...(data.files ?? [])];
  if (direct.length) return direct;
  const out: File[] = [];
  for (const item of [...(data.items ?? [])]) {
    if (item.kind !== "file") continue;
    const f = item.getAsFile();
    if (f) out.push(f);
  }
  return out;
}

const uploadErrorMessage = (e: unknown, name: string, offline: boolean): string => {
  if (offline) return `Sin conexión: no se pudo añadir «${name}». Se necesita conexión con el equipo donde está la bóveda.`;
  const msg = e instanceof Error ? e.message : String(e);
  if (/Failed to fetch|NetworkError|Load failed|fetch/i.test(msg)) return `Sin conexión: no se pudo añadir «${name}».`;
  return `No se pudo añadir «${name}»: ${msg || "error desconocido"}`;
};

export interface EditorHooks {
  onChange(): void;
  onFollow(target: string): void;
  onSave(): void;
  placeholder?: string;
  notePath?: string;
  onUploadStatus?(text: string | null, error?: boolean): void;
  /** La subida terminó bien pero la nota ya se cerró: avisa dónde quedó el archivo. */
  onUploadDetached?(saved: { path: string; name: string; kind: "image" | "pdf" }): void;
}

export function createEditor(
  parent: HTMLElement,
  initial: string,
  hooks: EditorHooks,
): EditorHandle {
  let destroyed = false;
  /** Enlace o casilla bajo el cursor: seguir enlace / alternar casilla. */
  const activate = (view: EditorView): boolean => {
    const { head } = view.state.selection.main;
    const line = view.state.doc.lineAt(head);
    for (const m of line.text.matchAll(/!?\[\[([^\]\n]+)\]\]/g)) {
      const s = line.from + m.index!, e = s + m[0].length;
      if (head >= s && head <= e) {
        hooks.onFollow(m[1].split("|")[0].split("#")[0].trim());
        return true;
      }
    }
    const cb = /^(\s*[-*+]\s+)\[( |x|X)\]/.exec(line.text);
    if (cb) {
      const pos = line.from + cb[1].length + 1;
      view.dispatch({ changes: { from: pos, to: pos + 1, insert: cb[2] === " " ? "x" : " " } });
      return true;
    }
    return false;
  };

  const notePath = hooks.notePath ?? "";
  const pendingAnchors = new Set<{ pos: number }>();
  const handleFiles = async (files: File[], position: number): Promise<void> => {
    if (!files.length || destroyed) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      hooks.onUploadStatus?.(uploadErrorMessage(new Error("offline"), files.map((f) => f.name || "adjunto").join(", "), true), true);
      return;
    }
    const anchor = { pos: Math.max(0, Math.min(position, view.state.doc.length)) };
    pendingAnchors.add(anchor);
    let errors = 0;
    let lastError = "";
    try {
      for (const [index, file] of files.entries()) {
        if (destroyed) return;
        const name = file.name || "Imagen pegada";
        hooks.onUploadStatus?.(files.length > 1 ? `Subiendo «${name}» (${index + 1} de ${files.length})…` : `Subiendo «${name}»…`);
        try {
          const saved = await uploadNoteAttachment(file, name);
          if (destroyed) {
            hooks.onUploadDetached?.(saved);
            return;
          }
          const alt = attachmentAltFromName(saved.name);
          const md = markdownAttachmentLink(notePath, saved.path, alt);
          const insertAt = Math.max(0, Math.min(anchor.pos, view.state.doc.length));
          const sel = view.state.selection.main;
          const keepCursor = sel.empty && sel.head === insertAt;
          view.dispatch({
            changes: { from: insertAt, insert: md },
            ...(keepCursor ? { selection: { anchor: insertAt + md.length }, scrollIntoView: true } : {}),
            userEvent: "input",
          });
        } catch (e) {
          errors++;
          const offline = (typeof navigator !== "undefined" && navigator.onLine === false) || /Failed to fetch|NetworkError|Load failed/i.test(e instanceof Error ? e.message : String(e));
          lastError = uploadErrorMessage(e, name, offline);
          hooks.onUploadStatus?.(lastError, true);
        }
      }
    } finally {
      pendingAnchors.delete(anchor);
    }
    if (!destroyed && !errors) hooks.onUploadStatus?.(null);
    else if (!destroyed && errors) hooks.onUploadStatus?.(lastError, true);
  };
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: initial,
      extensions: [
        placeholder(hooks.placeholder ?? "Escribe aquí…"), history(), drawSelection(), closeBrackets(), EditorView.lineWrapping,
        markdown(), syntaxHighlighting(highlight), decorate, doneLines, livePreview(notePath),
        autocompletion({ override: [linkCompletions, slashCompletions], icons: false, interactionDelay: 0 }),
        Prec.highest(keymap.of([
          { key: "Enter", run: enterCommand },
        ])),
        keymap.of([
          { key: "Mod-b", run: formatCommand("bold") },
          { key: "Mod-i", run: formatCommand("italic") },
          { key: "Mod-Enter", run: activate },
          { key: "Mod-s", run: () => { hooks.onSave(); return true; } },
          { key: "Tab", run: acceptCompletion },
          indentWithTab, ...defaultKeymap, ...historyKeymap,
        ]),
        EditorView.updateListener.of((u) => {
          for (const tr of u.transactions) {
            if (!tr.docChanged) continue;
            for (const anchor of pendingAnchors) anchor.pos = tr.changes.mapPos(anchor.pos, 1);
          }
          if (u.transactions.some((tr) => tr.docChanged && !tr.annotation(diskUpdate))) hooks.onChange();
        }),
        EditorView.domEventHandlers({
          click(e, v) {
            if (!(e.ctrlKey || e.metaKey)) return false;
            const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
            if (pos === null) return false;
            v.dispatch({ selection: { anchor: pos } });
            return activate(v);
          },
          paste(e, v) {
            // Si el portapapeles trae texto (Excel, Word, web), se pega el texto como siempre; no se pierde por una imagen.
            const plain = (() => { try { return e.clipboardData?.getData("text/plain") ?? ""; } catch { return ""; } })();
            if (plain !== "") return false;
            const files = filesFrom(e.clipboardData);
            if (!files.length) return false;
            e.preventDefault();
            e.stopPropagation();
            void handleFiles(files, v.state.selection.main.head);
            return true;
          },
          drop(e, v) {
            const files = filesFrom(e.dataTransfer);
            v.dom.classList.remove("cm-dropping");
            if (!files.length) return false;
            e.preventDefault();
            e.stopPropagation();
            const pos = v.posAtCoords({ x: e.clientX, y: e.clientY }) ?? v.state.selection.main.head;
            v.dispatch({ selection: { anchor: pos } });
            void handleFiles(files, pos);
            return true;
          },
          dragover(e, v) {
            if (!e.dataTransfer?.types.includes("Files")) return false;
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
            v.dom.classList.add("cm-dropping");
            return true;
          },
          dragleave(e, v) {
            v.dom.classList.remove("cm-dropping");
            return false;
          },
        }),
        EditorView.contentAttributes.of({ "aria-label": "Editor de nota", spellcheck: "true", lang: "es" }),
      ],
    }),
  });
  return {
    getBody: () => view.state.doc.toString(),
    setBody: (body) => view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: body },
      annotations: diskUpdate.of(true),
    }),
    focus: () => view.focus(),
    getCursor: () => ({ anchor: view.state.selection.main.anchor, head: view.state.selection.main.head }),
    setCursor: (c) => {
      const { anchor, head } = clampCursor(c, view.state.doc.length);
      view.dispatch({ selection: { anchor, head }, scrollIntoView: true });
      view.focus();
    },
    destroy: () => { destroyed = true; view.destroy(); },
    format: (kind) => {
      formatCommand(kind)(view);
      view.focus();
    },
    undo: () => { undo(view); view.focus(); },
    redo: () => { redo(view); view.focus(); },
  };
}
