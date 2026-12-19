// Notas que se estaban escribiendo (JARV-3): al salir de una nota en edición se recuerda con su cursor, y al volver
// (con «Atrás», desde Notas o por un enlace) sigue en edición en el mismo punto. Solo en esta pestaña (sessionStorage).

export interface Cursor { anchor: number; head: number }
/** Ruta → cursor y cuándo se dejó (para olvidar las más antiguas). */
export type Session = Readonly<Record<string, { cursor: Cursor; at: number }>>;

export const EMPTY_SESSION: Session = {};
const MAX = 20;
let clock = 0;

export function remember(s: Session, path: string, cursor: Cursor): Session {
  const next: Record<string, { cursor: Cursor; at: number }> = { ...s, [path]: { cursor, at: ++clock + Date.now() * 1000 } };
  const keys = Object.keys(next);
  if (keys.length > MAX) keys.sort((a, b) => next[a].at - next[b].at).slice(0, keys.length - MAX).forEach((k) => delete next[k]);
  return next;
}

export function forget(s: Session, path: string): Session {
  if (!(path in s)) return s;
  const next = { ...s };
  delete next[path];
  return next;
}

export function move(s: Session, from: string, to: string): Session {
  const v = s[from];
  return v ? { ...forget(s, from), [to]: v } : s;
}

export const recall = (s: Session, path: string): Cursor | null => s[path]?.cursor ?? null;

/** El texto pudo cambiar fuera mientras tanto: el cursor nunca pasa del final. */
export function clampCursor(c: Cursor, length: number): Cursor {
  const fit = (n: number) => (Number.isFinite(n) ? Math.min(Math.max(0, Math.trunc(n)), length) : 0);
  return { anchor: fit(c.anchor), head: fit(c.head) };
}

// ── Estado de esta pestaña ──

const KEY = "kioku.editing";
let current: Session | null = null;

function load(): Session {
  if (current) return current;
  current = EMPTY_SESSION;
  try {
    const raw = typeof sessionStorage === "undefined" ? null : sessionStorage.getItem(KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    if (v && typeof v === "object" && !Array.isArray(v)) current = v as Session;
  } catch { /* sin almacenamiento: solo en memoria */ }
  return current;
}

function set(next: Session): void {
  if (next === current) return;
  current = next;
  try { sessionStorage.setItem(KEY, JSON.stringify(next)); } catch { /* sin almacenamiento */ }
}

export const editingCursor = (path: string): Cursor | null => recall(load(), path);
export const rememberEditing = (path: string, cursor: Cursor): void => set(remember(load(), path, cursor));
export const forgetEditing = (path: string): void => set(forget(load(), path));
export const moveEditing = (from: string, to: string): void => set(move(load(), from, to));
