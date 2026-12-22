// Decisiones: las de cada proyecto (sección «Decisiones» de su nota) y las generales que Kio anota en `Kio/Decisiones.md`.
// La nota es la fuente de verdad; el log de actividad aporta la hora exacta y la conversación de la que salió cada una.
import type { Index } from "./index.ts";
import { sectionItems, splitFrontmatter } from "./markdown.ts";

export const DECISIONS_NOTE = "Kio/Decisiones.md";
export const DECISIONS_SECTION = "Decisiones";
export const DECISIONS_NOTE_TEXT = `---\ntype: note\ntitle: Decisiones\n---\n# Decisiones\n\nLo que se ha decidido hablando con Kio y que no es de un proyecto concreto. Las de cada proyecto están en su nota.\n\n## ${DECISIONS_SECTION}\n`;

export interface DecisionItem {
  /** Nota donde está escrita: el proyecto o `Kio/Decisiones.md`. */
  path: string;
  /** Título del proyecto; `null` si es una decisión general. */
  project: string | null;
  text: string;
  date: string | null;
  time: string | null;
  /** Conversación con Kio de la que salió, si la anotó él. */
  sessionId: string | null;
}

/** Una decisión ocupa una línea de la lista: los saltos partirían la entrada (y un «## » abriría otra sección). */
export const decisionText = (text: string): string => text.replace(/\s+/g, " ").trim();

/** «2026-12-20 — texto» o «2026-12-20 10:30 — texto». Sin fecha, todo es texto. */
export function parseDecisionLine(line: string): { date: string | null; time: string | null; text: string } {
  const m = /^(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}:\d{2}))?\s+[—–-]\s+(.+)$/.exec(line.trim());
  return m ? { date: m[1]!, time: m[2] ?? null, text: m[3]!.trim() } : { date: null, time: null, text: line.trim() };
}

/** Todas las decisiones, de la más reciente a la más antigua. `skip` aparta las notas que quien pregunta no puede ver. */
export function listDecisions(index: Pick<Index, "listNotes" | "getNote" | "events">, skip?: (path: string) => boolean): DecisionItem[] {
  const sources = [...index.listNotes({ type: "project", limit: 1_000_000 }).map((n) => n.path), DECISIONS_NOTE];
  // Del log: por nota y texto, la hora y la conversación (del más antiguo al más reciente, para casar repetidos en orden).
  const events = new Map<string, { ts: string; sessionId: string | null }[]>();
  for (const e of index.events({ kinds: ["decision"], limit: 100_000 }).reverse()) {
    const text = typeof e.data.text === "string" ? e.data.text.trim() : "";
    if (!e.path || !text) continue;
    const key = `${e.path}\u0000${text}`;
    const list = events.get(key) ?? [];
    list.push({ ts: e.ts, sessionId: typeof e.data.sessionId === "string" ? e.data.sessionId : null });
    events.set(key, list);
  }
  const out: (DecisionItem & { ts: string | null; order: number })[] = [];
  for (const path of sources) {
    if (skip?.(path)) continue;
    const note = index.getNote(path);
    if (!note) continue;
    const items = sectionItems(splitFrontmatter(note.body).body, DECISIONS_SECTION);
    items.forEach((line, order) => {
      const p = parseDecisionLine(line);
      const ev = events.get(`${path}\u0000${p.text}`)?.shift();
      const local = ev ? new Date(ev.ts) : null;
      const pad = (n: number) => String(n).padStart(2, "0");
      out.push({
        path, project: note.type === "project" ? note.title : null, text: p.text, date: p.date,
        time: p.time ?? (local && p.date === local.toLocaleDateString("sv") ? `${pad(local.getHours())}:${pad(local.getMinutes())}` : null),
        sessionId: ev?.sessionId ?? null, ts: ev?.ts ?? null, order,
      });
    });
  }
  const key = (d: (typeof out)[number]) => `${d.date ?? "0000-00-00"} ${d.time ?? "00:00"} ${d.ts ?? ""}`;
  return out
    .sort((a, b) => key(b).localeCompare(key(a)) || (a.path === b.path ? b.order - a.order : a.path.localeCompare(b.path)))
    .map(({ ts: _ts, order: _order, ...d }) => d);
}
