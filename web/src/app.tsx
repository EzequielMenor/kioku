import { render } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import "./typography.css";
import "./app.css";
import { UNAUTHORIZED_EVENT, api, lsGet, lsSet, setDemoTransport } from "./api.ts";
import { MANAGE_KIO_EVENT } from "./kio-events.ts";
import { Companion, KioFace, furOf } from "./companion.tsx";
import { useLocalKioAppearance } from "./kio-appearance-settings.tsx";
import { MOD } from "./keys.ts";
import { enrollmentToken } from "./device-access-model.ts";
import { disableDemoMode, enableDemoMode, isDemoMode, isStaticDemoHost } from "./demo/mode.ts";
import { askCaptureConvert, askConfirm } from "./dialogs.tsx";
import { captureUndoError, undoCaptureConvert } from "./capture-convert.ts";
import { WorkspaceDialog } from "./workspace-dialog.tsx";
import { CaptureOverlay } from "./capture-overlay.tsx";
import { captureNotice, type CaptureOutcome } from "./capture-flow.ts";
import { useApi, useMedia, useRevision, useRoute, encodeRoute } from "./hooks.ts";
import { extractKey } from "./pairing.ts";
import { SEAL_PATH } from "./seal.ts";
import { MOBILE_HIDDEN, getRole, isAdmin, isMobile, setRole } from "./role.ts";
import { formatAgo, startOffline, useOffline, wipeOffline, setTaskStatus } from "./offline/runtime.ts";
import { repeatOf, undoneText } from "./series.ts";
import { TYPE_LABEL } from "./type-label.ts";
import { KioRecent } from "./kio-box.tsx";
import { KioNudge } from "./kio-nudge.tsx";
import { HabitsToday } from "./db-trackers.tsx";
import { navPrevious, navSaveScroll, navSavedScroll } from "./nav-history.ts";
import { UNTITLED, extractFolders, isKioJournal, isKnowledgeNote, listKnowledgeNotes, noteFolder, splitBaseRows, splitKioJournal } from "./notes-model.ts";
import { trashNote } from "./trash.ts";
import { priorityLabel } from "./priority.ts";
import { OpView } from "./proposal-ops.tsx";
import { SeriesChips, TaskBoard, TaskTable, taskStatusLabel } from "./task-views.tsx";
import {
  TASK_FILTER_KEYS, applyTaskFilters, canDoToday, filterTasks, groupOpenTasks, isOpenTask, liveProject, parseTaskFilters, projectOptions,
  type TaskFilterSettings,
} from "./task-groups.ts";
import { nextToast, pushToast, type ToastTurn } from "./toasts.ts";
import { TaskFilterBar, useDoToday } from "./tasks-view.tsx";
import { ItemPanel } from "./item-panel.tsx";
import { RowMenu } from "./row-menu.tsx";
import { LineIcon, type IconName } from "./icons.tsx";
import { draftAbout } from "./kio-draft.ts";
import { SectionTabs } from "./section-tabs.tsx";
import { TemplatePicker } from "./template-picker.tsx";
import { afterLoad, lazyNamed } from "./lazy.tsx";
import { parseSearchQuery, removeSearchChip, searchTokenAt, foldSearchText, SEARCH_DATE_RULE, SEARCH_OPERATORS_HELP, type SearchChip } from "../../src/core/search-query.ts";
import { BackupsBanner } from "./backups-banner.tsx";
import type { SettingsViewProps } from "./settings-view.tsx";
import type {
  CalendarEntry, CalendarResponse, FocusState, NoteListItem, Proposal, ResumeCard, SearchHit, TaskRow, TaskStatus, TemplatesInfo, TodayView,
} from "./types.ts";
import "./desktop.css"; // la última: afina en escritorio lo que definen las demás

type Go = (route: string) => void;
type ToastAction = { label: string; run(): void };
type Toast = { text: string; error?: boolean; action?: ToastAction; /** Segunda acción, detrás de la principal. */ also?: ToastAction; ms?: number; /** Espera su turno y vuelve si otro aviso lo tapa. */ keep?: boolean };
function ToastView({ toast, onClose }: { toast: Toast; onClose(): void }) {
  return (
    <div class={`toast ${toast.error ? "err" : ""}`} role="status">
      <span>{toast.text}</span>
      {[toast.action, toast.also].map((a) => a && <button key={a.label} onClick={(e) => { if (e.detail > 1) return; /* el segundo clic de un doble clic caería en el aviso siguiente */ onClose(); a.run(); }}>{a.label}</button>)}
    </div>
  );
}
/** Aviso de la app, para lo que vive fuera del componente (completar una tarea desde cualquier lista). */
let toastApi: ((t: Toast) => void) | null = null;
type Say = (t: string, e?: boolean, action?: Toast["action"]) => void;
type Guard = <T>(fn: () => Promise<T>) => Promise<T | undefined>;

// Vistas perezosas: cada ruta descarga su fragmento (con hash) al entrar por primera vez.
const CalendarView = lazyNamed<{ rev: number; guard?: unknown; say?: unknown }>(() => import("./calendar.tsx"), "CalendarView");
const DatabasesList = lazyNamed<{ rev: number; go?: unknown; guard?: unknown }>(() => import("./databases.tsx"), "DatabasesList");
const DatabaseView = lazyNamed<{ path: string; rev: number; go?: unknown; guard?: unknown; say?: unknown }>(() => import("./databases.tsx"), "DatabaseView");
const GraphView = lazyNamed<{ rev: number; go: Go; focus?: string }>(() => import("./graph.tsx"), "GraphView");
const NoteView = lazyNamed<{ path: string; rev: number; go(route: string): void; say: Say; guard: Guard; embedded?: boolean }>(() => import("./note-view.tsx"), "NoteView");
const AssistantView = lazyNamed<{ rev: number; say: Say; go: Go; demo?: boolean; open?: string }>(() => import("./assistant.tsx"), "AssistantView");
const AssistantActivity = lazyNamed<{ rev: number; say: Say }>(() => import("./assistant.tsx"), "AssistantActivity");
const AssistantMemory = lazyNamed<{ rev: number; say: Say }>(() => import("./assistant.tsx"), "AssistantMemory");
const AssistantRoutines = lazyNamed<{ rev: number; say: Say; go: Go }>(() => import("./assistant-routines.tsx"), "AssistantRoutines");
const AssistantManagement = lazyNamed<{ onClose(): void; go?(route: string): void }>(() => import("./assistant-management.tsx"), "AssistantManagement");
const UpdateBanner = lazyNamed<{ go: Go }>(() => afterLoad().then(() => import("./update-panel.tsx")), "UpdateBanner", true);
const SettingsView = lazyNamed<SettingsViewProps>(() => import("./settings-view.tsx"), "SettingsView");
const DeviceEnrollment = lazyNamed<object>(() => import("./device-access.tsx"), "DeviceEnrollment");
const DemoBar = lazyNamed<{ onReset(): void; onLanding(): void; onExit?(): void }>(() => import("./landing.tsx"), "DemoBar");
const LandingView = lazyNamed<{ theme: string; setTheme(t: string): void; onStartDemo(route?: string): void }>(() => import("./landing.tsx"), "LandingView");
const TrashView = lazyNamed<{ rev: number; guard: Guard; say: Say }>(() => import("./trash-view.tsx"), "TrashView");
const MeetingsView = lazyNamed<{ rev: number; go: Go; guard: Guard }>(() => import("./meetings.tsx"), "MeetingsView");
const DecisionsView = lazyNamed<{ rev: number; go: Go }>(() => import("./decisions.tsx"), "DecisionsView");
const DayPlanCard = lazyNamed<{ rev: number; go: Go; say: Say }>(() => import("./day-plan.tsx"), "DayPlanCard", true);

let demoEnginePending: Promise<typeof import("./demo/engine.ts")> | null = null;
function loadDemoEngine(): Promise<typeof import("./demo/engine.ts")> {
  demoEnginePending ??= import("./demo/engine.ts").then(
    (m) => m,
    (e: unknown) => { demoEnginePending = null; throw e; },
  );
  return demoEnginePending;
}

const ICONS: Record<string, string> = {
  hoy: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  bandeja: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.7 4H7.3a2 2 0 0 0-1.8 1.1z"/>',
  proyectos: '<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2z"/>',
  tareas: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  notas: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z"/><path d="M14 2v4a2 2 0 0 0 2 2h4M8 13h8M8 17h8M8 9h2"/>',
  propuestas: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  bases: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 4v16"/>',
  grafo: '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="8" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M8.2 7.2l7.6.4M7.4 8.2l3.6 7.9M16.6 10.1l-3.4 5.9"/>',
  asistente: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/><path d="M9 11h6M9 14h3"/>',
  calendario: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  diario: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>',
};
const Seal = () => <svg class="seal" viewBox="12 12 76 76" aria-hidden="true"><rect x="12" y="12" width="76" height="76" rx="9" /><path d={SEAL_PATH} /></svg>;
const Icon = ({ name }: { name: string }) => <svg viewBox="0 0 24 24" aria-hidden="true" dangerouslySetInnerHTML={{ __html: ICONS[name] }} />;

const NAV: { route: string; label: string; key: string; icon: string }[] = [
  { route: "/hoy", label: "Hoy", key: "h", icon: "hoy" },
  { route: "/asistente", label: "Kio", key: "a", icon: "asistente" },
  { route: "/notas", label: "Notas", key: "n", icon: "notas" },
  { route: "/tareas", label: "Tareas", key: "t", icon: "tareas" },
  { route: "/proyectos", label: "Proyectos", key: "p", icon: "proyectos" },
  { route: "/calendario", label: "Calendario", key: "c", icon: "calendario" },
  { route: "/bases", label: "Bases", key: "d", icon: "bases" },
];
/** Barra lateral: primero lo de cada día, en el mismo orden que las pestañas del iPhone; después, lo que organiza el resto. */
const SIDE_GROUPS: { label: string | null; routes: string[] }[] = [
  { label: null, routes: ["/hoy", "/notas", "/asistente", "/tareas", "/calendario"] },
  { label: "Organizar", routes: ["/proyectos", "/bases"] },
];
/** Pantallas que viven dentro de una sección: siguen teniendo ruta y atajo «g …», pero no ocupan sitio en el menú. */
const SECONDARY: { route: string; label: string; key: string }[] = [
  { route: "/bandeja", label: "Sin organizar", key: "b" },
  { route: "/grafo", label: "Grafo", key: "g" },
  { route: "/propuestas", label: "Propuestas", key: "r" },
  { route: "/ajustes", label: "Ajustes", key: "s" },
  { route: "/papelera", label: "Papelera", key: "" },
];
/** Sección del menú que se ilumina para cada ruta. */
const SECTION_OF: Record<string, string> = { bandeja: "/notas", reuniones: "/notas", nota: "/notas", grafo: "/notas", papelera: "/notas", proyecto: "/proyectos", propuestas: "/asistente", conexiones: "/ajustes" };

/** Entradas de navegación que ve quien usa la interfaz (`MOBILE_HIDDEN` lista las que el móvil no tiene). */
const visibleNav = () => NAV.filter((n) => !(isMobile() && MOBILE_HIDDEN.has(n.route)));
const visibleSecondary = () => SECONDARY.filter((n) => !(isMobile() && (MOBILE_HIDDEN.has(n.route) || n.route === "/papelera")));

const enc = (p: string) => encodeRoute(p);
const localToday = () => new Date().toLocaleDateString("sv"); // YYYY-MM-DD en hora local
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function relDate(d: string | null, today?: string): string {
  if (!d) return "";
  if (!today) return d;
  const diff = Math.round((Date.parse(d) - Date.parse(today)) / 86_400_000);
  if (diff === 0) return "hoy";
  if (diff === 1) return "mañana";
  if (diff === -1) return "ayer";
  if (diff < 0) return `hace ${-diff} d`;
  return diff < 7 ? `en ${diff} d` : d;
}

/** j/k mueven la selección por filas (.task, .cards .card, .rows li); Enter abre; x marca/desmarca. */
function listNav(e: KeyboardEvent): boolean {
  const rows = [...document.querySelectorAll<HTMLElement>("main .task, main .cards > .card, main .rows > li")];
  if (!rows.length || !["j", "k", "Enter", "x"].includes(e.key)) return false;
  const cur = rows.findIndex((r) => r.classList.contains("kb-sel"));
  if (e.key === "j" || e.key === "k") {
    const next = Math.max(0, Math.min(rows.length - 1, cur < 0 ? 0 : cur + (e.key === "j" ? 1 : -1)));
    rows.forEach((r, i) => r.classList.toggle("kb-sel", i === next));
    rows[next].scrollIntoView({ block: "nearest" });
    e.preventDefault();
    return true;
  }
  if (cur < 0) return false;
  if (e.key === "Enter") { rows[cur].querySelector<HTMLElement>("a")?.click(); e.preventDefault(); return true; }
  const box = rows[cur].querySelector<HTMLInputElement>("input[type=checkbox]");
  if (e.key === "x" && box) { box.click(); e.preventDefault(); return true; }
  return false;
}

// ───────────────────────────── App ─────────────────────────────

const bootDemo = isDemoMode();
if (bootDemo) enableDemoMode();

function App() {
  const [route, setRoute] = useRoute();
  const [demo, setDemo] = useState(bootDemo);
  const [toasts, setToasts] = useState<ToastTurn<Toast>>({ current: null, pending: [] });
  const toast = toasts.current;
  const closeToast = () => setToasts(nextToast);
  const [overlay, setOverlay] = useState<null | "palette" | "capture" | "help" | "context" | "endfocus" | "more" | "assistant-management" | "new-note">(null);
  const [newNotePick, setNewNotePick] = useState<{ folder?: string; info: TemplatesInfo } | null>(null);
  const [ctxPath, setCtxPath] = useState<string | null>(null);
  const [item, setItem] = useState<string | null>(null); // elemento abierto en la ficha lateral (solo escritorio)
  const wide = useMedia("(min-width: 721px)");
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => setItem(null), [route, wide]);
  useLayoutEffect(() => {
    // Una visita nueva empieza arriba; al volver con «Atrás» se recupera el scroll que tenía (JARV-2). Los datos llegan
    // después del primer pintado, así que se reintenta unos fotogramas hasta que la página es lo bastante alta.
    // El panel de la nota en escritorio tiene su propio scroll (.note-main) y no se toca.
    // Antes de pintar: un aviso de scroll rezagado de la pantalla anterior pisaría la posición guardada antes de leerla.
    const el = mainRef.current;
    const set = (y: number) => { if (el) el.scrollTop = y; else if (typeof window !== "undefined") window.scrollTo(0, y); };
    const y = navSavedScroll();
    set(0);
    if (!y) return;
    // setTimeout y no requestAnimationFrame: también funciona con la ventana en segundo plano.
    let tries = 0, timer = 0;
    const attempt = () => { set(y); const now = el ? el.scrollTop : window.scrollY; if (Math.abs(now - y) > 2 && ++tries < 60) timer = window.setTimeout(attempt, 25); };
    timer = window.setTimeout(attempt, 0);
    return () => clearTimeout(timer);
  }, [route]);
  useEffect(() => {
    const open = () => { if (isAdmin()) setOverlay("assistant-management"); };
    window.addEventListener(MANAGE_KIO_EVENT, open);
    return () => window.removeEventListener(MANAGE_KIO_EVENT, open);
  }, []);
  const [theme, setTheme] = useState(lsGet("theme") ?? "auto");
  const isLanding = route === "/inicio";
  const rev = useRevision((e) => {
    if (e.kind === "navigate" && e.route) setRoute(e.route);
    if (e.kind === "capture.result" && e.result) captureDone(e.result as CaptureOutcome);
  });
  const focus = useApi<FocusState>(isLanding ? null : "/api/focus", rev).data;
  const counts = useApi<TodayView>(isLanding ? null : "/api/today", rev).data;
  const [locked, setLocked] = useState(false);

  const canExitDemo = !isStaticDemoHost(location.hostname);
  const activateDemo = async (targetRoute = "/hoy") => {
    try {
      const m = await loadDemoEngine();
      enableDemoMode();
      setDemoTransport(m.handleDemoApi, m.onDemoChange);
      setDemo(true);
      setLocked(false);
      setRoute(targetRoute);
    } catch (e) {
      say(`No se pudo cargar la demo: ${errText(e)}`, true);
    }
  };
  const exitDemo = () => {
    disableDemoMode();
    setDemoTransport(null);
    setDemo(false);
    setLocked(false);
    setRoute("/hoy");
  };
  const resetDemo = () => {
    void loadDemoEngine().then((m) => { m.resetDemoState(); say("Datos de prueba restaurados."); }, (e) => say(errText(e), true));
  };

  useEffect(() => {
    if (route === "/demo") void activateDemo("/hoy");
    if (route === "/captura") { setRoute("/hoy"); setOverlay("capture"); } // «Captura rápida» de la app de Mac al abrir la ventana
  }, [route]);
  useEffect(() => {
    // Con la ventana ya abierta no se navega: la nota que estés escribiendo sigue en su sitio.
    const open = () => setOverlay("capture");
    addEventListener("kioku:capture", open);
    return () => removeEventListener("kioku:capture", open);
  }, []);

  useEffect(() => {
    const on = () => { if (!demo) { setLocked(true); void wipeOffline(); } };
    addEventListener(UNAUTHORIZED_EVENT, on);
    return () => removeEventListener(UNAUTHORIZED_EVENT, on);
  }, [demo]);
  const [, setRoleTick] = useState(0);
  const [roleChecked, setRoleChecked] = useState(() => bootDemo || lsGet("role") === "mobile" || lsGet("role") === "full");
  useEffect(() => {
    if (demo) { setRole("full"); setRoleChecked(true); return; }
    let dead = false;
    startOffline(); // sin red el rol sale de lo último visto; startOffline solo actúa en el móvil
    api<{ role: "full" | "mobile"; admin?: boolean }>("GET", "/api/session").then(
      (r) => {
        if (dead) return;
        const admin = r.admin !== false && r.role === "full";
        const changed = r.role !== getRole() || admin !== isAdmin();
        setRole(r.role, admin);
        startOffline();
        setRoleChecked(true);
        if (changed) setRoleTick((n) => n + 1);
      },
      () => { if (!dead) setRoleChecked(true); },
    );
    return () => { dead = true; };
  }, [demo]);
  const off = useOffline();
  const mobile = isMobile();

  const show = (t: Toast) => setToasts((s) => pushToast(s, t));
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(closeToast, toast.ms ?? (toast.error || toast.action ? 6000 : 2800));
    return () => clearTimeout(timer);
  }, [toast]);
  toastApi = show;
  /** Kio ha terminado con una captura enviada antes: se dice qué ha pasado, dondequiera que estés. */
  const captureDone = (outcome: CaptureOutcome) => {
    const n = captureNotice(outcome);
    const undo = async () => {
      const warnings: string[] = [];
      try {
        for (const id of n.undoIds) warnings.push(...((await api<{ warnings?: string[] }>("POST", "/api/assistant/undo", { id })).warnings ?? []));
        say(undoneText({ warnings }));
      }
      catch (e) { say(errText(e), true); }
    };
    show({
      text: n.text, ms: 12_000, keep: true, action: { label: "Abrir", run: () => setRoute(n.open) },
      ...(n.undoIds.length ? { also: { label: "Deshacer", run: () => void undo() } } : {}),
    });
  };
  const say = (text: string, error = false, action?: Toast["action"]) => show({ text, error, action });
  const guard = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    try { return await fn(); } catch (e) { say(errText(e), true); return undefined; }
  };

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    lsSet("theme", theme);
  }, [theme]);

  // Atajos de teclado globales (no se disparan mientras se escribe).
  useEffect(() => {
    let g = 0;
    const onKey = (e: KeyboardEvent) => {
      if (!overlay && !(e.target as HTMLElement).closest("input, textarea, select, .cm-editor") && !e.ctrlKey && !e.metaKey && !e.altKey && listNav(e)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setOverlay("palette"); return; }
      const t = e.target as HTMLElement;
      const typing = t.closest("input, textarea, select, .cm-editor");
      // Atrás: ⌘[ (como Safari y Finder) o ⌥←, fuera de un campo de texto y sin diálogos abiertos.
      if (!typing && !overlay && !document.querySelector(".scrim, dialog[open]") && ((e.metaKey && e.key === "[") || (e.altKey && e.key === "ArrowLeft")) && navPrevious() !== null) { e.preventDefault(); history.back(); return; }
      if (e.key === "Escape" && overlay) { setOverlay(null); return; }
      if (e.key === "Escape" && item && !document.querySelector(".scrim, dialog[open]")) { setItem(null); return; }
      if (typing || e.ctrlKey || e.metaKey || e.altKey || overlay) return;
      if (g && Date.now() - g < 1200) {
        const hit = [...visibleNav(), ...visibleSecondary()].find((n) => n.key && n.key === e.key);
        g = 0;
        if (hit) { e.preventDefault(); setRoute(hit.route); }
        return;
      }
      if (e.key === "g") { g = Date.now(); return; }
      if (e.key === "c") { e.preventDefault(); setOverlay("capture"); }
      else if (e.key === "a" && !isMobile()) { e.preventDefault(); setRoute("/asistente"); }
      else if (e.key === "f" && !isMobile()) { e.preventDefault(); void toggleFocus(); }
      else if (e.key === "?") setOverlay("help");
      else if (e.key === "/") { e.preventDefault(); setOverlay("palette"); }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  const toggleFocus = async () => {
    if (focus?.active) { setOverlay("endfocus"); return; }
    const today = counts ?? await guard(() => api<TodayView>("GET", "/api/today"));
    if (!today) return;
    const next = today.suggestion?.task;
    if (!next) {
      say("No hay una tarea sugerida ahora mismo. Pídele a Kio que cree o proponga una, o inicia una sesión de foco desde una tarea abierta.");
      return;
    }
    await guard(async () => {
      await api("POST", "/api/focus/start", { taskPath: next.path });
      say(`Foco iniciado en «${next.title}». Lo que captures quedará aparcado hasta terminar.`);
    });
  };

  const startFocus = (taskPath: string) => void guard(async () => { await api("POST", "/api/focus/start", { taskPath }); say("Foco iniciado."); });

  const openContext = (path: string) => { setCtxPath(path); setOverlay("context"); };

  const newNote = (folder?: string) => guard(async () => {
    let info: TemplatesInfo | null = null;
    if (!demo) {
      try {
        const r = await api<TemplatesInfo>("GET", "/api/templates");
        if (r.enabled && r.templates.length) info = r;
      } catch { /* demo, sin red o servidor antiguo: se crea igual que siempre */ }
    }
    if (!info) {
      const r = await api<{ path: string }>("POST", "/api/note/create", { title: UNTITLED, type: "note", folder });
      setRoute(`/nota/${r.path}`);
      return;
    }
    setNewNotePick({ folder, info });
    setOverlay("new-note");
  });

  const pickNewNote = async (title: string, template?: string) => {
    const folder = newNotePick?.folder;
    const r = await api<{ path: string }>("POST", "/api/note/create", {
      title, type: "note", ...(folder ? { folder } : {}), ...(template ? { template } : {}),
    });
    setOverlay(null);
    setNewNotePick(null);
    setRoute(`/nota/${r.path}`);
  };

  const openJournal = () => guard(async () => {
    const r = await api<{ path: string }>("POST", "/api/journal", {});
    setRoute(`/nota/${r.path}`);
  });

  if (isLanding) {
    return (
      <>
        {demo && canExitDemo && <DemoBar onReset={resetDemo} onLanding={() => setRoute("/inicio")} onExit={exitDemo} />}
        <LandingView theme={theme} setTheme={setTheme} onStartDemo={(r) => void activateDemo(r ?? "/hoy")} />
        {toast && <ToastView toast={toast} onClose={closeToast} />}
      </>
    );
  }

  if (!roleChecked) return <div class="empty muted" role="status">Cargando…</div>;
  if (locked) {
    return <LockedScreen />;
  }

  const openItem = mobile || !wide ? undefined : setItem;
  const captureButton = (
    <button class={wide ? "side-new" : "capture-fab"} aria-label="Captura rápida" aria-keyshortcuts="c" onClick={() => setOverlay("capture")}>
      <LineIcon name="edit" /><span>Captura rápida</span>{wide && <kbd aria-hidden="true">c</kbd>}
    </button>
  );
  let view;
  const [head, ...rest] = route.split("/").filter(Boolean);
  const arg = rest.join("/");
  switch (head) {
    case "bandeja": view = <InboxView rev={rev} say={say} guard={guard} />; break;
    case "reuniones": view = <MeetingsView rev={rev} go={setRoute} guard={guard} />; break;
    case "papelera": view = <TrashView rev={rev} guard={guard} say={say} />; break;
    case "proyectos": view = <ProjectsView rev={rev} go={setRoute} />; break;
    case "proyecto": view = <ProjectView key={arg} path={arg} rev={rev} go={setRoute} say={say} guard={guard} focus={focus} onContext={openContext} openItem={openItem} item={item} />; break;
    case "tareas": view = <TasksView rev={rev} go={setRoute} guard={guard} say={say} today={counts?.date} openItem={openItem} item={item} onFocus={focus?.active ? undefined : startFocus} />; break;
    case "calendario": view = <CalendarView rev={rev} guard={guard} say={say} />; break;
    case "notas": view = <NotesView rev={rev} go={setRoute} guard={guard} say={say} onNew={(folder) => void newNote(folder)} onJournal={() => void openJournal()} />; break;
    case "bases": view = arg ? <DatabaseView key={arg} path={arg} rev={rev} go={setRoute} guard={guard} say={say} /> : <DatabasesList rev={rev} go={setRoute} guard={guard} />; break;
    case "grafo": view = <GraphView key={arg} rev={rev} go={setRoute} focus={arg || undefined} />; break;
    case "asistente": view = arg === "decisiones" ? <DecisionsView rev={rev} go={setRoute} /> : arg === "actividad" ? <AssistantActivity rev={rev} say={say} /> : arg === "memoria" ? <AssistantMemory rev={rev} say={say} /> : arg === "rutinas" && !mobile ? <AssistantRoutines rev={rev} say={say} go={setRoute} /> : <AssistantView rev={rev} say={say} go={setRoute} demo={demo} open={arg?.startsWith("chat/") ? arg.slice(5) : undefined} />; break;
    case "propuestas": view = <ProposalsView rev={rev} say={say} guard={guard} />; break;
    case "conexiones": case "ajustes": view = <SettingsView mobile={mobile} demo={demo} theme={theme} setTheme={setTheme} onManageKio={() => setOverlay("assistant-management")} route={head === "conexiones" ? "/ajustes/conexiones" : route} off={off} />; break;
    case "nota": view = <NoteView key={arg} path={arg} rev={rev} go={setRoute} say={say} guard={guard} />; break;
    case "hoy": view = <TodayScreen demo={demo} rev={rev} go={setRoute} guard={guard} say={say} openItem={openItem} item={item} />; break;
    default:
      view = !head || head === "demo"
        ? <TodayScreen demo={demo} rev={rev} go={setRoute} guard={guard} say={say} openItem={openItem} item={item} />
        : <div class="page narrow"><div class="empty"><h1>Esta página no existe</h1><p class="muted">No hay ninguna sección en esa dirección.</p><a class="pill" href="#/hoy">Ir a Hoy</a></div></div>;
  }
  const activeRoute = head ? SECTION_OF[head] ?? `/${head}` : "/hoy";
  const inbox = counts?.inbox.count ?? 0;
  const subRoute = head === "nota" ? null : head === "asistente" && arg && !arg.startsWith("chat/") ? (arg === "rutinas" ? "/asistente/rutinas" : arg === "decisiones" ? "/asistente/decisiones" : "/asistente/actividad") : `/${head ?? "hoy"}`;
  const tabs = subRoute && ({
    "/notas": [["/notas", "Notas"], ["/reuniones", "Reuniones"], ["/bandeja", inbox ? `Sin organizar · ${inbox}` : "Sin organizar"], ["/grafo", "Grafo"], ...(mobile ? [] : [["/papelera", "Papelera"] as [string, string]])],
    "/asistente": [["/asistente", "Conversación"], ["/asistente/decisiones", "Decisiones"], ["/propuestas", counts?.proposals ? `Propuestas · ${counts.proposals}` : "Propuestas"], ["/asistente/actividad", "Actividad"], ...(mobile ? [] : [["/asistente/rutinas", "Rutinas"] as [string, string]])],
  } as Record<string, [string, string][]>)[activeRoute];
  const sectionClass = tabs && activeRoute === "/notas" ? "notes-section" : activeRoute === "/tareas" ? "tasks-section" : undefined;

  return (
    <div class="shell">
      <nav class="sidebar" aria-label="Navegación">
        {demo
          ? <a class="brand brand-link" href="#/inicio" title="Volver al inicio"><Seal />Kioku</a>
          : <div class="brand"><Seal />Kioku</div>}
        {wide && captureButton}
        <button class="side-search" onClick={() => setOverlay("palette")}><LineIcon name="search" /><span>Buscar</span><kbd>{MOD} K</kbd></button>
        {SIDE_GROUPS.map((g) => (
          <div key={g.label ?? "dia"} class="side-group" role="group" aria-label={g.label ?? "Cada día"}>
            {g.label && <div class="side-label" aria-hidden="true">{g.label}</div>}
            {g.routes.map((r) => visibleNav().find((n) => n.route === r)).filter((n) => !!n).map((n) => (
              <a key={n.route} href={`#${n.route}`} class={activeRoute === n.route ? "active" : ""} aria-current={activeRoute === n.route ? "page" : undefined}>
                <Icon name={n.icon} /><span>{n.label}</span>
                {n.route === "/notas" && counts && counts.inbox.count > 0 && <b class="badge" title="Sin organizar">{counts.inbox.count}</b>}
                {n.route === "/asistente" && counts && counts.proposals > 0 && <b class="badge" title="Propuestas por revisar">{counts.proposals}</b>}
              </a>
            ))}
          </div>
        ))}
        <div class="spacer" />
        <div class="side-foot">
          <a href="#/ajustes" class={`side-link ${activeRoute === "/ajustes" ? "active" : ""}`}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg><span>Ajustes</span></a>
        </div>
      </nav>
      <div class="content">
        {demo && <DemoBar onReset={resetDemo} onLanding={() => setRoute("/inicio")} onExit={canExitDemo ? exitDemo : undefined} />}
        {!mobile && !demo && !isLanding && isAdmin() && <UpdateBanner go={setRoute} />}
        {!mobile && !demo && !isLanding && isAdmin() && <BackupsBanner />}
        {focus?.active && !mobile && <FocusBar focus={focus} onEnd={() => setOverlay("endfocus")} go={setRoute} />}
        <main class={sectionClass} ref={mainRef} onScroll={(e) => navSaveScroll(e.currentTarget.scrollTop)}>{mobile && !off.online && <div class="offline-bar" role="status">{off.lastSync ? `Sin conexión · datos de ${formatAgo(off.lastSync, Date.now())}` : "Sin conexión · aún sin copia"}</div>}{tabs && <SectionTabs tabs={tabs} active={subRoute!} />}{view}</main>
      </div>
      {item && openItem && <ItemPanel key={item} path={item} rev={rev} go={setRoute} onClose={() => setItem(null)} say={say}
        onFocus={focus?.active ? undefined : startFocus} />}

      <BottomNav active={activeRoute} pending={off.pending + off.failed + off.mutations} proposals={counts?.proposals ?? 0} onMore={() => setOverlay("more")} />
      {!wide && captureButton}
      {overlay === "more" && <MoreSheet onClose={() => setOverlay(null)} onSearch={() => setOverlay("palette")} onJournal={() => { setOverlay(null); void openJournal(); }} />}
      {overlay === "palette" && <Palette go={(r) => { setOverlay(null); setRoute(r); }} onClose={() => setOverlay(null)} newNote={() => { setOverlay(null); void newNote(); }} capture={() => setOverlay("capture")}
        journal={() => { setOverlay(null); void openJournal(); }} toggleFocus={() => { setOverlay(null); void toggleFocus(); }}
        focusActive={!!focus?.active} manageAssistant={() => setOverlay("assistant-management")} setTheme={(t) => { setOverlay(null); setTheme(t); }} />}
      {overlay === "new-note" && newNotePick && <TemplatePicker info={newNotePick.info} folder={newNotePick.folder}
        onClose={() => { setOverlay(null); setNewNotePick(null); }} onPick={pickNewNote} />}
      {overlay === "assistant-management" && !mobile && <AssistantManagement onClose={() => setOverlay(null)} go={setRoute} />}
      {overlay === "capture" && <CaptureOverlay onClose={() => setOverlay(null)} say={say} />}
      {overlay === "help" && <Help onClose={() => setOverlay(null)} />}
      {overlay === "endfocus" && focus?.active && <EndFocus focus={focus} onClose={() => setOverlay(null)} say={say} guard={guard} />}
      {overlay === "context" && ctxPath && <ContextDialog path={ctxPath} onClose={() => setOverlay(null)} />}
      {!mobile && !demo && <Companion route={route} go={setRoute} say={say} />}
      {toast && <ToastView toast={toast} onClose={closeToast} />}
    </div>
  );
}

// ───────────────────────────── Foco ─────────────────────────────

function FocusBar({ focus, onEnd, go }: { focus: FocusState; onEnd(): void; go: Go }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  const mins = Math.max(0, Math.round((now - new Date(focus.startedAt!).getTime()) / 60_000));
  return (
    <div class="focusbar" role="status">
      <span class="dot" />
      <div class="ftxt">
        <strong>{focus.taskTitle ?? focus.projectTitle ?? "Foco en curso"}</strong>
        {focus.taskTitle && focus.projectTitle && <span class="muted"> · {focus.projectTitle}</span>}
        <span class="muted"> · {mins} min</span>
      </div>
      {(focus.taskPath || focus.projectPath) && <button onClick={() => go(focus.taskPath ? `/nota/${focus.taskPath}` : `/proyecto/${focus.projectPath}`)}>Abrir</button>}
      <button class="primary" onClick={onEnd}>Terminar foco</button>
    </div>
  );
}

function EndFocus({ focus, onClose, say, guard }: { focus: FocusState; onClose(): void; say: Say; guard: Guard }) {
  const [cp, setCp] = useState("");
  const [done, setDone] = useState(false);
  const cpInput = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { cpInput.current?.focus(); }, []);
  const submit = async () => {
    const cpText = cp.trim();
    const r = await guard(() => api<{ minutes: number }>("POST", "/api/focus/end", { checkpoint: cpText || undefined, done }));
    if (!r) return;
    const note = !cpText ? "" : focus.projectPath ? " Checkpoint guardado." : " Checkpoint no guardado: la tarea no tiene proyecto.";
    say(`Foco terminado (${r.minutes} min).${note}`);
    onClose();
  };
  return (
    <Modal title="Terminar foco" onClose={onClose}>
      <p class="muted">Deja una nota para tu yo futuro: ¿dónde lo dejas y cuál es el siguiente paso?</p>
      <textarea ref={cpInput} rows={3} aria-label="Checkpoint" placeholder="Checkpoint (opcional)…" value={cp} onInput={(e) => setCp(e.currentTarget.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void submit(); }} />
      {focus.taskPath && <label class="check"><input type="checkbox" checked={done} onChange={(e) => setDone(e.currentTarget.checked)} /> Marcar «{focus.taskTitle}» como hecha</label>}
      {!focus.projectPath && cp.trim() && <p class="muted">Sin proyecto asociado: el checkpoint no se guardará.</p>}
      <div class="row end"><button onClick={onClose}>Cancelar</button><button class="primary" onClick={() => void submit()}>Terminar</button></div>
    </Modal>
  );
}

// ───────────────────────────── Hoy ─────────────────────────────

// Decisión: el estado que tenía la tarea antes de completarla se recuerda en este navegador (localStorage),
// no en el frontmatter del usuario. Sobrevive a recargar sin ensuciar el Markdown; sin ese dato se reabre en Pendiente.
const BEFORE_DONE_KEY = "kioku.tasks.beforeDone";
function readBeforeDone(): Record<string, TaskStatus> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(BEFORE_DONE_KEY) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, TaskStatus> : {};
  } catch { return {}; }
}
function writeBeforeDone(entries: Record<string, TaskStatus>): void {
  try {
    if (Object.keys(entries).length) localStorage.setItem(BEFORE_DONE_KEY, JSON.stringify(entries));
    else localStorage.removeItem(BEFORE_DONE_KEY);
  } catch { /* sin almacenamiento: se reabrirá en Pendiente */ }
}
function rememberBeforeDone(path: string, status: TaskStatus): void {
  const entries = readBeforeDone();
  if (status === "todo" || status === "doing") entries[path] = status;
  else delete entries[path];
  writeBeforeDone(entries);
}
function forgetBeforeDone(path: string): void {
  const entries = readBeforeDone();
  if (path in entries) { delete entries[path]; writeBeforeDone(entries); }
}
/** Estado al desmarcar una tarea completada: el que tenía antes, o Pendiente si no se recuerda. */
function reopenStatus(path: string): TaskStatus {
  const entries = readBeforeDone();
  const before = entries[path];
  if (path in entries) { delete entries[path]; writeBeforeDone(entries); }
  return before === "doing" ? "doing" : "todo";
}

/** Marca la tarea como hecha y ofrece deshacerlo: al completarla sale de la lista y, sin aviso, no queda claro si se guardó. */
/** Cambia el estado y, si la serie tiene algo que avisar (p. ej. una siguiente que ya habías cambiado), lo dice. */
async function changeStatus(path: string, status: TaskStatus): Promise<void> {
  const warning = repeatOf(await setTaskStatus(path, status))?.warning;
  if (warning) toastApi?.({ text: warning });
}

async function completeTask(t: { path: string; title: string; status: TaskStatus }, guard: Guard) {
  const before = t.status;
  const done = await guard(async () => ({ repeat: repeatOf(await setTaskStatus(t.path, "done")) }));
  if (done) {
    rememberBeforeDone(t.path, before);
    const { next, warning } = done.repeat ?? {};
    const series = next ? `. La siguiente: ${next.due}` : warning ? `. ${warning}` : "";
    toastApi?.({ text: `Hecha: ${t.title.length > 40 ? t.title.slice(0, 40) + "…" : t.title}${series}`, action: { label: "Deshacer", run: () => { forgetBeforeDone(t.path); void guard(() => changeStatus(t.path, before)); } } });
  }
}

function toggleTask(t: { path: string; title: string; status: TaskStatus }, done: boolean, guard: Guard) {
  if (done) return completeTask(t, guard);
  return guard(() => changeStatus(t.path, reopenStatus(t.path)));
}

/** Lo que una fila deja hacer sin abrirla, además de lo propio de cada lista. */
const commonActions = (path: string, go: Go) => [
  { label: "Abrir nota", icon: "open" as const, run: () => go(`/nota/${path}`) },
  { label: "Preguntar a Kio", icon: "kio" as const, run: () => { draftAbout(path); go("/asistente"); } },
];
/** Clic en el hueco de una fila = clic en su título; los controles y enlaces de dentro hacen lo suyo. */
const rowClick = (open?: () => void) => open && ((e: MouseEvent) => { if (!(e.target as HTMLElement).closest("a, button, input, select") && !getSelection()?.toString()) open(); });

/** `compact`: la fecha ya la dice el grupo (Hoy, Sin fecha…), así que solo se repite si está vencida. `stacked`: fila de Tareas en escritorio (título y proyecto en dos líneas); Hoy, Proyecto y el móvil conservan la fila de siempre. */
function TaskLine({ t, today, go, guard, onFocus, onEdit, onDelete, compact, selected, stacked, hideProject, hidePriority, onToday, todayBusy }: { t: TaskRow; today?: string; go: Go; guard: Guard; onFocus?: () => void; onEdit?: (path: string) => void; onDelete?: () => void; compact?: boolean; selected?: boolean; stacked?: boolean; hideProject?: boolean; hidePriority?: boolean; onToday?: () => void; todayBusy?: boolean }) {
  const done = t.status === "done" || t.status === "dropped";
  const overdue = !!t.due && !!today && t.due < today && !done;
  const canToday = !!onToday && canDoToday(t, today);
  const menu = (
    <RowMenu label={`Opciones de «${t.title}»`} items={[
      onFocus && !done && { label: "Empezar foco", icon: "focus", run: onFocus },
      ...commonActions(t.path, go),
      onDelete && { label: "Mover a la papelera", icon: "trash", danger: true, run: onDelete },
    ]} />
  );
  if (stacked) return (
    <li class={`task task-stack ${done ? "is-done" : ""} ${selected ? "is-open" : ""}`} onClick={rowClick(onEdit && (() => onEdit(t.path)))}>
      <input type="checkbox" checked={t.status === "done"} aria-label={`Marcar «${t.title}» como hecha`}
        onChange={(e) => void toggleTask(t, e.currentTarget.checked, guard)} />
      <div class="tmain">
        <a class="ttitle" href={`#/nota/${enc(t.path)}`} onClick={onEdit && ((e) => { if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); onEdit(t.path); } })}>{t.title}</a>
        {!hideProject && t.projectPath && <a class="tproject" href={`#/proyecto/${enc(t.projectPath)}`}>{t.projectTitle ?? t.projectPath}</a>}
      </div>
      <span class="tmeta">
        {!hidePriority && t.priority && <span class={`tprio prio-${t.priority}`}>{priorityLabel(t.priority)}</span>}
        <SeriesChips t={t} />
        {(t.status === "doing" || t.status === "dropped") && <span class="tstatus">{taskStatusLabel(t.status)}</span>}
        {t.due && !(compact && !overdue) && <span class={`tdue${overdue ? " bad-text" : ""}`}>{relDate(t.due, today)}</span>}
        {canToday && <button type="button" class="mini tdo-today" disabled={todayBusy} onClick={(e) => { e.stopPropagation(); onToday?.(); }}>Hacer hoy</button>}
        {menu}
      </span>
    </li>
  );
  return (
    <li class={`task ${done ? "is-done" : ""} ${selected ? "is-open" : ""}`} onClick={rowClick(onEdit && (() => onEdit(t.path)))}>
      <input type="checkbox" checked={t.status === "done"} aria-label={`Marcar «${t.title}» como hecha`}
        onChange={(e) => void toggleTask(t, e.currentTarget.checked, guard)} />
      <a class="ttitle" href={`#/nota/${enc(t.path)}`} onClick={onEdit && ((e) => { if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); onEdit(t.path); } })}>{t.title}</a>
      <span class="tmeta">
        {t.priority && (!isMobile() || t.priority === 1) && <span class={`chip prio prio-${t.priority}`}>{priorityLabel(t.priority)}</span>}
        <SeriesChips t={t} />
        {(t.status === "doing" || t.status === "dropped") && <span class="chip">{taskStatusLabel(t.status)}</span>}
        {t.due && !(compact && !overdue) && <span class={`chip ${overdue ? "bad" : ""}`}>{relDate(t.due, today)}</span>}
        {t.projectPath && <a class="chip link" href={`#/proyecto/${enc(t.projectPath)}`}>{t.projectTitle}</a>}
        {menu}
      </span>
    </li>
  );
}

/** Lo que hay hoy en el calendario, para ver el día de un vistazo sin abrir Calendario. Sin actividades no ocupa sitio, salvo con `quiet`, que lo dice. */
function TodayAgenda({ date, rev, quiet }: { date: string; rev: number; quiet?: boolean }) {
  const { data } = useApi<CalendarResponse>(`/api/calendar?from=${date}&to=${date}`, rev);
  const items = (data?.items ?? []).filter((i) => i.all_day
    ? i.start.slice(0, 10) <= date && i.end.slice(0, 10) > date
    : i.start.slice(0, 10) <= date && i.end.slice(0, 10) >= date).sort((a, b) => a.start.localeCompare(b.start));
  if (!items.length) return quiet && data ? <section><h2 class="sec">Agenda de hoy <a class="small" href="#/calendario">Abrir</a></h2><p class="side-empty">Día tranquilo: no hay nada en el calendario.</p></section> : null;
  const when = (i: CalendarEntry) => (i.all_day ? "Todo el día" : i.start.slice(0, 10) < date ? "desde ayer" : i.start.slice(11));
  return (
    <section>
      <h2 class="sec">Agenda de hoy{quiet && <a class="small" href="#/calendario">Abrir</a>}</h2>
      <ul class="agenda">
        {items.map((i) => (
          <li key={i.path} class={`st-${i.state}${i.external ? " external" : ""}`}>
            <a href="#/calendario">{i.external && <i class="agenda-dot" aria-hidden="true" style={i.calendarColor ? { background: i.calendarColor } : undefined} />}<b>{when(i)}</b><span>{i.title}</span>{i.external && <em>externo{i.calendarName ? ` · ${i.calendarName}` : ""}</em>}{i.state === "active" && <em>en curso</em>}{i.state === "done" && <em>hecho</em>}{i.repeat && <em>se repite</em>}</a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function TodayScreen({ demo, rev, go, guard, say, openItem, item }: { demo: boolean; rev: number; go: Go; guard: Guard; say: Say; openItem?: (path: string) => void; item: string | null }) {
  const { data: t, error } = useApi<TodayView>("/api/today", rev);
  if (error) return <div class="empty">No se pudo cargar: {error}</div>;
  if (!t) return <div class="empty muted">Cargando…</div>;
  const start = (path: string) => guard(async () => { await api("POST", "/api/focus/start", { taskPath: path }); say("Foco iniciado."); });
  const nothing = !t.suggestion && t.resume.length === 0 && t.inbox.count === 0;
  const mobile = isMobile();
  const next = t.suggestion?.task;
  const nudge = !demo && getRole() === "full" ? <KioNudge rev={rev} /> : null;
  const nextStep = next ? (
    <section class="card next">
      <div class="eyebrow">Siguiente paso</div>
      <h2><a href={`#/nota/${enc(next.path)}`} onClick={openItem && ((e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; e.preventDefault(); openItem(next.path); })}>{next.title}</a></h2>
      {mobile ? (
        <div class="meta">
          {next.projectTitle && <a class="chip link" href={`#/proyecto/${enc(next.projectPath!)}`}>{next.projectTitle}</a>}
          {t.suggestion!.reasons.map((r) => <span class="chip" key={r}>{r}</span>)}
        </div>
      ) : (
        <p class="next-why">
          {next.projectTitle && <a href={`#/proyecto/${enc(next.projectPath!)}`}>{next.projectTitle}</a>}
          {t.suggestion!.reasons.length > 0 && <span>{capitalize(t.suggestion!.reasons.join(" · "))}</span>}
        </p>
      )}
      <div class="row">
        {!t.focus.active && !mobile && <button class="primary" onClick={() => void start(next.path)}>Empezar foco</button>}
        <button onClick={() => void completeTask(next, guard)}>Ya está hecha</button>
      </div>
      {t.alternatives.length > 0 && (
        <details>
          <summary>Otras opciones ({t.alternatives.length})</summary>
          <ul class="tasks">
            {t.alternatives.map((a) => <TaskLine key={a.task.path} t={a.task} today={t.date} go={go} guard={guard} onEdit={openItem} selected={item === a.task.path} onFocus={t.focus.active || mobile ? undefined : () => void start(a.task.path)} onDelete={() => void trashNote(a.task.path, a.task.title, guard, say)} />)}
          </ul>
        </details>
      )}
    </section>
  ) : (
    <section class="card welcome">
      <h2>{nothing ? "Empieza por aquí" : "Tu próxima tarea"}</h2>
      <p class="muted">{nothing
        ? "Abre Captura rápida y cuéntale a Kio qué tienes entre manos: crea las tareas, las citas y los proyectos por ti."
        : "No hay ninguna tarea lista para empezar. Cuéntale a Kio qué toca ahora."}</p>
    </section>
  );
  const resume = t.resume.length > 0 && (
    <section>
      <h2 class="sec">Retomar</h2>
      <div class="grid">
        {t.resume.map((r) => <ResumeTile key={r.project.path} r={r} go={go} />)}
      </div>
    </section>
  );

  // Escritorio: a la izquierda lo que toca hacer; a la derecha el resto del día de un vistazo. En ventanas estrechas, una columna.
  if (!mobile) return (
    <div class="page today">
      <h1><time dateTime={t.date}>{capitalize(humanDay(t.date))}</time></h1>
      <div class="today-cols">
        <div class="today-main">
          {nudge}
          {nextStep}
          {!mobile && <DayPlanCard rev={rev} go={go} say={say} />}
          {resume}
          <KioRecent rev={rev} say={say} />
        </div>
        <aside class="today-side" aria-label="El resto del día">
          <TodayAgenda date={t.date} rev={rev} quiet />
          {(t.overdue > 0 || t.proposals > 0) && (
            <section>
              <h2 class="sec">Pendiente</h2>
              <ul class="side-list">
                {t.overdue > 0 && <SideRow href="#/tareas" icon="alert" bad text={plural(t.overdue, "tarea vencida", "tareas vencidas")} />}
                {t.proposals > 0 && <SideRow href="#/propuestas" icon="spark" text={plural(t.proposals, "propuesta por revisar", "propuestas por revisar")} />}
              </ul>
            </section>
          )}
          {t.inbox.count > 0 && (
            <section>
              <h2 class="sec">Sin organizar <a class="small" href="#/bandeja">{t.inbox.count > t.inbox.items.length ? `Ver las ${t.inbox.count}` : "Ver todo"}</a></h2>
              <ul class="side-list">
                {t.inbox.items.map((i) => <SideRow key={i.path} href={`#/nota/${enc(i.path)}`} icon="inbox" text={i.title} on={item === i.path} open={openItem && (() => openItem(i.path))} />)}
              </ul>
            </section>
          )}
          <HabitsToday rev={rev} />
        </aside>
      </div>
    </div>
  );

  return (
    <div class="page narrow">
      <h1>Hoy <span class="muted date"><time dateTime={t.date}>{humanDay(t.date)}</time></span></h1>
      {nudge}
      {nextStep}

      {(t.overdue > 0 || t.inbox.count > 0 || t.proposals > 0) && (
        <div class="pills">
          {t.overdue > 0 && <a class="pill bad" href="#/tareas">{plural(t.overdue, "tarea vencida", "tareas vencidas")}</a>}
          {t.inbox.count > 0 && <a class="pill" href="#/bandeja">{plural(t.inbox.count, "cosa sin organizar", "cosas sin organizar")}</a>}
          {t.proposals > 0 && <a class="pill accent" href="#/propuestas">{plural(t.proposals, "propuesta por revisar", "propuestas por revisar")}</a>}
        </div>
      )}

      <TodayAgenda date={t.date} rev={rev} />
      <HabitsToday rev={rev} />
      <KioRecent rev={rev} say={say} />
      {resume}
    </div>
  );
}

/** Fila de la columna derecha de Hoy: icono, texto y a dónde lleva. Con `open`, abre la ficha en vez de navegar. */
function SideRow({ href, icon, text, bad, on, open }: { href: string; icon: IconName; text: string; bad?: boolean; on?: boolean; open?: () => void }) {
  return (
    <li><a href={href} class={`${bad ? "bad" : ""} ${on ? "is-open" : ""}`} onClick={open && ((e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; e.preventDefault(); open(); })}>
      <LineIcon name={icon} /><span>{text}</span><LineIcon name="chevron" />
    </a></li>
  );
}

function ResumeTile({ r, go }: { r: ResumeCard; go: Go }) {
  return (
    <button class="tile" onClick={() => go(`/proyecto/${r.project.path}`)}>
      <div class="tile-title">{r.project.title}</div>
      <div class="muted small">{r.idleDays === null ? "sin actividad registrada" : r.idleDays === 0 ? "activo hoy" : `parado hace ${r.idleDays} d`} · {plural(r.open.length, "tarea abierta", "tareas abiertas")}</div>
      {r.lastCheckpoint ? <p class="cp">{r.lastCheckpoint.text}</p> : !isMobile() && <p class="cp muted">Sin checkpoint todavía</p>}
    </button>
  );
}

// ───────────────────────────── Bandeja ─────────────────────────────

function InboxView({ rev, say, guard }: { rev: number; say: Say; guard: Guard }) {
  const { data, reload } = useApi<{ path: string; title: string; mtime: number; hash?: string; excerpt: string }[]>("/api/inbox", rev);
  const mobile = isMobile();
  const organizeReady = useApi<{ available: boolean }>(mobile ? null : "/api/assistant/organize", rev).data?.available === true;
  const props = useApi<Proposal[]>(mobile ? null : "/api/proposals", rev).data ?? [];
  const triaged = new Set(props.map((p) => p.key));
  const undo = (done: { path: string; kind: "task" | "note"; undoId?: string }) => {
    if (!done.undoId) return undefined;
    return {
      label: "Deshacer",
      run: () => {
        void (async () => {
          try {
            await undoCaptureConvert(done.undoId!);
            say("Conversión deshecha: la captura volvió a la Bandeja.");
            reload();
          } catch (e) { say(captureUndoError(e), true); }
        })();
      },
    };
  };
  const convert = (n: { path: string; title: string; hash?: string }) => guard(async () => {
    const done = await askCaptureConvert({ path: n.path, title: n.title, hash: n.hash });
    if (!done) return;
    say(`Convertida en ${done.kind === "task" ? "tarea" : "nota"}.`, false, undo(done));
    reload();
  });
  const organize = () => guard(async () => {
    const r = await api<{ organized: number }>("POST", "/api/assistant/organize");
    say(r.organized ? `Kio ha ordenado ${plural(r.organized, "cosa", "cosas")}. Puedes deshacerlo en Actividad.` : "Nada que ordenar ahora.");
  });
  const discard = (path: string, title: string) => guard(async () => {
    if (!(await askConfirm({ title: `¿Descartar «${title}»?`, body: "Va a la papelera de Kioku (.kioku/trash) y se puede recuperar.", confirm: "Descartar", danger: true }))) return;
    await api("POST", "/api/note/delete", { path });
    say("Descartada.");
  });
  return (
    <div class="page">
      <header class="page-head">
        <h1>Sin organizar</h1>
        {data && data.length > 0 && organizeReady && <button onClick={() => void organize()}>Ordenar con Kio</button>}
      </header>
      <p class="muted">Lo que has escrito sin decir dónde va. Kio lo ordena solo cuando está disponible (cada cambio se puede deshacer en <a href="#/asistente/actividad">Actividad</a>), o pídeselo a Kio en lenguaje natural.</p>
      {data && data.length === 0 && <div class="empty">Todo ordenado.</div>}
      <ul class="cards">
        {(data ?? []).map((n) => (
          <li key={n.path} class="card">
            <a class="ctitle" href={`#/nota/${enc(n.path)}`}>{mobile && n.excerpt ? n.excerpt : n.title}</a>
            {!mobile && n.excerpt && n.excerpt !== n.title && <p class="excerpt">{n.excerpt}</p>}
            <div class="row small">
              <span class="muted">{mobile ? formatAgo(n.mtime, Date.now()) : new Date(n.mtime).toLocaleString("es")}</span>
              {triaged.has(`triage:${n.path}`) && <a class="chip accent" href="#/propuestas">tiene propuesta</a>}
              <span class="grow" />
              <button class="mini" onClick={() => void convert(n)}>Convertir</button>
              {!mobile && <button class="mini danger" onClick={() => void discard(n.path, n.title)}>Descartar</button>}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ───────────────────────────── Proyectos ─────────────────────────────

function ProjectsView({ rev, go }: { rev: number; go: Go }) {
  const { data } = useApi<ResumeCard[]>("/api/projects", rev);
  const groups: [string, string][] = [["active", "Activos"], ["paused", "En pausa"], ["someday", "Algún día"], ["done", "Terminados"]];
  return (
    <div class="page">
      <header class="page-head"><h1>Proyectos</h1></header>
      {data && data.length === 0 && <div class="empty">Aún no hay proyectos. Pídeselo a Kio en <b>Captura rápida</b>.</div>}
      {groups.map(([st, label]) => {
        const items = (data ?? []).filter((r) => (r.project.status || "active") === st);
        if (!items.length) return null;
        return (
          <section key={st}>
            <h2 class="sec">{label}</h2>
            <div class="grid">{items.map((r) => <ResumeTile key={r.project.path} r={r} go={go} />)}</div>
          </section>
        );
      })}
    </div>
  );
}

const STATUS_ES: Record<string, string> = { active: "activo", paused: "en pausa", someday: "algún día", done: "terminado" };

function ProjectView({ path, rev, go, say, guard, focus, onContext, openItem, item }: { openItem?: (path: string) => void; item: string | null; path: string; rev: number; go: Go; say: Say; guard: Guard; focus: FocusState | null; onContext(p: string): void }) {
  const { data: r, error } = useApi<ResumeCard>(`/api/project?path=${encodeURIComponent(path)}`, rev);
  if (error) return <div class="empty">No se pudo abrir el proyecto: {error}</div>;
  if (!r) return <div class="empty muted">Cargando…</div>;
  return (
    <div class="page">
      <header class="page-head">
        <div>
          <h1>{r.project.title}</h1>
          <div class="muted small">{STATUS_ES[r.project.status] ?? r.project.status} · {r.idleDays === null ? "sin actividad registrada" : r.idleDays === 0 ? "activo hoy" : `parado hace ${r.idleDays} d`}</div>
        </div>
        <div class="row">
          {!isMobile() && !focus?.active && <button class="primary" onClick={() => void guard(async () => { await api("POST", "/api/focus/start", { projectPath: path }); say("Foco iniciado."); })}>Foco en este proyecto</button>}
          <RowMenu label={`Opciones de «${r.project.title}»`} items={[
            { label: "Preguntar a Kio", icon: "kio", run: () => { draftAbout(path); go("/asistente"); } },
            !isMobile() && { label: "Ver qué leería la IA", icon: "spark", run: () => onContext(path) },
            { label: "Mover a la papelera", icon: "trash", danger: true, run: () => void trashNote(path, r.project.title, guard, say).then((ok) => { if (ok) go("/proyectos"); }) },
          ]} />
        </div>
      </header>
      <p class="muted small">Cuéntale a Kio qué has decidido, dónde lo dejas o qué falta, y lo apuntará en este proyecto.</p>
      <div class="two">
        <div>
          <section class="card">
            <div class="eyebrow">Dónde lo dejaste</div>
            {r.lastCheckpoint ? <><p class="cp big">{r.lastCheckpoint.text}</p><div class="muted small">{r.lastCheckpoint.ts}</div></> : <p class="muted">Sin checkpoint. Lo guardas al terminar una sesión de foco o contándoselo a Kio.</p>}
          </section>
          <section class="card">
            <div class="eyebrow">Tareas abiertas ({r.open.length})</div>
            <ul class="tasks">{r.open.map((t) => <TaskLine key={t.path} t={{ ...t, projectPath: null, projectTitle: null }} today={localToday()} go={go} guard={guard} onEdit={openItem} selected={item === t.path} onDelete={() => void trashNote(t.path, t.title, guard, say)} />)}</ul>
          </section>
        </div>
        <div>
          <section class="card">
            <div class="eyebrow">Decisiones</div>
            {r.decisions.length === 0 && <p class="muted">Aún ninguna.</p>}
            <ul class="plain">{r.decisions.map((d, i) => <li key={i}>{d}</li>)}</ul>
          </section>
          {r.touched.length > 0 && (
            <section class="card">
              <div class="eyebrow">Notas tocadas recientemente</div>
              <ul class="plain">{r.touched.map((n) => <li key={n.path}><a href={`#/nota/${enc(n.path)}`}>{n.title}</a></li>)}</ul>
            </section>
          )}
        </div>
      </div>
      <h2 class="sec">Nota del proyecto</h2>
      <div class="embedded"><NoteView key={path} path={path} rev={rev} go={go} say={say} guard={guard} embedded /></div>
    </div>
  );
}

// ───────────────────────────── Tareas ─────────────────────────────

function TasksView({ rev, go, guard, say, today, openItem, item, onFocus }: { openItem?: (path: string) => void; item: string | null; onFocus?: (path: string) => void; rev: number; go: Go; guard: Guard; say: Say; today?: string }) {
  const { data } = useApi<TaskRow[]>("/api/tasks", rev);
  const remove = (path: string, title: string) => { void trashNote(path, title, guard, say); };
  const [showDone, setShowDone] = useState(false);
  const [q, setQ] = useState("");
  const mobile = isMobile(); // en el móvil solo hay lista: Tabla y Tablero no caben en la pantalla
  const [storedMode, setModeRaw] = useState<"lista" | "tabla" | "tablero">(() => { const m = lsGet("tasks.mode"); return m === "tabla" || m === "tablero" ? m : "lista"; });
  const mode = mobile ? "lista" : storedMode;
  const setMode = (m: typeof mode) => { setModeRaw(m); lsSet("tasks.mode", m); };
  const [filters, setFiltersState] = useState<TaskFilterSettings>(() => parseTaskFilters({
    project: lsGet(TASK_FILTER_KEYS.project), date: lsGet(TASK_FILTER_KEYS.date),
    priority: lsGet(TASK_FILTER_KEYS.priority), group: lsGet(TASK_FILTER_KEYS.group),
  }));
  const setFilters = (patch: Partial<TaskFilterSettings>) => setFiltersState((f) => {
    const next = { ...f, ...patch };
    lsSet(TASK_FILTER_KEYS.project, next.project); lsSet(TASK_FILTER_KEYS.date, next.date);
    lsSet(TASK_FILTER_KEYS.priority, next.priority); lsSet(TASK_FILTER_KEYS.group, next.group);
    return next;
  });
  useEffect(() => {
    const project = data ? liveProject(filters.project, data) : filters.project;
    if (project !== filters.project) setFilters({ project });
  }, [data, filters.project]);
  const { doToday, isBusy } = useDoToday(today, say);
  const active = q.trim() !== "" || filters.project !== "all" || filters.date !== "all" || filters.priority !== "all";
  const clearFilters = () => { setQ(""); setFilters({ project: "all", date: "all", priority: "all" }); };
  const list = mobile
    ? filterTasks(data ?? [], q)
    : applyTaskFilters(data ?? [], { query: q, project: filters.project, date: filters.date, priority: filters.priority }, today);
  const closed = list.filter((t) => t.status === "done" || t.status === "dropped").sort((a, b) => (b.doneAt ?? "").localeCompare(a.doneAt ?? "")).slice(0, 50);
  const openShown = list.filter(isOpenTask).length;
  const openTotal = (data ?? []).filter(isOpenTask).length;
  const noResults = !mobile && active && !!data?.length && (mode === "lista" ? openShown : list.length) === 0;
  // Función, no componente: un componente definido aquí se recrea en cada render y desmonta las filas (y el foco del título que abrió la ficha).
  const group = (key: string, title: string, items: TaskRow[], compact = false, hideProject = false, hidePriority = false) => items.length ? (
    <section key={key}><h2 class="sec">{title} <span class="muted">{items.length}</span></h2><ul class="tasks">{items.map((t) => <TaskLine key={t.path} t={t} today={today} go={go} guard={guard} onEdit={openItem} selected={item === t.path} onFocus={onFocus && !mobile ? () => onFocus(t.path) : undefined} onDelete={() => remove(t.path, t.title)} compact={compact} stacked={!mobile} hideProject={hideProject} hidePriority={hidePriority} onToday={!mobile ? () => doToday(t) : undefined} todayBusy={!mobile && isBusy(t.path)} />)}</ul></section>
  ) : null;
  return (
    <div class="page wide">
      <header class="page-head"><h1>Tareas</h1><div class="row">
        {!mobile && <div class="seg" role="tablist" aria-label="Vista">
          {(["lista", "tabla", "tablero"] as const).map((m) => <button key={m} role="tab" aria-selected={mode === m} class={mode === m ? "on" : ""} onClick={() => setMode(m)}>{m[0].toUpperCase() + m.slice(1)}</button>)}
        </div>}
        {mobile && <input class={`search ${q.trim() ? "is-active" : ""}`} aria-label="Filtrar tareas" placeholder="Filtrar…" value={q} onInput={(e) => setQ(e.currentTarget.value)} />}
      </div></header>
      {!mobile && <TaskFilterBar query={q} onQuery={setQ} values={filters} onChange={setFilters} projects={projectOptions(data ?? [], filters.project)} showGroup={mode === "lista"} active={active} summary={data ? { shown: openShown, total: openTotal } : null} onClear={clearFilters} />}
      {data && data.length === 0 && <div class="empty">Sin tareas. Escribe en <b>Captura rápida</b> lo que tienes pendiente y Kio la creará.</div>}
      {noResults && <div class="empty">{mode === "lista" ? "Ninguna tarea abierta coincide con los filtros." : "Ninguna tarea coincide con los filtros."}</div>}
      {!noResults && mode === "tabla" && <TaskTable tasks={list} today={today} fmt={relDate} onEdit={openItem} onDelete={remove} selected={item} onToday={!mobile ? doToday : undefined} busy={isBusy} />}
      {!noResults && mode === "tablero" && <TaskBoard tasks={list} today={today} fmt={relDate} onEdit={openItem} onDelete={remove} selected={item} onToday={!mobile ? doToday : undefined} busy={isBusy} />}
      {mode === "lista" && <>
        {groupOpenTasks(list, today, mobile ? "date" : filters.group).map((g) => group(g.id, g.title, g.tasks, g.compact, !!g.hideProject, !!g.hidePriority))}
        {mobile && data && data.length > 0 && !list.length && <div class="empty">Ninguna tarea tiene «{q}».</div>}
        <div class="row"><button class={`chip btn ${showDone ? "on" : ""}`} onClick={() => setShowDone(!showDone)}>{showDone ? "Ocultar completadas" : "Mostrar completadas"}</button></div>
        {showDone && group("completed", "Completadas", closed)}
      </>}
    </div>
  );
}

/** «miércoles, 18 de noviembre» a partir de AAAA-MM-DD (como lo diría una persona, no una base de datos). */
function humanDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long" });
}

// ───────────────────────────── Notas ─────────────────────────────

/** «hace 5 min», «ayer», «12 nov»: cuándo se editó una nota, en lenguaje de persona. */
function editedAgo(mtime: number): string {
  const min = Math.round((Date.now() - mtime) / 60_000);
  if (min < 1) return "ahora";
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `hace ${h} h`;
  const d = Math.round(h / 24);
  if (d === 1) return "ayer";
  if (d < 7) return `hace ${d} días`;
  return new Date(mtime).toLocaleDateString("es-ES", { day: "numeric", month: "short", ...(d > 300 ? { year: "numeric" } : {}) });
}

/** El diario de Kio: un día por nota, escrito por Kio. Se lee, se abre y se borra; no se mezcla con tus notas. */
function KioJournalList({ journal, go, guard, say, onBack }: { journal: NoteListItem[]; go: Go; guard: Guard; say: Say; onBack(): void }) {
  return (
    <div class="page">
      <header class="page-head">
        <h1>Diario de Kio</h1>
        <div class="row"><button class="ghost" onClick={onBack}>Volver a tus notas</button><a class="pill" href="#/asistente/actividad">Lo que ha hecho Kio</a></div>
      </header>
      <p class="banner kio-journal-note">Lo escribe Kio solo: un día por nota con lo que cambió en tu espacio y por qué. No es una nota tuya. Cada cambio se deshace en «Lo que ha hecho Kio», y puedes mandar cualquier día a la papelera sin perder nada más.</p>
      <ul class="rows">
        {journal.map((n) => (
          <li key={n.path} class="note-row" onClick={rowClick(() => go(`/nota/${n.path}`))}>
            <div class="note-row-main">
              <div class="note-row-top"><a href={`#/nota/${enc(n.path)}`}>{n.title}</a></div>
              {n.excerpt && <div class="note-row-excerpt">{n.excerpt}</div>}
            </div>
            <div class="note-row-meta">
              <span title={new Date(n.mtime).toLocaleString()}>{editedAgo(n.mtime)}</span>
              <RowMenu label={`Opciones de «${n.title}»`} items={[
                ...commonActions(n.path, go),
                { label: "Mover a la papelera", icon: "trash", danger: true, run: () => void trashNote(n.path, n.title, guard, say) },
              ]} />
            </div>
          </li>
        ))}
      </ul>
      {journal.length === 0 && <div class="empty">Kio todavía no ha cambiado nada en tu espacio.</div>}
    </div>
  );
}

function NotesView({ rev, go, onNew, onJournal, guard, say }: { rev: number; go: Go; onNew(folder?: string): void; onJournal(): void; guard: Guard; say: Say }) {
  const { data } = useApi<NoteListItem[]>("/api/notes", rev);
  const [type, setType] = useState<"all" | "note" | "resource">("all");
  const [folder, setFolder] = useState("all");
  const [q, setQ] = useState("");
  const [kioJournal, setKioJournal] = useState(false);
  const label: Record<string, string> = { all: "Todas", note: "Notas", resource: "Recursos" };
  const { data: bases } = useApi<{ path: string; title: string; source?: { folder: string | null } }[]>("/api/databases", rev);
  // Las filas de una base con carpeta propia (los 66 libros de «Biblia/», cada hábito…) se ven en Bases, no aquí.
  const split = splitBaseRows((data ?? []).filter(isKnowledgeNote), bases ?? []);
  // El diario de Kio es su registro, no una nota tuya: se cuenta aparte y se abre en su propia lista (JARV-6).
  const { notes: knowledge, journal } = splitKioJournal(split.notes);
  if (kioJournal) return <KioJournalList journal={journal} go={go} guard={guard} say={say} onBack={() => setKioJournal(false)} />;
  const folders = extractFolders(knowledge);
  const activeFolder = folder !== "all" && folders.some((f) => f.folder === folder) ? folder : "all";
  const createFolder = activeFolder !== "all" && activeFolder !== "(Raíz)" ? activeFolder : undefined;
  const list = listKnowledgeNotes(knowledge, { subType: type, folder: activeFolder, query: q });
  const reset = () => { setType("all"); setFolder("all"); setQ(""); };
  return (
    <div class="page">
      <header class="page-head">
        <h1>Notas</h1>
        <div class="row">
          <input class="search" placeholder="Filtrar por título o #etiqueta…" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
          <button class="ghost" onClick={onJournal}>Diario de hoy</button>
          <button class="primary" onClick={() => onNew(createFolder)}>Nueva nota</button>
        </div>
      </header>
      <div class="notes-filters">
        {folders.length > 1 && (
          <div class="chips">
            <button class={`chip btn ${activeFolder === "all" ? "on" : ""}`} onClick={() => setFolder("all")}>Todas las carpetas ({knowledge.length})</button>
            {folders.map((f) => (
              <button key={f.folder} class={`chip btn folder-chip ${activeFolder === f.folder ? "on" : ""}`} onClick={() => setFolder(f.folder)}>
                {f.folder} · {f.count}
              </button>
            ))}
          </div>
        )}
      </div>
      {journal.length > 0 && (
        <p class="muted small base-rows-hint">
          El <button type="button" class="link" onClick={() => setKioJournal(true)}>diario de Kio</button> ({journal.length} {journal.length === 1 ? "día" : "días"}) está aparte: es lo que Kio cambió en tu espacio, no una nota tuya.
        </p>
      )}
      {split.bases.length > 0 && (
        <p class="muted small base-rows-hint">
          Las filas de tus bases están en <a href="#/bases">Bases</a>: {split.bases.map((b, i) => <span key={b.path}>{i ? " · " : ""}<a href={`#/bases/${enc(b.path)}`}>{b.title}</a> ({b.count})</span>)}.
        </p>
      )}
      <ul class="rows">
        {list.slice(0, 400).map((n) => {
          const fld = noteFolder(n.path);
          return (
            <li key={n.path} class="note-row" onClick={rowClick(() => go(`/nota/${n.path}`))}>
              {n.icon && <span class="note-row-icon" aria-hidden="true">{n.icon}</span>}
              <div class="note-row-main">
                <div class="note-row-top">
                  <a href={`#/nota/${enc(n.path)}`}>{n.title}</a>
                  {n.type === "resource" && <span class="chip">{label[n.type]}</span>}
                  <span class="tags-inline">
                    {(n.tags ?? []).slice(0, 3).map((t) => (
                      <button key={t} type="button" class="chip btn" onClick={() => setQ(`#${t}`)}>#{t}</button>
                    ))}
                  </span>
                </div>
                {n.excerpt && <div class="note-row-excerpt">{n.excerpt}</div>}
              </div>
              <div class="note-row-meta">
                <span title={new Date(n.mtime).toLocaleString()}>{editedAgo(n.mtime)}</span>
                {folders.length > 1 && <button type="button" class="link small folder-chip" onClick={() => setFolder(fld === activeFolder ? "all" : fld)} title="Filtrar por carpeta">{fld}</button>}
                <RowMenu label={`Opciones de «${n.title}»`} items={[
                  ...commonActions(n.path, go),
                  { label: "Ver en el grafo", icon: "graph", run: () => go(`/grafo/${n.path}`) },
                  { label: "Mover a la papelera", icon: "trash", danger: true, run: () => void trashNote(n.path, n.title, guard, say) },
                ]} />
              </div>
            </li>
          );
        })}
      </ul>
      {data && knowledge.length === 0 && <div class="empty">Todavía no hay notas ni recursos de conocimiento.</div>}
      {data && knowledge.length > 0 && list.length === 0 && (
        <div class="empty">
          Nada coincide con el filtro actual. <button class="ghost" onClick={reset}>Ver todas</button>
        </div>
      )}
    </div>
  );
}

// ───────────────────────────── Propuestas ─────────────────────────────


interface AiStatus { configured: boolean; model?: string; baseUrl?: string; local?: boolean; apiKeyEnv?: string | null }
interface AiPayload { endpoint: string; model: string; local: boolean; captures: number; hash: string; messages: { role: string; content: string }[] }

/** IA opcional: siempre se ve el payload exacto y se confirma antes de enviar nada. */
function AiPanel({ rev, say, guard }: { rev: number; say: Say; guard: Guard }) {
  const { data: st } = useApi<AiStatus>("/api/ai", rev);
  const [prev, setPrev] = useState<AiPayload | null>(null);
  if (!st) return null;
  if (!st.configured) return <p class="muted small">Clasificar la Bandeja con un modelo es otra función, aparte de Kio, y está desactivada. Para activarla desde la terminal: <code>kioku ai config &lt;url&gt; &lt;modelo&gt;</code>.</p>;
  const look = () => guard(async () => {
    const r = await api<AiPayload | null>("GET", "/api/ai/preview");
    if (!r) say("Nada que enviar: la Bandeja está vacía o ya tiene propuestas del modelo.");
    else setPrev(r);
  });
  const send = () => guard(async () => {
    const r = await api<Proposal[]>("POST", "/api/ai/triage", { hash: prev!.hash });
    setPrev(null);
    say(r.length ? `${plural(r.length, "propuesta del modelo", "propuestas del modelo")}.` : "El modelo no propuso nada.");
  });
  return (
    <>
      <div class="row"><button onClick={() => void look()}>Clasificar la Bandeja con un modelo ({st.model})…</button>
        <span class={`chip ${st.local ? "" : "bad"}`}>{st.local ? "modelo local" : "API remota"}</span></div>
      <p class="muted small">Es una función independiente de Kio: clasifica la Bandeja con el modelo configurado con <code>kioku ai config</code>.</p>
      {prev && (
        <Modal title="Esto es lo que se enviaría" onClose={() => setPrev(null)} wide>
          <p class="small">Destino: <code>{prev.endpoint}</code> · modelo <code>{prev.model}</code> · {plural(prev.captures, "captura", "capturas")}.</p>
          <p class={`small ${prev.local ? "muted" : "bad-text"}`}>{prev.local ? "El destino es tu propia máquina: los datos no salen de ella." : "El destino es REMOTO: estos datos saldrán de tu máquina al pulsar «Enviar»."} La respuesta solo se convierte en propuestas que tú apruebas.</p>
          <pre class="ctxjson">{prev.messages.map((m) => `── ${m.role} ──\n${m.content}`).join("\n\n")}</pre>
          <div class="row end"><button onClick={() => setPrev(null)}>Cancelar</button><button class="primary" onClick={() => void send()}>Enviar exactamente esto</button></div>
        </Modal>
      )}
    </>
  );
}

function ProposalsView({ rev, say, guard }: { rev: number; say: Say; guard: Guard }) {
  const { data, reload } = useApi<Proposal[]>("/api/proposals?status=pending", rev);
  const mobile = isMobile();
  const online = useOffline().online;
  const act = async (p: Proposal, what: "apply" | "reject") => {
    // En el móvil un toque suelto no aplica nada: se confirma lo que se va a tocar (nunca se aplica solo).
    if (mobile && what === "apply" && !(await askConfirm({ title: "¿Aplicar esta propuesta?", body: `${p.title} · ${plural(p.ops.length, "cambio", "cambios")}. Revisa lo que se tocará antes de confirmar.`, confirm: "Aplicar", danger: p.ops.some((o) => o.op === "trash" || o.op === "move" || o.op === "update") }))) return;
    const r = await guard(() => api<Proposal>("POST", `/api/proposals/${p.id}/${what}`));
    if (r) {
      if (r.status === (what === "apply" ? "applied" : "rejected")) say(what === "apply" ? "Aplicada." : "Descartada.");
      else say(r.error || "La propuesta no se resolvió.", true);
      reload();
    }
  };
  return (
    <div class="page narrow">
      <header class="page-head"><h1>Propuestas</h1>
        {!mobile && <button onClick={() => void guard(async () => { const r = await api<Proposal[]>("POST", "/api/triage"); say(r.length ? `${r.length} nuevas.` : "Nada nuevo."); })}>Revisar bandeja</button>}
      </header>
      {!mobile && <AiPanel rev={rev} say={say} guard={guard} />}
      <p class="muted">Todo cambio que no hagas tú directamente pasa por aquí. Ves exactamente qué se tocará; si el archivo cambió desde que se propuso, la propuesta se aborta entera.</p>
      {mobile && <p class="muted small">Desde el móvil ves y resuelves las propuestas que nacieron aquí, con el portátil encendido.</p>}
      {mobile && !online && <div class="notice bad" role="status">Sin conexión: las propuestas solo se aprueban con el portátil encendido y con red. Nada se guarda para después.</div>}
      {data && data.length === 0 && <div class="empty">No hay propuestas pendientes.</div>}
      {(data ?? []).map((p) => (
        <section key={p.id} class="card">
          <div class="eyebrow">{p.source}</div>
          <h2>{p.title}</h2>
          <p class="muted">{p.rationale}</p>
          {p.ops.map((op, i) => <OpView key={i} op={op} />)}
          <div class="row proposal-actions">
            <button class="primary" disabled={mobile && !online} onClick={() => void act(p, "apply")}>Aplicar estos cambios</button>
            <button disabled={mobile && !online} onClick={() => void act(p, "reject")}>Descartar</button>
          </div>
        </section>
      ))}
    </div>
  );
}

// ───────────────────────────── Móvil ─────────────────────────────

/** Pantalla sin clave. En el móvil la cookie de Safari no siempre pasa a la app instalada: se puede pegar la clave o la URL de `kioku pair`. */
function LockedScreen() {
  const [text, setText] = useState("");
  const [bad, setBad] = useState(false);
  const submit = (e: Event) => {
    e.preventDefault();
    const k = extractKey(text);
    if (!k) { setBad(true); return; }
    location.href = `/?k=${k}`; // el daemon cambia la clave por una cookie y redirige
  };
  return (
    <div class="empty locked">
      <h2>Falta la clave de Kioku</h2>
      <p>Esta página no se abrió con la clave del daemon. En el portátil, ábrela con <code>kioku open</code> (o copia la URL de <code>kioku url</code>). Desde el móvil, pega aquí la clave o la dirección que da <code>kioku pair</code>.</p>
      <form class="inline" onSubmit={submit}>
        <input placeholder="Clave o dirección de emparejamiento" value={text} autocomplete="off" autocapitalize="off" spellcheck={false} aria-label="Clave o dirección de emparejamiento"
          onInput={(e) => { setText(e.currentTarget.value); setBad(false); }} />
        <button class="primary">Entrar</button>
      </form>
      {bad && <p class="bad-text" role="alert">Eso no parece una clave de Kioku (64 caracteres) ni una dirección con <code>?k=</code>.</p>}
    </div>
  );
}

/** Pantallas que en el móvil viven dentro de «Más»: con una de ellas abierta, ese botón es el activo. */
const MORE_ROUTES = ["/proyectos", "/calendario", "/bases", "/ajustes"];

function BottomNav({ active, pending, proposals, onMore }: { active: string; pending: number; proposals: number; onMore(): void }) {
  const appearance = useLocalKioAppearance();
  const items: [string, string, string][] = [["/hoy", "Hoy", "hoy"], ["/notas", "Notas", "notas"], ["/tareas", "Tareas", "tareas"]];
  const link = ([route, label, icon]: [string, string, string]) => <a key={route} href={`#${route}`} class={active === route ? "active" : ""}><Icon name={icon} /><span>{label}</span></a>;
  return (
    <nav class="bottomnav" aria-label="Navegación">
      {items.slice(0, 2).map(link)}
      <a href="#/asistente" class={`nav-kio ${active === "/asistente" ? "active" : ""}`} aria-label="Kio"><KioFace state="idle" size={38} appearance={appearance.appearance} animation={appearance.animation} fur={furOf(appearance)} />{proposals > 0 && <b class="nav-badge" aria-label={`${proposals} propuestas`}>{proposals}</b>}</a>
      {items.slice(2).map(link)}
      <button class={MORE_ROUTES.includes(active) ? "active" : ""} onClick={onMore}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.4" /><circle cx="12" cy="12" r="1.4" /><circle cx="19" cy="12" r="1.4" /></svg><span>Más</span>{pending > 0 && <b class="nav-badge" aria-label={`${pending} cambios pendientes`}>{pending}</b>}</button>
    </nav>
  );
}

/** «Más»: el resto de pantallas en el móvil. */
function MoreSheet({ onClose, onSearch, onJournal }: { onClose(): void; onSearch(): void; onJournal(): void }) {
  const rest = visibleNav().filter((n) => !["/hoy", "/notas", "/tareas", "/asistente"].includes(n.route));
  return (
    <div class="scrim sheet-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div class="modal sheet" role="dialog" aria-label="Más">
        <ul class="sheet-list">
          <li><button onClick={onSearch}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg><span>Buscar</span></button></li>
          {rest.map((n) => <li key={n.route}><a href={`#${n.route}`} onClick={onClose}><Icon name={n.icon} /><span>{n.label}</span></a></li>)}
          <li><a href="#/diario" onClick={(e) => { e.preventDefault(); onJournal(); }}><Icon name="diario" /><span>Diario de hoy</span></a></li>
          <li class="sheet-sep"><a href="#/ajustes" onClick={onClose}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1" /></svg><span>Ajustes</span></a></li>
        </ul>
      </div>
    </div>
  );
}

// ───────────────────────────── Overlays ─────────────────────────────

function Modal({ title, onClose, children, wide }: { title: string; onClose(): void; children: preact.ComponentChildren; wide?: boolean }) {
  return (
    <div class="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div class={`modal ${wide ? "wide" : ""}`} role="dialog" aria-label={title}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

interface PaletteItem { label: string; hint?: string; snippet?: string; run(): void }
interface SearchFacets { folders: { value: string; count: number }[]; tags: { value: string; count: number }[] }
interface SearchSuggestion { label: string; detail?: string; insert: string }

const SEARCH_TYPE_SUGGESTIONS: [string, string][] = [
  ["tarea", "task"], ["nota", "note"], ["proyecto", "project"], ["recurso", "resource"],
  ["diario", "journal"], ["captura", "capture"], ["base", "database"], ["bloque", "block"], ["área", "area"],
];

function quoteInsertValue(value: string): string {
  return /\s/.test(value) ? `"${value}"` : value;
}

function Palette(p: { go(r: string): void; onClose(): void; newNote(): void; capture(): void; journal(): void; toggleFocus(): void; focusActive: boolean; manageAssistant(): void; setTheme(t: string): void }) {
  const [q, setQ] = useState("");
  const [response, setResponse] = useState<{ query: string; hits: SearchHit[] | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [facets, setFacets] = useState<SearchFacets | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [sugSel, setSugSel] = useState(0);
  const [dismissedToken, setDismissedToken] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const query = q.trim();
  const parsed = parseSearchQuery(q);
  const current = response?.query === query ? response : null;
  const hits = current?.hits ?? [];
  const [sel, setSel] = useState(0);
  const cmds: PaletteItem[] = [
    ...visibleNav().map((n) => ({ label: `Ir a ${n.label}`, hint: isMobile() ? undefined : `g ${n.key}`, run: () => p.go(n.route) })),
    ...visibleSecondary().map((n) => ({ label: `Ir a ${n.label}`, hint: !isMobile() && n.key ? `g ${n.key}` : undefined, run: () => p.go(n.route) })),
    { label: "Pedir algo a Kio", hint: isMobile() ? undefined : "c", run: p.capture },
    { label: "Nueva nota", run: p.newNote },
    ...(isMobile() ? [] : isAdmin() ? [{ label: "Modelo de Kio", run: p.manageAssistant }] : []),
    { label: "Abrir diario de hoy", run: p.journal },
    { label: "Tema claro", run: () => p.setTheme("light") },
    { label: "Tema oscuro", run: () => p.setTheme("dark") },
    { label: "Tema como el sistema", run: () => p.setTheme("auto") },
    ...(isMobile() ? [] : [{ label: p.focusActive ? "Terminar foco" : "Iniciar foco", hint: "f", run: p.toggleFocus }]),
  ];
  useEffect(() => {
    let dead = false;
    api<SearchFacets>("GET", "/api/search/facets").then(
      (f) => { if (!dead && f && Array.isArray(f.tags) && Array.isArray(f.folders)) setFacets(f); },
      () => { /* el autocompletado de valores queda sin datos; el teclado y los operadores siguen */ },
    );
    return () => { dead = true; };
  }, []);
  useEffect(() => {
    if (query.length < 2) return;
    let dead = false;
    const t = setTimeout(() => {
      api<SearchHit[]>("GET", `/api/search?q=${encodeURIComponent(query)}&limit=12`).then(
        hits => { if (!dead) setResponse({ query, hits }); },
        () => { if (!dead) setResponse({ query, hits: null }); },
      );
    }, 90);
    return () => { dead = true; clearTimeout(t); };
  }, [query, attempt]);
  const ql = query.toLowerCase();
  const shownCmds = (parsed.filters.length || parsed.phrases.length) ? [] : ql ? cmds.filter((c) => c.label.toLowerCase().includes(ql)) : cmds;
  // Un comando que empieza por lo escrito («tema cl…») va antes que las notas; el resto, después.
  const leading = ql ? shownCmds.filter((c) => c.label.toLowerCase().startsWith(ql)) : [];
  const items: PaletteItem[] = [
    ...leading,
    ...hits.map((h) => ({
      label: h.title, hint: TYPE_LABEL[h.type] ?? h.type,
      run: () => p.go(h.type === "project" ? `/proyecto/${h.path}` : `/nota/${h.path}`),
      snippet: h.snippet,
    })),
    ...shownCmds.filter((c) => !leading.includes(c)),
  ];
  useEffect(() => setSel(0), [q, hits.length]);

  // Autocompletado del token que se está escribiendo: nombres de operador y valores (etiquetas, carpetas, tipos, fechas).
  const token = q.trim() ? searchTokenAt(q, q.length) : null;
  let suggestions: SearchSuggestion[] = [];
  if (token && !helpOpen && dismissedToken !== token.raw) {
    const keyNorm = foldSearchText(token.key);
    const typed = foldSearchText(token.value.replace(/^#+/, ""));
    if (token.key && ["tag", "etiqueta", "path", "carpeta", "folder", "type", "tipo", "is", "antes", "before", "despues", "after"].includes(keyNorm)) {
      let raw: { value: string; label: string; detail?: string }[] = [];
      if ((keyNorm === "tag" || keyNorm === "etiqueta") && facets) {
        raw = facets.tags.map((t) => ({ value: t.value, label: `#${t.value}`, detail: String(t.count) }));
      } else if ((keyNorm === "path" || keyNorm === "carpeta" || keyNorm === "folder") && facets) {
        raw = facets.folders.filter((f) => f.value !== "").map((f) => ({ value: f.value, label: f.value, detail: String(f.count) }));
      } else if (keyNorm === "type" || keyNorm === "tipo") {
        raw = SEARCH_TYPE_SUGGESTIONS.map(([label]) => ({ value: label, label, detail: "tipo" }));
      } else if (keyNorm === "is") {
        raw = [{ value: "tarea", label: "tarea", detail: "tipo" }];
      } else if (keyNorm === "antes" || keyNorm === "before" || keyNorm === "despues" || keyNorm === "after") {
        const now = new Date();
        const months: string[] = [];
        for (let i = 0; i < 3; i++) {
          const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
          months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
        }
        raw = months.map((m) => ({ value: m, label: m, detail: "mes" }));
      }
      const filtered = raw.filter((r) => !typed || foldSearchText(r.value).startsWith(typed));
      // Si lo escrito ya coincide exactamente con la única sugerencia, el token está completo: Enter busca, no completa.
      const complete = filtered.length === 1 && typed !== "" && foldSearchText(filtered[0]!.value) === typed;
      suggestions = complete ? [] : filtered.map((r) => ({
        label: r.label, detail: r.detail,
        insert: `${token.key}:${quoteInsertValue(r.value)} `,
      }));
    } else if (!token.key && /^\p{L}{2,}$/u.test(token.raw)) {
      const typedName = foldSearchText(token.raw);
      const ops = ["tag:", "path:", "carpeta:", "type:", "is:tarea", "antes:", "después:"];
      suggestions = ops.filter((op) => foldSearchText(op).startsWith(typedName)).map((op) => ({ label: op, insert: op }));
    }
  }
  suggestions = suggestions.slice(0, 8);
  // «ca» puede ser el principio de «carpeta:» o de lo que buscas: solo los valores de un operador ya escrito toman Intro, flechas y Esc.
  const pickingValue = suggestions.length > 0 && !!token?.key;
  useEffect(() => setSugSel(0), [token?.raw, facets, helpOpen]);

  const applySuggestion = (s: SearchSuggestion) => {
    const tok = searchTokenAt(q, q.length);
    if (!tok) return;
    const next = q.slice(0, tok.start) + s.insert + q.slice(tok.end);
    setQ(next);
    setResponse(null);
    setSel(0);
    setDismissedToken("");
    window.setTimeout(() => { input.current?.focus(); input.current?.setSelectionRange(next.length, next.length); }, 0);
  };
  const removeChip = (chip: SearchChip) => {
    const next = removeSearchChip(q, chip);
    setQ(next);
    setResponse(null);
    setSel(0);
    window.setTimeout(() => { input.current?.focus(); input.current?.setSelectionRange(next.length, next.length); }, 0);
  };
  useEffect(() => {
    document.getElementById(`palette-option-${sel}`)?.scrollIntoView({ block: "nearest" });
  }, [sel]);
  useEffect(() => {
    document.getElementById(`palette-suggestion-${sugSel}`)?.scrollIntoView({ block: "nearest" });
  }, [sugSel]);
  const key = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (pickingValue) setSugSel((s) => Math.max(0, Math.min(suggestions.length - 1, s + 1)));
      else setSel((s) => Math.max(0, Math.min(items.length - 1, s + 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (pickingValue) setSugSel((s) => Math.max(0, s - 1));
      else setSel((s) => Math.max(0, s - 1));
    } else if (e.key === "Tab" && !e.shiftKey && suggestions.length > 0) {
      e.preventDefault();
      applySuggestion(suggestions[sugSel] ?? suggestions[0]!);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (pickingValue) applySuggestion(suggestions[sugSel] ?? suggestions[0]!);
      else items[sel]?.run();
    } else if (e.key === "Escape") {
      if (helpOpen) { e.preventDefault(); e.stopPropagation(); setHelpOpen(false); }
      else if (pickingValue) { e.preventDefault(); e.stopPropagation(); setDismissedToken(token?.raw ?? ""); }
    }
  };
  return (
    <WorkspaceDialog className="palette" label="Buscar o ejecutar" onClose={p.onClose}>
        <div class="palette-head">
          <input ref={input} class="big-input" autofocus role="combobox" aria-label="Buscar notas, tareas, proyectos o comandos"
            aria-controls={suggestions.length ? "palette-suggestions palette-results" : "palette-results"} aria-expanded="true" aria-autocomplete="list"
            aria-activedescendant={pickingValue ? `palette-suggestion-${sugSel}` : items[sel] ? `palette-option-${sel}` : undefined}
            placeholder="Buscar o ejecutar un comando…" value={q} onInput={e => {
              const value = e.currentTarget.value;
              if (value.trim() !== query) { setResponse(null); setSel(0); }
              if (dismissedToken) setDismissedToken("");
              setQ(value);
            }} onKeyDown={key} />
          <button type="button" class="ghost palette-help" aria-label="Ayuda de operadores" aria-expanded={helpOpen} title="Operadores de búsqueda"
            onClick={() => setHelpOpen((v) => !v)}>Ayuda</button>
          <button type="button" class="ghost" aria-label="Cerrar búsqueda" onClick={p.onClose}>Cerrar</button>
        </div>
        {helpOpen && (
          <section class="search-help" aria-label="Ayuda de operadores de búsqueda">
            <div class="eyebrow">Operadores del buscador</div>
            <ul>
              {SEARCH_OPERATORS_HELP.map((h) => (
                <li key={h.syntax}><code>{h.syntax}</code><span>{h.description}</span></li>
              ))}
            </ul>
            <p class="muted small">{SEARCH_DATE_RULE}</p>
            <p class="muted small">Lo que no sea un operador conocido (una URL, una hora) se busca como texto. Si un operador está vacío o una fecha no es válida, se avisa y se ignora.</p>
            <div class="row end"><button type="button" class="ghost" onClick={() => setHelpOpen(false)}>Cerrar ayuda</button></div>
          </section>
        )}
        {parsed.chips.length > 0 && (
          <div class="search-chips" role="group" aria-label="Operadores de la búsqueda">
            {parsed.chips.map((chip, i) => (
              <span key={`${chip.raw}-${i}`} class={`search-chip chip kind-${chip.kind}`}>
                <span>{chip.raw}</span>
                <button type="button" aria-label={`Quitar ${chip.raw}`} onClick={() => removeChip(chip)}>×</button>
              </span>
            ))}
          </div>
        )}
        {parsed.notices.length > 0 && (
          <div class="search-notices" role="status">
            {parsed.notices.map((n, i) => <p key={`${n.token}-${i}`} class="small">{n.message}</p>)}
          </div>
        )}
        {suggestions.length > 0 && (
          <ul class="palette-suggestions" id="palette-suggestions" role="listbox" aria-label="Sugerencias">
            {suggestions.map((s, i) => (
              <li key={`${s.label}-${s.insert}-${i}`} id={`palette-suggestion-${i}`} role="option" aria-selected={pickingValue && i === sugSel} class={pickingValue && i === sugSel ? "sel" : ""}
                onMouseEnter={() => setSugSel(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => applySuggestion(s)}>
                <span>{s.label}</span>
                {(s.detail || (!pickingValue && i === sugSel)) && <span class="chip">{s.detail ?? "Tab"}</span>}
              </li>
            ))}
          </ul>
        )}
        <ul class="plist" role="listbox" id="palette-results" aria-label="Resultados y comandos">
          {items.map((it, i) => (
            <li key={i} id={`palette-option-${i}`} role="option" aria-selected={i === sel} class={i === sel ? "sel" : ""} onMouseEnter={() => setSel(i)} onClick={() => it.run()}>
              <span>{it.label}</span>
              {it.snippet && <span class="snip" dangerouslySetInnerHTML={{ __html: snippetHtml(it.snippet) }} />}
              {it.hint && <span class="chip">{it.hint}</span>}
            </li>
          ))}
        </ul>
        <div role="status" class="palette-status muted small">
          {query.length === 1 ? "Escribe al menos dos caracteres para buscar en tus notas y tareas."
            : query.length >= 2 && !current ? "Buscando…"
            : current?.hits === null ? <>No se pudo completar la búsqueda. <button onClick={() => {
                setResponse(null); setAttempt(a => a + 1); input.current?.focus();
              }}>Reintentar</button></>
            : !items.length ? `Sin resultados para «${query}».` : null}
        </div>
    </WorkspaceDialog>
  );
}

/** Los snippets de FTS marcan coincidencias con «…»; se escapa todo y se resalta. */
function snippetHtml(s: string): string {
  const esc = s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return esc.replace(/«/g, "<mark>").replace(/»/g, "</mark>");
}

function Help({ onClose }: { onClose(): void }) {
  // Las secciones salen de los mismos atajos que usa el teclado (NAV y SECONDARY) para no quedarse desfasadas.
  const goRows = [...visibleNav(), ...visibleSecondary()].filter((n) => n.key);
  const rows: { key: string; keys: preact.ComponentChildren; action: string }[] = [
    { key: "search", keys: <><kbd>{MOD} K</kbd> · <kbd>/</kbd></>, action: "Buscar y ejecutar comandos" },
    { key: "capture", keys: <kbd>c</kbd>, action: "Captura rápida" },
    { key: "assistant", keys: <kbd>a</kbd>, action: "Ir a Kio" },
    { key: "kio-panel", keys: <kbd>.</kbd>, action: "Abrir o cerrar el panel de Kio" },
    { key: "focus", keys: <kbd>f</kbd>, action: "Iniciar / terminar foco" },
    { key: "help", keys: <kbd>?</kbd>, action: "Mostrar esta ayuda" },
    { key: "close", keys: <kbd>Esc</kbd>, action: "Cerrar ventanas y paneles" },
    { key: "editor-enter", keys: <><kbd>{MOD} Enter</kbd> <span class="muted">(editor)</span></>, action: "Seguir [[enlace]] o marcar casilla" },
    { key: "editor-format", keys: <><kbd>/</kbd> · <kbd>{MOD} B</kbd> · <kbd>{MOD} I</kbd> <span class="muted">(editor)</span></>, action: "Menú de formato · negrita · cursiva" },
    { key: "editor-save", keys: <><kbd>{MOD} S</kbd> <span class="muted">(editor)</span></>, action: "Guardar ahora (si no, autoguardado)" },
    { key: "list-nav", keys: <><kbd>j</kbd> · <kbd>k</kbd> · <kbd>Enter</kbd> · <kbd>x</kbd></>, action: "En listas: bajar · subir · abrir · marcar hecha" },
  ];
  return (
    <Modal title="Atajos" onClose={onClose}>
      <div class="eyebrow">Ir a una sección</div>
      <p class="muted small">Pulsa <kbd>g</kbd> y, en menos de 1,2 s, la tecla del destino.</p>
      <table class="keys">
        <tbody>{goRows.map((n) => (
          <tr key={`g-${n.key}`}><td><kbd>g</kbd> y luego <kbd>{n.key}</kbd></td><td>→ {n.label}</td></tr>
        ))}</tbody>
      </table>
      <div class="eyebrow" style="margin-top: 16px">Atajos directos y del editor</div>
      <table class="keys">
        <tbody>{rows.map((r) => <tr key={r.key}><td>{r.keys}</td><td>{r.action}</td></tr>)}</tbody>
      </table>
      <div class="eyebrow" style="margin-top: 16px">Operadores del buscador</div>
      <ul class="help-operators">
        {SEARCH_OPERATORS_HELP.map((h) => <li key={h.syntax}><code>{h.syntax}</code> <span class="muted">{h.description}</span></li>)}
      </ul>
      <p class="muted small">{SEARCH_DATE_RULE}</p>
      <p class="muted small">Quick (desde cualquier lugar): asigna una tecla de Hyprland a <code>kioku quick</code> y escribe con tus palabras.</p>
    </Modal>
  );
}

function ContextDialog({ path, onClose }: { path: string; onClose(): void }) {
  const { data, error } = useApi<unknown>(`/api/context?path=${encodeURIComponent(path)}`, 0);
  return (
    <Modal title="Contexto que vería un modelo de IA" onClose={onClose} wide>
      <p class="muted small">Esto es exactamente lo que se enviaría a un proveedor (por defecto solo se usan reglas locales; un modelo real es opcional (kioku ai config)). No hay memoria oculta.</p>
      <pre class="ctxjson">{error ?? JSON.stringify(data, null, 2)}</pre>
      <div class="row end"><button onClick={onClose}>Cerrar</button></div>
    </Modal>
  );
}

/** Un enlace de vinculación abierto en una pestaña de Kioku ya cargada solo cambia el hash: la pantalla debe seguirlo sin recargar. */
function Root() {
  const [token, setToken] = useState(() => enrollmentToken(location.hash));
  const [demoReady, setDemoReady] = useState(!bootDemo);
  const [demoFailed, setDemoFailed] = useState(false);
  useEffect(() => {
    const h = () => setToken(enrollmentToken(location.hash));
    addEventListener("hashchange", h);
    return () => removeEventListener("hashchange", h);
  }, []);
  useEffect(() => {
    if (!bootDemo) return;
    let dead = false;
    loadDemoEngine().then((m) => {
      if (dead) return;
      setDemoTransport(m.handleDemoApi, m.onDemoChange);
      setDemoReady(true);
    }, () => { if (!dead) setDemoFailed(true); });
    return () => { dead = true; };
  }, []);
  if (bootDemo && !demoReady) {
    return demoFailed
      ? <div class="empty locked"><h2>No se pudo cargar la demo</h2><p>Comprueba la conexión y recarga la página.</p><div class="row" style="justify-content:center"><button class="primary" onClick={() => location.reload()}>Recargar</button></div></div>
      : <div class="empty muted" role="status">Cargando…</div>;
  }
  return !bootDemo && token ? <DeviceEnrollment key={token} /> : <App />;
}

render(<Root />, document.getElementById("root")!);
