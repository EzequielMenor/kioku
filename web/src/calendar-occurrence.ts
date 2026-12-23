// Acciones sobre una ocurrencia de una serie desde la ficha (D-29): el mismo contrato que Kio, con la misma
// gestión de conflicto por hash. Las vistas siguen siendo de consulta; esto vive en la ficha de la ocurrencia.
import { api } from "./api.ts";
import { askConfirm } from "./dialogs.tsx";
import { isMobile } from "./role.ts";
import type { TrashGuard, TrashSay } from "./trash.ts";
import type { CalendarEntry } from "./types.ts";

export type OccurrenceScope = "occurrence" | "series";

function target(item: CalendarEntry, scope: OccurrenceScope): Record<string, unknown> {
  return {
    path: scope === "series" ? item.seriesPath ?? item.path : item.path,
    hash: item.hash,
    ...(item.occurrence ? { occurrence: item.occurrence } : {}),
    scope,
  };
}

export function moveOccurrence(item: CalendarEntry, scope: OccurrenceScope, start: string, end: string): Promise<unknown> {
  return api("POST", "/api/calendar/move", { ...target(item, scope), start, end });
}

export function finishOccurrence(item: CalendarEntry, scope: OccurrenceScope): Promise<unknown> {
  return api("POST", "/api/calendar/finish", target(item, scope));
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Quitar una ocurrencia o toda la serie. «Todas» confirma siempre; ofrece Deshacer donde el mecanismo existe. */
export async function removeOccurrence(item: CalendarEntry, scope: OccurrenceScope, opts: { say?: TrashSay; guard?: TrashGuard; onChanged?(): void } = {}): Promise<boolean> {
  if (scope === "series") {
    const name = item.title.trim() || "esta serie";
    const ok = await askConfirm({
      title: `¿Quitar toda la serie «${name}»?`,
      body: "Se envía la serie completa a la papelera de Kioku. No se quita solo esta fecha.",
      confirm: "Quitar toda la serie",
      danger: true,
    });
    if (!ok) return false;
    const seriesPath = item.seriesPath ?? item.path;
    await api("POST", "/api/calendar/delete", { path: seriesPath, hash: item.hash, scope: "series" });
    opts.onChanged?.();
    if (isMobile()) {
      opts.say?.("Serie quitada. Podrás restaurarla desde la papelera del Mac.");
    } else {
      opts.say?.("Serie quitada.", false, {
        label: "Deshacer",
        run: () => {
          void (async () => {
            try {
              await api("POST", "/api/calendar/restore", { path: seriesPath });
              opts.onChanged?.();
              opts.say?.("Serie restaurada.");
            } catch (e) { opts.say?.(errText(e), true); }
          })();
        },
      });
    }
    return true;
  }
  const notePath = item.seriesPath ?? item.path;
  const before = await api<{ text: string; hash: string }>("GET", `/api/note?path=${encodeURIComponent(notePath)}`);
  await api("POST", "/api/calendar/delete", target(item, "occurrence"));
  // El hash de justo después de quitarla: si la nota cambia antes de pulsar Deshacer, hay conflicto y no se pisa nada.
  const after = await api<{ hash: string }>("GET", `/api/note?path=${encodeURIComponent(notePath)}`).catch(() => null);
  opts.onChanged?.();
  if (!after) { opts.say?.("Ocurrencia quitada."); return true; }
  opts.say?.("Ocurrencia quitada.", false, {
    label: "Deshacer",
    run: () => {
      void (async () => {
        try {
          await api("PUT", "/api/note", { path: notePath, text: before.text, hash: after.hash });
          opts.onChanged?.();
          opts.say?.("Ocurrencia restaurada.");
        } catch (e) { opts.say?.(errText(e), true); }
      })();
    },
  });
  return true;
}
