import { Fragment } from "preact";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import { api, ApiError } from "./api.ts";
import { createEditor, splitNote, type EditorHandle } from "./editor.ts";
import { toggleTaskInBody, type FormatKind } from "./editor-commands.ts";
import { useApi, encodeRoute } from "./hooks.ts";
import type { NoteInfo, TaskStatus } from "./types.ts";
import { priorityLabel } from "./priority.ts";
import { taskStatusLabel } from "./task-views.tsx";
import { RowMenu } from "./row-menu.tsx";
import { isMobile } from "./role.ts";

import { loadMutations, persistDraft, readDraft, submitMutation, deleteNote as deleteOffline, flushEditsFor } from "./offline/runtime.ts";
import { trashNote, type TrashGuard, type TrashSay } from "./trash.ts";
import type { StoredMutation } from "./offline/store.ts";
import { backFallback, navBack, navPrevious, navRename, navReplace, routeLabel } from "./nav-history.ts";
import { editingCursor, forgetEditing, moveEditing, rememberEditing } from "./note-session.ts";
import { isKioJournal, isUntitledPath, titleFromBody, needsTitleHeading } from "./notes-model.ts";
import { sendToKio } from "./assistant.tsx";
import { MOD } from "./keys.ts";
import { KIO_NOTE_ACTIONS, kioNotePrompt, type KioNoteAction } from "./kio-actions.ts";
import { followNoteTarget, NoteMarkdown } from "./note-markdown.tsx";

type SaveState = "saved" | "dirty" | "saving" | "conflict" | "error";

const SAVE_LABEL: Record<SaveState, string> = {
  saved: "Guardado", dirty: "Sin guardar…", saving: "Guardando…", conflict: "Conflicto", error: "Error al guardar",
};

// Se escriben a mano las notas, los recursos y el diario; tareas, proyectos y lo demás se consulta y lo cambia Kio.
const WRITABLE_TYPES = new Set(["note", "resource", "journal"]);

function canWriteNote(info: NoteInfo, path: string): boolean {
  return isUntitledPath(path) || WRITABLE_TYPES.has(info.note?.type ?? "");
}

// Claves que el panel no enseña como propiedades libres: son del sistema o ya tienen su sitio.
const SYSTEM_PROPS = new Set(["id", "type", "created", "title", "tags", "aliases", "icon", "parked", "done_at"]);
const TYPED_PROPS: Record<string, string[]> = { task: ["status", "due", "priority", "project"], project: ["status"] };
const isScalar = (v: unknown) => ["string", "number", "boolean"].includes(typeof v) || v instanceof Date;
const asText = (v: unknown) => (Array.isArray(v) ? v.join(", ") : v === null || v === undefined ? "" : String(v));

function splitPathParts(rel: string): { folder: string; base: string } {
  const norm = rel.replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/");
  return {
    folder: idx >= 0 ? norm.slice(0, idx) : "",
    base: (idx >= 0 ? norm.slice(idx + 1) : norm).replace(/\.md$/i, ""),
  };
}

function cleanSlugName(title: string): string {
  const s = title.replace(/[<>:"/\\|?*\x00-\x1f]/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+|\.+$/g, "").slice(0, 80).trim();
  return s || "Sin título";
}

/** Renombra una nota «Sin título»; si el título ya existe prueba «-2», «-3»… sin pisar nunca otra nota. */
async function renameUntitled(path: string, title: string, hash: string): Promise<boolean> {
  for (let attempt = 1; attempt < 1000; attempt++) {
    const candidate = attempt === 1 ? title : `${title}-${attempt}`;
    try {
      const res = await api<{ path?: string }>("POST", "/api/note/rename", { path, title: candidate, fileName: cleanSlugName(candidate), hash });
      if (res?.path && res.path !== path) { navRename(`/nota/${path}`, `/nota/${res.path}`); moveEditing(path, res.path); }
      return true;
    } catch (e) {
      if (e instanceof ApiError && (e.code === "exists" || (e.status === 409 && /Ya existe/i.test(e.message)))) continue;
      return false;
    }
  }
  return false;
}

/**
 * Al salir de una nota «Sin título» en el móvil: la nombra con su primera línea o la envía a la papelera si quedó vacía.
 * Primero espera a la cola offline; sin red no toca nada y deja el texto en el borrador y la operación pendiente.
 */
async function finishUntitledMobile(path: string, body: string, fallbackHash: string): Promise<void> {
  const ops = await flushEditsFor(path);
  if (ops.some((o) => o.state === "conflict" || o.state === "failed")) return;
  if (body.trim() !== "") {
    if (ops.some((o) => o.state !== "applied")) return;
    const title = titleFromBody(body);
    if (!title) return;
    const cur = await api<NoteInfo>("GET", `/api/note?path=${encodeURIComponent(path)}`);
    await renameUntitled(path, title, cur.hash);
    return;
  }
  if (ops.some((o) => o.state === "pending")) {
    // Sin red: el borrado se encola detrás de la edición pendiente y se rebasa cuando se sincroniza.
    await deleteOffline(path, fallbackHash);
    navRename(`/nota/${path}`, "/notas");
    forgetEditing(path);
    return;
  }
  let hash = fallbackHash;
  try { hash = (await api<NoteInfo>("GET", `/api/note?path=${encodeURIComponent(path)}`)).hash; } catch { /* sin red: se usa la última conocida */ }
  await deleteOffline(path, hash);
  navRename(`/nota/${path}`, "/notas");
  forgetEditing(path);
}

function RenameModal({
  path, title: initialTitle, type, onClose, onSubmit,
}: {
  path: string;
  title: string;
  type: string;
  onClose(): void;
  onSubmit(payload: { title?: string; fileName?: string; folder?: string }): Promise<void>;
}) {
  const { folder: curFolder, base: curBase } = splitPathParts(path);
  const [title, setTitle] = useState(initialTitle);
  const [syncFile, setSyncFile] = useState(() => curBase.toLowerCase() === cleanSlugName(initialTitle).toLowerCase());
  const [fileName, setFileName] = useState(curBase);
  const [folder, setFolder] = useState(curFolder);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const effectiveFile = syncFile ? cleanSlugName(title) : fileName.replace(/\.md$/i, "").trim();
  const cleanFolder = folder.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const previewPath = cleanFolder ? `${cleanFolder}/${effectiveFile || "…"}.md` : `${effectiveFile || "…"}.md`;

  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      if (!busy) onClose();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const saveRename = async (e: Event) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) { setErr("El título no puede estar vacío"); return; }
    if (!effectiveFile) { setErr("El nombre de archivo no puede estar vacío"); return; }
    setBusy(true);
    setErr(null);
    try {
      const payload: { title?: string; fileName?: string; folder?: string } = {};
      if (cleanTitle !== initialTitle) payload.title = cleanTitle;
      if (effectiveFile !== curBase) payload.fileName = effectiveFile;
      if (cleanFolder !== curFolder) payload.folder = cleanFolder;
      await onSubmit(payload);
      onClose();
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <form class="modal dialog" role="dialog" aria-modal="true" aria-label="Renombrar o mover nota" onSubmit={(e) => void saveRename(e)}>
        <h2>Renombrar o mover</h2>
        {err && <div class="banner warn" role="alert">{err}</div>}
        <label class="field-lbl">Título
          <input autofocus value={title} onInput={(e) => {
            const next = e.currentTarget.value;
            setTitle(next);
            if (syncFile) setFileName(cleanSlugName(next));
          }} />
        </label>
        <label class="field-lbl">Nombre de archivo (.md)
          <input value={syncFile ? cleanSlugName(title) : fileName} onInput={(e) => { setSyncFile(false); setFileName(e.currentTarget.value); }} />
        </label>
        <label class="check muted small">
          <input type="checkbox" checked={syncFile} onChange={(e) => {
            const on = e.currentTarget.checked;
            setSyncFile(on);
            if (on) setFileName(cleanSlugName(title));
          }} />
          Mantener el archivo sincronizado con el título
        </label>
        {type !== "journal" && (
          <label class="field-lbl">Carpeta
            <input list="kioku-note-folders" value={folder} placeholder="Notas" onInput={(e) => setFolder(e.currentTarget.value)} />
            <datalist id="kioku-note-folders">
              <option value="Notas" />
              <option value="Recursos" />
              <option value="Libros" />
              {curFolder && <option value={curFolder} />}
            </datalist>
          </label>
        )}
        <div class="rename-preview muted small">Archivo final: <code>{previewPath}</code></div>
        <div class="row end">
          <button type="button" disabled={busy} onClick={onClose}>Cancelar</button>
          <button type="submit" class="primary" disabled={busy}>{busy ? "Renombrando…" : "Guardar cambio"}</button>
        </div>
      </form>
    </div>
  );
}

/** Carpeta de la nota para la cabecera, sin «.md» ni barras: «Notas › Temas». La ruta completa queda en el título emergente. */
function folderCrumb(path: string): string {
  const parts = path.split("/").slice(0, -1);
  return parts.length ? parts.join(" › ") : "Raíz";
}

const PROJECT_LABEL: Record<string, string> = { active: "Activo", paused: "En pausa", done: "Terminado", someday: "Algún día" };
export const TYPE_LABEL: Record<string, string> = { note: "Nota", resource: "Recurso", project: "Proyecto", task: "Tarea", capture: "Captura", journal: "Diario", area: "Área", block: "Bloque", event: "Evento", database: "Base de datos" };

type ViewProps = { path: string; rev: number; go(route: string): void; say: TrashSay; guard: TrashGuard; embedded?: boolean };

export function NoteView(props: ViewProps) {
  return isMobile() ? <MobileNoteView key={props.path} {...props} /> : <DesktopNoteView key={props.path} {...props} />;
}

/** Barra de formato visible encima del texto: con nombre, sin símbolos raros, y atajo correcto en Mac. */
function FormatBar({ onFormat, onUndo, onRedo }: { onFormat(kind: FormatKind): void; onUndo(): void; onRedo(): void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const mod = (key: string) => (MOD === "⌘" ? `⌘${key}` : `Ctrl+${key}`);
  useLayoutEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    addEventListener("pointerdown", onDown);
    return () => removeEventListener("pointerdown", onDown);
  }, [open]);
  const keep = (e: Event) => e.preventDefault();
  const pick = (kind: FormatKind) => { onFormat(kind); setOpen(false); };
  const btn = (kind: FormatKind, label: string, title: string, extra?: string) => (
    <button type="button" class="format-btn" title={title} onMouseDown={keep} onClick={() => onFormat(kind)}>
      <span>{label}</span>{extra && <kbd>{extra}</kbd>}
    </button>
  );
  return (
    <div class="format-bar" role="toolbar" aria-label="Formato de la nota">
      <div class="format-menu-wrap" ref={wrap}>
        <button type="button" class="format-btn format-heading" aria-haspopup="menu" aria-expanded={open} title="Título: elige tamaño" onMouseDown={keep} onClick={() => setOpen(!open)}>
          <span>Título</span><span aria-hidden="true">▾</span>
        </button>
        {open && (
          <div class="format-menu" role="menu" aria-label="Tamaño del título">
            <button type="button" role="menuitem" onMouseDown={keep} onClick={() => pick("h1")}>Título</button>
            <button type="button" role="menuitem" onMouseDown={keep} onClick={() => pick("h2")}>Subtítulo</button>
            <button type="button" role="menuitem" onMouseDown={keep} onClick={() => pick("h3")}>Apartado</button>
            <button type="button" role="menuitem" onMouseDown={keep} onClick={() => pick("plain")}>Texto normal</button>
          </div>
        )}
      </div>
      {btn("bold", "Negrita", `Negrita (${mod("B")})`, mod("B"))}
      {btn("italic", "Cursiva", `Cursiva (${mod("I")})`, mod("I"))}
      {btn("bullet", "Lista", "Lista con viñetas")}
      {btn("todo", "Casilla", "Lista con casillas para marcar")}
      {btn("quote", "Cita", "Cita")}
      {btn("link", "Enlace", "Enlazar otra nota")}
      <span class="format-sep" aria-hidden="true" />
      <button type="button" class="format-btn" title={`Deshacer (${mod("Z")})`} onMouseDown={keep} onClick={onUndo}>Deshacer</button>
      <button type="button" class="format-btn" title={MOD === "⌘" ? "Rehacer (⇧⌘Z)" : "Rehacer (Ctrl+Shift+Z)"} onMouseDown={keep} onClick={onRedo}>Rehacer</button>
    </div>
  );
}

function NoteActions({ editing, onEdit, panelOpen, onPanel, panelId, canEdit, clean, onClean }: {
  editing: boolean; onEdit(): void; panelOpen: boolean; onPanel(): void; panelId: string;
  canEdit: boolean; clean: boolean; onClean(): void;
}) {
  const panelLabel = panelOpen ? "Ocultar panel" : "Mostrar panel";
  return <div class="note-actions">
    {canEdit && <button type="button" class={`note-edit ${editing ? "" : "primary"}`} onClick={onEdit}>{editing ? "Ver nota" : "Editar"}</button>}
    {canEdit && editing && <button type="button" class="clean-toggle" aria-pressed={clean} onClick={onClean}>{clean ? "Mostrar menús" : "Sin distracciones"}</button>}
    <button type="button" class="note-panel-toggle" aria-label={panelLabel} title={panelLabel} aria-expanded={panelOpen} aria-controls={panelId} onClick={onPanel}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="M15 5v14" />
        <path d={panelOpen ? "m8 9 3 3-3 3" : "m11 9-3 3 3 3"} />
      </svg>
    </button>
  </div>;
}

function MobileNoteView({ path, go, embedded, say, guard }: ViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const editorRef = useRef<EditorHandle | null>(null);
  const flush = useRef<(() => void) | null>(null);
  const toggleReadingRef = useRef<((line: number, checked: boolean) => void) | null>(null);
  const [info, setInfo] = useState<NoteInfo | null>(null);
  const [reading, setReading] = useState("");
  const [writable, setWritable] = useState(false);
  const [editing, setEditing] = useState(() => isUntitledPath(path) || editingCursor(path) !== null);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const dropSessionRef = useRef(false);
  const [clean, setClean] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const panelId = useId();
  const [label, setLabel] = useState("Cargando…");
  const [message, setMessage] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);
  const renamedRef = useRef(false);
  useEffect(() => {
    let dead = false, timer = 0, generation = 0, queued = 0;
    let editor: EditorHandle | null = null, fm = "", hash = "", latest = "";
    const showError = (e: unknown) => { if (!dead) { setLabel("Error local"); setMessage(e instanceof Error ? e.message : String(e)); } };
    const enqueue = (): Promise<boolean> => {
      clearTimeout(timer);
      if (!generation || generation === queued) return Promise.resolve(true);
      const version = generation, text = latest;
      queued = version;
      return submitMutation({ kind: "edit", path, text, baseHash: hash }).then(
        () => { if (!dead && version === generation) setLabel("Pendiente de sincronizar"); return true; },
        e => { if (queued === version) queued = 0; showError(e); return false; },
      );
    };
    flush.current = enqueue;
    const change = () => {
      if (!editor) return;
      latest = fm + editor.getBody(); generation++;
      const version = generation;
      if (!dead) setLabel("Guardando en el dispositivo…");
      void persistDraft(path, latest, hash).then(() => { if (!dead && generation === version) setLabel("Guardado en el dispositivo"); }, showError);
      clearTimeout(timer); timer = window.setTimeout(enqueue, 800);
    };
    (async () => {
      const d = await api<NoteInfo>("GET", `/api/note?path=${encodeURIComponent(path)}`);
      const draft = await readDraft(path);
      if (dead || !host.current) return;
      const canWrite = canWriteNote(d, path);
      const parts = splitNote(d.text);
      setInfo(d);
      setReading(parts.body);
      setWritable(canWrite);
      if (!canWrite) {
        setEditing(false);
        forgetEditing(path);
        setLabel("Solo lectura");
        void api("POST", "/api/note/open", { path }).catch(() => {});
        return;
      }
      const text = draft?.text ?? d.text;
      const draftParts = splitNote(text); fm = draftParts.fm; hash = draft?.baseHash ?? d.hash; latest = text;
      const operations = await loadMutations();
      if (dead || !host.current) return;
      setLabel(operations.some(o => o.body.path === path && o.state === "conflict") ? "Conflicto" : draft ? "Pendiente de sincronizar" : "Guardado");
      editor = createEditor(host.current, draftParts.body, { onChange: change, onSave: enqueue, onFollow: target => void followNoteTarget(target, go),
        ...(isUntitledPath(path) ? { placeholder: "Empieza a escribir: la primera línea será el título de la nota" } : {}) });
      editorRef.current = editor;
      if (editingRef.current) {
        const savedCursor = editingCursor(path);
        if (savedCursor) editor.setCursor(savedCursor);
        else if (isUntitledPath(path)) editor.focus();
      }
      const toggleReading = (line: number, checked: boolean) => {
        const cur = splitNote(latest);
        const body = toggleTaskInBody(cur.body, line, checked);
        if (body === cur.body) return;
        latest = cur.fm + body;
        generation++;
        const version = generation;
        if (!dead) setLabel("Guardando en el dispositivo…");
        void persistDraft(path, latest, hash).then(() => { if (!dead && generation === version) setLabel("Guardado en el dispositivo"); }, showError);
        clearTimeout(timer); timer = window.setTimeout(enqueue, 800);
        editor?.setBody(body);
        setReading(body);
      };
      toggleReadingRef.current = toggleReading;
      setReading(draftParts.body);
      if (draft && !operations.some(o => o.body.path === path && o.state !== "applied" && o.body.text === draft.text)) { generation = 1; enqueue(); }
      void api("POST", "/api/note/open", { path }).catch(() => {});
    })().catch(showError);
    const onMutations = (e: Event) => {
      const operations = (e as CustomEvent<StoredMutation[]>).detail.filter(o => o.body.path === path);
      for (const op of operations) if (op.state === "applied" && op.result && op.body.baseHash === hash) {
        hash = op.result.hash;
        if (generation > queued) void persistDraft(path, latest, hash).catch(showError);
      }
      if (operations.some(o => o.state === "conflict")) setLabel("Conflicto");
      else if (operations.some(o => o.state === "failed")) setLabel("Error al sincronizar");
      else if (operations.some(o => o.state === "pending")) setLabel("Pendiente de sincronizar");
      else if (queued === generation) setLabel("Guardado");
    };
    window.addEventListener("kioku:mutations", onMutations);
    return () => {
      const ed = editor;
      if (editingRef.current && ed && !deletingRef.current && !dropSessionRef.current) rememberEditing(path, ed.getCursor());
      const autoName = !deletingRef.current && !renamedRef.current && isUntitledPath(path) && !!ed;
      const body = ed?.getBody() ?? "";
      const hashAtLeave = hash;
      const saving = !deletingRef.current && ed ? enqueue() : Promise.resolve(true);
      if (autoName) void saving.then((ok) => { if (ok) return finishUntitledMobile(path, body, hashAtLeave); }).catch(() => { /* la cola conserva el texto */ });
      dead = true; clearTimeout(timer); window.removeEventListener("kioku:mutations", onMutations); editor?.destroy(); editorRef.current = null; toggleReadingRef.current = null; flush.current = null;
    };
  }, [path]);
  const toggleEditing = () => {
    if (!writable) return;
    if (editing) {
      setReading(editorRef.current?.getBody() ?? reading);
      flush.current?.();
      forgetEditing(path);
    } else requestAnimationFrame(() => editorRef.current?.focus());
    setEditing(!editing);
  };
  const n = info?.note;
  const canRename = writable && !!n && n.type !== "block" && n.type !== "area";
  const mobileIcon = typeof n?.fm.icon === "string" && n.fm.icon ? n.fm.icon : "";
  const back = () => navBack(go, backFallback(n?.type));
  const trashMobile = async () => {
    if (deleting || !n || !writable) return;
    deletingRef.current = true;
    setDeleting(true);
    const ok = await trashNote(path, n.title || path, guard, say);
    if (!ok) { deletingRef.current = false; setDeleting(false); return; }
    dropSessionRef.current = true;
    forgetEditing(path);
    go("/hoy");
  };
  const handleMobileRename = async (payload: { title?: string; fileName?: string; folder?: string }) => {
    if (!writable) throw new Error("Esta nota es de solo lectura");
    if (!navigator.onLine) throw new Error("Renombrar requiere conexión con el portátil");
    const pending = await loadMutations();
    if (pending.some((o) => o.body.path === path && o.state !== "applied") || label.includes("Guardando") || label.includes("Pendiente")) {
      throw new Error("Espera a que se sincronice la nota antes de renombrar");
    }
    const cur = await api<NoteInfo>("GET", `/api/note?path=${encodeURIComponent(path)}`);
    const res = await api<{ path: string; title: string; hash: string }>("POST", "/api/note/rename", { path, ...payload, hash: cur.hash });
    renamedRef.current = true;
    if (res.path !== path) {
      if (editingRef.current) {
        const cursor = editorRef.current?.getCursor();
        if (cursor) rememberEditing(path, cursor);
        moveEditing(path, res.path);
      }
      dropSessionRef.current = true;
      navReplace(`${n?.type === "project" ? "/proyecto" : "/nota"}/${res.path}`);
      return;
    }
    const fresh = await api<NoteInfo>("GET", `/api/note?path=${encodeURIComponent(path)}`);
    setInfo(fresh);
  };
  return <div class={`note-layout ${clean && editing && writable ? "clean" : ""}`}><div class="note-main"><header class="note-head">{!embedded && <button class="back subtle" onClick={back}>‹ Atrás</button>}<div class="note-head-left">{mobileIcon && <span class="note-head-icon" aria-hidden="true">{mobileIcon}</span>}<div class="crumbs" title={path}>{folderCrumb(path)}</div>{!writable && info && <span class="chip">Solo lectura</span>}{canRename && <button type="button" class="link small rename-btn" onClick={() => setRenaming(true)}>Renombrar</button>}{writable && n && <button type="button" class="link small danger-link mobile-trash" disabled={deleting} onClick={() => void trashMobile()}>Borrar</button>}</div>{writable && <div class="save" title={message}>{label}</div>}
    {info && <NoteActions editing={editing && writable} onEdit={toggleEditing} canEdit={writable} clean={clean} onClean={() => setClean(!clean)} panelOpen={panelOpen} onPanel={() => setPanelOpen(!panelOpen)} panelId={panelId} />}
    </header>
    <aside id={panelId} class="note-side" hidden={!panelOpen || (clean && editing && writable)} aria-label="Panel de la nota">
      {n && <KioNoteActions path={path} go={go} beforeAsk={async () => { flush.current?.(); }} />}
      <LinkList title="Enlaces entrantes" empty="Nadie enlaza aquí todavía." items={info?.backlinks ?? []} go={go} />
    </aside>
    {renaming && n && writable && <RenameModal path={path} title={n.title} type={n.type} onClose={() => setRenaming(false)} onSubmit={handleMobileRename} />}
    {message && <div class="banner warn" role="alert">{message}</div>}
    {label === "Conflicto" && <div class="banner warn">El original se conservó. Revisa la copia y resuelve el conflicto en Más.</div>}
    {isKioJournal(path) && <KioJournalBanner />}
    {n && (n.type === "task" || n.type === "capture" || needsTitleHeading(editing ? info?.text ?? "" : reading, n.title)) && <h1 class="note-title">{n.title}</h1>}
    {!(editing && writable) && info && <NoteMarkdown body={reading} go={go} onToggleTask={writable ? (line, checked) => toggleReadingRef.current?.(line, checked) : undefined} />}
    {editing && writable && <FormatBar
      onFormat={(kind) => editorRef.current?.format(kind)}
      onUndo={() => editorRef.current?.undo()}
      onRedo={() => editorRef.current?.redo()}
    />}
    <div class="editor" ref={host} hidden={!editing} />
  </div></div>;
}

/** Botones para pedirle a Kio algo sobre esta nota: guarda lo pendiente, abre la conversación y envía la petición. */
function KioNoteActions({ path, go, beforeAsk }: { path: string; go(route: string): void; beforeAsk(): Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ask = async (a: KioNoteAction) => {
    if (busy) return;
    setBusy(true); setError("");
    try {
      await beforeAsk();
      const sent = sendToKio(kioNotePrompt(a, path), "/asistente");
      go("/asistente");
      if (!(await sent)) setError("Kio no está disponible ahora. Revisa el modelo en Ajustes → Modelo de Kio.");
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <section class="kio-note" aria-label="Pedir a Kio">
      <h3>Kio</h3>
      <div class="kio-note-actions">
        {KIO_NOTE_ACTIONS.map((a) => (
          <button key={a.id} type="button" class="kio-act" title={a.hint} disabled={busy} onClick={() => void ask(a.id)}>
            <span class="kio-act-label">{a.label}</span><span class="kio-act-hint">{a.hint}</span>
          </button>
        ))}
      </div>
      {error && <p class="notice bad small" role="alert">{error}</p>}
    </section>
  );
}

/** «‹ Kioku»: vuelve a la pantalla de la que se vino (el proyecto, la lista…), con su scroll; sin historial, a su sección (JARV-2). */
function BackButton({ go, type }: { go(route: string): void; type?: string }) {
  const prev = navPrevious();
  const to = prev ?? backFallback(type);
  const label = routeLabel(to);
  const tip = `Volver a ${label === "la pantalla anterior" ? label : `«${label}»`} (⌘[ o ⌥←)`;
  return <button type="button" class="back subtle note-back" title={tip} aria-label={tip} aria-keyshortcuts="Meta+BracketLeft Alt+ArrowLeft" onClick={() => navBack(go, to)}>‹ {label}</button>;
}

/** En una nota del diario de Kio: quién la escribe, que no es del usuario y qué puede hacer con ella (JARV-6). */
function KioJournalBanner() {
  return (
    <p class="banner kio-journal-note" role="note">
      <span><b>Diario de Kio.</b> Lo escribe Kio solo, con lo que cambió en tu espacio: no es una nota tuya ni sale entre tus notas. Cada cambio se deshace en <a href="#/asistente/actividad">Lo que ha hecho Kio</a>, y puedes mandar este día a la papelera sin perder nada más.</span>
    </p>
  );
}

function ReadOnlyProps({ fm, type }: { fm: Record<string, unknown>; type: string }) {
  const skip = new Set(TYPED_PROPS[type] ?? []);
  const keys = Object.keys(fm).filter((k) => !SYSTEM_PROPS.has(k) && !skip.has(k));
  const structured = keys.filter((k) => typeof fm[k] === "object" && fm[k] !== null && !Array.isArray(fm[k]) && !(fm[k] instanceof Date));
  const plain = keys.filter((k) => !structured.includes(k));
  return (
    <>
      {plain.map((k) => (
        <Fragment key={k}><dt title={k}>{k}</dt><dd class={isScalar(fm[k]) ? "" : "muted"}>{asText(fm[k]) || "—"}</dd></Fragment>
      ))}
      {structured.length > 0 && <><dt>Definición</dt><dd class="muted small">{structured.join(", ")}</dd></>}
    </>
  );
}

function DesktopNoteView({ path, rev, go, embedded, say, guard }: ViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const s = useRef({ fm: "", hash: "", dirty: false, timer: 0, saving: false, savePromise: null as Promise<void> | null, sent: "", editor: null as EditorHandle | null });
  const [state, setState] = useState<SaveState>("saved");
  const [msg, setMsg] = useState("");
  const [info, setInfo] = useState<NoteInfo | null>(null);
  const [reading, setReading] = useState("");
  const [writable, setWritable] = useState(false);
  const [editing, setEditing] = useState(() => isUntitledPath(path) || editingCursor(path) !== null);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const dropSessionRef = useRef(false);
  const [clean, setClean] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const panelId = useId();
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const handledRef = useRef(false);

  const mark = (st: SaveState, m = "") => { setState(st); setMsg(m); };

  const save = (force = false): Promise<void> => {
    const c = s.current;
    const ed = c.editor;
    if (!ed) return Promise.resolve();
    if (c.saving) return c.savePromise ?? Promise.resolve();
    const run = async () => {
      clearTimeout(c.timer);
      c.saving = true;
      mark("saving");
      const body = ed.getBody();
      c.sent = body;
      try {
        let hash = c.hash;
        if (force) hash = (await api<NoteInfo>("GET", `/api/note?path=${encodeURIComponent(path)}`)).hash;
        const r = await api<{ hash: string }>("PUT", "/api/note", { path, text: c.fm + body, hash });
        c.hash = r.hash;
        c.dirty = c.editor === ed && ed.getBody() !== body;
        mark(c.dirty ? "dirty" : "saved");
        if (c.dirty) c.timer = window.setTimeout(() => void save(), 800);
      } catch (e) {
        if (e instanceof ApiError && e.code === "conflict") mark("conflict", "El archivo cambió fuera de Kioku.");
        else mark("error", (e as Error).message);
      } finally {
        c.saving = false;
        c.savePromise = null;
      }
    };
    const pending = run();
    c.savePromise = pending;
    return pending;
  };

  const toggleEditing = () => {
    if (!writable) return;
    const c = s.current;
    if (editing) {
      setReading(c.editor?.getBody() ?? reading);
      if (c.dirty) void save();
      forgetEditing(path);
    } else requestAnimationFrame(() => c.editor?.focus());
    setEditing(!editing);
  };

  const reloadFromDisk = async () => {
    const d = await api<NoteInfo>("GET", `/api/note?path=${encodeURIComponent(path)}`);
    const { fm, body } = splitNote(d.text);
    s.current.fm = fm;
    s.current.hash = d.hash;
    s.current.dirty = false;
    s.current.editor?.setBody(body);
    s.current.dirty = false;
    setReading(body);
    setInfo(d);
    mark("saved");
  };

  /**
   * Al salir de una nota «Sin título»: si se escribió algo, toma su primera línea como título (y nombre de archivo);
   * si quedó vacía, va a la papelera (recuperable) para no dejar notas en blanco por ahí.
   */
  const nameUntitled = async (body: string, saving: Promise<void>) => {
    const t = titleFromBody(body);
    try {
      await saving;
      if (!t) {
        const d = await api<NoteInfo>("GET", `/api/note?path=${encodeURIComponent(path)}`);
        if (!splitNote(d.text).body.trim()) { await api("POST", "/api/note/delete", { path }); navRename(`/nota/${path}`, "/notas"); forgetEditing(path); }
        return;
      }
      await renameUntitled(path, t, s.current.hash);
    } catch { /* si falla, la nota se queda como «Sin título»: no se pierde nada */ }
  };

  // Crear el editor solo en notas escribibles; guardar pendiente y destruirlo al salir.
  useEffect(() => {
    let dead = false;
    const c = s.current;
    c.editor = null; c.dirty = false; c.hash = ""; c.fm = ""; c.saving = false; c.savePromise = null;
    setLoadErr(null); mark("saved"); setWritable(false);
    api<NoteInfo>("GET", `/api/note?path=${encodeURIComponent(path)}`).then(
      (d) => {
        if (dead || !host.current) return;
        setInfo(d);
        const { fm, body } = splitNote(d.text);
        setReading(body);
        const canWrite = canWriteNote(d, path);
        setWritable(canWrite);
        if (!canWrite) {
          setEditing(false);
          forgetEditing(path);
          void api("POST", "/api/note/open", { path }).catch(() => {});
          return;
        }
        c.fm = fm; c.hash = d.hash;
        c.editor = createEditor(host.current, body, {
          onChange: () => { c.dirty = true; mark("dirty"); clearTimeout(c.timer); c.timer = window.setTimeout(() => void save(), 800); },
          onSave: () => void save(),
          ...(isUntitledPath(path) ? { placeholder: "Empieza a escribir: la primera línea será el título de la nota" } : {}),
          onFollow: target => void followNoteTarget(target, go),
        });
        void api("POST", "/api/note/open", { path });
        if (editingRef.current) {
          const savedCursor = editingCursor(path);
          if (savedCursor) c.editor.setCursor(savedCursor);
          else if (isUntitledPath(path)) c.editor.focus();
        }
      },
      (e: Error) => { if (!dead) setLoadErr(e.message); },
    );
    return () => {
      dead = true;
      const ed = c.editor;
      const body = ed?.getBody() ?? "";
      if (editingRef.current && ed && !dropSessionRef.current) rememberEditing(path, ed.getCursor());
      // Si se sale mientras se guarda, lo escrito después de empezar ese guardado se envía al terminar.
      const finish = async () => {
        if (!c.savePromise) { if (c.dirty) await save(); return; }
        await c.savePromise;
        if (c.sent !== body) c.hash = (await api<{ hash: string }>("PUT", "/api/note", { path, text: c.fm + body, hash: c.hash })).hash;
      };
      if (ed && !handledRef.current) {
        const saved = finish();
        if (isUntitledPath(path)) void nameUntitled(body, saved);
        else void saved.catch((e: unknown) => say(`No se guardó lo último de la nota: ${e instanceof Error ? e.message : String(e)}`, true));
      }
      clearTimeout(c.timer);
      // destruir tras iniciar el guardado (que ya capturó el cuerpo)
      setTimeout(() => ed?.destroy(), 0);
      c.editor = null;
    };
  }, [path]);

  // Cambios externos (otro programa, Obsidian, CLI): refrescar panel y, si no hay edición local, el cuerpo.
  const { data: fresh } = useApi<NoteInfo>(`/api/note?path=${encodeURIComponent(path)}`, rev);
  useEffect(() => {
    const c = s.current;
    if (!fresh || fresh.path !== path) return;
    setInfo(fresh);
    if (!c.editor) {
      if (!writable) setReading(splitNote(fresh.text).body);
      return;
    }
    if (fresh.hash === c.hash) return;
    if (!c.dirty && !c.saving) {
      const { fm, body } = splitNote(fresh.text);
      c.fm = fm; c.hash = fresh.hash;
      if (c.editor.getBody() !== body) { c.editor.setBody(body); c.dirty = false; }
      setReading(body);
    } else if (state !== "saving") {
      mark("conflict", "El archivo cambió fuera de Kioku mientras editabas.");
    }
  }, [fresh]);

  const handleRename = async (payload: { title?: string; fileName?: string; folder?: string }) => {
    if (!writable) throw new Error("Esta nota es de solo lectura");
    if (s.current.dirty) await save();
    const res = await api<{ path: string; title: string; hash: string }>("POST", "/api/note/rename", {
      path,
      ...payload,
      hash: s.current.hash,
    });
    s.current.dirty = false;
    handledRef.current = true;
    if (res.path !== path) {
      if (editingRef.current) {
        const cursor = s.current.editor?.getCursor();
        if (cursor) rememberEditing(path, cursor);
        moveEditing(path, res.path);
      }
      dropSessionRef.current = true;
      navReplace(`${info?.note?.type === "project" ? "/proyecto" : "/nota"}/${res.path}`);
      return;
    }
    const d = await api<NoteInfo>("GET", `/api/note?path=${encodeURIComponent(path)}`);
    const parts = splitNote(d.text);
    s.current.fm = parts.fm;
    s.current.hash = d.hash;
    if (s.current.editor && s.current.editor.getBody() !== parts.body) {
      s.current.editor.setBody(parts.body);
    }
    setReading(parts.body);
    setInfo(d);
  };

  const toggleReadingTask = (line: number, checked: boolean) => {
    const c = s.current;
    const ed = c.editor;
    if (!ed) return;
    const body = toggleTaskInBody(ed.getBody(), line, checked);
    if (body === ed.getBody()) return;
    ed.setBody(body);
    setReading(body);
    c.dirty = true;
    mark("dirty");
    clearTimeout(c.timer);
    void save();
  };

  const trash = async () => {
    if (!writable) return;
    const ok = await trashNote(path, info?.note?.title ?? path, guard, say);
    if (!ok) return;
    dropSessionRef.current = true;
    forgetEditing(path);
    handledRef.current = true;
    s.current.dirty = false;
    clearTimeout(s.current.timer);
    go("/hoy");
  };

  if (loadErr) return <div class="empty">No se pudo abrir la nota: {loadErr}</div>;
  const n = info?.note;
  const fm = n?.fm ?? {};
  const aliases = Array.isArray(fm.aliases) ? fm.aliases.map(String) : [];
  const canRename = writable && !!n && n.type !== "block" && n.type !== "area";
  return (
    <div class={`note-layout ${clean && editing && writable ? "clean" : ""}`}>
      <div class="note-main">
        <header class="note-head">
          <div class="note-head-left">
            {!embedded && <BackButton go={go} type={n?.type} />}
            <div class="crumbs" title={path}>{folderCrumb(path)}</div>
          </div>
          <div class="note-head-right">
            {writable && <div class={`save save-${state}`} title={msg}>{SAVE_LABEL[state]}</div>}
            {!writable && info && <span class="chip">Solo lectura</span>}
            {info && <NoteActions editing={editing && writable} onEdit={toggleEditing} canEdit={writable} clean={clean} onClean={() => setClean(!clean)} panelOpen={panelOpen} onPanel={() => setPanelOpen(!panelOpen)} panelId={panelId} />}
            {n && writable && <RowMenu label="Opciones de la nota" items={[
              canRename && { label: "Renombrar o mover", icon: "edit", run: () => setRenaming(true) },
              { label: "Ver en el grafo", icon: "graph", run: () => go(`/grafo/${path}`) },
              !embedded && { label: "Mover a la papelera", icon: "trash", danger: true, run: () => void trash() },
            ]} />}
          </div>
        </header>
        {renaming && n && writable && <RenameModal path={path} title={n.title} type={n.type} onClose={() => setRenaming(false)} onSubmit={handleRename} />}
        {state === "conflict" && writable && (
          <div class="banner warn" role="alert">
            <span>{msg || "El archivo cambió fuera de Kioku."}</span>
            <button onClick={() => void reloadFromDisk()}>Cargar versión del disco</button>
            <button onClick={() => void save(true)}>Conservar la mía (sobrescribe)</button>
          </div>
        )}
        {n?.fmError && <div class="banner warn">El frontmatter YAML de esta nota es inválido; Kioku no lo modificará.</div>}
        {isKioJournal(path) && <KioJournalBanner />}
        {n && !isUntitledPath(path) && (n.type === "capture" || n.type === "task" || needsTitleHeading(editing ? info?.text ?? "" : reading, n.title)) && <h1 class="note-title">{n.title}</h1>}
        {!(editing && writable) && info && <NoteMarkdown body={reading} go={go} onToggleTask={writable ? toggleReadingTask : undefined} />}
        {editing && writable && <FormatBar
          onFormat={(kind) => s.current.editor?.format(kind)}
          onUndo={() => s.current.editor?.undo()}
          onRedo={() => s.current.editor?.redo()}
        />}
        <div class="editor" ref={host} hidden={!editing} />
        {editing && writable && <div class="hint" aria-hidden="true"><kbd>/</kbd> formato · <kbd>[[</kbd> enlazar · <kbd>{MOD} ↵</kbd> abrir enlace o marcar casilla</div>}
      </div>
      <aside id={panelId} class="note-side" hidden={!panelOpen || (clean && editing && writable)} aria-label="Panel de la nota">
        {n && (
          <section>
            <h3>Propiedades</h3>
            {!writable && <p class="muted small">Solo consulta. Pídele a Kio que cambie esta nota si lo necesitas.</p>}
            <dl class="props ro-props">
              <dt>Tipo</dt>
              <dd>{TYPE_LABEL[n.type] ?? n.type}</dd>
              {n.type === "task" && (
                <>
                  <dt>Estado</dt><dd>{taskStatusLabel((fm.status ?? "todo") as TaskStatus)}</dd>
                  <dt>Fecha</dt><dd>{fm.due ? String(fm.due) : "—"}</dd>
                  <dt>Prioridad</dt><dd>{priorityLabel(fm.priority != null ? Number(fm.priority) : null) || "—"}</dd>
                  <dt>Proyecto</dt><dd>{fm.project ? String(fm.project) : "—"}</dd>
                </>
              )}
              {n.type === "project" && (
                <><dt>Estado</dt><dd>{PROJECT_LABEL[String(fm.status ?? "active")] ?? String(fm.status ?? "active")}</dd></>
              )}
              <ReadOnlyProps fm={fm} type={n.type} />
              <dt>Etiquetas</dt>
              <dd>{n.tags.length > 0 ? <span class="tagrow">{n.tags.map((t) => <span class="chip" key={t}>#{t}</span>)}</span> : <span class="muted">—</span>}</dd>
              {aliases.length > 0 && <><dt>Alias</dt><dd class="tagrow">{aliases.map((a) => <span class="chip" key={a}>{a}</span>)}</dd></>}
            </dl>
            {n.type === "project" && !embedded && <button class="link" onClick={() => go(`/proyecto/${path}`)}>Abrir panel del proyecto →</button>}
          </section>
        )}
        <KioNoteActions path={path} go={go} beforeAsk={async () => { if (writable && s.current.dirty) await save(); }} />
        <LinkList title="Enlaces entrantes" empty="Nadie enlaza aquí todavía." items={info?.backlinks ?? []} go={go} />
        <section>
          <h3>Enlaces salientes</h3>
          {(info?.outgoing ?? []).length === 0 && <p class="muted">Sin enlaces.</p>}
          <ul class="plain">
            {(info?.outgoing ?? []).map((o) => (
              <li key={o.target}>
                {o.path ? <a href={`#/nota/${encodeRoute(o.path)}`}>{o.title ?? o.target}</a> : <span class="broken" title="No existe todavía">{o.target}</span>}
              </li>
            ))}
          </ul>
        </section>
        {(info?.unlinked ?? []).length > 0 && (
          <LinkList title="Menciones sin enlazar" empty="" items={info!.unlinked} go={go} />
        )}
        {(info?.related ?? []).length > 0 && (
          <LinkList title="Relacionadas sin enlazar" empty="" items={info!.related!.map((r) => ({ path: r.path, title: r.title, context: `En común: ${r.shared.slice(0, 4).join(", ")}` }))} go={go} />
        )}
      </aside>
    </div>
  );
}

function LinkList({ title, empty, items, go }: { title: string; empty: string; items: { path: string; title: string; context: string }[]; go(r: string): void }) {
  return (
    <section>
      <h3>{title}</h3>
      {items.length === 0 && empty && <p class="muted">{empty}</p>}
      <ul class="plain">
        {items.map((b) => (
          <li key={b.path}>
            <a href={`#/nota/${encodeRoute(b.path)}`} onClick={(e) => { e.preventDefault(); go(`/nota/${b.path}`); }}>{b.title}</a>
            {b.context && <div class="ctx">{b.context}</div>}
          </li>
        ))}
      </ul>
    </section>
  );
}
