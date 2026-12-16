import { Popover } from "./popover.tsx";
import { RowMenu } from "./row-menu.tsx";
import { isMobile } from "./role.ts";
import { Fragment } from "preact";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import { api, ApiError } from "./api.ts";
import { createEditor, splitNote, type EditorHandle } from "./editor.ts";
import { useApi, encodeRoute } from "./hooks.ts";
import type { NoteInfo } from "./types.ts";
import { parseValue } from "./cell-values.ts";
import { PrioritySelector } from "./priority.tsx";

import { loadMutations, persistDraft, readDraft, setTaskStatus, submitMutation, deleteNote as deleteOffline, flushEditsFor } from "./offline/runtime.ts";
import { trashNote, type TrashGuard, type TrashSay } from "./trash.ts";
import { parseNote } from "../../src/core/markdown.ts";
import { materializeTask, reconcileTaskAcknowledgement } from "./offline/mobile-editing.ts";
import type { StoredMutation, TaskStatus } from "./offline/store.ts";
import { isUntitledPath, titleFromBody, needsTitleHeading } from "./notes-model.ts";
import { sendToKio } from "./assistant.tsx";
import { MOD } from "./keys.ts";
import { KIO_NOTE_ACTIONS, kioNotePrompt, type KioNoteAction } from "./kio-actions.ts";
import { followNoteTarget, NoteMarkdown } from "./note-markdown.tsx";

type SaveState = "saved" | "dirty" | "saving" | "conflict" | "error";

const SAVE_LABEL: Record<SaveState, string> = {
  saved: "Guardado", dirty: "Sin guardar…", saving: "Guardando…", conflict: "Conflicto", error: "Error al guardar",
};

// Claves que el panel nunca ofrece como propiedades libres: son del sistema o ya tienen su control propio.
const SYSTEM_PROPS = new Set(["id", "type", "created", "title", "tags", "aliases", "icon", "parked", "done_at"]);
const TYPED_PROPS: Record<string, string[]> = { task: ["status", "due", "priority", "project"], project: ["status"] };
const NOTE_ICONS = ["", "📝", "💡", "📚", "⚙️", "🧠", "🎯", "🌱", "🔍", "⭐"] as const;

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
      await api("POST", "/api/note/rename", { path, title: candidate, fileName: cleanSlugName(candidate), hash });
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
    return;
  }
  let hash = fallbackHash;
  try { hash = (await api<NoteInfo>("GET", `/api/note?path=${encodeURIComponent(path)}`)).hash; } catch { /* sin red: se usa la última conocida */ }
  await deleteOffline(path, hash);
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

function ChipListEditor({
  items, prefix = "", placeholder, ariaLabel, onSave,
}: {
  items: string[];
  prefix?: string;
  placeholder: string;
  ariaLabel: string;
  onSave(next: string[] | null): Promise<void>;
}) {
  const [draft, setDraft] = useState("");
  const add = () => {
    let val = draft.trim();
    if (!val) return;
    if (prefix === "#") val = val.replace(/^#+/, "").replace(/\s+/g, "-");
    if (!val || items.includes(val)) { setDraft(""); return; }
    void onSave([...items, val]).then(() => setDraft(""));
  };
  const remove = (item: string) => {
    const next = items.filter((x) => x !== item);
    void onSave(next.length ? next : null);
  };
  return (
    <div class="chip-editor">
      {items.length > 0 && (
        <div class="tagrow">
          {items.map((it) => (
            <span class="chip chip-rm" key={it}>
              {prefix}{it}
              <button type="button" class="chip-x" aria-label={`Quitar ${prefix}${it}`} onClick={() => remove(it)}>×</button>
            </span>
          ))}
        </div>
      )}
      <div class="inline-add">
        <input
          value={draft}
          aria-label={ariaLabel}
          placeholder={placeholder}
          onInput={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
        />
        <button type="button" onClick={add} disabled={!draft.trim()}>+</button>
      </div>
    </div>
  );
}

const isScalar = (v: unknown) => ["string", "number", "boolean"].includes(typeof v) || v instanceof Date;
const asText = (v: unknown) => (Array.isArray(v) ? v.join(", ") : v === null || v === undefined ? "" : String(v));
function ExtraProps({ fm, type, setProp }: { fm: Record<string, unknown>; type: string; setProp(p: Record<string, unknown>): Promise<void> }) {
  const skip = new Set(TYPED_PROPS[type] ?? []);
  const keys = Object.keys(fm).filter((k) => !SYSTEM_PROPS.has(k) && !skip.has(k));
  const structured = keys.filter((k) => typeof fm[k] === "object" && fm[k] !== null && !Array.isArray(fm[k]) && !(fm[k] instanceof Date));
  const editable = keys.filter((k) => !structured.includes(k));
  return (
    <>
      {editable.map((k) => {
        const v = fm[k];
        const aria = `Propiedad ${k}`;
        return (
          <Fragment key={k}>
            <dt title={k}>{k}</dt>
            <dd>
              {typeof v === "boolean"
                ? <input type="checkbox" checked={v} aria-label={aria} onChange={(e) => void setProp({ [k]: e.currentTarget.checked })} />
                : typeof v === "number"
                  ? <input type="number" defaultValue={String(v)} key={String(v)} aria-label={aria} onChange={(e) => void setProp({ [k]: e.currentTarget.value === "" ? null : Number(e.currentTarget.value) })} />
                  : typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)
                    ? <input type="date" value={v} aria-label={aria} onChange={(e) => void setProp({ [k]: e.currentTarget.value || null })} />
                    : Array.isArray(v) && !v.every(isScalar)
                      ? <span class="muted">{asText(v)}</span>
                      : <input defaultValue={asText(v)} key={asText(v)} aria-label={aria} placeholder={Array.isArray(v) ? "a, b, c" : ""}
                          onBlur={(e) => {
                            const raw = e.currentTarget.value;
                            if (raw === asText(v)) return;
                            void setProp({ [k]: Array.isArray(v) ? raw.split(",").map((x) => x.trim()).filter(Boolean) : parseValue(raw) });
                          }}
                          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />}
            </dd>
          </Fragment>
        );
      })}
      {structured.length > 0 && <><dt>Definición</dt><dd class="muted small">{structured.join(", ")} (edita el texto de la nota)</dd></>}
    </>
  );
}

/** Añadir una propiedad propia: nombre y valor en su propia línea, para que no se corten en el panel. */
function AddProp({ setProp }: { setProp(p: Record<string, unknown>): Promise<void> }) {
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const add = () => {
    const k = name.trim();
    if (!k || SYSTEM_PROPS.has(k) || value.trim() === "") return;
    void setProp({ [k]: parseValue(value) }).then(() => { setName(""); setValue(""); });
  };
  return (
    <div class="addprop" role="group" aria-label="Nueva propiedad">
      <input placeholder="Nombre (p. ej. autor)" value={name} onInput={(e) => setName(e.currentTarget.value)} aria-label="Nombre de la nueva propiedad" />
      <input placeholder="Valor" value={value} onInput={(e) => setValue(e.currentTarget.value)} aria-label="Valor de la nueva propiedad"
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
      <button disabled={!name.trim() || !value.trim()} onClick={add} aria-label="Añadir propiedad">Añadir propiedad</button>
    </div>
  );
}

/** Carpeta de la nota para la cabecera, sin «.md» ni barras: «Notas › Temas». La ruta completa queda en el título emergente. */
function folderCrumb(path: string): string {
  const parts = path.split("/").slice(0, -1);
  return parts.length ? parts.join(" › ") : "Raíz";
}

const TASK_STATUS = ["todo", "doing", "done", "dropped"];
const STATUS_LABEL: Record<string, string> = { todo: "Pendiente", doing: "En curso", done: "Hecha", dropped: "Descartada" };
const PROJECT_STATUS = ["active", "paused", "done", "someday"];
const PROJECT_LABEL: Record<string, string> = { active: "Activo", paused: "En pausa", done: "Terminado", someday: "Algún día" };
export const TYPE_LABEL: Record<string, string> = { note: "Nota", resource: "Recurso", project: "Proyecto", task: "Tarea", capture: "Captura", journal: "Diario", area: "Área", block: "Bloque", event: "Evento", database: "Base de datos" };

export function NoteView(props: { path: string; rev: number; go(route: string): void; say: TrashSay; guard: TrashGuard; embedded?: boolean }) {
  return isMobile() ? <MobileNoteView key={props.path} {...props} /> : <DesktopNoteView key={props.path} {...props} />;
}

function NoteActions({ editing, onEdit, panelOpen, onPanel, panelId }: {
  editing: boolean; onEdit(): void; panelOpen: boolean; onPanel(): void; panelId: string;
}) {
  const panelLabel = panelOpen ? "Ocultar panel" : "Mostrar panel";
  return <div class="note-actions">
    <button type="button" class={editing ? "" : "primary"} onClick={onEdit}>{editing ? "Ver nota" : "Editar"}</button>
    <button type="button" class="note-panel-toggle" aria-label={panelLabel} title={panelLabel} aria-expanded={panelOpen} aria-controls={panelId} onClick={onPanel}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="M15 5v14" />
        <path d={panelOpen ? "m8 9 3 3-3 3" : "m11 9-3 3 3 3"} />
      </svg>
    </button>
  </div>;
}

function MobileNoteView({ path, go, embedded, say, guard }: { path: string; rev: number; go(route: string): void; say: TrashSay; guard: TrashGuard; embedded?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const editorRef = useRef<EditorHandle | null>(null);
  const flush = useRef<(() => void) | null>(null);
  const [info, setInfo] = useState<NoteInfo | null>(null);
  const [reading, setReading] = useState("");
  const [editing, setEditing] = useState(() => isUntitledPath(path));
  const [panelOpen, setPanelOpen] = useState(false);
  const panelId = useId();
  const [label, setLabel] = useState("Cargando…");
  const [message, setMessage] = useState("");
  const [status, setStatus] = useState("todo");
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
      const text = draft?.text ?? d.text;
      const parts = splitNote(text); fm = parts.fm; hash = draft?.baseHash ?? d.hash; latest = text;
      const parsed = parseNote(text, path);
      setStatus(String(parsed.frontmatter.status ?? "todo"));
      const operations = await loadMutations();
      if (dead || !host.current) return;
      setLabel(operations.some(o => o.body.path === path && o.state === "conflict") ? "Conflicto" : draft ? "Pendiente de sincronizar" : "Guardado");
      editor = createEditor(host.current, parts.body, { onChange: change, onSave: enqueue, onFollow: target => void followNoteTarget(target, go),
        ...(isUntitledPath(path) ? { placeholder: "Empieza a escribir: la primera línea será el título de la nota" } : {}) });
      if (isUntitledPath(path)) editor.focus();
      editorRef.current = editor;
      setReading(parts.body);
      setInfo(d);
      if (draft && !operations.some(o => o.body.path === path && o.state !== "applied" && o.body.text === draft.text)) { generation = 1; enqueue(); }
      void api("POST", "/api/note/open", { path }).catch(() => {});
    })().catch(showError);
    const onTask = async (e: Event) => {
      const value = (e as CustomEvent<TaskStatus>).detail;
      try {
        clearTimeout(timer);
        if (generation && generation !== queued) enqueue();
        if (!editor) return;
        latest = materializeTask(fm + editor.getBody(), path, value);
        fm = splitNote(latest).fm;
        if (!dead) { setStatus(value); setLabel("Guardando en el dispositivo…"); }
        await setTaskStatus(path, value, { text: latest, baseHash: hash });
        if (!dead) setLabel("Pendiente de sincronizar");
      } catch (err) { showError(err); }
    };
    const onMutations = (e: Event) => {
      const operations = (e as CustomEvent<StoredMutation[]>).detail.filter(o => o.body.path === path);
      for (const op of operations) if (op.state === "applied" && op.result && op.body.baseHash === hash) {
        if (op.body.kind === "task" && op.result.text) {
          latest = reconcileTaskAcknowledgement(fm + (editor?.getBody() ?? splitNote(latest).body), op.result.text, op.body.status);
          fm = splitNote(latest).fm;
        }
        hash = op.result.hash;
        if (generation > queued) void persistDraft(path, latest, hash).catch(showError);
      }
      if (operations.some(o => o.state === "conflict")) setLabel("Conflicto");
      else if (operations.some(o => o.state === "failed")) setLabel("Error al sincronizar");
      else if (operations.some(o => o.state === "pending")) setLabel("Pendiente de sincronizar");
      else if (queued === generation) setLabel("Guardado");
    };
    window.addEventListener("kioku:mutations", onMutations);
    host.current?.addEventListener("kioku-task-status", onTask);
    const node = host.current;
    return () => {
      const ed = editor;
      const autoName = !deletingRef.current && !renamedRef.current && isUntitledPath(path) && !!ed;
      const body = ed?.getBody() ?? "";
      const hashAtLeave = hash;
      const saving = !deletingRef.current && ed ? enqueue() : Promise.resolve(true);
      if (autoName) void saving.then((ok) => { if (ok) return finishUntitledMobile(path, body, hashAtLeave); }).catch(() => { /* la cola conserva el texto */ });
      dead = true; clearTimeout(timer); window.removeEventListener("kioku:mutations", onMutations); node?.removeEventListener("kioku-task-status", onTask); editor?.destroy(); editorRef.current = null; flush.current = null;
    };
  }, [path]);
  const toggleEditing = () => {
    if (editing) {
      setReading(editorRef.current?.getBody() ?? reading);
      flush.current?.();
    } else requestAnimationFrame(() => editorRef.current?.focus());
    setEditing(!editing);
  };
  const n = info?.note;
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);
  const renamedRef = useRef(false);
  const canRename = !!n && n.type !== "block" && n.type !== "area";
  const mobileIcon = typeof n?.fm.icon === "string" && n.fm.icon ? n.fm.icon : "";
  const back = () => { if (history.length > 1) history.back(); else go("/hoy"); };
  const trashMobile = async () => {
    if (deleting || !n) return;
    deletingRef.current = true;
    setDeleting(true);
    const ok = await trashNote(path, n.title || path, guard, say);
    if (!ok) { deletingRef.current = false; setDeleting(false); return; }
    go("/hoy");
  };
  const handleMobileRename = async (payload: { title?: string; fileName?: string; folder?: string }) => {
    if (!navigator.onLine) throw new Error("Renombrar requiere conexión con el portátil");
    const pending = await loadMutations();
    if (pending.some((o) => o.body.path === path && o.state !== "applied") || label.includes("Guardando") || label.includes("Pendiente")) {
      throw new Error("Espera a que se sincronice la nota antes de renombrar");
    }
    const cur = await api<NoteInfo>("GET", `/api/note?path=${encodeURIComponent(path)}`);
    const res = await api<{ path: string; title: string; hash: string }>("POST", "/api/note/rename", { path, ...payload, hash: cur.hash });
    renamedRef.current = true;
    if (res.path !== path) { go(`${n?.type === "project" ? "/proyecto" : "/nota"}/${res.path}`); return; }
    const fresh = await api<NoteInfo>("GET", `/api/note?path=${encodeURIComponent(path)}`);
    setInfo(fresh);
  };
  return <div class="note-layout"><div class="note-main"><header class="note-head">{!embedded && <button class="back subtle" onClick={back}>‹ Atrás</button>}<div class="note-head-left">{mobileIcon && <span class="note-head-icon" aria-hidden="true">{mobileIcon}</span>}<div class="crumbs" title={path}>{folderCrumb(path)}</div>{canRename && <button type="button" class="link small rename-btn" onClick={() => setRenaming(true)}>Renombrar</button>}{n && <button type="button" class="link small danger-link mobile-trash" disabled={deleting} onClick={() => void trashMobile()}>Borrar</button>}</div><div class="save" title={message}>{label}</div>
    {info && <NoteActions editing={editing} onEdit={toggleEditing} panelOpen={panelOpen} onPanel={() => setPanelOpen(!panelOpen)} panelId={panelId} />}
    </header>
    <aside id={panelId} class="note-side" hidden={!panelOpen} aria-label="Panel de la nota">
      {n && <KioNoteActions path={path} go={go} beforeAsk={async () => { flush.current?.(); }} />}
      <LinkList title="Enlaces entrantes" empty="Nadie enlaza aquí todavía." items={info?.backlinks ?? []} go={go} />
    </aside>
    {renaming && n && <RenameModal path={path} title={n.title} type={n.type} onClose={() => setRenaming(false)} onSubmit={handleMobileRename} />}
    {message && <div class="banner warn" role="alert">{message}</div>}
    {label === "Conflicto" && <div class="banner warn">El original se conservó. Revisa la copia y resuelve el conflicto en Más.</div>}
    {n && (n.type === "task" || n.type === "capture" || needsTitleHeading(editing ? info?.text ?? "" : reading, n.title)) && <h1 class="note-title">{n.title}</h1>}
    {n?.type === "task" && <label class="note-status">Estado <select value={status} onChange={e => host.current?.dispatchEvent(new CustomEvent("kioku-task-status", { detail: e.currentTarget.value }))}>{TASK_STATUS.map(x => <option key={x} value={x}>{STATUS_LABEL[x]}</option>)}</select></label>}
    {!editing && info && <NoteMarkdown body={reading} go={go} />}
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

function DesktopNoteView({ path, rev, go, embedded, say, guard }: { path: string; rev: number; go(route: string): void; say: TrashSay; guard: TrashGuard; embedded?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const s = useRef({ fm: "", hash: "", dirty: false, timer: 0, saving: false, savePromise: null as Promise<void> | null, sent: "", editor: null as EditorHandle | null });
  const [state, setState] = useState<SaveState>("saved");
  const [msg, setMsg] = useState("");
  const [info, setInfo] = useState<NoteInfo | null>(null);
  const [reading, setReading] = useState("");
  const [editing, setEditing] = useState(() => isUntitledPath(path));
  const [panelOpen, setPanelOpen] = useState(false);
  const panelId = useId();
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [iconsOpen, setIconsOpen] = useState(false);
  const iconBtn = useRef<HTMLButtonElement>(null);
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
    const c = s.current;
    if (editing) {
      setReading(c.editor?.getBody() ?? reading);
      if (c.dirty) void save();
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
        if (!splitNote(d.text).body.trim()) await api("POST", "/api/note/delete", { path });
        return;
      }
      await renameUntitled(path, t, s.current.hash);
    } catch { /* si falla, la nota se queda como «Sin título»: no se pierde nada */ }
  };

  // Crear el editor al abrir la nota; guardar pendiente y destruirlo al salir.
  useEffect(() => {
    let dead = false;
    const c = s.current;
    c.editor = null; c.dirty = false; c.hash = ""; c.fm = ""; c.saving = false; c.savePromise = null;
    setLoadErr(null); setInfo(null); mark("saved");
    api<NoteInfo>("GET", `/api/note?path=${encodeURIComponent(path)}`).then(
      (d) => {
        if (dead || !host.current) return;
        const { fm, body } = splitNote(d.text);
        c.fm = fm; c.hash = d.hash;
        setReading(body);
        setInfo(d);
        c.editor = createEditor(host.current, body, {
          onChange: () => { c.dirty = true; mark("dirty"); clearTimeout(c.timer); c.timer = window.setTimeout(() => void save(), 800); },
          onSave: () => void save(),
          ...(isUntitledPath(path) ? { placeholder: "Empieza a escribir: la primera línea será el título de la nota" } : {}),
          onFollow: target => void followNoteTarget(target, go),
        });
        void api("POST", "/api/note/open", { path });
        if (isUntitledPath(path)) c.editor.focus();
      },
      (e: Error) => { if (!dead) setLoadErr(e.message); },
    );
    return () => {
      dead = true;
      const ed = c.editor;
      const body = ed?.getBody() ?? "";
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
    if (!fresh || !c.editor || fresh.path !== path) return;
    setInfo(fresh);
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

  const setProp = async (props: Record<string, unknown>) => {
    if (s.current.dirty) await save();
    await api("POST", "/api/note/props", { path, props });
    await reloadFromDiskKeepEditor();
  };
  const reloadFromDiskKeepEditor = async () => {
    const d = await api<NoteInfo>("GET", `/api/note?path=${encodeURIComponent(path)}`);
    s.current.fm = splitNote(d.text).fm;
    s.current.hash = d.hash;
    setInfo(d);
  };

  const handleRename = async (payload: { title?: string; fileName?: string; folder?: string }) => {
    if (s.current.dirty) await save();
    const res = await api<{ path: string; title: string; hash: string }>("POST", "/api/note/rename", {
      path,
      ...payload,
      hash: s.current.hash,
    });
    s.current.dirty = false;
    handledRef.current = true;
    if (res.path !== path) {
      go(`${info?.note?.type === "project" ? "/proyecto" : "/nota"}/${res.path}`);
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

  const trash = async () => {
    const ok = await trashNote(path, info?.note?.title ?? path, guard, say);
    if (!ok) return;
    handledRef.current = true;
    s.current.dirty = false;
    clearTimeout(s.current.timer);
    go("/hoy");
  };

  if (loadErr) return <div class="empty">No se pudo abrir la nota: {loadErr}</div>;
  const n = info?.note;
  const fm = n?.fm ?? {};
  const canRename = !!n && n.type !== "block" && n.type !== "area";
  const curIcon = typeof fm.icon === "string" ? fm.icon : "";
  const aliases = Array.isArray(fm.aliases) ? fm.aliases.map(String) : [];
  return (
    <div class="note-layout">
      <div class="note-main">
        <header class="note-head">
          <div class="note-head-left">
            {n && !n.fmError && (
              <button type="button" ref={iconBtn} class={`icon-pick ${curIcon ? "set" : ""}`} aria-expanded={iconsOpen} title={curIcon ? "Cambiar icono" : "Añadir icono"} onClick={() => setIconsOpen(!iconsOpen)}>
                {curIcon || <span class="icon-add">☺︎ Icono</span>}
              </button>
            )}
            {iconsOpen && (
              <Popover anchor={iconBtn.current} label="Icono de la nota" onClose={() => setIconsOpen(false)}>
                <div class="icon-grid" role="group" aria-label="Icono de la nota">
                  {NOTE_ICONS.map((ic) => (
                    <button key={ic || "none"} type="button" class={`icon-opt ${curIcon === ic ? "on" : ""}`} title={ic ? `Usar ${ic}` : "Sin icono"}
                      onClick={() => { setIconsOpen(false); void setProp({ icon: ic || null }); }}>{ic || "×"}</button>
                  ))}
                </div>
              </Popover>
            )}
            <div class="crumbs" title={path}>{folderCrumb(path)}</div>
          </div>
          <div class="note-head-right">
            <div class={`save save-${state}`} title={msg}>{SAVE_LABEL[state]}</div>
            {info && <NoteActions editing={editing} onEdit={toggleEditing} panelOpen={panelOpen} onPanel={() => setPanelOpen(!panelOpen)} panelId={panelId} />}
            {n && <RowMenu label="Opciones de la nota" items={[
              canRename && { label: "Renombrar o mover", icon: "edit", run: () => setRenaming(true) },
              { label: "Ver en el grafo", icon: "graph", run: () => go(`/grafo/${path}`) },
              !embedded && { label: "Mover a la papelera", icon: "trash", danger: true, run: () => void trash() },
            ]} />}
          </div>
        </header>
        {renaming && n && <RenameModal path={path} title={n.title} type={n.type} onClose={() => setRenaming(false)} onSubmit={handleRename} />}
        {state === "conflict" && (
          <div class="banner warn" role="alert">
            <span>{msg || "El archivo cambió fuera de Kioku."}</span>
            <button onClick={() => void reloadFromDisk()}>Cargar versión del disco</button>
            <button onClick={() => void save(true)}>Conservar la mía (sobrescribe)</button>
          </div>
        )}
        {n?.fmError && <div class="banner warn">El frontmatter YAML de esta nota es inválido; Kioku no lo modificará.</div>}
        {n && !isUntitledPath(path) && (n.type === "capture" || n.type === "task" || needsTitleHeading(editing ? info?.text ?? "" : reading, n.title)) && <h1 class="note-title">{n.title}</h1>}
        {!editing && info && <NoteMarkdown body={reading} go={go} />}
        <div class="editor" ref={host} hidden={!editing} />
        {editing && <div class="hint" aria-hidden="true"><kbd>/</kbd> formato · <kbd>[[</kbd> enlazar · <kbd>{MOD} ↵</kbd> abrir enlace o marcar casilla</div>}
      </div>
      <aside id={panelId} class="note-side" hidden={!panelOpen} aria-label="Panel de la nota">
        {n && (
          <section>
            <h3>Propiedades</h3>
            <dl class="props">
              <dt>Tipo</dt>
              <dd>
                {(n.type === "note" || n.type === "resource") && !n.fmError ? (
                  <select aria-label="Tipo de nota" value={n.type} onChange={(e) => void setProp({ type: e.currentTarget.value })}>
                    <option value="note">Nota</option>
                    <option value="resource">Recurso</option>
                  </select>
                ) : TYPE_LABEL[n.type] ?? n.type}
              </dd>
              {n.type === "task" && (
                <>
                  <dt>Estado</dt>
                  <dd><select value={String(fm.status ?? "todo")} onChange={(e) => void setProp({ status: e.currentTarget.value, ...(e.currentTarget.value === "done" ? {} : { done_at: null }) })}>
                    {TASK_STATUS.map((x) => <option key={x} value={x}>{STATUS_LABEL[x]}</option>)}
                  </select></dd>
                  <dt>Fecha</dt>
                  <dd><input type="date" value={String(fm.due ?? "")} onChange={(e) => void setProp({ due: e.currentTarget.value || null })} /></dd>
                  <dt>Prioridad</dt>
                  <dd><PrioritySelector value={fm.priority} onChange={(priority) => void setProp({ priority: priority })} /></dd>
                  <dt>Proyecto</dt><dd>{String(fm.project ?? "—")}</dd>
                </>
              )}
              {n.type === "project" && (
                <>
                  <dt>Estado</dt>
                  <dd><select value={String(fm.status ?? "active")} onChange={(e) => void setProp({ status: e.currentTarget.value })}>
                    {PROJECT_STATUS.map((x) => <option key={x} value={x}>{PROJECT_LABEL[x]}</option>)}
                  </select></dd>
                </>
              )}
              <ExtraProps fm={fm} type={n.type} setProp={setProp} />
              {!n.fmError && (
                <>
                  <dt>Etiquetas</dt>
                  <dd>
                    <ChipListEditor
                      items={n.tags}
                      prefix="#"
                      placeholder="+ etiqueta"
                      ariaLabel="Añadir etiqueta"
                      onSave={(tags) => setProp({ tags })}
                    />
                  </dd>
                </>
              )}
              {n.fmError && n.tags.length > 0 && (<><dt>Etiquetas</dt><dd class="tagrow">{n.tags.map((t) => <span class="chip" key={t}>#{t}</span>)}</dd></>)}
            </dl>
            {!n.fmError && (
              <details class="more-props">
                <summary>Más opciones</summary>
                <label class="more-label">Alias<span class="muted small"> · otros nombres para [[enlazar]] esta nota</span></label>
                <ChipListEditor items={aliases} placeholder="+ alias" ariaLabel="Añadir alias" onSave={(next) => setProp({ aliases: next })} />
                <label class="more-label">Propiedad nueva</label>
                <AddProp setProp={setProp} />
              </details>
            )}
            {n.type === "project" && !embedded && <button class="link" onClick={() => go(`/proyecto/${path}`)}>Abrir panel del proyecto →</button>}
          </section>
        )}
        <KioNoteActions path={path} go={go} beforeAsk={async () => { if (s.current.dirty) await save(); }} />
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
