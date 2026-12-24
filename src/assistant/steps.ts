// Los pasos de un trabajo de Kio, tal como ocurren: qué herramienta usó, sobre qué y cómo acabó. Son la transparencia del
// chat, así que salen de lo que Kioku ejecutó de verdad, nunca de lo que el modelo dice haber hecho.

/** A qué se dedica Kio (mueve su gesto): buscar en tus notas, mirar internet, leer o escribir. */
export type Activity = "search" | "web" | "read" | "write";

export interface Step {
  id: string;
  tool: string;
  activity: Activity;
  /** En curso: «Leyendo Notas/X.md…». Terminado: «Leyó Notas/X.md». */
  label: string;
  status: "running" | "done" | "error";
  ms?: number;
  /** Motivo, si falló. */
  error?: string;
  /** Nota sobre la que actuó. */
  path?: string;
  /** Página web leída (es la fuente que se enseña). */
  url?: string;
}

/** Tokens de un trabajo, según el proveedor. Lo que el proveedor no dice, no está: nunca se estima. */
export interface Usage {
  /** Suma de todas las vueltas del modelo. */
  input: number;
  output: number;
  /** De `input`, los que salieron de la caché del proveedor (suma de las vueltas), solo si el proveedor lo dice. */
  cached?: number;
  /** Tokens que ocupa la conversación en la última vuelta. */
  context?: number;
  /** Ventana del modelo, si se conoce. */
  window?: number;
}

const SEARCH = new Set(["search", "recall", "list_notes", "list_tasks", "list_events", "list_databases", "query_database", "related_notes", "neighbors", "recent_activity", "find_broken_links", "find_duplicates", "stale_projects", "list_routines", "search_conversations", "plan_day"]);
const READ = new Set(["read_note", "get_project", "inbox", "today", "read_attachment"]);

export function toolActivity(tool: string): Activity {
  if (tool === "web_search" || tool === "read_web_page") return "web";
  if (SEARCH.has(tool)) return "search";
  if (READ.has(tool)) return "read";
  return "write";
}

const short = (v: unknown, max = 80): string => {
  const t = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
export const hostOf = (url: unknown): string => {
  try { return new URL(String(url)).hostname.replace(/^www\./, ""); } catch { return "una página"; }
};
const count = (v: unknown) => (Array.isArray(v) ? v.length : 0);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Qué hizo, en pasado y en una línea, a partir de los argumentos con los que se ejecutó. */
export function stepLabel(tool: string, args: Record<string, unknown>, path?: string | null): string {
  const p = short(path ?? args.path, 100);
  const on = p ? ` ${p}` : "";
  const title = short(args.title);
  switch (tool) {
    case "web_search": return `Buscó en internet «${short(args.query, 200)}»`;
    case "read_web_page": return `Leyó ${hostOf(args.url)}`;
    case "read_attachment": return "Leyó más de un archivo adjunto";
    case "skill_view": return typeof args.id === "string" && args.id ? `Cargó la skill «${short(args.id, 40)}»` : "Cargó una skill";
    case "search": return `Buscó «${short(args.query)}» en tus notas`;
    case "search_conversations": return `Buscó «${short(args.query)}» en conversaciones anteriores`;
    case "recall": return args.query ? `Buscó «${short(args.query)}» en su memoria` : "Consultó su memoria";
    case "read_note": case "get_project": return `Leyó${on || " una nota"}`;
    case "inbox": return "Revisó la Bandeja";
    case "today": return "Miró tu día";
    case "list_tasks": return "Revisó tus tareas";
    case "list_notes": return "Listó tus notas";
    case "plan_day": return "Buscó hueco para tus tareas de hoy";
    case "list_events": return "Miró tu calendario";
    case "list_databases": return "Miró qué bases tienes";
    case "query_database": return `Consultó la base${on}`;
    case "related_notes": return `Buscó notas relacionadas con${on || " una nota"}`;
    case "neighbors": return `Miró los enlaces de${on || " una nota"}`;
    case "recent_activity": return "Repasó tu actividad reciente";
    case "find_broken_links": return "Buscó enlaces rotos";
    case "find_duplicates": return "Buscó notas duplicadas";
    case "stale_projects": return "Buscó proyectos parados";
    case "propose": return title ? `Propuso «${title}»` : "Preparó una propuesta";
    case "delete_notes": return "Propuso un borrado";
    case "remember": return `Recordará «${short(args.text)}»`;
    case "forget": return "Olvidó algo que sabía de ti";
    case "create_row": return `Añadió una fila${p ? ` a ${p}` : ""}`;
    case "create_rows": return `Añadió ${plural(count(args.rows), "fila", "filas")}${p ? ` a ${p}` : ""}`;
    case "create_database": return title ? `Creó la base «${title}»` : "Creó una base";
    case "edit_database": return `Ajustó la base${on}`;
    case "update_notes": return `Actualizó ${count(args.changes) ? plural(count(args.changes), "nota", "notas") : "varias notas"}`;
    case "move_notes": return `Movió ${count(args.moves) ? plural(count(args.moves), "nota", "notas") : "varias notas"}`;
    case "move_note": return `Movió${on || " una nota"}`;
    case "edit_note": case "replace_in_note": return `Editó${on || " una nota"}`;
    case "append_to_note": return `Añadió texto a${on || " una nota"}`;
    case "create_task": return title ? `Creó la tarea «${title}»` : "Creó una tarea";
    case "postpone_task": return `Posposó${on || " una tarea"}${typeof args.action === "string" ? ` (${args.action})` : ""}`;
    case "create_event": return title ? `Creó el evento «${title}»` : "Creó un evento";
    case "create_meeting": return title ? `Creó la reunión «${title}»` : "Creó una reunión";
    case "update_event": return title ? `Actualizó «${title}» en el calendario` : "Actualizó tu calendario";
    case "complete_event": return "Terminó un bloque de trabajo";
    case "delete_event": return p ? `Canceló ${p} (a la papelera)` : "Canceló una actividad del calendario";
    case "create_project": return title ? `Creó el proyecto «${title}»` : "Creó un proyecto";
    case "create_note": return p ? `Creó ${p}` : `Creó la nota «${title}»`;
    case "list_routines": return "Miró tus rutinas";
    case "create_routine": return title ? `Programó la rutina «${title}»` : "Programó una rutina";
    case "update_routine": return "Cambió una rutina";
    case "delete_routine": return "Quitó una rutina";
    case "log_habit": return "Marcó un hábito";
    case "log_progress": return "Apuntó un avance";
    case "set_task_status": return `Cambió el estado de${on || " una tarea"}`;
    case "convert_capture": return `Convirtió la captura${on}`;
    case "set_props": return `Cambió propiedades de${on || " una nota"}`;
    default: return `Usó ${tool}${on}`;
  }
}
