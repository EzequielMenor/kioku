// Qué enseña Hoy de lo que ha hecho Kio, sin interfaz (está en kio-box.tsx).
import type { UndoRecord } from "./types.ts";
import { activityOrigin } from "./assistant-chat.ts";

const WINDOW_MS = 48 * 3_600_000;

/** Lo último que ha hecho Kio (no los cambios hechos desde una tabla), para revisarlo o deshacerlo desde Hoy. */
export function recentKioActions(list: UndoRecord[], now = Date.now(), max = 3): UndoRecord[] {
  return list
    .filter((a) => !a.undone && !activityOrigin(a) && now - Date.parse(a.ts) <= WINDOW_MS)
    .sort((a, b) => b.ts.localeCompare(a.ts))
    .slice(0, max);
}
