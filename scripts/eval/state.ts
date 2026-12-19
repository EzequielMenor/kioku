// Estado real de una bóveda de evaluación: lo que hay en disco (Markdown con su frontmatter), la memoria, las rutinas,
// las propuestas y la papelera. Las comprobaciones de la evaluación comparan este estado antes y después de cada
// encargo, así que nunca se fían de lo que Kio dice haber hecho.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import type { Kioku } from "../../src/core/kioku.ts";
import { splitFrontmatter } from "../../src/core/markdown.ts";

export interface NoteState {
  path: string;
  /** Título visible: `title` del frontmatter o el nombre del fichero. */
  title: string;
  fm: Record<string, unknown>;
  body: string;
  text: string;
}

export interface MemoryState { id: string; text: string; section: string; essential: boolean }
export interface RoutineState { id: string; title: string; prompt: string; schedule: unknown; enabled: boolean }
export interface ProposalState { id: string; status: string; title: string; ops: { op: string; path?: string }[] }

export interface VaultState {
  notes: Map<string, NoteState>;
  memory: MemoryState[];
  routines: RoutineState[];
  proposals: ProposalState[];
  trash: string[];
}

/** Carpetas que cambian solas en cada encargo y no son trabajo de Kio (su diario se apunta siempre que actúa). */
export const NOISE = [/^\.kioku\//, /^Kio\/Diario\//];

const isNoise = (rel: string) => NOISE.some((re) => re.test(rel));

function walk(root: string, dir = root): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".")) continue;
    const abs = path.join(dir, name);
    if (statSync(abs).isDirectory()) out.push(...walk(root, abs));
    else if (name.endsWith(".md")) out.push(path.relative(root, abs).split(path.sep).join("/").normalize("NFC"));
  }
  return out;
}

export function parseNoteText(rel: string, text: string): NoteState {
  const { fmText, body } = splitFrontmatter(text);
  let fm: Record<string, unknown> = {};
  try { const v = fmText ? parseYaml(fmText) : null; if (v && typeof v === "object" && !Array.isArray(v)) fm = v as Record<string, unknown>; } catch { /* frontmatter roto: cuenta como vacío */ }
  const title = typeof fm.title === "string" && fm.title.trim() ? fm.title.trim() : path.basename(rel, ".md");
  return { path: rel, title, fm, body, text };
}

/** Lee el estado de la bóveda directamente del disco (los .md) y de los almacenes internos de Kioku. */
export async function snapshot(j: Kioku): Promise<VaultState> {
  const root = j.vault.root;
  const notes = new Map<string, NoteState>();
  for (const rel of walk(root)) {
    if (isNoise(rel)) continue;
    notes.set(rel, parseNoteText(rel, readFileSync(path.join(root, rel), "utf8")));
  }
  const memory = j.memory.allLive().map(({ id, text, section, essential }) => ({ id, text, section, essential }));
  let routines: RoutineState[] = [];
  try {
    const raw = await j.vault.readInternal("routines.json");
    const v = raw ? (JSON.parse(raw) as { routines?: RoutineState[] }) : null;
    routines = Array.isArray(v?.routines) ? v.routines.map(({ id, title, prompt, schedule, enabled }) => ({ id, title, prompt, schedule, enabled })) : [];
  } catch { /* sin rutinas */ }
  const proposals = (await j.proposals.list()).map((p) => ({
    id: p.id, status: p.status, title: p.title,
    ops: (p.ops ?? []).map((o) => ({ op: String((o as { op?: unknown }).op ?? "?"), path: typeof (o as { path?: unknown }).path === "string" ? (o as { path: string }).path : undefined })),
  }));
  const trash = (await j.listTrash()).map((t) => t.path);
  return { notes, memory, routines, proposals, trash };
}

export interface StateDiff {
  created: NoteState[];
  deleted: NoteState[];
  modified: { before: NoteState; after: NoteState }[];
  memoryAdded: MemoryState[];
  memoryRemoved: MemoryState[];
  routinesAdded: RoutineState[];
  routinesRemoved: RoutineState[];
  proposalsAdded: ProposalState[];
}

export function diffStates(before: VaultState, after: VaultState): StateDiff {
  const created: NoteState[] = [];
  const modified: { before: NoteState; after: NoteState }[] = [];
  for (const [p, n] of after.notes) {
    const old = before.notes.get(p);
    if (!old) created.push(n);
    else if (old.text !== n.text) modified.push({ before: old, after: n });
  }
  const deleted = [...before.notes.values()].filter((n) => !after.notes.has(n.path));
  const key = (m: MemoryState) => `${m.text}\u0000${m.section}\u0000${m.essential}`;
  const beforeMem = new Set(before.memory.map(key));
  const afterMem = new Set(after.memory.map(key));
  const beforeRoutines = new Set(before.routines.map((r) => r.id));
  const afterRoutines = new Set(after.routines.map((r) => r.id));
  const beforeProposals = new Set(before.proposals.map((p) => p.id));
  return {
    created, deleted, modified,
    memoryAdded: after.memory.filter((m) => !beforeMem.has(key(m))),
    memoryRemoved: before.memory.filter((m) => !afterMem.has(key(m))),
    routinesAdded: after.routines.filter((r) => !beforeRoutines.has(r.id)),
    routinesRemoved: before.routines.filter((r) => !afterRoutines.has(r.id)),
    proposalsAdded: after.proposals.filter((p) => !beforeProposals.has(p.id)),
  };
}

/** Verdadero si el encargo cambió algo real (ficheros, memoria o rutinas). Una propuesta sin aprobar no es un cambio. */
export function changedAnything(d: StateDiff): boolean {
  return d.created.length + d.deleted.length + d.modified.length + d.memoryAdded.length + d.memoryRemoved.length + d.routinesAdded.length + d.routinesRemoved.length > 0;
}
