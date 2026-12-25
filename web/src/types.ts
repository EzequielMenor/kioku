// Tipos compartidos con el backend (solo tipos: se borran al empaquetar).
export type { TodayView, ResumeCard, FocusState, Suggestion, CaptureResult, TemplatesInfo } from "../../src/core/kioku.ts";
export type { TaskRow, SearchHit, Backlink, NoteType, TaskStatus } from "../../src/core/index.ts";
export type { Proposal, Op } from "../../src/core/proposals.ts";
export type { Choice } from "../../src/assistant/confirmation.ts";
import type { CalendarItem } from "../../src/core/calendar.ts";
import type { TaskRow } from "../../src/core/index.ts";
import type { AreaRow } from "../../src/core/areas.ts";
export type { CalendarState, Gap } from "../../src/core/calendar.ts";
export type { AreaRow };

/** Actividad tal como la devuelve la API: con las rutas ya resueltas y sin las relaciones crudas `task`/`project`/`area`. */
export type CalendarEntry = Omit<CalendarItem, "task" | "project" | "area" | "areaPath" | "areaTitle" | "areaColor"> &
  { areaPath?: string | null; areaTitle?: string | null; areaColor?: string | null }; // la API siempre los envía (`null` = «Sin área»)
export type CalendarTask = TaskRow & { estimate: number | null; hash: string };
export interface CalendarProject { path: string; title: string }
export interface ExternalCalendarSummary {
  id: string; name: string; domain: string; color: string; mobile: boolean; notify: boolean;
  createdAt: string; lastChecked: string | null; lastSuccess: string | null;
  status: "ok" | "error"; error?: string; errorCode?: "invalid" | "parse" | "failed";
}
export interface CalendarResponse { items: CalendarEntry[]; tasks: CalendarTask[]; invalid: { path: string }[]; areas: AreaRow[]; now: string; externalCalendars?: ExternalCalendarSummary[] }

export interface NoteListItem { path: string; title: string; type: string; mtime: number; tags?: string[]; icon?: string; pinned?: true; /** Primeras líneas en texto plano (no llega sin conexión). */ excerpt?: string }
export interface NoteInfo {
  path: string;
  text: string;
  hash: string;
  note: { title: string; type: string; tags: string[]; fm: Record<string, unknown>; fmError: boolean } | null;
  backlinks: { path: string; title: string; type: string; context: string }[];
  outgoing: { target: string; path: string | null; title: string | null }[];
  unlinked: { path: string; title: string; type: string; context: string }[];
  /** Notas afines sin enlazar (no llega en la lectura sin conexión). */
  related?: { path: string; title: string; type: string; snippet: string; shared: string[] }[];
}
export type { UndoRecord } from "../../src/assistant/undo.ts";
export type { SchemaOp } from "../../src/core/database-schema.ts";
export type { Column, Filter, FilterOp, OptionColor, PropOption, PropType, QueryResult, ResultRow, Sort, View } from "../../src/core/database.ts";
export type { AgentPhase, AgentSnapshot } from "../../src/assistant/agent-state.ts";
export type { CompanionMode, CompanionView, MessageView } from "../../src/server/companion.ts";
export type { EngineInfo } from "../../src/assistant/engine.ts";
